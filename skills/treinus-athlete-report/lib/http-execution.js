import fs from 'node:fs';
import path from 'node:path';

import { extractIdsHttp, fetchExerciseAnalysisHttp } from '../../../utils/treinusHttp.js';
import { processWorkout } from '../../treinus-analyze-and-comment/lib/process.js';

const DEFAULT_FETCH_CONCURRENCY = 4;

function errorPayload(err, item) {
  return {
    date: item?.date || null,
    idExercise: item?.idExercise || null,
    exerciseDoneId: item?.exerciseDoneId || null,
    code: err?.code || null,
    message: err?.message || String(err),
  };
}

function packMeta(item, athleteMeta) {
  return {
    ...athleteMeta,
    date: item.date || null,
    idExercise: item.idExercise || null,
    exerciseDoneId: item.exerciseDoneId || null,
    doneIds: item.doneIds || null,
    exerciseTypeName: item.exerciseTypeName || null,
    plannedDate: item.plannedDate || null,
    wasRescheduled: Boolean(item.wasRescheduled),
    genre: item.genre || null,
    athleteComment: item.athleteComment ?? null,
  };
}

async function mapConcurrent(items, concurrency, callback) {
  const output = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      output[index] = await callback(items[index]);
    }
  }

  const workerCount = Math.min(items.length, Math.max(1, concurrency));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return output;
}

export async function fetchExecutionJsonHttp({
  client,
  athleteExternalId,
  athleteMeta = {},
  startIso,
  endIso,
  outJsonPath = null,
  deps = {},
} = {}) {
  if (!client) throw new Error('fetchExecutionJsonHttp: client required');
  if (!athleteExternalId) throw new Error('fetchExecutionJsonHttp: athleteExternalId required');
  if (!startIso || !endIso) throw new Error('fetchExecutionJsonHttp: startIso and endIso required');

  const extractIds = deps.extractIdsHttp || extractIdsHttp;
  const fetchAnalysis = deps.fetchExerciseAnalysisHttp || fetchExerciseAnalysisHttp;
  const process = deps.processWorkout || processWorkout;
  const fetchConcurrency = Number.isInteger(deps.fetchConcurrency)
    ? deps.fetchConcurrency
    : DEFAULT_FETCH_CONCURRENCY;

  const extracted = await extractIds(client, {
    userToken: athleteExternalId,
    startIso,
    endIso,
  });
  const items = Array.isArray(extracted?.items) ? extracted.items : [];
  const collected = await mapConcurrent(items, fetchConcurrency, async (item) => {
    try {
      if (!item.exerciseDoneId) throw new Error('missing exerciseDoneId');
      const raw = await fetchAnalysis(client, {
        idTeam: extracted.idTeam,
        idAthlete: extracted.idAthleteNumeric,
        idExerciseDone: item.exerciseDoneId,
      });
      return { pack: {
        date: item.date || null,
        item,
        pack: process(raw, packMeta(item, athleteMeta)),
      } };
    } catch (err) {
      return { error: errorPayload(err, item) };
    }
  });
  const packs = collected.flatMap((entry) => (entry.pack ? [entry.pack] : []));
  const errors = collected.flatMap((entry) => (entry.error ? [entry.error] : []));

  const output = {
    schema_version: 'treinus_execution.v1',
    source: 'treinus-http',
    generated_at: new Date().toISOString(),
    window: { start: startIso, end: endIso },
    team_id: extracted?.idTeam != null ? String(extracted.idTeam) : null,
    athlete: {
      external_id: athleteExternalId,
      ...athleteMeta,
      idAthleteNumeric: extracted?.idAthleteNumeric != null ? String(extracted.idAthleteNumeric) : null,
      idUserTo: extracted?.idUserTo ?? null,
      sheetToken: extracted?.sheetToken ?? null,
    },
    stats: {
      total_candidates: items.length,
      packs_collected: packs.length,
      fetch_errors: errors.length,
    },
    planned_items: Array.isArray(extracted?.plannedItems) ? extracted.plannedItems : [],
    done_items: items,
    sheet_coverage: extracted?.coverage || null,
    packs,
    errors,
  };

  if (outJsonPath) {
    fs.mkdirSync(path.dirname(outJsonPath), { recursive: true });
    fs.writeFileSync(outJsonPath, `${JSON.stringify(output, null, 2)}\n`);
  }

  return output;
}
