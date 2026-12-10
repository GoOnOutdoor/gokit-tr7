#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import fs from 'node:fs';

import { strengthWeekErrors, validateStrengthPrescriptionContract } from '../../scripts/validate-mfit-contract.js';
import { openEquipmentStore } from '../../utils/equipmentStore.js';
import { createQueryReaders } from '../../utils/athlete-query-readers.js';
import { createMagmafitClient, loginMagmafit, requestMagmafitCode } from '../../utils/magmafitHttp.js';
import { buscarExercicios } from '../../api/providers/magmafit.js';
import { fromRoot } from '../../utils/projectRoot.js';
import {
  addDays,
  artifactPath,
  loadAthlete,
  nextMonday,
  parseArgs,
  profileIdFrom,
  publishArtifact,
  readJson,
  runCli,
  slugify,
} from '../../utils/motorRuntime.js';

const USAGE = `Uso:
  node skills/motor-forca/index.js contexto --athlete-id=<uuid> [--week-start=YYYY-MM-DD]
  node skills/motor-forca/index.js validar <artefato.json> [--publication]
  node skills/motor-forca/index.js publicar <artefato.json> [--confirm]
  node skills/motor-forca/index.js apagar-rotinas --athlete-id=<uuid> --routine-ids=<id,id> [--confirm]
  node skills/motor-forca/index.js magmafit-login [--codigo=<código do e-mail>]
  node skills/motor-forca/index.js exercicios --busca="remada unilateral halter"
  node skills/motor-forca/index.js equipamentos --athlete-id=<uuid> [--ambiente=<nome> --tipo=<tipo> --dias=terça,quinta --itens="halteres até 30 kg;banco" --confirmado-por=<coach>]`;

function readEnvironments(profileId, athleteId) {
  const store = openEquipmentStore();
  try {
    return store.list({ profileId, athleteId });
  } finally {
    store.close();
  }
}

async function equipamentos(argv, args) {
  const profileId = profileIdFrom(argv);
  const athlete = await loadAthlete(profileId, args['athlete-id']);
  if (!args.ambiente) return { ok: true, athlete: athlete.fullName, ambientes: readEnvironments(profileId, athlete.id) };
  const list = (value) => String(value || '').split(/[;,]/).map((item) => item.trim()).filter(Boolean);
  const store = openEquipmentStore();
  try {
    const saved = store.set({
      profileId,
      athleteId: athlete.id,
      nome: args.ambiente,
      tipo: args.tipo,
      dias: list(args.dias),
      equipamentos: String(args.itens || '').split(';').map((item) => item.trim()).filter(Boolean),
      confirmadoPor: args['confirmado-por'],
    });
    return { ok: true, athlete: athlete.fullName, ambiente: saved };
  } finally {
    store.close();
  }
}

// Nomes exatos da biblioteca da equipe no MagmaFit, para o Artefato não chutar nome.
async function exercicios(argv, args) {
  if (!args.busca || args.busca === true) throw new Error('--busca="<exercício>" obrigatório');
  const nomes = (await createMagmafitClient({ profileId: profileIdFrom(argv) }).exercises()).map((e) => e.Name);
  return { ok: true, busca: args.busca, exercicios: buscarExercicios(args.busca, nomes, 15) };
}

function readOptional(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

async function settle(promise) {
  try {
    return await promise;
  } catch (error) {
    return { status: 'unavailable', error: error.message };
  }
}

// A força vai para o MagmaFit do aluno vinculado.
async function strengthTarget(argv, args) {
  const profileId = profileIdFrom(argv);
  const athlete = await loadAthlete(profileId, args['athlete-id']);
  if (athlete.platforms.magmafit?.status === 'active') {
    return { profileId, athlete, platform: 'magmafit', trainerStudentId: athlete.platforms.magmafit.externalId };
  }
  throw new Error('Atleta sem vínculo MagmaFit ativo no cadastro local');
}

// Rotinas recentes com exercícios e sessões feitas nas últimas 8 semanas (continuidade do ciclo).
async function magmafitHistory(profileId, trainerStudentId, weekStart) {
  const client = createMagmafitClient({ profileId });
  const plans = (await client.studentPlans(trainerStudentId)).slice(0, 4);
  const routines = await Promise.all(plans.map(async (p) => {
    const plan = await client.plan(p.Id);
    return {
      id: plan.Id,
      name: plan.Name,
      start: plan.StartDate.slice(0, 10),
      end: plan.EndDate.slice(0, 10),
      sessions: [...plan.Trainings].sort((a, b) => a.PositionIndex - b.PositionIndex).map((t) => ({
        name: t.Name,
        exercises: [...t.TrainingCombinations].sort((a, b) => a.PositionIndex - b.PositionIndex)
          .flatMap((c) => [...c.ExerciseCombinations].sort((a, b) => a.PositionIndex - b.PositionIndex))
          .map((e) => ({ name: e.Exercise?.Name, sets: e.Sets.length, instructions: e.ExtraInstructions })),
      })),
    };
  }));
  const since = addDays(weekStart, -56);
  const done = await client.get(`/api/TrainingSession/GetMyStudentTrainings?PageSize=100&$orderby=StartDate desc&$filter=IdTrainerStudent eq ${trainerStudentId}`);
  const sessions = (done.Data ?? []).filter((s) => s.StartDate.slice(0, 10) >= since).map((s) => ({
    date: s.StartDate.slice(0, 10),
    training: s.TrainingName,
    plan: s.TrainingPlanName,
    minutes: Math.round((s.ExecutionTotalTimeMs || 0) / 60000),
    total_weight: s.TotalWeight,
    student_comment: s.StudentComment,
  }));
  return { routines: { status: 'ok', data: routines }, frequency: { status: 'ok', data: sessions } };
}

async function contexto(argv, args) {
  const target = await strengthTarget(argv, args);
  const { profileId, athlete } = target;
  const weekStart = args['week-start'] || nextMonday();
  const read = createQueryReaders({ profileId });
  const query = (dataset, extra = {}) => settle(read({ dataset, athlete, ...extra }));
  const magma = target.platform === 'magmafit';
  const [historico, notas, anamnese] = await Promise.all([
    settle(magmafitHistory(profileId, target.trainerStudentId, weekStart)),
    { status: 'unavailable', motivo: 'notas não disponíveis no MagmaFit' },
    athlete.platforms.treinus?.status === 'active' ? query('anamnese') : { status: 'unavailable' },
  ]);
  const ANAMNESE_PESSOAL = ['Dados pessoais', 'Telefone', 'Endereço', 'Documentos', 'Tamanho', 'Termo de aceite e condições'];
  const anamneseTreino = anamnese.data?.fields
    ? { ...anamnese, data: { submittedAt: anamnese.data.submittedAt, fields: Object.fromEntries(Object.entries(anamnese.data.fields).filter(([key]) => !ANAMNESE_PESSOAL.includes(key))) } }
    : anamnese;
  const runningFile = artifactPath(athlete, weekStart, 'corrida');
  return {
    ok: true,
    profile_id: profileId,
    athlete: { id: athlete.id, name: athlete.fullName },
    platform: target.platform,
    ...(magma ? { trainerStudentId: target.trainerStudentId } : { clientId: target.clientId }),
    week: { start: weekStart, end: addDays(weekStart, 6) },
    artifact_path: artifactPath(athlete, weekStart, 'forca'),
    running_week_ref: fs.existsSync(runningFile) ? runningFile : 'nao_verificado',
    running_week: fs.existsSync(runningFile) ? readJson(runningFile) : null,
    routines: historico.routines ?? historico,
    frequency_8w: historico.frequency ?? historico,
    notes: notas,
    anamnese: anamneseTreino,
    ambientes: readEnvironments(profileId, athlete.id),
    fms: readOptional(fromRoot('avaliacao-movimento', 'resultados', slugify(athlete.fullName), 'ultimo.md')),
  };
}

async function apagarRotinas(argv, args) {
  const target = await strengthTarget(argv, args);
  const { profileId, athlete } = target;
  const ids = String(args['routine-ids'] || '').split(',').map((id) => id.trim()).filter(Boolean);
  if (!ids.length) throw new Error('--routine-ids=<id,id> obrigatório');
  if (target.platform === 'magmafit') return apagarPlanosMagmafit({ profileId, athlete, trainerStudentId: target.trainerStudentId, ids, confirm: args.confirm === true });
}

async function apagarPlanosMagmafit({ profileId, athlete, trainerStudentId, ids, confirm }) {
  const client = createMagmafitClient({ profileId });
  const owned = new Map((await client.studentPlans(trainerStudentId)).map((plan) => [plan.Id, plan]));
  const foreign = ids.filter((id) => !owned.has(id));
  if (foreign.length) throw new Error(`Rotinas que não são de ${athlete.fullName}: ${foreign.join(', ')}`);
  const targets = ids.map((id) => ({ id, name: owned.get(id).Name }));
  if (!confirm) return { ok: true, mode: 'dry-run', platform: 'magmafit', athlete: athlete.fullName, would_delete: targets };
  for (const { id } of targets) await client.deletePlan(id);
  const remaining = new Set((await client.studentPlans(trainerStudentId)).map((plan) => plan.Id));
  const notDeleted = ids.filter((id) => remaining.has(id));
  return { ok: notDeleted.length === 0, mode: 'delete', platform: 'magmafit', deleted: targets, not_deleted: notDeleted };
}

export async function main(argv) {
  const args = parseArgs(argv);
  const [command, file] = args._;
  if (command === 'contexto') return contexto(argv, args);
  if (command === 'apagar-rotinas') return apagarRotinas(argv, args);
  if (command === 'magmafit-login') {
    return args.codigo
      ? loginMagmafit({ profileId: profileIdFrom(argv), code: args.codigo })
      : requestMagmafitCode();
  }
  if (command === 'equipamentos') return equipamentos(argv, args);
  if (command === 'exercicios') return exercicios(argv, args);
  if (command === 'validar') {
    const errors = strengthWeekErrors(readJson(file), { publication: args.publication === true });
    return { ok: errors.length === 0, errors };
  }
  if (command === 'publicar') {
    return publishArtifact({
      domain: 'forca',
      file,
      confirm: args.confirm === true,
      assertArtifact: validateStrengthPrescriptionContract,
    });
  }
  throw new Error(USAGE);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) runCli(main);
