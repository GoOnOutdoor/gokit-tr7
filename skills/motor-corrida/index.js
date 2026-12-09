#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertRunningWeek, runningWeekErrors } from '../../scripts/validate-running-contract.js';
import { fetchLiveTreinusSnapshot } from '../../utils/treinusLive.js';
import { getStatePath } from '../../utils/sessionManager.js';
import {
  deleteExercisePlanHttp,
  ensureTreinusHttpSession,
  fetchPlannedWorkoutsHttp,
} from '../../utils/treinusHttp.js';
import { createQueryReaders } from '../../utils/athlete-query-readers.js';
import {
  addDays,
  artifactPath,
  loadAthlete,
  nextMonday,
  parseArgs,
  profileIdFrom,
  publishArtifact,
  readJson,
  runAnalyzeAthlete,
  runCli,
} from '../../utils/motorRuntime.js';

const USAGE = `Uso:
  node skills/motor-corrida/index.js contexto --athlete-id=<uuid> [--week-start=YYYY-MM-DD]
  node skills/motor-corrida/index.js validar <artefato.json> [--publication]
  node skills/motor-corrida/index.js publicar <artefato.json> [--confirm]
  node skills/motor-corrida/index.js apagar-treinos --athlete-id=<uuid> --dates=YYYY-MM-DD,... [--confirm]`;

async function contexto(argv, args) {
  const profileId = profileIdFrom(argv);
  const athlete = await loadAthlete(profileId, args['athlete-id']);
  const treinus = athlete.platforms.treinus;
  if (treinus?.status !== 'active') throw new Error('Atleta sem vínculo Treinus ativo em athlete_platforms');
  const weekStart = args['week-start'] || nextMonday();
  const weekEnd = addDays(weekStart, 6);
  const [analysis, live, prescribed] = await Promise.all([
    runAnalyzeAthlete(profileId, athlete.id),
    fetchLiveTreinusSnapshot({ profileId, userToken: treinus.externalId, date: weekStart, allowMissingMacro: true }),
    createQueryReaders({ profileId })({ dataset: 'prescrito', athlete, window: { start: weekStart, end: weekEnd } }),
  ]);
  return {
    ok: true,
    profile_id: profileId,
    athlete: { id: athlete.id, name: athlete.fullName, level: athlete.level },
    treinus_user_token: treinus.externalId,
    week: { start: weekStart, end: weekEnd },
    artifact_path: artifactPath(athlete, weekStart, 'corrida'),
    cycles: {
      macros: live.cycles.macros,
      current_macro: live.cycles.current_macro,
      micros: live.cycles.micros,
      current_micro: live.cycles.current_micro,
    },
    zones: { model: live.zone_model, method: live.zone_method, thresholds: live.thresholds, zones: live.zones },
    history: analysis.treinus?.cardio || null,
    flags: analysis.flags || [],
    prescribed_in_target_week: prescribed.data,
  };
}

async function apagarTreinos(argv, args) {
  const profileId = profileIdFrom(argv);
  const athlete = await loadAthlete(profileId, args['athlete-id']);
  const treinus = athlete.platforms.treinus;
  if (treinus?.status !== 'active') throw new Error('Atleta sem vínculo Treinus ativo em athlete_platforms');
  const dates = String(args.dates || '').split(',').map((date) => date.trim()).filter(Boolean).sort();
  if (!dates.length) throw new Error('--dates=YYYY-MM-DD,... obrigatório');
  const client = await ensureTreinusHttpSession({ profileId, statePath: getStatePath('treinus', profileId) });
  const planned = () => fetchPlannedWorkoutsHttp(client, {
    userToken: treinus.externalId, startIso: dates[0], endIso: dates.at(-1), genreName: 'Corrida',
  });
  const before = await planned();
  const targets = before.items
    .filter((item) => dates.includes(item.date))
    .map((item) => ({ date: item.date, order: item.order, idExercise: item.idExercise, type: item.typeName }));
  if (args.confirm !== true) return { ok: true, mode: 'dry-run', athlete: athlete.fullName, would_delete: targets };
  for (const target of targets) {
    await deleteExercisePlanHttp(client, { idAthlete: before.idAthleteNumeric, idExercise: target.idExercise });
  }
  const remaining = new Set((await planned()).items.map((item) => String(item.idExercise)));
  const notDeleted = targets.filter((target) => remaining.has(String(target.idExercise)));
  return { ok: notDeleted.length === 0, mode: 'delete', deleted: targets, not_deleted: notDeleted };
}

export async function main(argv) {
  const args = parseArgs(argv);
  const [command, file] = args._;
  if (command === 'contexto') return contexto(argv, args);
  if (command === 'apagar-treinos') return apagarTreinos(argv, args);
  if (command === 'validar') {
    const errors = runningWeekErrors(readJson(file), { publication: args.publication === true });
    return { ok: errors.length === 0, errors };
  }
  if (command === 'publicar') {
    return publishArtifact({ domain: 'corrida', file, confirm: args.confirm === true, assertArtifact: assertRunningWeek });
  }
  throw new Error(USAGE);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) runCli(main);
