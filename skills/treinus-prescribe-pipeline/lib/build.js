import fs from 'node:fs';
import path from 'node:path';
import { treinusBuildWorkout } from '../../treinus-build-workout/index.js';
import { treinusTargetErrors, validateRunningWorkouts } from '../../../scripts/validate-running-contract.js';
import { getStatePath } from '../../../utils/sessionManager.js';
import {
  createTreinusHttpClient,
  ensureTreinusHttpSession,
  fetchPlannedWorkoutsHttp,
  saveExerciseSegmentedHttp,
} from '../../../utils/treinusHttp.js';

export function writeWorkoutsToDisk(workouts, outDir) {
  const abs = path.resolve(outDir);
  fs.mkdirSync(abs, { recursive: true });
  for (const file of fs.readdirSync(abs)) {
    if (file.endsWith('.json')) fs.unlinkSync(path.join(abs, file));
  }
  const files = [];
  for (const w of workouts) {
    const f = path.join(abs, `${w.date}-${w.type.toLowerCase()}.json`);
    fs.writeFileSync(f, JSON.stringify(w, null, 2));
    files.push(f);
  }
  return files;
}

function partialTreinusPublicationError(message, results, failed, cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.status = 409;
  error.code = 'partial_publication';
  error.partialPublication = {
    platform: 'treinus',
    completed: results.map(({ date, type, result }) => ({
      date, type, save: result.save,
    })),
    failed,
    retry_safe: false,
    reconciliation_required: true,
  };
  return error;
}

function slotKey(workout) {
  return `${workout.date}|${workout.order ?? 1}`;
}

// O Treinus deriva e grava limites de FC/pace/velocidade em todo segmento a partir da zona;
// o alvo que o atleta vê é só IntensityType + TrainingZoneTarget.
function activeTargets(segments) {
  return segments.map((segment) => (Array.isArray(segment.Steps)
    ? { Steps: activeTargets(segment.Steps) }
    : Object.fromEntries(['IntensityType', 'TrainingZoneTarget']
      .filter((field) => Object.hasOwn(segment, field))
      .map((field) => [field, segment[field]]))));
}

/**
 * Usa treinusBuildWorkout para o dry-probe e persiste somente dentro deste gate canônico.
 * Em mode=save consulta treinos já prescritos no range e reutiliza idExercise
 * para editar in-place (evita duplicata no calendário Treinus).
 * Se a checagem de duplicata falhar, aborta — nunca cria cegamente.
 * @param {object[]} workouts
 * @param {object} opts
 * @param {'dry-probe'|'save'} [opts.mode='dry-probe']
 * @param {boolean} [opts.confirm=false]
 * @param {number} opts.idAthlete
 * @param {string} [opts.athleteToken]
 * @param {string} [opts.profileId]
 * @param {boolean} [opts.headless=true]
 * @param {boolean} [opts.allowRelogin=false]
 * @param {object} [opts.approval] - manifesto humano exigido somente em save
 * @param {Function} [opts.treinusBuildWorkout]
 * @param {Function} [opts.fetchPlannedWorkoutsHttp] - injeção para testes
 * @param {Function} [opts.ensureTreinusHttpSession] - injeção para testes
 * @param {Function} [opts.createTreinusHttpClient] - injeção para testes
 * @param {Function} [opts.saveExerciseSegmentedHttp] - injeção para testes
 */
export async function pushWorkouts(workouts, opts = {}) {
  const mode = opts.mode || 'dry-probe';
  if (!['dry-probe', 'save'].includes(mode)) {
    throw new Error(`pushWorkouts: mode invalido: ${mode}`);
  }
  const publication = mode === 'save' || opts.confirm === true;
  const publicationWorkouts = publication
    ? workouts.map((workout) => ({
      ...workout,
      approval: opts.approval || workout.approval,
    }))
    : workouts;
  validateRunningWorkouts(publicationWorkouts);
  if (publication && publicationWorkouts.some((workout) => workout.approval?.status !== 'approved')) {
    throw new Error('save exige approval.status approved');
  }

  if (!opts.profileId) {
    throw new Error('pushWorkouts: profileId explícito é obrigatório para operação real');
  }
  const profileId = opts.profileId;

  if (mode === 'save' && publicationWorkouts.length > 0 && opts.confirm !== true) {
    throw new Error('save exige confirm=true alem do manifesto de aprovacao');
  }
  if (mode === 'save' && publicationWorkouts.length > 0 && !opts.athleteToken) {
    throw new Error('save exige athleteToken para verificar o calendario Treinus ao vivo');
  }

  const results = [];
  const buildWorkout = opts.treinusBuildWorkout || treinusBuildWorkout;
  const ensureSession = opts.ensureTreinusHttpSession || ensureTreinusHttpSession;
  const createClient = opts.createTreinusHttpClient || createTreinusHttpClient;
  const fetchPlanned = opts.fetchPlannedWorkoutsHttp || fetchPlannedWorkoutsHttp;
  const saveExercise = opts.saveExerciseSegmentedHttp || saveExerciseSegmentedHttp;
  // Em save, indexa treinos já prescritos por data e ordem do dia para reutilizar idExercise.
  const existingBySlot = {};
  let calendarClient = null;
  if (mode === 'save' && publicationWorkouts.length > 0) {
    const statePath = getStatePath('treinus', profileId);
    try {
      await ensureSession({ profileId, statePath });
      calendarClient = createClient({ statePath });
      const dates = publicationWorkouts.map((w) => w.date).sort();
      const planned = await fetchPlanned(calendarClient, {
        userToken: opts.athleteToken,
        startIso: dates[0],
        endIso: dates[dates.length - 1],
        genreName: 'Corrida',
      });
      for (const item of planned.items || []) {
        if (item.idExercise) existingBySlot[`${item.date}|${item.order}`] = item.idExercise;
      }
    } catch (err) {
      throw new Error(`falha ao verificar treinos existentes, save abortado para evitar duplicata: ${err.message}`);
    }
    if (Object.keys(existingBySlot).length > 0) {
      console.log(`[pushWorkouts] ${Object.keys(existingBySlot).length} treino(s) existente(s) — editando in-place:`, existingBySlot);
    }
  }

  const resolvedWorkouts = publicationWorkouts.map((workout) => {
    const existingId = existingBySlot[slotKey(workout)];
    const idExercise = existingId
      ? Number(existingId)
      : (workout.idExercise ?? 0);
    return idExercise !== (workout.idExercise ?? 0)
      ? { ...workout, idExercise }
      : workout;
  });

  if (mode === 'save') {
    const preflights = [];
    for (const workoutResolved of resolvedWorkouts) {
      const preflight = await buildWorkout({
        mode: 'dry-probe',
        confirm: false,
        profileId,
        idAthlete: opts.idAthlete,
        athleteToken: opts.athleteToken,
        workout: workoutResolved,
        headless: opts.headless !== false,
        allowRelogin: opts.allowRelogin === true,
      });
      if (!preflight?.ok || !preflight.payload) {
        throw new Error(`Dry-probe Treinus falhou antes do save: ${workoutResolved.date} ${workoutResolved.type}`);
      }
      preflights.push({ workout: workoutResolved, preflight });
    }

    for (const { workout: workoutResolved, preflight } of preflights) {
      let savedJson;
      try {
        savedJson = await saveExercise(calendarClient, preflight.payload);
      } catch (cause) {
        throw partialTreinusPublicationError(
          `Publicação Treinus interrompida após ${results.length} treino(s); reconciliação manual obrigatória antes de repetir`,
          results,
          { date: workoutResolved.date, type: workoutResolved.type },
          cause,
        );
      }
      const r = {
        mode,
        ok: true,
        summary: preflight.summary || null,
        save: savedJson?.data || savedJson || null,
        payload: preflight.payload,
      };
      results.push({
        date: workoutResolved.date,
        type: workoutResolved.type,
        preflight,
        result: r,
      });
    }
  } else {
    for (const workoutResolved of resolvedWorkouts) {
      const r = await buildWorkout({
        mode,
        confirm: !!opts.confirm,
        profileId,
        idAthlete: opts.idAthlete,
        athleteToken: opts.athleteToken,
        workout: workoutResolved,
        headless: opts.headless !== false,
        allowRelogin: opts.allowRelogin === true,
      });
      if (!r?.ok) {
        throw new Error(`Dry-probe Treinus falhou: ${workoutResolved.date} ${workoutResolved.type}`);
      }
      results.push({ date: workoutResolved.date, type: workoutResolved.type, result: r });
    }
  }

  if (mode === 'save' && publicationWorkouts.length > 0) {
    const dates = publicationWorkouts.map((workout) => workout.date).sort();
    let live;
    try {
      live = await fetchPlanned(calendarClient, {
        userToken: opts.athleteToken,
        startIso: dates[0],
        endIso: dates[dates.length - 1],
        genreName: 'Corrida',
        includeDetail: true,
      });
    } catch (err) {
      throw partialTreinusPublicationError(
        `save concluido, mas a verificacao live do calendario falhou: ${err.message}`,
        results,
        { stage: 'post_api_verification' },
        err,
      );
    }

    const checkedAt = new Date().toISOString();
    for (const [index, workout] of publicationWorkouts.entries()) {
      const result = results[index]?.result;
      const savedId = result?.save?.IdExercise
        ?? result?.save?.idExercise
        ?? result?.payload?.IdExercise
        ?? existingBySlot[slotKey(workout)]
        ?? workout.idExercise
        ?? null;
      const candidates = (live.items || [])
        .filter((item) => `${item.date}|${item.order}` === slotKey(workout));
      const matched = savedId
        ? candidates.find((item) => String(item.idExercise) === String(savedId))
        : (candidates.length === 1 ? candidates[0] : null);
      if (!matched) {
        const expected = savedId
          ? ` idExercise=${savedId}`
          : ` sem idExercise e com ${candidates.length} candidatos na data`;
        throw partialTreinusPublicationError(
          `save sem confirmacao no calendario Treinus: ${workout.date}${expected}`,
          results,
          { stage: 'post_api_verification', date: workout.date, idExercise: savedId },
        );
      }
      try {
        const liveSegments = matched.detail?.List;
        if (!Array.isArray(liveSegments) || liveSegments.length === 0) {
          throw new Error('calendário live sem segmentos (Detail.List) para conferir o alvo');
        }
        const targetErrors = treinusTargetErrors(activeTargets(liveSegments), 'Segments', {
          withoutTarget: workout.prescription_metric === 'undefined',
        });
        if (targetErrors.length) throw new Error(targetErrors.join('; '));
      } catch (cause) {
        throw partialTreinusPublicationError(
          `save persistiu alvo prescritivo inválido no Treinus: ${cause.message}`,
          results,
          { stage: 'post_api_verification', date: workout.date, idExercise: savedId },
          cause,
        );
      }
      results[index].post_api_verification = {
        status: 'passed',
        checked_at: checkedAt,
        source: 'treinus-live-calendar',
        date: matched.date,
        idExercise: matched.idExercise,
        typeName: matched.typeName,
        stretch: matched.rawPlan?.StretchName ?? null,
        tsi: matched.rawPlan?.TSI ?? null,
      };
    }
  }
  return results;
}
