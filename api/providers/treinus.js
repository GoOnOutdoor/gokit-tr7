import { pushWorkouts } from '../../skills/treinus-prescribe-pipeline/lib/build.js';
import { getStatePath } from '../../utils/sessionManager.js';
import {
  createTreinusHttpClient,
  ensureTreinusHttpSession,
  extractIdsHttp,
  fetchPlannedWorkoutsHttp,
} from '../../utils/treinusHttp.js';
import { activityKind, publicActivityId } from './normalization.js';
import { assertPrescriptionIdentity } from '../services.js';

function publicPlanned(athleteId, item) {
  return {
    publicId: publicActivityId([
      'treinus', athleteId, 'planned', item.idExercise || '', item.date,
    ]),
    platform: 'treinus',
    date: item.date,
    kind: activityKind(item.genreName),
    title: item.typeName || item.genreName || 'Treino planejado',
    status: 'planned',
    durationSeconds: null,
    distanceMeters: null,
    load: null,
  };
}

function publicCompleted(athleteId, item) {
  return {
    publicId: publicActivityId([
      'treinus', athleteId, 'completed', item.exerciseDoneId || item.idExercise || '', item.date,
    ]),
    platform: 'treinus',
    date: item.date,
    kind: activityKind(item.genre),
    title: item.exerciseTypeName || item.genre || 'Treino realizado',
    status: 'completed',
    durationSeconds: null,
    distanceMeters: null,
    load: null,
  };
}

function workoutsFromArtifact(artifact) {
  return artifact.workouts.map((workout) => ({ ...workout }));
}

export function createTreinusProvider({ allowRelogin = true } = {}) {
  async function context(profileId, athlete, start, end) {
    const athleteToken = athlete.platforms.treinus.externalId;
    const statePath = getStatePath('treinus', profileId);
    await ensureTreinusHttpSession({ profileId, statePath, allowRelogin });
    const client = createTreinusHttpClient({ statePath });
    const planned = await fetchPlannedWorkoutsHttp(client, {
      userToken: athleteToken,
      startIso: start,
      endIso: end,
      genreName: null,
    });
    return { athleteToken, statePath, client, planned };
  }

  async function execute(mode, {
    profileId, athlete, artifact, approval,
  }) {
    assertPrescriptionIdentity({
      profileId,
      athlete,
      artifact,
      platform: 'treinus',
    });
    const workouts = workoutsFromArtifact(artifact);
    const dates = workouts.map((workout) => workout.date).sort();
    const resolved = await context(profileId, athlete, dates[0], dates.at(-1));
    const idAthlete = Number(resolved.planned.idAthleteNumeric);
    if (!Number.isInteger(idAthlete) || idAthlete <= 0) {
      throw new Error('Treinus numeric athlete ID could not be resolved');
    }
    const results = await pushWorkouts(workouts, {
      mode: mode === 'publish' ? 'save' : 'dry-probe',
      confirm: mode === 'publish',
      idAthlete,
      athleteToken: resolved.athleteToken,
      profileId,
      headless: true,
      allowRelogin,
      ...(approval ? { approval } : {}),
    });
    const ok = results.every((item) => (
      item.preflight?.ok !== false && item.result?.ok !== false
    ));
    return { ok, mode, workouts: results.length };
  }

  return {
    async listActivities({ profileId, athlete, start, end }) {
      const resolved = await context(profileId, athlete, start, end);
      const completed = await extractIdsHttp(resolved.client, {
        userToken: resolved.athleteToken,
        startIso: start,
        endIso: end,
        genreName: null,
      });
      const donePlans = new Set(completed.items.map((item) => `${item.date}|${item.idExercise}`));
      return [
        ...completed.items.map((item) => publicCompleted(athlete.id, item)),
        ...resolved.planned.items
          .filter((item) => !donePlans.has(`${item.date}|${item.idExercise}`))
          .map((item) => publicPlanned(athlete.id, item)),
      ].sort((left, right) => left.date.localeCompare(right.date));
    },
    preview: (input) => execute('preview', input),
    publish: (input) => execute('publish', input),
  };
}
