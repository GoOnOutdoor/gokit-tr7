#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTRACT = JSON.parse(fs.readFileSync(
  new URL('../contracts/running-week.v7.contract.json', import.meta.url),
  'utf8',
));

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function filled(value) {
  if (Array.isArray(value)) return true;
  if (value && typeof value === 'object') return true;
  return value != null && String(value).trim() !== '';
}

function addDays(iso, days) {
  return new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

const HEART_RATE_FIELDS = ['HRMin', 'HRMax', 'hr_min', 'hr_max', 'hr_target', 'fc_target'];

function heartRateTargetErrors(segment, at) {
  const errors = [];
  if (HEART_RATE_FIELDS.some((field) => segment[field] != null)) errors.push(`${at}: frequência cardíaca não é alvo; use zona por pace`);
  const target = segment.TrainingZoneTarget ?? segment.trainingZoneTarget;
  if (target != null && Number(target) !== 2) errors.push(`${at}: TrainingZoneTarget deve ser pace`);
  const intensity = segment.IntensityType ?? segment.intensityType;
  if (intensity != null && ![0, 2].includes(Number(intensity))) errors.push(`${at}: IntensityType fora de pace`);
  return errors;
}

export function paceOnlyErrors(workout) {
  const errors = [];
  if (!CONTRACT.prescription_metrics.includes(workout?.prescription_metric)) errors.push('workout.prescription_metric deve ser pace ou undefined');
  const walk = (segments, at) => {
    for (const [index, segment] of (segments || []).entries()) {
      errors.push(...heartRateTargetErrors(segment, `${at}[${index}]`));
      if (Array.isArray(segment.steps)) walk(segment.steps, `${at}[${index}].steps`);
    }
  };
  walk(workout?.segments, 'segments');
  return errors;
}

function segmentErrors(segments, label) {
  const errors = [];
  if (!Array.isArray(segments) || segments.length === 0) {
    return [`${label}: segments precisa ter ao menos 1 segmento`];
  }
  for (const [index, segment] of segments.entries()) {
    const at = `${label}.segments[${index}]`;
    if (segment.kind === 'repeat') {
      if (!(Number(segment.times) > 0)) errors.push(`${at}: repeat sem times`);
      errors.push(...segmentErrors(segment.steps, at));
    } else if (segment.kind === 'segment') {
      if (![...CONTRACT.zones, ...CONTRACT.zones_legacy_a].includes(segment.zone)) {
        errors.push(`${at}: zona fora de Z1–Z5 ou A1–A6 (${segment.zone})`);
      }
      errors.push(...heartRateTargetErrors(segment, at));
    } else {
      errors.push(`${at}: kind deve ser segment ou repeat`);
    }
  }
  return errors;
}

function zonesOf(segments = []) {
  return (segments || []).flatMap((segment) => (segment.kind === 'repeat' ? zonesOf(segment.steps) : [segment.zone]));
}

export function runningWorkoutErrors(workout, label = `treino ${workout?.date || '?'}`) {
  const errors = [];
  for (const field of CONTRACT.workout_required) {
    if (!filled(workout?.[field])) errors.push(`${label}: ${field} ausente`);
  }
  if (workout?.date && !ISO_DATE.test(workout.date)) errors.push(`${label}: date deve ser YYYY-MM-DD`);
  if (workout?.modality && workout.modality !== 'running') errors.push(`${label}: modality deve ser running`);
  if (workout?.prescription_metric && !CONTRACT.prescription_metrics.includes(workout.prescription_metric)) {
    errors.push(`${label}: prescription_metric deve ser pace ou undefined`);
  }
  const rpe = Number(workout?.rpe);
  if (workout?.rpe != null && (!Number.isInteger(rpe) || rpe < CONTRACT.rpe_range[0] || rpe > CONTRACT.rpe_range[1])) {
    errors.push(`${label}: rpe deve ser inteiro de ${CONTRACT.rpe_range[0]} a ${CONTRACT.rpe_range[1]}`);
  }
  const metricsForTerrain = CONTRACT.terrenos[workout?.terreno];
  if (workout?.terreno && !metricsForTerrain) {
    errors.push(`${label}: terreno deve ser um de: ${Object.keys(CONTRACT.terrenos).join(', ')}`);
  } else if (metricsForTerrain && !metricsForTerrain.includes(workout.prescription_metric)) {
    errors.push(`${label}: terreno ${workout.terreno} não aceita meta de pace; use prescription_metric undefined`);
  }
  if (workout?.terreno === 'trilha') {
    // null = trilha leve sem meta de altimetria; número = D+ faz parte do estímulo e vai ao atleta.
    if (!Object.hasOwn(workout, 'dplus_planejado_m')) {
      errors.push(`${label}: trilha precisa declarar dplus_planejado_m (metros ou null se o D+ não é parte do estímulo)`);
    } else if (workout.dplus_planejado_m != null) {
      if (!(Number(workout.dplus_planejado_m) > 0)) errors.push(`${label}: dplus_planejado_m deve ser metros > 0 ou null`);
      if (!/D\+/.test(workout.briefing || '')) errors.push(`${label}: D+ planejado precisa aparecer no briefing do atleta`);
    }
  }
  const lines = String(workout?.briefing || '').split('\n').filter((line) => line.trim());
  if (lines.length > CONTRACT.briefing_max_lines) {
    errors.push(`${label}: briefing com ${lines.length} linhas; máximo ${CONTRACT.briefing_max_lines}`);
  }
  errors.push(...segmentErrors(workout?.segments, label));
  // O modelo (Z ou A) é o do perfil do atleta no Treinus; um treino nunca mistura os dois.
  const models = new Set(zonesOf(workout?.segments).map((zone) => String(zone)[0]));
  if (models.size > 1) errors.push(`${label}: mistura zonas Z e A; use só o modelo do perfil do atleta`);
  return errors;
}

export function treinusTargetErrors(segments, at = 'Segments', { withoutTarget = false } = {}) {
  const errors = [];
  for (const [index, segment] of (segments || []).entries()) {
    const label = `${at}[${index}]`;
    if (Array.isArray(segment.Steps)) {
      errors.push(...treinusTargetErrors(segment.Steps, `${label}.Steps`, { withoutTarget }));
      continue;
    }
    if (!Object.hasOwn(segment, 'TrainingZoneTarget')) errors.push(`${label}.TrainingZoneTarget não persistiu`);
    else if (withoutTarget && segment.TrainingZoneTarget != null) {
      errors.push(`${label}.TrainingZoneTarget=${segment.TrainingZoneTarget}: treino sem alvo (trilha/rampa) gravou meta de pace`);
    }
    else if (segment.TrainingZoneTarget != null && Number(segment.TrainingZoneTarget) !== 2) {
      errors.push(`${label}.TrainingZoneTarget deve ser 2 (pace) ou null; FC é proibida`);
    }
    if (segment.IntensityType != null && ![0, 2].includes(Number(segment.IntensityType))) {
      errors.push(`${label}.IntensityType=${segment.IntensityType} usa métrica fora de pace`);
    }
  }
  return errors;
}

// Hash do que vai ao atleta: publicar exige que seja o mesmo conteúdo simulado e aprovado.
export function prescriptionContentHash(artifact) {
  const content = artifact.routines ?? artifact.workouts ?? artifact.models ?? null;
  return crypto.createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

export function publicationErrors(artifact) {
  const errors = [];
  if (artifact.validation_status !== 'passed') errors.push('validation_status precisa ser passed');
  const approval = artifact.approval || {};
  if (approval.status !== 'approved') errors.push('approval.status precisa ser approved');
  if (!filled(approval.approved_by)) errors.push('approval.approved_by ausente');
  if (!filled(approval.approved_at)) errors.push('approval.approved_at ausente');
  if (artifact.preflight?.ok !== true) errors.push('preflight (dry-run) aprovado ausente');
  else if (artifact.preflight.content_hash !== prescriptionContentHash(artifact)) {
    errors.push('conteúdo mudou depois da simulação; simule e aprove de novo');
  } else if (filled(approval.approved_at) && Date.parse(approval.approved_at) < Date.parse(artifact.preflight.at)) {
    errors.push('aprovação é anterior à última simulação; aprove de novo');
  }
  return errors;
}

export function runningWeekErrors(artifact, { publication = false } = {}) {
  const errors = [];
  for (const field of CONTRACT.required) {
    if (!filled(artifact?.[field])) errors.push(`${field} ausente`);
  }
  if (errors.length) return errors;
  if (artifact.contract_version !== CONTRACT.contract_version) errors.push(`contract_version deve ser ${CONTRACT.contract_version}`);
  if (artifact.generated_by_skill !== CONTRACT.generated_by_skill) errors.push(`generated_by_skill deve ser ${CONTRACT.generated_by_skill}`);
  if (!ISO_DATE.test(artifact.week_start) || new Date(`${artifact.week_start}T12:00:00Z`).getUTCDay() !== 1) {
    errors.push('week_start deve ser uma segunda-feira YYYY-MM-DD');
  }
  if (!CONTRACT.microcycles.includes(artifact.microcycle)) {
    errors.push(`microcycle deve ser um de: ${CONTRACT.microcycles.join(', ')}`);
  }
  for (const decision of CONTRACT.decisions) {
    if (!filled(artifact.decisions?.[decision]) || typeof artifact.decisions[decision] !== 'string') {
      errors.push(`decisions.${decision} ausente`);
    }
  }
  if (!Array.isArray(artifact.training_days) || artifact.training_days.length === 0) {
    errors.push('training_days precisa listar os dias de treino');
  }
  if (!CONTRACT.training_days_sources.includes(artifact.training_days_source)) {
    errors.push('training_days_source deve ser coach ou historico');
  }
  if (!Array.isArray(artifact.assumed_gaps)) errors.push('assumed_gaps deve ser lista');
  if (!Array.isArray(artifact.coach_decisions)) errors.push('coach_decisions deve ser lista');
  if (!Array.isArray(artifact.workouts) || artifact.workouts.length === 0) {
    errors.push('workouts precisa ter ao menos 1 treino');
  } else {
    const weekEnd = addDays(artifact.week_start, 6);
    const slots = new Set();
    for (const workout of artifact.workouts) {
      errors.push(...runningWorkoutErrors(workout));
      if (workout.date < artifact.week_start || workout.date > weekEnd) {
        errors.push(`treino ${workout.date}: fora da semana ${artifact.week_start}–${weekEnd}`);
      }
      const slot = `${workout.date}|${workout.order}`;
      if (slots.has(slot)) errors.push(`treino ${workout.date}: data+ordem repetida`);
      slots.add(slot);
    }
  }
  if (publication) errors.push(...publicationErrors(artifact));
  return errors;
}

export function assertRunningWeek(artifact, options = {}) {
  const errors = runningWeekErrors(artifact, options);
  if (errors.length) throw new Error(`Contrato running-week.v7 falhou:\n- ${errors.join('\n- ')}`);
  return artifact;
}

export function validateRunningWorkouts(workouts) {
  const errors = (Array.isArray(workouts) ? workouts : [workouts])
    .flatMap((workout) => runningWorkoutErrors(workout));
  if (errors.length) throw new Error(`Treino de corrida inválido:\n- ${errors.join('\n- ')}`);
}

export function runValidationCli(argv) {
  const file = argv.find((arg) => !arg.startsWith('--'));
  if (!file) {
    throw new Error('Uso: validate-running-contract.js <artefato.json> [--publication]');
  }
  const artifact = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  const errors = runningWeekErrors(artifact, { publication: argv.includes('--publication') });
  return { ok: errors.length === 0, contract: CONTRACT.contract_version, errors };
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirectRun) {
  const result = runValidationCli(process.argv.slice(2));
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
