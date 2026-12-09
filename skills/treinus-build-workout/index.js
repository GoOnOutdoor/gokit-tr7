/**
 * treinus-build-workout
 *
 * Monta um treino (Corrida por enquanto) como payload Treinus. Por padrao
 * valida localmente em plan-only; dry-probe/save usam HTTP/API, nunca DOM.
 *
 * Modos:
 *   plan-only (default) → monta/valida payload local, não abre sessão/browser.
 *   dry-probe           → valida via ExerciseSummary, não persiste.
 *   save                → delega validação, probe, persistência e verificação a pushWorkouts.
 *
 * Input "workout" (formato humano):
 * {
 *   date: 'YYYY-MM-DD',
 *   modality: 'running',      // só 'running' suportado no MVP
 *   type: 'FTK',              // sigla: CL | FTK | REG | R | ... (ver TYPE_BY_CODE)
 *   course: 'plano',          // plano | ligeira | muita | esteira-plana | ...
 *   rpe: 3,                   // 0-10 escala Borg CR-10
 *   order: 1,
 *   briefing: 'texto livre',
 *   segments: [
 *     // use EXATAMENTE um entre duration (s, DurationType=1) ou distance (km, DurationType=2)
 *     { kind:'segment', action:'walk'|'run', duration:<seconds>, zone:'Z1'|'Z2'|'Z3' },
 *     { kind:'segment', action:'run', distance:<km>, zone:'Z1' },
 *     { kind:'repeat', times:N, steps:[ ...segments... ] },
 *   ]
 * }
 */
import 'dotenv/config';
import { getStatePath } from '../../utils/sessionManager.js';
import {
  ensureTreinusHttpSession,
  detectZoneModel,
  fetchAthleteThresholdsHttp,
  fetchAthleteZonesHttp,
  postExerciseSummaryHttp,
} from '../../utils/treinusHttp.js';
import { createLogger } from '../../utils/logger.js';
import {
} from '../../utils/zoneMap.js';
import { paceOnlyErrors, validateRunningWorkouts } from '../../scripts/validate-running-contract.js';

const APP = 'treinus';
const DEFAULT_ID_TEAM = 489;

// ─── Constantes Treinus ──────────────────────────────────────────
const GENRE = {
  running: 1,
  bike: 3,
  walking: 1606,
};

// Type de Treino (Corrida) — subset do SKILL.md; completar conforme uso real
const TYPE_BY_CODE = {
  CL: 10014,      // Corrida leve
  FTK: 6,         // Fartlek
  CE: 10046,      // Contínuo Extensivo
  CI: 5,          // Contínuo Intensivo
  IE: 7,          // Intervalado Extensivo
  II: 10016,      // Intervalado Intensivo
  III: 10017,     // Intervalado Misto
  LAD: 10003,     // Ladeiras
  LIM: 10015,     // Limiar
  LR: 10,         // Long Run
  P: 10001,       // Progressivo
  R: 11,          // Race Day
  REG: 8,         // Regenerativo
  RF: 10013,      // Resistência de Força
  RIT: 10018,     // Ritmo
  TK: 10037,      // Trekking
  TR: 9,          // Tempo Run
  'TR-TRAIL': 10000, // Trail Running
  V3000: 1802,    // [Teste de VO2Max 3000m]
};

const COURSE_BY_KEY = {
  'plano': 20,
  'ligeira': 21,
  'muita': 22,
  'esteira-plana': 23,
  'esteira-ligeira': 24,
  'esteira-muita': 25,
};

export const DEFAULT_PLAN_ONLY_THRESHOLDS = {
  speedThresholdKmh: 10,
  hrMax: 186,
  hrRest: 60,
  hrThreshold: 149,
};

export const DEFAULT_PLAN_ONLY_ZONES_BY_NAME = {
  Z1: { Id: 10053, HRPercentMin: 60, HRPercentMax: 75, SpeedPercentMin: 70, SpeedPercentMax: 80 },
  Z2: { Id: 10054, HRPercentMin: 75, HRPercentMax: 85, SpeedPercentMin: 80, SpeedPercentMax: 90 },
  Z3: { Id: 10055, HRPercentMin: 85, HRPercentMax: 90, SpeedPercentMin: 90, SpeedPercentMax: 97 },
  Z4: { Id: 10056, HRPercentMin: 90, HRPercentMax: 95, SpeedPercentMin: 97, SpeedPercentMax: 103 },
  Z5: { Id: 10057, HRPercentMin: 95, HRPercentMax: 100, SpeedPercentMin: 103, SpeedPercentMax: 115 },
};

// Stretch = Esforço RPE Borg (escala 0-10 → IdItem 520..530)
function rpeToStretch(rpe) {
  const n = Number(rpe);
  if (!Number.isFinite(n) || n < 0 || n > 10) return null;
  return 520 + Math.round(n);
}

const BORG_STRETCH_MIN = 520;
const BORG_STRETCH_MAX = 530;
// O formulário do Treinus só lista a escala Borg; a escala antiga (35-39) de modelos do catálogo
// é salva mas aparece vazia para o atleta. O PSE é decisão do motor: sem tabela zona→PSE.
export function resolveStretch(workout) {
  const explicit = Number(workout.stretch_id);
  if (explicit >= BORG_STRETCH_MIN && explicit <= BORG_STRETCH_MAX) return explicit;
  return rpeToStretch(workout.rpe);
}

// Trechos em que o atleta corre: em terreno controlado todos levam pace, velocidade e distância.
// Caminhar, pedalar e descansar nunca levam.
const RUNNING_ACTIONS = new Set(['run', 'warmup', 'cooldown', 'recover']);
// SegmentType dos passos (segmentos atômicos e repetição)
const SEGMENT_TYPE = {
  repeat: 1500,
  walk: 1502,
  run: 1503,
  pedal: 1504,
  warmup: 1501,
  cooldown: 1506,
  rest: 1507,
  recover: 1510,
  // TODO: aquecer (se distinto de walk/run), desaquecer, educativo
};

// INTENSITY_BY_ZONE e ZONE_PERCENTAGES agora são carregados em runtime
// via fetchAthleteZones() — respeita configuração real de cada team/atleta.

/**
 * Computa HR/Pace/Speed/Distance de um segmento a partir da zona, duração
 * em segundos, e thresholds + zones do atleta.
 */
function computeSegmentPhysiology(zone, { durationSec, distanceKm }, thresholds, zoneDef) {
  if (!zoneDef) throw new Error(`Zona sem definição: ${zone}`);
  const { speedThresholdKmh, hrMax, hrRest } = thresholds;
  const { HRPercentMin, HRPercentMax, SpeedPercentMin, SpeedPercentMax } = zoneDef;
  const values = zoneDef.Values || {};

  const hrRange = hrMax - hrRest;
  const hrMin = Number.isFinite(values.HRMin)
    ? values.HRMin
    : Math.round(hrRest + (HRPercentMin / 100) * hrRange);
  const hrMax2 = Number.isFinite(values.HRMax)
    ? values.HRMax
    : Math.round(hrRest + (HRPercentMax / 100) * hrRange);

  const speedMin = Number.isFinite(values.SpeedMin)
    ? toKmh(values.SpeedMin, values.SpeedMinUnit)
    : +((SpeedPercentMin / 100) * speedThresholdKmh).toFixed(1);
  const speedMax = Number.isFinite(values.SpeedMax)
    ? toKmh(values.SpeedMax, values.SpeedMaxUnit)
    : +((SpeedPercentMax / 100) * speedThresholdKmh).toFixed(1);

  const paceMin = +(3600 / speedMin).toFixed(4);
  const paceMax = +(3600 / speedMax).toFixed(4);

  let distMin, distMax, timeMin, timeMax;
  if (Number.isFinite(distanceKm)) {
    distMin = +distanceKm.toFixed(2);
    distMax = +distanceKm.toFixed(2);
    timeMin = Math.round((distanceKm / speedMax) * 3600);
    timeMax = Math.round((distanceKm / speedMin) * 3600);
  } else {
    distMin = +((speedMin * (durationSec / 3600))).toFixed(2);
    distMax = +((speedMax * (durationSec / 3600))).toFixed(2);
    timeMin = durationSec;
    timeMax = durationSec;
  }

  return {
    hrMinPct: HRPercentMin,
    hrMin,
    hrMaxPct: HRPercentMax,
    hrMax: hrMax2,
    speedMinPct: SpeedPercentMin,
    speedMin,
    speedMaxPct: SpeedPercentMax,
    speedMax,
    paceMin,
    paceMax,
    distanceMin: distMin,
    distanceMax: distMax,
    timeMin,
    timeMax,
  };
}

function toKmh(value, unit) {
  if (unit === 'm/s') return +(value * 3.6).toFixed(2);
  return +Number(value).toFixed(2);
}

function displayDistanceForTreinus(distanceKm) {
  const km = Number(distanceKm);
  if (!Number.isFinite(km) || km <= 0) return null;
  if (km <= 0.8) {
    return {
      value: Math.round(km * 1000),
      unit: 'm',
    };
  }
  return {
    value: +km.toFixed(2),
    unit: 'km',
  };
}

function isHillRepeatStep(seg, context) {
  return (
    (context?.workoutType === 'LAD' || Number(context?.workoutTypeId) === TYPE_BY_CODE.LAD) &&
    context?.insideRepeat === true &&
    seg?.suppressPace !== false
  );
}

// ─── Tradutor humano → Treinus payload ───────────────────────────
// O motor prescreve no modelo de zonas que o atleta tem no Treinus: Z1–Z5 (%vVLT) ou A1–A6.
const ZONE_MODELS = { Z: ['Z1', 'Z2', 'Z3', 'Z4', 'Z5'], A: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'] };

function assertZoneProfile(zonesByName) {
  const names = Object.keys(zonesByName || {});
  const model = detectZoneModel(zonesByName);
  const expected = ZONE_MODELS[model];
  if (!expected || expected.some((zone) => !zonesByName[zone]) || names.some((zone) => !expected.includes(zone))) {
    throw new Error(`perfil de zonas incompleto ou misto no Treinus: ${names.join(', ') || 'vazio'}`);
  }
  return model;
}

function workoutZones(segments = []) {
  return segments.flatMap((segment) => (segment.kind === 'repeat' ? workoutZones(segment.steps) : [segment.zone]));
}

function toStep(seg, orderCounter, thresholds, zonesByName, context = {}) {
  if (seg.kind !== 'segment') throw new Error(`toStep: kind "${seg.kind}" não é segmento atômico`);

  const segmentType = seg.sourceSegmentType || SEGMENT_TYPE[seg.action];
  if (!segmentType) {
    throw new Error(`action desconhecido: ${seg.action} (suportado: ${Object.keys(SEGMENT_TYPE).join(' | ')})`);
  }

  const zone = String(seg.zone ?? '').trim().toUpperCase();
  const zoneDef = zonesByName?.[zone];
  if (!zoneDef) throw new Error(`zona ${seg.zone} não existe no perfil do atleta (use ${Object.keys(zonesByName || {}).join(', ')})`);
  const intensity = zoneDef.Id;

  const hasDistance = seg.distance != null;
  const hasDistanceRange = seg.distance_min != null || seg.distance_max != null;
  const hasDuration = seg.duration != null;
  const hasDurationRange = seg.duration_min != null || seg.duration_max != null;
  if ([hasDistance, hasDistanceRange, hasDuration, hasDurationRange].filter(Boolean).length !== 1) {
    throw new Error(
      'segmento precisa de exatamente um entre "distance", "distance_min/distance_max", '
      + '"duration" ou "duration_min/duration_max"',
    );
  }

  let distanceKm = null;
  let distanceMaxKm = null;
  let duration = null;
  let durationMax = null;
  if (hasDistance) {
    distanceKm = Number(seg.distance);
    if (!Number.isFinite(distanceKm) || distanceKm <= 0) throw new Error(`distance inválido: ${seg.distance}`);
  } else if (hasDistanceRange) {
    distanceKm = Number(seg.distance_min);
    distanceMaxKm = Number(seg.distance_max);
    if (!Number.isFinite(distanceKm) || distanceKm <= 0) throw new Error(`distance_min inválido: ${seg.distance_min}`);
    if (!Number.isFinite(distanceMaxKm) || distanceMaxKm < distanceKm) throw new Error(`distance_max inválido: ${seg.distance_max}`);
  } else if (hasDuration) {
    duration = Number(seg.duration);
    if (!Number.isFinite(duration) || duration <= 0) throw new Error(`duration inválido: ${seg.duration}`);
    durationMax = duration;
  } else {
    duration = Number(seg.duration_min);
    durationMax = Number(seg.duration_max);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw new Error(`duration_min inválido: ${seg.duration_min}`);
    }
    if (!Number.isFinite(durationMax) || durationMax < duration) {
      throw new Error(`duration_max inválido: ${seg.duration_max}`);
    }
  }

  const carriesRunningMetrics = RUNNING_ACTIONS.has(seg.action) && ![1502, 1504].includes(Number(segmentType));
  const phys = thresholds && carriesRunningMetrics
    ? computeSegmentPhysiology(zone, { durationSec: duration, distanceKm }, thresholds, zoneDef)
    : null;
  const physMax = thresholds && carriesRunningMetrics && hasDurationRange
    ? computeSegmentPhysiology(zone, { durationSec: durationMax, distanceKm }, thresholds, zoneDef)
    : phys;
  const prescriptionMetric = seg.prescription_metric ?? context?.prescriptionMetric;
  if (prescriptionMetric != null && !['pace', 'undefined'].includes(prescriptionMetric)) {
    throw new Error(`prescription_metric inválida: ${prescriptionMetric}`);
  }
  const suppressPace = Boolean(
    seg.suppressPace
    || prescriptionMetric === 'undefined'
    || !carriesRunningMetrics
    || isHillRepeatStep(seg, context),
  );
  const hidePace = Boolean(seg.hidePace || seg.hide_pace);

  const durationType = (hasDistance || hasDistanceRange) ? 2 : 1;
  const timeMinValue = suppressPace && (hasDistance || hasDistanceRange) ? null : (phys?.timeMin ?? duration);
  const timeMaxValue = suppressPace && (hasDistance || hasDistanceRange)
    ? null
    : (physMax?.timeMax ?? durationMax ?? duration);
  const displayDistance = (hasDistance || hasDistanceRange) ? displayDistanceForTreinus(distanceKm) : null;
  const displayDistanceMax = hasDistanceRange ? displayDistanceForTreinus(distanceMaxKm) : displayDistance;
  const distanceMinValue = suppressPace && (hasDuration || hasDurationRange)
    ? null
    : (displayDistance?.value ?? phys?.distanceMin ?? null);
  const distanceMaxValue = suppressPace && (hasDuration || hasDurationRange)
    ? null
    : (displayDistanceMax?.value ?? physMax?.distanceMax ?? null);
  const distanceUnit = suppressPace && (hasDuration || hasDurationRange)
    ? null
    : (displayDistance?.unit ?? (phys ? 'km' : null));
  const paceUnit = suppressPace || hidePace ? null : (phys ? 's/km' : null);
  const trainingZoneTarget = suppressPace ? null : 2;

  const order = orderCounter.value++;
  return {
    SegmentType: segmentType,
    DurationType: durationType,
    IntensityType: 0,
    TrainingZoneTarget: trainingZoneTarget,
    Intensity: intensity,
    TimeMin: timeMinValue,
    TimeMinUnit: 's',
    TimeMax: timeMaxValue,
    TimeMaxUnit: 's',
    DistanceMin: distanceMinValue,
    DistanceMinUnit: distanceUnit,
    DistanceMax: distanceMaxValue,
    DistanceMaxUnit: distanceUnit,
    HRMinPercentage: null,
    HRMin: null,
    HRMaxPercentage: null,
    HRMax: null,
    PaceMinPercentage: null,
    PaceMin: (suppressPace || hidePace)
      ? null
      : (seg.pace_max_sec_per_km ?? phys?.paceMin ?? null),
    PaceMinUnit: paceUnit,
    PaceMaxPercentage: null,
    PaceMax: (suppressPace || hidePace)
      ? null
      : (seg.pace_min_sec_per_km ?? phys?.paceMax ?? null),
    PaceMaxUnit: paceUnit,
    SpeedMinPercentage: null,
    SpeedMin: null,
    SpeedMinUnit: null,
    SpeedMaxPercentage: null,
    SpeedMax: null,
    SpeedMaxUnit: null,
    PowerMinPercentage: null,
    PowerMin: null,
    PowerMinUnit: 'w',
    PowerMaxPercentage: null,
    PowerMax: null,
    PowerMaxUnit: 'w',
    CadenceMin: null,
    CadenceMinUnit: null,
    CadenceMax: null,
    CadenceMaxUnit: null,
    Repetitions: null,
    Steps: null,
    IsAbsoluteValueBased: null,
    Id: order,
    Type: 0,
    TypeName: null,
    DetailBriefing: null,
    Version: 0,
    Order: order,
    SummaryText: null,
    ShortSummaryText: null,
    VideoUrl: null,
  };
}

function toRepeat(seg, orderCounter, thresholds, zonesByName, context = {}) {
  const order = orderCounter.value++;
  const innerCounter = { value: 1 };
  const steps = (seg.steps || []).map((s) => toStep(
    s,
    innerCounter,
    thresholds,
    zonesByName,
    { ...context, insideRepeat: true },
  ));
  return {
    Steps: steps,
    SegmentType: SEGMENT_TYPE.repeat,
    IdRepetition: order,
    Repetitions: String(seg.times),
    Id: order,
    Order: order,
  };
}

function buildSegments(workoutSegments, thresholds, zonesByName, context = {}) {
  const counter = { value: 1 };
  return coalesceEquivalentWorkoutSegments(workoutSegments).map((seg) => {
    if (seg.kind === 'repeat') return toRepeat(seg, counter, thresholds, zonesByName, context);
    if (seg.kind === 'segment') return toStep(seg, counter, thresholds, zonesByName, context);
    throw new Error(`segmento com kind desconhecido: ${seg.kind}`);
  });
}

function mergeableWorkoutSegment(left, right) {
  if (!left || !right) return false;
  if (left.kind !== 'segment' || right.kind !== 'segment') return false;
  if (left.action !== right.action) return false;
  if (left.zone !== right.zone) return false;
  if (left.sourceSegmentType !== right.sourceSegmentType) return false;
  if (Boolean(left.suppressPace) !== Boolean(right.suppressPace)) return false;
  if ((left.trainingZoneTarget ?? left.training_zone_target ?? null) !== (right.trainingZoneTarget ?? right.training_zone_target ?? null)) return false;

  const leftMode = left.duration != null ? 'duration' : left.distance != null ? 'distance' : null;
  const rightMode = right.duration != null ? 'duration' : right.distance != null ? 'distance' : null;
  return leftMode && leftMode === rightMode;
}

function mergeWorkoutSegments(left, right) {
  if (left.duration != null) {
    return { ...left, duration: Number(left.duration) + Number(right.duration) };
  }
  return { ...left, distance: +(Number(left.distance) + Number(right.distance)).toFixed(4) };
}

function coalesceEquivalentWorkoutSegments(segments) {
  const out = [];
  for (const segment of segments || []) {
    const previous = out.at(-1);
    if (mergeableWorkoutSegment(previous, segment)) {
      out[out.length - 1] = mergeWorkoutSegments(previous, segment);
    } else {
      out.push(segment);
    }
  }
  return out;
}

export function buildPayload({ idTeam, idAthlete, idExercise = 0, workout, thresholds, zonesByName }) {
  const metricErrors = paceOnlyErrors(workout);
  if (metricErrors.length) throw new Error(`Alvo prescritivo inválido: ${metricErrors.join('; ')}`);
  const zoneModel = assertZoneProfile(zonesByName);
  const foreign = workoutZones(workout.segments).filter((zone) => !ZONE_MODELS[zoneModel].includes(String(zone).toUpperCase()));
  if (foreign.length) {
    throw new Error(`atleta usa zonas ${ZONE_MODELS[zoneModel][0]}–${ZONE_MODELS[zoneModel].at(-1)} no Treinus; treino trouxe ${[...new Set(foreign)].join(', ')}`);
  }
  const genre = GENRE[workout.modality];
  if (!genre) throw new Error(`modality não suportada: ${workout.modality}`);

  const type = workout.type_id ?? TYPE_BY_CODE[workout.type];
  if (!type) throw new Error(`type desconhecido: ${workout.type} (suportado: ${Object.keys(TYPE_BY_CODE).join(', ')})`);

  const courseType = workout.course_id ?? COURSE_BY_KEY[workout.course];
  const stretch = resolveStretch(workout);
  if (courseType == null) throw new Error(`course desconhecido: ${workout.course} (suportado: ${Object.keys(COURSE_BY_KEY).join(', ')})`);
  if (stretch == null) throw new Error(`rpe inválido: ${workout.rpe} (use 0-10 ou informe stretch_id)`);

  return {
    IdTeam: idTeam,
    IdAthlete: idAthlete,
    IdExercise: idExercise,
    Date: `${workout.date} 00:00:00`,
    Genre: genre,
    Type: type,
    CourseType: courseType,
    Stretch: stretch,
    Order: String(workout.order ?? 1),
    Briefing: workout.briefing || '',
    Segments: buildSegments(workout.segments, thresholds, zonesByName, {
      workoutType: workout.type,
      workoutTypeId: type,
      prescriptionMetric: workout.prescription_metric,
    }),
    TSI: null,
    IS: null,
    IsTrainingMetricsUserInputted: false,
  };
}

// HTTP helpers foram movidos pra utils/treinusHttp.js.

// ─── Main ────────────────────────────────────────────────────────
const log = createLogger('treinus-build-workout');

function validatePayloadShape(payload, { allowMissingAthlete = false } = {}) {
  const errors = [];
  const requiredKeys = ['IdTeam', 'Date', 'Genre', 'Type', 'Segments'];
  if (!allowMissingAthlete) requiredKeys.push('IdAthlete');
  for (const key of requiredKeys) {
    if (payload?.[key] == null) errors.push(`payload.${key} ausente`);
  }
  if (!Array.isArray(payload?.Segments) || payload.Segments.length === 0) {
    errors.push('payload.Segments precisa ter ao menos 1 segmento');
  }
  return { valid: errors.length === 0, errors };
}

/**
 * @param {object} options
 * @param {'plan-only'|'dry-probe'|'save'} [options.mode='plan-only']
 * @param {boolean} [options.confirm=false] - obrigatório para mode='save'
 * @param {object} [options.approval] - manifesto humano exigido para mode='save'
 * @param {string} [options.profileId]
 * @param {string} [options.statePath]
 * @param {number} [options.idTeam]
 * @param {number} options.idAthlete - id numérico explícito usado no payload Treinus
 * @param {string} [options.athleteToken] - legado; criação usa idAthlete numérico via HTTP/API
 * @param {object} [options.workout] - usa DEFAULT_FIXTURE se omitido
 * @param {boolean} [options.headless]
 * @param {boolean} [options.allowRelogin=false] - browser login/renewal só com opt-in explícito
 * @param {object} [options.deps] - injeção para testes
 */
export async function treinusBuildWorkout(options = {}) {
  const mode = options.mode || 'plan-only';
  if (!['plan-only', 'dry-probe', 'save'].includes(mode)) {
    throw new Error(`mode inválido: ${mode} (use plan-only, dry-probe ou save)`);
  }
  const { workout } = options;
  if (workout.modality !== 'running') throw new Error(`${workout.modality}: só corrida é suportada`);
  validateRunningWorkouts(workout);

  const deps = options.deps || {};
  const ensureSession = deps.ensureTreinusHttpSession || ensureTreinusHttpSession;
  const fetchThresholds = deps.fetchAthleteThresholdsHttp || fetchAthleteThresholdsHttp;
  const fetchZones = deps.fetchAthleteZonesHttp || fetchAthleteZonesHttp;
  const postSummary = deps.postExerciseSummaryHttp || postExerciseSummaryHttp;

  const profileId = options.profileId;
  const idTeam = options.idTeam || DEFAULT_ID_TEAM;
  const idAthlete = options.idAthlete ?? null;
  if (!idAthlete) throw new Error('idAthlete (número) obrigatório');
  if (mode !== 'plan-only' && !options.profileId) {
    throw new Error('profileId explícito é obrigatório para operação real');
  }
  const genreType = GENRE[workout.modality] || 1;

  if (mode === 'save') {
    const { pushWorkouts } = await import('../treinus-prescribe-pipeline/lib/build.js');
    const [publication] = await pushWorkouts([workout], {
      mode,
      confirm: options.confirm === true,
      profileId,
      idAthlete,
      athleteToken: options.athleteToken,
      headless: options.headless,
      allowRelogin: options.allowRelogin === true,
      approval: options.approval,
      treinusBuildWorkout: (stepOptions) => treinusBuildWorkout({
        ...stepOptions,
        profileId: stepOptions.profileId || profileId,
        deps,
      }),
      ensureTreinusHttpSession: ensureSession,
      createTreinusHttpClient: deps.createTreinusHttpClient,
      fetchPlannedWorkoutsHttp: deps.fetchPlannedWorkoutsHttp,
      saveExerciseSegmentedHttp: deps.saveExerciseSegmentedHttp,
    });
    return {
      ...publication.result,
      preflight: publication.preflight,
      post_api_verification: publication.post_api_verification,
    };
  }

  if (mode === 'plan-only') {
    const thresholds = options.thresholds || DEFAULT_PLAN_ONLY_THRESHOLDS;
    const zonesByName = options.zonesByName || DEFAULT_PLAN_ONLY_ZONES_BY_NAME;
    const idExercise = workout.idExercise ?? workout.id_exercise ?? workout.treinus_id_exercise ?? options.idExercise ?? 0;
    const payload = buildPayload({ idTeam, idAthlete, idExercise, workout, thresholds, zonesByName });
    const validation = validatePayloadShape(payload);
    if (!validation.valid) throw new Error(`payload inválido: ${validation.errors.join('; ')}`);
    log.info('Payload plan-only construído.', {
      date: payload.Date,
      genre: payload.Genre,
      type: payload.Type,
      segments: payload.Segments.length,
      source: options.zonesByName ? 'provided-zones' : 'default-plan-only-zones',
    });
    return {
      mode,
      ok: true,
      payload,
      validation,
    };
  }

  const statePath = options.statePath || getStatePath(APP, profileId);
  log.step(1, 'Validating Treinus HTTP session...');
  const client = await ensureSession({
    profileId,
    statePath,
    logger: log,
    allowRelogin: options.allowRelogin !== false,
  });

  log.step(2, 'Fetching athlete thresholds and zones...');
  const [{ thresholds }, { zonesByName }] = await Promise.all([
    fetchThresholds(client, idAthlete),
    fetchZones(client, idAthlete, genreType),
  ]);
  log.info('Thresholds obtidos.', thresholds);
  log.info('Zonas obtidas.', { zones: Object.keys(zonesByName) });

  const idExercise = workout.idExercise ?? workout.id_exercise ?? workout.treinus_id_exercise ?? options.idExercise ?? 0;
  const payload = buildPayload({ idTeam, idAthlete, idExercise, workout, thresholds, zonesByName });
  log.info('Payload construído.', { date: payload.Date, genre: payload.Genre, type: payload.Type, segments: payload.Segments.length });

  log.step(3, 'Calling ExerciseSummary for validation...');
  const summaryJson = await postSummary(client, payload, { logger: log });
  log.info('ExerciseSummary result.', {
    tsi: summaryJson?.data?.TSI,
    is: summaryJson?.data?.IS,
    timeMin: summaryJson?.data?.TimeMinAsString,
    distanceMin: summaryJson?.data?.DistanceMin,
    distanceMax: summaryJson?.data?.DistanceMax,
  });

  if (mode === 'dry-probe') {
    return {
      mode,
      ok: true,
      summary: summaryJson?.data || null,
      payload,
    };
  }

  return {
    mode,
    ok: true,
    summary: summaryJson?.data || null,
    payload,
  };
}
