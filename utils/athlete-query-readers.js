import { getStatePath } from './sessionManager.js';
import { ensureTreinusHttpSession, fetchPlannedWorkoutsHttp, fetchAthleteZonesHttp, fetchAthleteThresholdsHttp } from './treinusHttp.js';
import { fetchProfileHttp, fetchFinanceHttp, fetchFormHttp } from '../skills/athlete-handoff-briefing/lib/treinusIntake.js';
import { fetchLiveTreinusSnapshot } from './treinusLive.js';
import { fetchExecutionJsonHttp } from '../skills/treinus-athlete-report/lib/http-execution.js';

export function sanitizeQueryData(value) {
  if (Array.isArray(value)) return value.map(sanitizeQueryData);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/token|password|senha|secret|cookie|authorization|confirmationcode|profileurl|rawtext|external_id|idUserTo/i.test(key))
    .map(([key, item]) => [key, sanitizeQueryData(item)]));
}

function result(data, source, status = 'ok') {
  return { status: data == null || (Array.isArray(data) && data.length === 0) ? 'no_records' : status, source, data: sanitizeQueryData(data) };
}

export function createQueryReaders({ profileId }) {
  const cache = new Map();
  const once = (key, fn) => {
    if (!cache.has(key)) cache.set(key, Promise.resolve().then(fn));
    return cache.get(key);
  };
  const tre = () => once('treinus', () => ensureTreinusHttpSession({ profileId, statePath: getStatePath('treinus', profileId) }));
  const profile = (athlete) => once(`profile:${athlete.id}`, async () => {
    const data = await fetchProfileHttp(await tre(), athlete.platforms.treinus.externalId);
    if (!data.general.name) throw new Error('Perfil Treinus sem identificação');
    return data;
  });
  const readers = {
    async cadastro({ athlete, platform }) {
      if (platform === 'treinus') {
        const data = await profile(athlete);
        return result({ ...data.general, ...data.trainers }, 'Treinus /User/Profile/GetData');
      }
      throw new Error('Consulta não mapeada');
    },
    async comercial({ athlete }) {
      const data = await fetchFinanceHttp(await tre(), athlete.platforms.treinus.externalId);
      return result(data.finance, 'Treinus AthleteFinance; pagamentos exibidos dos últimos 90 dias');
    },
    async anamnese({ athlete }) {
      const data = await profile(athlete);
      return result(await fetchFormHttp(await tre(), data.ids.idUser), 'Treinus User/Form; formulário mais recente');
    },
    async prescrito({ athlete, window }) {
      const data = await fetchPlannedWorkoutsHttp(await tre(), { userToken: athlete.platforms.treinus.externalId, startIso: window.start, endIso: window.end, genreName: null, includeDetail: true });
      return result({ items: data.items, coverage: data.coverage }, 'Treinus ExerciseSheet', data.coverage?.gaps?.length ? 'partial' : 'ok');
    },
    async realizado({ athlete, window }) {
      const data = await fetchExecutionJsonHttp({ client: await tre(), athleteExternalId: athlete.platforms.treinus.externalId, athleteMeta: { name: athlete.fullName }, startIso: window.start, endIso: window.end });
      return result({ window: data.window, stats: data.stats, planned: data.planned_items, sessions: data.packs, errors: data.errors.map((e) => ({ date: e.date, status: 'failed' })), coverage: data.sheet_coverage }, 'Treinus ExerciseAnalysis; corrida', data.errors.length || data.sheet_coverage?.gaps?.length ? 'partial' : 'ok');
    },
    async zonas({ athlete }) {
      const data = await profile(athlete);
      const client = await tre();
      const [zones, thresholds] = await Promise.all([fetchAthleteZonesHttp(client, data.ids.idAthlete), fetchAthleteThresholdsHttp(client, data.ids.idAthlete)]);
      return result({ zones: zones.zonesByName, thresholds: thresholds.thresholds }, 'Treinus TrainingZone e Threshold');
    },
    async ciclos({ athlete }) {
      await tre();
      const data = await fetchLiveTreinusSnapshot({ profileId, userToken: athlete.platforms.treinus.externalId, includeZones: false, allowMissingMacro: true });
      return result(data, 'Treinus macro/micro e calendário');
    },
  };
  return async (query) => {
    if (!Object.hasOwn(readers, query.dataset)) throw new Error('Consulta não mapeada');
    return readers[query.dataset](query);
  };
}
