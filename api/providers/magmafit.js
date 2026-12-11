// Força no MagmaFit: o Artefato strength-week.v4 vira um TrainingPlan por rotina, salvo de uma vez
// (POST /api/TrainingPlan/Save) e conferido pela releitura. Tradução igual à semana do Roberval
// publicada e aprovada em 2026-11-02; contrato em docs/agent/api-map/magmafit.md.
import { createMagmafitClient, ZERO_ID } from '../../utils/magmafitHttp.js';
import { publicActivityId } from './normalization.js';
import { assertPrescriptionIdentity } from '../services.js';

const METHOD = {
  combinado: 'Combinado com descanso',
  sobram: 'Carga pelas que sobram',
  tempo: 'Sustentação',
  contraste: 'Contraste (força + salto)',
};
const GOAL = 'Força';

const norm = (value) => String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const PALAVRAS_VAZIAS = new Set(['c', 'com', 'de', 'da', 'do', 'das', 'dos', 'em', 'e', 'na', 'no', 'para', 'a', 'o']);
const palavras = (value) => norm(value).split(/[^a-z0-9]+/)
  .filter((w) => w && !PALAVRAS_VAZIAS.has(w))
  .map((w) => w.replace(/(?<=.{4})es$/, '').replace(/(?<=.{3})s$/, ''))
  .map((w) => w.replace(/(.)\1+/g, '$1'))
  .map((w) => (w === 'romeno' ? 'rdl' : w));
const prefixoComum = (a, b) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
};
// "gorila" = "gorilla", "frontal" = "frontais", "halter" = "halteres".
const casa = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)))
  || (prefixoComum(a, b) >= 5 && prefixoComum(a, b) >= Math.min(a.length, b.length) - 2);

// O agente escreve "Remada unilateral com halteres"; a biblioteca tem "Remada Unilateral c/ Halter".
export function buscarExercicios(busca, nomes, limite = 5) {
  const alvo = palavras(busca);
  if (!alvo.length) return [];
  const minimo = Math.ceil(alvo.length / 2);
  return nomes
    .map((nome) => {
      const doNome = palavras(nome);
      const acertos = alvo.filter((w) => doNome.some((n) => casa(w, n))).length;
      return { nome, acertos, sobra: doNome.length - acertos };
    })
    .filter((r) => r.acertos >= minimo || (r.acertos > 0 && r.sobra === 0))
    .sort((a, b) => b.acertos - a.acertos || a.sobra - b.sobra || a.nome.localeCompare(b.nome))
    .slice(0, limite)
    .map((r) => r.nome);
}

// O app grava meia-noite de Brasília como 03:00 UTC.
const magmaDate = (iso) => `${iso}T03:00:00`;

// "3 x 5 repetições", "2 x 8-10 repetições cada lado", "3 x 6 contatos", "2 x 30 s", "2 x 1 min".
export function parseReps(reps) {
  const m = String(reps).match(/^\s*(\d+)\s*x\s*(\d+)(?:\s*(?:-|–|a)\s*(\d+))?\s*(s|seg|segundos?|min|minutos?)?\b/i);
  if (!m) return null;
  const unit = m[4]?.toLowerCase();
  if (unit) {
    const seconds = Number(m[2]) * (unit.startsWith('min') ? 60 : 1);
    return { time: true, value: String(seconds) };
  }
  return { time: false, value: m[2], max: m[3] ?? null };
}

// Exercícios consecutivos com o mesmo combineGroup formam um bloco (TrainingCombination).
export function groupBlocks(exercises) {
  const blocks = [];
  for (const exercise of exercises) {
    const last = blocks.at(-1);
    if (exercise.combineGroup && last?.group === String(exercise.combineGroup)) last.items.push(exercise);
    else blocks.push({ group: exercise.combineGroup ? String(exercise.combineGroup) : null, items: [exercise] });
  }
  return blocks;
}

function methodFor(exercise, block, parsed) {
  if (parsed.time) return METHOD.tempo;
  if (block.items.length > 1) {
    const blocos = new Set(block.items.map((item) => item.bloco));
    return blocos.has('potencia') && [...blocos].some((b) => b.startsWith('forca')) ? METHOD.contraste : METHOD.combinado;
  }
  return /sobram/i.test(exercise.carga) ? METHOD.sobram : null;
}

export function exerciseText(exercise, label) {
  const head = `${label ? `${label}: ` : ''}${exercise.reps} · ${exercise.carga}`;
  return exercise.observation ? `${head}\n${exercise.observation}` : head;
}

export function planInstructions(entry) {
  const sessions = entry.workouts.map((w) => `${w.name}: ${w.instructions}`).join('\n');
  return entry.routine.instructions ? `${entry.routine.instructions}\n\n${sessions}` : sessions;
}

// Monta o plano e lista o que impede a publicação (exercício inexistente, tipo incompatível).
export function buildPlan({ artifact, entry, library, methods, goalId }) {
  const problems = [];
  const methodId = (name) => {
    if (!name) return null;
    const found = methods.find((m) => norm(m.Name) === norm(name));
    if (!found) problems.push(`método de série "${name}" não existe no MagmaFit`);
    return found?.Id ?? null;
  };
  const trainings = entry.workouts.map((workout, w) => ({
    Id: ZERO_ID,
    Name: workout.name,
    PositionIndex: w,
    IdTrainingPlan: ZERO_ID,
    TrainingCombinations: groupBlocks(workout.exercises).map((block, b) => ({
      Id: ZERO_ID,
      IdTraining: ZERO_ID,
      PositionIndex: b,
      ExerciseCombinations: block.items.map((exercise, e) => {
        const where = `${workout.name} › ${exercise.name}`;
        const lib = library.get(norm(exercise.name));
        if (!lib) {
          const parecidos = buscarExercicios(exercise.name, [...library.values()].map((x) => x.Name), 3);
          problems.push(`${where}: exercício não existe na biblioteca da equipe no MagmaFit (exercício do catálogo do app não vale)${parecidos.length ? `; parecidos: ${parecidos.map((n) => `"${n}"`).join(', ')}` : ''}`);
        }
        const parsed = parseReps(exercise.reps);
        if (!parsed) problems.push(`${where}: reps "${exercise.reps}" fora do formato "N x valor"`);
        const type = lib?.Type ?? '';
        const fields = type.split(';');
        const measure = parsed?.time ? 'TIME' : 'REP';
        if (lib && parsed && !fields.includes(measure)) {
          problems.push(`${where}: prescrito em ${parsed.time ? 'tempo' : 'repetições'}, mas o exercício no MagmaFit é do tipo ${type}`);
        }
        // O app liga "Anterior" à sessão do plano: plano novo abre sem carga; carga_kg preenche o campo.
        if (lib && exercise.carga_kg != null && !type.includes('KG')) {
          problems.push(`${where}: carga_kg prescrita, mas o exercício no MagmaFit é do tipo ${type}, sem campo de carga`);
        }
        const label = block.items.length > 1 ? `${block.group}${e + 1}` : null;
        const idMethod = parsed ? methodId(methodFor(exercise, block, parsed)) : null;
        return {
          Id: ZERO_ID,
          IdTrainingCombination: ZERO_ID,
          IdExercise: lib?.Id ?? ZERO_ID,
          ExtraInstructions: exerciseText(exercise, label),
          PositionIndex: e,
          Sets: Array.from({ length: Number(exercise.series) }, (_, s) => ({
            Id: ZERO_ID,
            IdExerciseCombination: ZERO_ID,
            // Exercício KG;REP;TIME (desde 2026-11-29) deixa o professor escolher na tela; o app do aluno
            // mostra os campos da série, então a série leva só o que foi prescrito.
            SetType: [...(fields.includes('KG') ? ['KG'] : []), measure].join(';'),
            RepetitionValue: parsed && !parsed.time ? parsed.value : null,
            MaximumRepetitionValue: parsed && !parsed.time ? parsed.max : null,
            WeightValue: exercise.carga_kg != null ? String(exercise.carga_kg) : null,
            TimeValue: parsed?.time ? parsed.value : null,
            DistanceValue: null,
            IntervalValue: String(exercise.intervalo),
            PositionIndex: s,
            IdExerciseSetMethod: idMethod,
          })),
        };
      }),
    })),
  }));
  const plan = {
    Id: ZERO_ID,
    Name: entry.routine.name,
    StartDate: magmaDate(artifact.week_start),
    EndDate: magmaDate(entry.routine.endDate),
    ExtraInstructions: planInstructions(entry),
    IdTrainingGoal: goalId,
    IdTrainerStudent: artifact.trainerStudentId,
    EnableAfterStartDate: false,
    DisableOnExpireDate: false,
    Trainings: trainings,
  };
  if (plan.Name.length > 80) problems.push(`nome da rotina passa de 80 caracteres`);
  if (plan.ExtraInstructions.length > 4000) problems.push('instruções da rotina passam de 4000 caracteres');
  return { plan, problems };
}

// Releitura × plano enviado: o que o aluno vai ver tem de ser o que foi aprovado.
export function planDivergences(expected, actual) {
  const out = [];
  const same = (label, a, b) => {
    if (String(a ?? '') !== String(b ?? '')) out.push(`${label}: esperado ${JSON.stringify(a)}, gravado ${JSON.stringify(b)}`);
  };
  for (const field of ['Name', 'StartDate', 'EndDate', 'ExtraInstructions', 'IdTrainingGoal', 'IdTrainerStudent']) {
    same(field, expected[field], actual[field]);
  }
  const sorted = (list) => [...(list ?? [])].sort((a, b) => a.PositionIndex - b.PositionIndex);
  same('sessões', expected.Trainings.length, actual.Trainings?.length);
  sorted(actual.Trainings).forEach((t, ti) => {
    const et = expected.Trainings[ti];
    if (!et) return;
    same(`sessão ${ti + 1} nome`, et.Name, t.Name);
    const blocks = sorted(t.TrainingCombinations);
    same(`${et.Name} blocos`, et.TrainingCombinations.length, blocks.length);
    blocks.forEach((c, ci) => {
      const ec = et.TrainingCombinations[ci];
      if (!ec) return;
      const items = sorted(c.ExerciseCombinations);
      same(`${et.Name} bloco ${ci + 1} exercícios`, ec.ExerciseCombinations.length, items.length);
      items.forEach((x, xi) => {
        const ex = ec.ExerciseCombinations[xi];
        if (!ex) return;
        const at = `${et.Name} bloco ${ci + 1}.${xi + 1}`;
        same(`${at} exercício`, ex.IdExercise, x.IdExercise);
        same(`${at} instruções`, ex.ExtraInstructions, x.ExtraInstructions);
        const sets = sorted(x.Sets);
        same(`${at} séries`, ex.Sets.length, sets.length);
        sets.forEach((s, si) => {
          for (const k of ['SetType', 'RepetitionValue', 'MaximumRepetitionValue', 'TimeValue', 'IntervalValue', 'IdExerciseSetMethod']) {
            same(`${at} série ${si + 1} ${k}`, ex.Sets[si]?.[k], s[k]);
          }
          const kg = (v) => (v == null || v === '' ? '' : String(Number(v)));
          same(`${at} série ${si + 1} WeightValue`, kg(ex.Sets[si]?.WeightValue), kg(s.WeightValue));
        });
      });
    });
  });
  return out;
}

const overlaps = (plan, start, end) => !plan.Deleted && plan.StartDate.slice(0, 10) <= end && plan.EndDate.slice(0, 10) >= start;

export function createMagmafitProvider() {
  async function execute(mode, { profileId, athlete, artifact }) {
    assertPrescriptionIdentity({ profileId, athlete, artifact, platform: 'magmafit' });
    const client = createMagmafitClient({ profileId });
    const student = await client.student(artifact.trainerStudentId);
    if (!student?.StudentActive) throw new Error(`Aluno ${artifact.trainerStudentId} não está ativo no MagmaFit`);

    const [exercises, methods, goals, existing] = await Promise.all([
      client.exercises(), client.setMethods(), client.goals(), client.studentPlans(artifact.trainerStudentId),
    ]);
    const library = new Map();
    for (const exercise of exercises) if (!library.has(norm(exercise.Name))) library.set(norm(exercise.Name), exercise);
    const goalId = goals.find((g) => norm(g.Name) === norm(GOAL))?.Id;
    if (!goalId) throw new Error(`Objetivo de treino "${GOAL}" não existe no MagmaFit`);

    const built = artifact.routines.map((entry) => ({ entry, ...buildPlan({ artifact, entry, library, methods, goalId }) }));
    const problems = built.flatMap((b) => b.problems);
    for (const { plan } of built) {
      const start = plan.StartDate.slice(0, 10);
      const end = plan.EndDate.slice(0, 10);
      for (const other of existing.filter((p) => overlaps(p, start, end))) {
        problems.push(`rotina "${other.Name}" (${other.Id}) já cobre ${other.StartDate.slice(0, 10)} a ${other.EndDate.slice(0, 10)}; apague com apagar-rotinas antes de publicar`);
      }
    }
    const examined = {
      sessions: built.reduce((n, b) => n + b.plan.Trainings.length, 0),
      exercises: built.reduce((n, b) => n + b.entry.workouts.reduce((m, w) => m + w.exercises.length, 0), 0),
    };
    if (mode === 'preview' || problems.length) {
      return { ok: problems.length === 0 && examined.exercises > 0, mode, platform: 'magmafit', examined, problems };
    }

    const published = [];
    for (const { plan } of built) {
      const saved = await client.savePlan(plan);
      const divergences = planDivergences(plan, await client.plan(saved.Id));
      published.push({ trainingPlanId: saved.Id, name: plan.Name, divergences });
      if (divergences.length) {
        const error = new Error(`Plano ${saved.Id} gravado com ${divergences.length} diferença(s): ${divergences.slice(0, 5).join('; ')}`);
        error.code = 'partial_publication';
        throw error;
      }
    }
    return {
      ok: true,
      mode,
      platform: 'magmafit',
      examined,
      plans: published,
      post_check: 'releitura GetStudentTrainingPlanById igual ao plano enviado (nomes, ordem, combinados, séries, reps/tempo, carga, intervalo, método e instruções)',
    };
  }

  return {
    async listActivities({ profileId, athlete, start, end }) {
      const client = createMagmafitClient({ profileId });
      const plans = await client.studentPlans(athlete.platforms.magmafit.externalId);
      return plans.filter((p) => overlaps(p, start, end)).map((p) => ({
        publicId: publicActivityId(['magmafit', athlete.id, p.Id, p.StartDate.slice(0, 10)]),
        platform: 'magmafit',
        date: p.StartDate.slice(0, 10),
        kind: 'strength',
        title: p.Name,
        status: 'active',
        durationSeconds: null,
        distanceMeters: null,
        load: null,
      })).sort((a, b) => a.date.localeCompare(b.date));
    },
    preview: (input) => execute('preview', input),
    publish: (input) => execute('publish', input),
  };
}
