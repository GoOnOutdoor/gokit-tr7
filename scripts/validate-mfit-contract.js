#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicationErrors } from './validate-running-contract.js';

const CONTRACT = JSON.parse(fs.readFileSync(
  new URL('../contracts/strength-week.v4.contract.json', import.meta.url),
  'utf8',
));

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function filled(value) {
  if (Array.isArray(value)) return true;
  if (value && typeof value === 'object') return true;
  return value != null && String(value).trim() !== '';
}

function normalize(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

// Equipamento confirmado = inventário do ambiente daquele dia; o resto precisa estar declarado
// como não confirmado. Existir na biblioteca MFit não confirma nada.
function equipmentErrors(workout, at, input) {
  const environment = input.ambientes?.[workout.ambiente];
  const allowed = new Set([
    ...(environment?.equipamentos || []),
    ...(input.equipamentos_nao_confirmados || []),
    ...CONTRACT.equipamento_sempre_disponivel,
  ].map(normalize));
  const errors = [];
  for (const [e, exercise] of (workout.exercises || []).entries()) {
    if (exercise.equipamentos != null && !Array.isArray(exercise.equipamentos)) {
      errors.push(`${at}.exercises[${e}].equipamentos deve ser lista`);
      continue;
    }
    for (const item of exercise.equipamentos || []) {
      if (!allowed.has(normalize(item))) {
        errors.push(`${at}.exercises[${e}] usa "${item}", fora do ambiente ${workout.ambiente} e não declarado em equipamentos_nao_confirmados`);
      }
    }
  }
  return errors;
}

// Combinado = exercícios consecutivos com o mesmo combineGroup. Séries diferentes exigem a
// orientação de execução das séries restantes na observation de quem tem mais séries.
function combineErrors(workout, at) {
  const errors = [];
  const groups = new Map();
  (workout.exercises || []).forEach((exercise, index) => {
    if (!exercise.combineGroup) return;
    const key = String(exercise.combineGroup);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ exercise, index });
  });
  for (const [group, members] of groups) {
    if (members.length < 2) errors.push(`${at}: combinado ${group} precisa de ao menos 2 exercícios`);
    if (members.some(({ index }, position) => position > 0 && index !== members[position - 1].index + 1)) {
      errors.push(`${at}: exercícios do combinado ${group} precisam ser consecutivos`);
    }
    const series = members.map(({ exercise }) => Number(exercise.series));
    const most = Math.max(...series);
    if (new Set(series).size > 1) {
      for (const { exercise } of members.filter(({ exercise: candidate }) => Number(candidate.series) === most)) {
        if (!filled(exercise.observation)) {
          errors.push(`${at}: combinado ${group} com séries diferentes; ${exercise.name} precisa dizer em observation como fazer as séries restantes`);
        }
      }
    }
  }
  return errors;
}

function routineErrors(entry, index, input) {
  const errors = [];
  const label = `routines[${index}]`;
  const routine = entry?.routine || {};
  if (!filled(routine.name)) errors.push(`${label}.routine.name ausente`);
  for (const field of ['startDate', 'endDate']) {
    if (!ISO_DATE.test(routine[field] || '')) errors.push(`${label}.routine.${field} deve ser YYYY-MM-DD`);
  }
  if (!Array.isArray(entry?.workouts) || entry.workouts.length === 0) {
    errors.push(`${label}.workouts precisa ter ao menos 1 sessão`);
    return errors;
  }
  for (const [w, workout] of entry.workouts.entries()) {
    const at = `${label}.workouts[${w}]`;
    for (const field of CONTRACT.workout_required) {
      if (!filled(workout[field])) errors.push(`${at}.${field} ausente`);
    }
    for (const criterion of CONTRACT.coerencia) {
      if (workout.coerencia && !filled(workout.coerencia[criterion])) errors.push(`${at}.coerencia.${criterion} sem resposta`);
    }
    const available = Number(workout.disponibilidade_min);
    const estimated = Number(workout.duracao_estimada_min);
    if (workout.disponibilidade_min != null && !(available > 0)) errors.push(`${at}.disponibilidade_min deve ser minutos > 0`);
    if (workout.duracao_estimada_min != null && !(estimated > 0)) errors.push(`${at}.duracao_estimada_min deve ser minutos > 0`);
    // Sessão bem abaixo do tempo disponível precisa de motivo de treino escrito; não há duração mínima.
    if (available > 0 && estimated > 0 && estimated < available * CONTRACT.reducao_exige_motivo_abaixo_de
      && !filled(workout.motivo_reducao)) {
      errors.push(`${at}: ${estimated} de ${available} min disponíveis exige motivo_reducao concreto`);
    }
    if (!Array.isArray(workout.exercises) || workout.exercises.length === 0) {
      errors.push(`${at}.exercises precisa ter ao menos 1 exercício`);
      continue;
    }
    errors.push(...equipmentErrors(workout, at, input), ...combineErrors(workout, at));
    for (const [e, exercise] of workout.exercises.entries()) {
      for (const field of CONTRACT.exercise_required) {
        if (!filled(exercise[field])) errors.push(`${at}.exercises[${e}].${field} ausente`);
      }
      // O MFit corta o campo carga em silêncio (visto em 2026-10-25) e a conferência pós-API falha.
      if (String(exercise.carga ?? '').length > CONTRACT.carga_max_chars) {
        errors.push(`${at}.exercises[${e}].carga passa de ${CONTRACT.carga_max_chars} caracteres; leve o resto para observation`);
      }
      if (exercise.bloco && !CONTRACT.blocos.includes(exercise.bloco)) {
        errors.push(`${at}.exercises[${e}].bloco deve ser um de: ${CONTRACT.blocos.join(', ')}`);
      }
      if (exercise.carga_kg != null && !(typeof exercise.carga_kg === 'number' && exercise.carga_kg > 0)) {
        errors.push(`${at}.exercises[${e}].carga_kg deve ser número de kg > 0`);
      }
      if (exercise.series != null && !(Number.isInteger(Number(exercise.series)) && Number(exercise.series) > 0)) {
        errors.push(`${at}.exercises[${e}].series deve ser inteiro > 0`);
      }
    }
  }
  return errors;
}

// Decisões, conferência e rotinas: o que vale tanto para a semana do atleta quanto para um modelo de biblioteca.
function prescriptionBodyErrors(input) {
  const errors = [];
  for (const decision of CONTRACT.decisions) {
    if (!filled(input.decisions?.[decision]) || typeof input.decisions[decision] !== 'string') {
      errors.push(`decisions.${decision} ausente`);
    }
  }
  if (input.decisions?.foco && !CONTRACT.focos.includes(input.decisions.foco)) {
    errors.push(`decisions.foco deve ser um de: ${CONTRACT.focos.join(', ')}`);
  }
  if (input.decisions?.estado_semana && !CONTRACT.estados_semana.includes(input.decisions.estado_semana)) {
    errors.push(`decisions.estado_semana deve ser um de: ${CONTRACT.estados_semana.join(', ')}`);
  }
  if (!CONTRACT.conferencias.includes(input.conferencia)) {
    errors.push(`conferencia deve ser um de: ${CONTRACT.conferencias.join(', ')}`);
  }
  if (typeof input.volume_semana !== 'object' || Array.isArray(input.volume_semana)) {
    errors.push('volume_semana deve listar séries efetivas por padrão de movimento');
  }
  if (typeof input.ambientes !== 'object' || Array.isArray(input.ambientes)) {
    errors.push('ambientes deve ser o inventário por nome de ambiente, copiado do contexto');
  }
  if (!Array.isArray(input.equipamentos_nao_confirmados)) errors.push('equipamentos_nao_confirmados deve ser lista');
  if (!Array.isArray(input.assumed_gaps)) errors.push('assumed_gaps deve ser lista');
  if (!Array.isArray(input.routines) || input.routines.length === 0) {
    errors.push('routines precisa ter ao menos 1 rotina');
  } else {
    input.routines.forEach((entry, index) => errors.push(...routineErrors(entry, index, input)));
  }
  return errors;
}

export function strengthWeekErrors(input, { publication = false } = {}) {
  const errors = [];
  for (const field of CONTRACT.required) {
    if (!filled(input?.[field])) errors.push(`${field} ausente`);
  }
  if (errors.length) return errors;
  if (input.contract_version !== CONTRACT.contract_version) errors.push(`contract_version deve ser ${CONTRACT.contract_version}`);
  if (input.generated_by_skill !== CONTRACT.generated_by_skill) errors.push(`generated_by_skill deve ser ${CONTRACT.generated_by_skill}`);
  // Destino: MFit por padrão (clientId numérico) ou MagmaFit (platform + trainerStudentId guid).
  if (input.platform != null && !['mfit', 'magmafit'].includes(input.platform)) errors.push('platform deve ser mfit ou magmafit');
  if (input.platform === 'magmafit') {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.trainerStudentId || '')) {
      errors.push('trainerStudentId (guid do aluno no MagmaFit) ausente');
    }
  } else if (!Number.isInteger(Number(input.clientId)) || Number(input.clientId) <= 0) errors.push('clientId deve ser numérico');
  if (!ISO_DATE.test(input.week_start) || new Date(`${input.week_start}T12:00:00Z`).getUTCDay() !== 1) {
    errors.push('week_start deve ser uma segunda-feira YYYY-MM-DD');
  }
  errors.push(...prescriptionBodyErrors(input));
  if (publication) {
    if (CONTRACT.blocks_publication.includes(input.conferencia)) {
      errors.push('conferencia PRECISA DE DECISÃO bloqueia a publicação');
    }
    errors.push(...publicationErrors(input));
  }
  return errors;
}

// Modelos da biblioteca de treinos (pasta do mês para os treinadores): sem atleta, sem clientId,
// cada modelo passa pelas mesmas regras de decisão e sessão da semana do atleta.
export function strengthLibraryErrors(artifact, { publication = false } = {}) {
  const errors = [];
  for (const field of CONTRACT.library.required) {
    if (!filled(artifact?.[field])) errors.push(`${field} ausente`);
  }
  if (errors.length) return errors;
  if (artifact.contract_version !== CONTRACT.library.contract_version) errors.push(`contract_version deve ser ${CONTRACT.library.contract_version}`);
  if (artifact.generated_by_skill !== CONTRACT.generated_by_skill) errors.push(`generated_by_skill deve ser ${CONTRACT.generated_by_skill}`);
  if (!Array.isArray(artifact.models) || artifact.models.length === 0) return [...errors, 'models precisa ter ao menos 1 modelo'];
  const names = artifact.models.map((model) => model.routines?.[0]?.routine?.name);
  for (const name of names.filter((name, index) => names.indexOf(name) !== index)) errors.push(`rotina repetida na pasta: ${name}`);
  for (const [index, model] of artifact.models.entries()) {
    if (model.routines?.length !== 1) errors.push(`models[${index}] deve ter exatamente 1 rotina`);
    errors.push(...prescriptionBodyErrors(model).map((error) => `models[${index}] ${names[index]}: ${error}`));
    if (publication && CONTRACT.blocks_publication.includes(model.conferencia)) {
      errors.push(`models[${index}] ${names[index]}: conferencia PRECISA DE DECISÃO bloqueia a publicação`);
    }
  }
  if (publication) errors.push(...publicationErrors(artifact));
  return errors;
}

export function validateStrengthPrescriptionContract(input, options = {}) {
  const errors = strengthWeekErrors(input, options);
  if (errors.length) throw new Error(`Contrato strength-week.v4 falhou:\n- ${errors.join('\n- ')}`);
  return input;
}

export function runStrengthValidationCli(argv) {
  const file = argv.find((arg) => !arg.startsWith('--'));
  if (!file) {
    throw new Error('Uso: validate-mfit-contract.js <artefato.json> [--publication]');
  }
  const input = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  const errors = strengthWeekErrors(input, { publication: argv.includes('--publication') });
  return { ok: errors.length === 0, contract: CONTRACT.contract_version, errors };
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirectRun) {
  const result = runStrengthValidationCli(process.argv.slice(2));
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
