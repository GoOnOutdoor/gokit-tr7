import { assertRunningWeek } from '../scripts/validate-running-contract.js';
import { createKeyedSerialExecutor } from './serial-executor.js';

export class ApiError extends Error {
  constructor(status, code, message, options) {
    super(message, options);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function activeConnection(athlete, platform) {
  const connection = athlete.platforms?.[platform];
  return connection?.status === 'active' ? connection : null;
}

function mismatch(field) {
  throw new ApiError(
    409,
    'prescription_identity_mismatch',
    `Prescription identity does not match ${field}`,
  );
}

function required(value, field) {
  if (value == null || String(value).trim() === '') {
    throw new ApiError(
      422,
      'prescription_identity_required',
      `Prescription must declare ${field}`,
    );
  }
  return value;
}

function isNonPublishableArtifact(artifact) {
  const contextMode = artifact?.live_context?.context_mode || artifact?.context_mode;
  return artifact?.synthetic === true
    || artifact?.fixture === true
    || artifact?.live_context?.synthetic === true
    || ['fixture', 'offline', 'historical'].includes(contextMode);
}

function assertRunningContext(artifact, options = {}) {
  try {
    assertRunningWeek(artifact, options);
  } catch (error) {
    throw new ApiError(422, 'invalid_artifact', error.message);
  }
}

export const strengthPlatform = (artifact) => (artifact?.platform === 'magmafit' ? 'magmafit' : 'mfit');

export function assertPrescriptionIdentity({
  profileId, athlete, artifact, platform,
}) {
  if (profileId == null || String(profileId).trim() === '') {
    throw new ApiError(422, 'profile_id_required', 'profile_id is required');
  }
  required(athlete?.id, 'canonical athlete_id');
  if (String(athlete.id).startsWith('treinus-') || artifact?.athlete?.source === 'treinus') {
    throw new ApiError(
      422,
      'canonical_identity_required',
      'Real operations require a canonical athlete identity',
    );
  }
  if (platform === 'treinus') {
    assertRunningContext(artifact);
  } else if (isNonPublishableArtifact(artifact)) {
    throw new ApiError(
      422,
      'non_publishable_context',
      'Fixture, offline and historical artifacts cannot enter real preview or publish',
    );
  }
  if (athlete.profileId !== profileId) mismatch('authenticated profile_id');

  const connection = activeConnection(athlete, platform);
  if (!connection) {
    throw new ApiError(
      409,
      'platform_not_connected',
      `Athlete is not connected to ${platform}`,
    );
  }
  if (connection.profileId !== profileId) mismatch(`${platform} profile_id link`);
  if (connection.athleteId !== athlete.id) mismatch(`${platform} athlete_id link`);
  if (connection.platform !== platform) mismatch(`${platform} platform link`);
  required(connection.externalId, `${platform} external target`);

  const artifactProfileId = required(artifact?.profile_id, 'artifact profile_id');
  const artifactAthleteId = required(artifact?.athlete_id, 'artifact athlete_id');
  if (artifactProfileId !== profileId) mismatch('artifact profile_id');
  if (artifactAthleteId !== athlete.id) mismatch('artifact athlete_id');

  if (platform === 'treinus') {
    const artifactToken = required(artifact?.treinus_user_token, 'artifact Treinus target');
    if (String(artifactToken) !== String(connection.externalId)) {
      mismatch('Treinus platform target');
    }
  }

  if (platform === 'mfit') {
    const artifactClientId = required(artifact?.clientId, 'artifact MFit clientId');
    if (String(artifactClientId) !== String(connection.externalId)) {
      mismatch('MFit platform target');
    }
  }

  if (platform === 'magmafit') {
    const target = required(artifact?.trainerStudentId, 'artifact MagmaFit trainerStudentId');
    if (String(target) !== String(connection.externalId)) mismatch('MagmaFit platform target');
  }

  if (platform !== 'treinus' && required(artifact?.athleteName, 'artifact athleteName') !== athlete.fullName) {
    mismatch('artifact athleteName');
  }

  return connection;
}

export function createPlatformServices({
  repository,
  providers,
  serialExecutor = createKeyedSerialExecutor(),
}) {
  async function requireAthlete(profileId, athleteId) {
    if (profileId == null || String(profileId).trim() === '') {
      throw new ApiError(422, 'profile_id_required', 'profile_id is required');
    }
    const athlete = await repository.get({ profileId, athleteId });
    if (!athlete) {
      throw new ApiError(404, 'athlete_not_found', 'Athlete not found');
    }
    return athlete;
  }

  async function listActivities(input, resource) {
    const athlete = await requireAthlete(input.profileId, input.athleteId);
    const selected = input.platform === 'all' ? ['mfit', 'magmafit', 'treinus'] : [input.platform];
    const available = selected.filter((platform) => (
      activeConnection(athlete, platform)
      && typeof providers[platform]?.listActivities === 'function'
    ));
    if (input.platform !== 'all' && available.length === 0) {
      throw new ApiError(409, 'platform_not_connected',
        `Athlete is not connected to ${input.platform}`);
    }
    let results;
    try {
      results = await Promise.all(available.map((platform) => (
        providers[platform].listActivities({
          profileId: input.profileId,
          athlete,
          start: input.start,
          end: input.end,
          resource,
        })
      )));
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, 'upstream_error', 'Platform request failed', {
        cause: error,
      });
    }
    return results.flat().sort((left, right) => (
      left.date.localeCompare(right.date) || left.publicId.localeCompare(right.publicId)
    ));
  }

  function prescriptionService(platform, action) {
    return async (input) => {
      if (platform === 'treinus') {
        assertRunningContext(
          { ...input.artifact, ...(input.approval ? { approval: input.approval } : {}) },
          { publication: action === 'publish' },
        );
      }
      const athlete = await requireAthlete(input.profileId, input.athleteId);
      if (athlete.id !== input.athleteId) mismatch('request athlete_id');
      assertPrescriptionIdentity({
        profileId: input.profileId,
        athlete,
        artifact: input.artifact,
        platform,
      });
      const operation = providers[platform]?.[action];
      if (typeof operation !== 'function') {
        throw new ApiError(503, 'operation_unavailable', 'Operation is not configured');
      }
      try {
        return await serialExecutor.run(`${input.profileId}:${platform}`, () => operation({
          profileId: input.profileId,
          athlete,
          artifact: input.artifact,
          ...(input.approval ? { approval: input.approval } : {}),
        }));
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (error?.code === 'partial_publication') {
          throw new ApiError(409, 'partial_publication', error.message, { cause: error });
        }
        throw new ApiError(502, 'upstream_error', 'Platform request failed', {
          cause: error,
        });
      }
    };
  }

  return {
    athletes: repository,
    calendar: {
      list: (input) => listActivities(input, 'calendar'),
    },
    workouts: {
      list: (input) => listActivities(input, 'workouts'),
    },
    running: {
      preview: prescriptionService('treinus', 'preview'),
      publish: prescriptionService('treinus', 'publish'),
    },
    // O Artefato de força diz o destino: MFit (clientId) ou MagmaFit (platform + trainerStudentId).
    strength: {
      preview: (input) => prescriptionService(strengthPlatform(input.artifact), 'preview')(input),
      publish: (input) => prescriptionService(strengthPlatform(input.artifact), 'publish')(input),
    },
  };
}
