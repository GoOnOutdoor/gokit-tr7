import { readSessionState, markSessionSuspiciousByPath } from './sessionManager.js';
import { addDaysIso } from './dates.js';
import { sleep } from './waits.js';

import { treinusBaseUrl, treinusHost } from './treinusEquipe.js';

export function encodeTreinusTokenOnce(token) {
  if (token == null) return token;
  try {
    return encodeURIComponent(decodeURIComponent(String(token)));
  } catch {
    return encodeURIComponent(String(token));
  }
}

/**
 * Builds a Cookie header string from a persisted cookie state.
 * Only includes cookies whose domain matches the target host.
 * Treats leading-dot domains as wildcards (e.g. ".treinus.com.br" matches "equipe.treinus.com.br").
 */
function buildCookieHeader(state, host) {
  const cookies = Array.isArray(state?.cookies) ? state.cookies : [];
  const nowSec = Math.floor(Date.now() / 1000);
  const matched = cookies.filter((c) => {
    if (!c?.name || c?.value == null) return false;
    if (c.expires && c.expires !== -1 && c.expires < nowSec) return false;
    const d = String(c.domain || '').toLowerCase();
    const h = host.toLowerCase();
    if (d === h) return true;
    if (d.startsWith('.') && h.endsWith(d.slice(1))) return true;
    return false;
  });
  return matched.map((c) => `${c.name}=${c.value}`).join('; ');
}

/**
 * Raw HTTP client for Treinus that reuses a persisted authenticated session.
 *
 * Responsibility split:
 *   - This client reads the cookie jar and drives JSON endpoints via fetch
 *   - Browser login is opt-in at call sites that still need it
 * If a response looks like a login redirect or returns 401, the client
 * marks the state file as suspicious and throws.
 */
export function createTreinusHttpClient({
  statePath,
  baseUrl = treinusBaseUrl(),
  host = treinusHost(),
  fetchImpl = fetch,
} = {}) {
  if (!statePath) throw new Error('createTreinusHttpClient: statePath required');
  const state = readSessionState(statePath);
  if (!state) throw new Error(`Treinus state not found at ${statePath} — run treinus-login first`);
  const cookieHeader = buildCookieHeader(state, host);
  if (!cookieHeader.includes('.ASPXAUTH')) {
    const err = new Error(`Treinus state at ${statePath} has no .ASPXAUTH cookie — session stale`);
    err.code = 'TREINUS_AUTH_STALE';
    throw err;
  }

  const defaultHeaders = {
    cookie: cookieHeader,
    'x-requested-with': 'XMLHttpRequest',
    accept: 'application/json, text/javascript, */*; q=0.01',
    'user-agent': 'Mozilla/5.0 kit/treinusHttp',
    referer: `${baseUrl}/Admin/Athlete/Index`,
  };

  async function request(method, pathname, { body, headers, asHtml, signal } = {}) {
    const url = pathname.startsWith('http') ? pathname : `${baseUrl}${pathname}`;
    const baseHdrs = asHtml
      ? {
          cookie: cookieHeader,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8',
          'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36',
          'upgrade-insecure-requests': '1',
        }
      : defaultHeaders;
    const init = {
      method,
      headers: { ...baseHdrs, ...(headers || {}) },
      redirect: 'manual',
      signal,
    };
    if (body != null) {
      init.headers['content-type'] = 'application/json';
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await fetchImpl(url, init);
    const text = await res.text();
    const ctype = res.headers.get('content-type') || '';

    const location = res.headers.get('location') || '';

    // O ASP.NET responde rota inexistente com 302 para /Home/FileNotFoundError (acontece, por
    // exemplo, em GET numa action que só aceita POST). Sem separar esse caso do redirect de
    // login, o worker refaz login à toa e o erro real fica escondido atrás de "sessão expirada".
    if (/FileNotFoundError|aspxerrorpath/i.test(location)) {
      const err = new Error(`Treinus route not found (status ${res.status}) — ${method} ${pathname}`);
      err.code = 'TREINUS_ROUTE_NOT_FOUND';
      throw err;
    }

    if (res.status === 302 && new URL(url).pathname === '/Private/Coach/AthleteMacroGrid.aspx'
      && /^\/Private\/Coach\/AthleteMacroNew\.aspx(?:\?|$)/i.test(location)) {
      const err = new Error('Treinus athlete has no macrocycle');
      err.code = 'TREINUS_MACRO_ABSENT';
      throw err;
    }

    if (res.status === 302 || res.status === 401 || /login|Default\.aspx/i.test(location)) {
      markSessionSuspiciousByPath(statePath, 'treinusHttp: auth redirect/401', { status: res.status, url });
      const err = new Error(`Treinus session stale (status ${res.status}) — re-run treinus-login`);
      err.code = 'TREINUS_AUTH_STALE';
      throw err;
    }

    let json = null;
    if (ctype.includes('application/json') || text.startsWith('{') || text.startsWith('[')) {
      try { json = JSON.parse(text); } catch {}
    }
    return { status: res.status, contentType: ctype, json, text };
  }

  return {
    baseUrl,
    get(pathname, opts) { return request('GET', pathname, opts); },
    getHtml(pathname, opts) { return request('GET', pathname, { ...opts, asHtml: true }); },
    post(pathname, body, opts) { return request('POST', pathname, { ...opts, body }); },
    cookieHeader,
  };
}

/**
 * Fetches FunctionalThresholds for an athlete and unwraps into the same
 * shape used by skills/treinus-build-workout.
 */
export async function fetchAthleteThresholdsHttp(client, idAthlete) {
  const r = await client.get(`/Athlete/TrainingZone/GetFunctionalThresholds?idAthlete=${idAthlete}`);
  if (!r.json?.success) throw new Error(`GetFunctionalThresholds falhou: ${r.json?.message || r.text?.slice(0, 300)}`);
  const d = r.json.data;
  const speedMs = d.SpeedThresholds?.Running?.Value;
  if (!speedMs) throw new Error('Atleta sem Speed Threshold (Running) configurado');
  const hr = d.HeartRateThresholds?.Default;
  if (!hr) throw new Error('Atleta sem HR thresholds configurados');
  return {
    raw: r.json,
    thresholds: {
      speedThresholdKmh: +(speedMs * 3.6).toFixed(4),
      hrMax: hr.MaximumHeartRate,
      hrRest: hr.RestHeartRate,
      hrThreshold: hr.Value,
    },
  };
}

/**
 * Detecta se o perfil usa zonas A (A1..A6) ou Z (Z1..Z5).
 */
export function detectZoneModel(zonesByName = {}) {
  const keys = Object.keys(zonesByName);
  if (keys.some((k) => /^Z\d+$/.test(k))) return 'Z';
  if (keys.some((k) => /^A\d+$/.test(k))) return 'A';
  return 'unknown';
}

/**
 * Parseia o JSON embutido em ExercisesPlan.Detail (segmentos editáveis).
 */
export function parseExercisePlanDetail(detailRaw) {
  if (detailRaw == null || detailRaw === '') return null;
  if (typeof detailRaw === 'object') return detailRaw;
  try {
    return JSON.parse(detailRaw);
  } catch {
    return null;
  }
}

function positiveNumber(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function segmentDistanceKm(segment) {
  if (!segment || typeof segment !== 'object') return 0;
  const own = positiveNumber(
    segment.DistanceBoundary?.Estimate
      ?? segment.distance_boundary?.estimate
      ?? segment.DistanceEstimate
      ?? segment.distance_km,
  );
  const children = segment.ExercisePlanSegments
    ?? segment.Segments
    ?? segment.segments
    ?? segment.Steps
    ?? segment.steps
    ?? null;
  const childDistance = Array.isArray(children)
    ? children.reduce((sum, child) => sum + segmentDistanceKm(child), 0)
    : 0;
  const base = own ?? childDistance;
  const repeat = positiveNumber(segment.Repetitions ?? segment.Times ?? segment.times) ?? 1;
  return base * repeat;
}

/** Distância explicitamente materializada no plano; sessão somente temporal retorna null. */
export function plannedDistanceKmFromPlan(plan) {
  const direct = positiveNumber(plan?.Distance);
  if (direct != null) return direct;
  const maximum = positiveNumber(plan?.DistanceMax);
  if (maximum != null) return maximum;
  const detail = parseExercisePlanDetail(plan?.Detail);
  const segments = detail?.ExercisePlanSegments
    ?? detail?.Segments
    ?? detail?.segments
    ?? (Array.isArray(detail) ? detail : null);
  if (!Array.isArray(segments)) return null;
  const distance = segments.reduce((sum, segment) => sum + segmentDistanceKm(segment), 0);
  return distance > 0 ? distance : null;
}

/**
 * Fetches training zones (A1..A6 or Z1..Z5) for an athlete filtered by GenreType (1=Corrida).
 */
export async function fetchAthleteZonesHttp(client, idAthlete, genreType = 1) {
  const r = await client.get(`/Athlete/TrainingZone/GetDTOAthleteProfileTrainingZones?idAthlete=${idAthlete}`);
  if (!r.json?.success) throw new Error(`GetDTOAthleteProfileTrainingZones falhou: ${r.json?.message || r.text?.slice(0, 300)}`);
  const athleteZoneSet = (r.json.data?.AthleteTrainingZones || []).find((z) => z.Genre === genreType);
  const athleteByName = zonesByNameFromDetail(athleteZoneSet?.DetailObject || []);
  if (Object.keys(athleteByName).length) {
    return { raw: r.json, zonesByName: athleteByName, athleteZoneSet, profileDto: r.json.data };
  }

  const list = r.json.data?.TrainingZones || [];
  const zoneSet = list.find((z) => z.GenreType === genreType);
  if (!zoneSet?.DetailObject?.length) throw new Error(`Sem TrainingZones para GenreType=${genreType}`);
  return {
    raw: r.json,
    zonesByName: zonesByNameFromDetail(zoneSet.DetailObject),
    athleteZoneSet,
    profileDto: r.json.data,
  };
}

export function zonesByNameFromDetail(detail) {
  const byName = {};
  for (const z of detail) {
    const name = z.TrainingZoneName || z.Name || '';
    const key = name.split(/[\s-]/)[0].trim().toUpperCase();
    if (!/^[AZ]\d+$/.test(key)) continue;
    const values = z.Values || {};
    byName[key] = {
      ...z,
      Id: z.IdTrainingZoneIntensity ?? z.Id,
      Name: name,
      HRPercentMin: z.HRPercentMin ?? values.HRMinPercentage,
      HRPercentMax: z.HRPercentMax ?? values.HRMaxPercentage,
      SpeedPercentMin: z.SpeedPercentMin ?? values.SpeedMinPercentage,
      SpeedPercentMax: z.SpeedPercentMax ?? values.SpeedMaxPercentage,
    };
  }
  return byName;
}

const VVLT_ZONE_NAME = '%vVLT';

/**
 * Monta o DTO de preview/apply A→Z (%vVLT) reusando FC e vLT atuais do atleta.
 */
export function buildAthleteVvltZoneDto({ profileDto, athleteZoneSet, genreType = 1, thresholds, catalogName = VVLT_ZONE_NAME }) {
  const catalog = (profileDto?.TrainingZones || []).find(
    (z) => z.GenreType === genreType && String(z.Name || '').trim() === catalogName,
  );
  if (!catalog?.IdTrainingZone) {
    throw new Error(`Catálogo ${catalogName} ausente para GenreType=${genreType}`);
  }
  const methods = profileDto?.TrainingZoneMethodTypes || [];
  const hrMethod = methods.find((m) => Number(m.Id) === Number(catalog.HRMethodType));
  const speedMethod = methods.find((m) => Number(m.Id) === Number(catalog.SpeedMethodType));
  const powerMethod = methods.find((m) => Number(m.Id) === Number(catalog.PowerMethodType));

  const hrMax = athleteZoneSet?.HRMax ?? thresholds?.hrMax;
  const hrRest = athleteZoneSet?.HRResting ?? thresholds?.hrRest;
  const hrThreshold = athleteZoneSet?.HRThreshold ?? thresholds?.hrThreshold ?? null;
  const speed = athleteZoneSet?.SpeedThreshold ?? thresholds?.speedThresholdKmh;
  const speedUnit = athleteZoneSet?.SpeedThresholdUnit || 'km/h';
  const idTeam = athleteZoneSet?.IdTeam ?? catalog.IdTeam;
  const idAthlete = athleteZoneSet?.IdAthlete;
  if (!idAthlete) throw new Error('IdAthlete ausente no AthleteTrainingZones');
  if (!Number.isFinite(Number(hrMax)) || !Number.isFinite(Number(hrRest))) {
    throw new Error('FC máx/repouso ausentes — não inventar thresholds');
  }
  if (!Number.isFinite(Number(speed))) {
    throw new Error('Velocidade limiar ausente — não inventar vLT');
  }

  return {
    IdTeam: idTeam,
    IdAthlete: idAthlete,
    IdTrainingZone: catalog.IdTrainingZone,
    Genre: genreType,
    FCMax: Number(hrMax),
    FCResting: Number(hrRest),
    FCThreshold: hrThreshold == null || hrThreshold === '' ? null : Number(hrThreshold),
    Speed: Number(speed),
    SpeedUnit: speedUnit,
    PowerThreshold: athleteZoneSet?.PowerThreshold ?? null,
    HRCalcType: hrMethod?.CalcMethodType ?? null,
    SpeedCalcType: speedMethod?.CalcMethodType ?? null,
    PowerCalcType: powerMethod?.CalcMethodType ?? null,
    ActivityTime: '00:00:00',
    catalogName: catalog.Name,
  };
}

function zoneDtoQuery(dto) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(dto)) {
    if (key === 'catalogName' || key === 'DetailObject') continue;
    params.set(key, value == null ? '' : String(value));
  }
  return params.toString();
}

/** GET preview Z1–Z5 a partir do template %vVLT (não persiste). */
export async function previewAthleteTrainingZoneHttp(client, dto) {
  const r = await client.get(`/Athlete/TrainingZone/GetAthleteTrainingZonePreview?${zoneDtoQuery(dto)}`);
  if (!r.json?.success) {
    throw new Error(`GetAthleteTrainingZonePreview falhou: ${r.json?.message || r.text?.slice(0, 300)}`);
  }
  if (!Array.isArray(r.json.data)) {
    throw new Error('GetAthleteTrainingZonePreview sem DetailObject array');
  }
  return { raw: r.json, detailObject: r.json.data, zonesByName: zonesByNameFromDetail(r.json.data) };
}

/** POST aplica zona de treino do atleta (equivale ao botão Aplicar). */
export async function updateAthleteTrainingZoneHttp(client, payload) {
  const body = { ...payload };
  delete body.catalogName;
  const r = await client.post('/Athlete/TrainingZone/UpdateAthleteTrainingZone', body);
  if (r.status !== 200) throw new Error(`UpdateAthleteTrainingZone HTTP ${r.status}: ${r.text?.slice(0, 300)}`);
  if (!r.json?.success) {
    throw new Error(`UpdateAthleteTrainingZone rejeitou: ${r.json?.message || r.text?.slice(0, 300)}`);
  }
  return r.json;
}

/**
 * Fetches the rich analysis JSON for a completed exercise.
 */
export async function fetchExerciseAnalysisHttp(client, { idTeam, idAthlete, idExerciseDone }) {
  const r = await client.get(
    `/Athlete/ExerciseSheet/Done/ExerciseAnalysis?idTeam=${idTeam}&idAthlete=${idAthlete}&idExerciseDone=${idExerciseDone}`,
  );
  if (r.status !== 200) throw new Error(`ExerciseAnalysis HTTP ${r.status}`);
  if (!r.json) throw new Error(`ExerciseAnalysis não retornou JSON (ctype=${r.contentType})`);
  return r.json;
}

export async function fetchExerciseTemplatesHttp(client, { teamToken }) {
  if (!teamToken) throw new Error('fetchExerciseTemplatesHttp: teamToken required');
  const endpoint = `/Athlete/ExerciseSheet/ExerciseTemplates?lastupdate=${encodeURIComponent(Date.now())}&id=${encodeTreinusTokenOnce(teamToken)}`;
  const r = await client.getHtml(endpoint);
  if (r.status !== 200) throw new Error(`ExerciseTemplates HTTP ${r.status}: ${r.text?.slice(0, 300)}`);
  if (!/exerciseSheetExerciseTemplates/.test(r.text || '')) {
    throw new Error(`ExerciseTemplates não retornou catálogo esperado (bytes=${String(r.text || '').length})`);
  }
  return { text: r.text, endpoint };
}

/**
 * POST dry-run: computa TSI/IS/Distância sem persistir.
 * Mesmo schema do Save.
 */
export async function postExerciseSummaryHttp(client, payload, { logger } = {}) {
  const endpoint = '/Athlete/ExerciseSegmented/ExerciseSummary';
  logTreinusPostRequest(logger, endpoint, payload);
  const r = await client.post(endpoint, payload);
  logTreinusPostResponse(logger, endpoint, r);
  if (r.status !== 200) throw new Error(`ExerciseSummary HTTP ${r.status}: ${r.text?.slice(0, 300)}`);
  if (!r.json) throw new Error(`ExerciseSummary não retornou JSON (ctype=${r.contentType})`);
  if (!r.json.success) throw new Error(`ExerciseSummary rejeitou payload: ${r.json.message || r.text?.slice(0, 300)}`);
  return r.json;
}

const WEEKDAY_PT = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];

function buildCommentSubject(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const wd = WEEKDAY_PT[dt.getUTCDay()];
  return `Comentário do treino realizado, ${wd}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

/**
 * Posta comentário pelo contrato atual da tela Coach/Feedback.
 * idUserTo = id numérico do USER do atleta (distinto de idAthlete).
 */
export async function postCommentHttp(client, {
  idAthlete,
  idExercise,
  exerciseDoneId,
  idUserTo,
  date,
  message,
  subject,
  isPlan,
  isDone = true,
}) {
  if (!idAthlete || !idExercise || !idUserTo || !date || !message) {
    throw new Error('postCommentHttp: idAthlete, idExercise, idUserTo, date, message obrigatórios');
  }
  const planned = isPlan
    ?? (exerciseDoneId ? String(idExercise) !== String(exerciseDoneId) : true);
  const sent = await client.post('/Coach/FeedbackFollowUp/SaveComment', {
    subject: subject || buildCommentSubject(date),
    comment: message,
    idUserTo,
    idAthlete,
    isPlan: planned,
    isDone,
    idExercise,
  });
  if (sent.status !== 200 || sent.json?.success === false) {
    throw new Error(
      `SaveComment falhou: status=${sent.status} `
      + `msg=${sent.json?.message || sent.text?.slice(0, 300)}`,
    );
  }
  return { sent: sent.json };
}

export { buildCommentSubject };

/**
 * Resolve um user token (IdUser criptografado, ex: "inI5fmmjFq0%3d") para o
 * sheet token (IdAthlete criptografado, ex: "z4XlvA3A1Kk%3d") via scrape de 1
 * página HTML — o perfil tem link pra ExerciseSheet/Index.
 */
export async function resolveSheetTokenHttp(client, userToken) {
  if (!userToken) throw new Error('resolveSheetTokenHttp: userToken required');
  const path = `/User/Profile/Index?GoBackURL=%2fAdmin%2fAthlete%2fIndex&IdUser=${encodeTreinusTokenOnce(userToken)}`;
  const r = await client.getHtml(path);
  if (r.status !== 200) throw new Error(`User/Profile/Index HTTP ${r.status}`);
  const m = r.text.match(/\/Athlete\/ExerciseSheet\/Index\?IdAthlete=([^"'&]+)/);
  if (!m) throw new Error(`Não encontrei ExerciseSheet link no UserProfile (userToken=${userToken})`);
  return m[1];
}

/**
 * Busca o blob de dados da planilha do atleta (GET /Athlete/ExerciseSheet/Index HTML)
 * e decodifica o Base64 JSON embutido no `TRSExerciseSheetControllerJS({ data: ... })`.
 *
 * Retorna a árvore completa: Athlete, PeriodizationView (ExercisesPlan, ExercisesDone,
 * Macros, Micros, Weeks, Events), Permissions.
 */
export async function fetchSheetDataHttp(client, { sheetToken, date }) {
  if (!sheetToken) throw new Error('fetchSheetDataHttp: sheetToken required');
  if (!date) throw new Error('fetchSheetDataHttp: date required (YYYY-MM-DD)');
  const encodedSheetToken = encodeTreinusTokenOnce(sheetToken);
  const r = await client.getHtml(`/Athlete/ExerciseSheet/Index?IdAthlete=${encodedSheetToken}&Date=${date}`);
  if (r.status !== 200) throw new Error(`ExerciseSheet/Index HTTP ${r.status}`);
  const m = r.text.match(/TRSExerciseSheetControllerJS\(\{[\s\S]*?data:\s*"([A-Za-z0-9+/=]+)"/);
  if (!m) throw new Error(`Não achei blob data: no HTML da planilha (bytes=${r.text.length})`);
  const b64 = m[1];
  const raw = Buffer.from(b64, 'base64').toString('utf-8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Falha parse JSON do blob base64: ${err.message}`);
  }
}

/**
 * Lista as execuções da janela por HTTP:
 * - userToken: token URL-encoded do usuário (armazenado hoje em treinus_athlete_profiles.id)
 * - startIso/endIso: janela YYYY-MM-DD
 * - genre: 'corrida' | ... (filtro sobre GenreName; default 'corrida')
 *
 * Retorna { idAthleteNumeric, idUserTo, items, coverage } com items no mesmo shape:
 *   { date, idExercise, exerciseDoneId, genre, exerciseTypeName, isCommentedByAthlete, athleteComment }
 *
 * A leitura usa âncoras sobrepostas: uma request só devolve o bloco do macrociclo da âncora, não
 * a janela pedida. Ver `fetchSheetDataWindowHttp`.
 */
export function normalizeAthleteCommentText(value) {
  const text = String(value ?? '').trim();
  return text || null;
}

/**
 * Passo entre âncoras da planilha. A pesquisa de 90 dias usou cinco âncoras separadas por 14 a 28
 * dias (docs/pesquisa-bonatto/METODOLOGIA.md); 28 é o maior passo que ainda garante sobreposição
 * dentro de um macrociclo curto, e é o que mantém o número de requests baixo.
 */
const SHEET_ANCHOR_STEP_DAYS = 28;

export function sheetAnchorsFor(startIso, endIso) {
  const anchors = [];
  let cursor = startIso;
  while (cursor < endIso) {
    anchors.push(cursor);
    cursor = addDaysIso(cursor, SHEET_ANCHOR_STEP_DAYS);
  }
  anchors.push(endIso);
  return [...new Set(anchors)];
}

function isoDateOf(value) {
  if (value == null || value === '') return null;
  const raw = String(value).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
}

/** Dedup por id próprio. Linha sem id conhecido cai no corpo serializado, que ainda dedupa. */
function mergeRowsById(target, rows, idKeys) {
  for (const row of rows || []) {
    if (!row || typeof row !== 'object') continue;
    const id = idKeys.map((key) => row[key]).find((value) => value != null);
    target.set(id != null ? String(id) : JSON.stringify(row), row);
  }
}

/**
 * Intervalo que o servidor de fato devolveu para uma âncora.
 *
 * As linhas de periodização são a medida boa: descrevem a estrutura mesmo onde não há treino. Só
 * quando elas faltam a medida cai para as datas dos exercícios, e aí o período sem treino fica
 * indistinguível de período não devolvido — por isso `basis` sai junto.
 */
function blobSpan(data) {
  const pv = data?.PeriodizationView || {};
  const bounds = [];
  for (const row of [...(pv.Micros || []), ...(pv.Weeks || []), ...(pv.Macros || [])]) {
    if (!row || typeof row !== 'object') continue;
    const start = isoDateOf(row.StartDate ?? row.Start ?? row.DataInicio);
    const end = isoDateOf(row.EndDate ?? row.Finish ?? row.End ?? row.DataFim);
    if (start && end) bounds.push([start, end]);
  }
  if (bounds.length) {
    return {
      start: bounds.reduce((min, [start]) => (start < min ? start : min), bounds[0][0]),
      end: bounds.reduce((max, [, end]) => (end > max ? end : max), bounds[0][1]),
      basis: 'periodization_rows',
    };
  }
  const dates = [...(pv.ExercisesPlan || []), ...(pv.ExercisesDone || [])]
    .map((row) => isoDateOf(row?.Date))
    .filter(Boolean)
    .sort();
  if (!dates.length) return null;
  return { start: dates[0], end: dates.at(-1), basis: 'exercise_dates' };
}

function coverageGaps(spans, startIso, endIso) {
  const gaps = [];
  let cursor = startIso;
  for (const span of [...spans].sort((a, b) => a.start.localeCompare(b.start))) {
    if (span.end < cursor) continue;
    if (span.start > cursor) gaps.push({ from: cursor, to: addDaysIso(span.start, -1) });
    cursor = addDaysIso(span.end, 1);
    if (cursor > endIso) break;
  }
  if (cursor <= endIso) gaps.push({ from: cursor, to: endIso });
  return gaps.filter((gap) => gap.from <= endIso).map((gap) => ({
    from: gap.from,
    to: gap.to > endIso ? endIso : gap.to,
  }));
}

/**
 * Lê a planilha cobrindo [startIso, endIso] de verdade.
 *
 * A planilha devolve o bloco do macrociclo que contém a data-âncora, e NÃO a janela pedida — o
 * comentário antigo em `extractIdsHttp` afirmava o contrário. Ancorada só em `startIso`, uma
 * janela que cruza fronteira de macro perde tudo depois do `Finish` daquele bloco, que é
 * justamente o passado recente do atleta. Âncoras sobrepostas e dedup por `IdExercise` é a mesma
 * estratégia que a pesquisa de 90 dias precisou usar.
 *
 * `coverage.gaps` é o que a janela pedida não conseguiu cobrir. Lacuna é para ser lida, não
 * engolida: quem consome decide se ainda pode prescrever.
 */
export async function fetchSheetDataWindowHttp(client, { sheetToken, startIso, endIso }) {
  if (!sheetToken) throw new Error('fetchSheetDataWindowHttp: sheetToken required');
  if (!startIso || !endIso) throw new Error('fetchSheetDataWindowHttp: startIso and endIso required (YYYY-MM-DD)');
  const anchors = sheetAnchorsFor(startIso, endIso);
  const plans = new Map();
  const dones = new Map();
  const micros = new Map();
  const weeks = new Map();
  const macros = new Map();
  const events = new Map();
  const spans = [];
  let athlete = null;
  let permissions = null;

  for (const anchor of anchors) {
    const blob = await fetchSheetDataHttp(client, { sheetToken, date: anchor });
    const pv = blob?.PeriodizationView || {};
    if (!athlete && blob?.Athlete) athlete = blob.Athlete;
    if (!permissions && blob?.Permissions) permissions = blob.Permissions;
    mergeRowsById(plans, pv.ExercisesPlan, ['IdExercise']);
    mergeRowsById(dones, pv.ExercisesDone, ['IdExercise']);
    mergeRowsById(micros, pv.Micros, ['IdMicro', 'Id']);
    mergeRowsById(weeks, pv.Weeks, ['IdWeek', 'Id']);
    mergeRowsById(macros, pv.Macros, ['IdMacro', 'Id']);
    mergeRowsById(events, pv.Events, ['IdEvent', 'Id']);
    const span = blobSpan(blob);
    if (span) spans.push(span);
  }

  const gaps = coverageGaps(spans, startIso, endIso);
  return {
    data: {
      Athlete: athlete || {},
      Permissions: permissions || null,
      PeriodizationView: {
        ExercisesPlan: [...plans.values()],
        ExercisesDone: [...dones.values()],
        Micros: [...micros.values()],
        Weeks: [...weeks.values()],
        Macros: [...macros.values()],
        Events: [...events.values()],
      },
    },
    coverage: {
      anchors_used: anchors,
      window_requested: { start: startIso, end: endIso },
      window_covered: spans.length
        ? {
          start: spans.reduce((min, span) => (span.start < min ? span.start : min), spans[0].start),
          end: spans.reduce((max, span) => (span.end > max ? span.end : max), spans[0].end),
        }
        : null,
      coverage_basis: spans[0]?.basis || null,
      gaps,
    },
  };
}

export async function extractIdsHttp(client, { userToken, sheetToken, startIso, endIso, genreName = 'Corrida' }) {
  if (!sheetToken && !userToken) throw new Error('extractIdsHttp: sheetToken ou userToken required');
  if (!startIso || !endIso) throw new Error('extractIdsHttp: startIso and endIso required (YYYY-MM-DD)');
  const resolvedSheetToken = sheetToken || (await resolveSheetTokenHttp(client, userToken));
  const { data, coverage } = await fetchSheetDataWindowHttp(client, {
    sheetToken: resolvedSheetToken,
    startIso,
    endIso,
  });
  const athlete = data.Athlete || {};
  const pv = data.PeriodizationView || {};
  const plans = pv.ExercisesPlan || [];
  const dones = pv.ExercisesDone || [];

  // Index plans by IdExercise pra lookup O(1)
  const planById = new Map();
  for (const p of plans) {
    if (p.IdExercise != null) planById.set(String(p.IdExercise), p);
  }

  const plannedItems = plans.flatMap((plan) => {
    const plannedDate = isoDateOf(plan.Date);
    if (!plannedDate || plannedDate < startIso || plannedDate > endIso) return [];
    if (genreName && plan.GenreName
      && plan.GenreName.toLowerCase() !== genreName.toLowerCase()) return [];
    return [{
      idExercise: plan.IdExercise != null ? String(plan.IdExercise) : null,
      plannedDate,
      genreName: plan.GenreName || null,
      typeName: plan.TypeName || null,
      plannedKm: plannedDistanceKmFromPlan(plan),
    }];
  }).sort((left, right) => (
    left.plannedDate.localeCompare(right.plannedDate)
      || String(left.idExercise || '').localeCompare(String(right.idExercise || ''))
  ));

  // Agrupa múltiplos DONES no mesmo dia+plano (treino mesclado no UI como
  // "Análise consolidada"). Ex: atleta fez 2km aquecimento + 8km corrida na esteira,
  // ambos apontando pro mesmo IdExercisePlan.
  const groups = new Map();
  for (const d of dones) {
    const dateStr = String(d.Date || '').slice(0, 10);
    if (!dateStr || dateStr < startIso || dateStr > endIso) continue;
    if (genreName && d.GenreName && d.GenreName.toLowerCase() !== genreName.toLowerCase()) continue;
    // Quando há plano, idExercise = IdExercisePlan;
    // quando não há, usa o próprio IdExercise do DONE (treino livre).
    const planIdExercise = d.IdExercisePlan;
    const idExerciseEffective = String(planIdExercise ?? d.IdExercise);
    const groupKey = `${dateStr}|${idExerciseEffective}`;
    const doneEntry = { id: String(d.IdExercise), start: String(d.Start || d.Date || '') };
    if (!groups.has(groupKey)) {
      const plan = planIdExercise != null ? planById.get(String(planIdExercise)) : null;
      const plannedDate = plan ? String(plan.Date || '').slice(0, 10) : null;
      groups.set(groupKey, {
        date: dateStr,
        idExercise: idExerciseEffective,
        genre: (d.GenreName || '').toLowerCase(),
        exerciseTypeName: plan?.TypeName || null,
        plannedDate,
        wasRescheduled: Boolean(plannedDate && plannedDate !== dateStr),
        isCommentedByAthlete: false,
        athleteComment: null,
        _doneEntries: [],
      });
    }
    const g = groups.get(groupKey);
    g._doneEntries.push(doneEntry);
    const athleteComment = normalizeAthleteCommentText(d.Comment);
    if (athleteComment && !g.athleteComment) g.athleteComment = athleteComment;
    g.isCommentedByAthlete =
      g.isCommentedByAthlete || Boolean(d.IsCommented) || Boolean(athleteComment);
  }

  const items = [];
  for (const g of groups.values()) {
    g._doneEntries.sort((a, b) => a.start.localeCompare(b.start));
    const doneIds = g._doneEntries.map((e) => e.id);
    items.push({
      date: g.date,
      idExercise: g.idExercise,
      exerciseDoneId: doneIds[0],
      doneIds,
      isMerged: doneIds.length > 1,
      genre: g.genre,
      exerciseTypeName: g.exerciseTypeName,
      isCommentedByAthlete: g.isCommentedByAthlete,
      athleteComment: g.athleteComment,
      plannedDate: g.plannedDate,
      wasRescheduled: g.wasRescheduled,
    });
  }
  items.sort((a, b) => a.date.localeCompare(b.date));

  return {
    idAthleteNumeric: athlete.IdAthlete ? String(athlete.IdAthlete) : null,
    idUserTo: athlete.IdUser || null,
    idTeam: athlete.IdTeam || null,
    athleteName: athlete.Name || null,
    sheetToken: resolvedSheetToken,
    items,
    plannedItems,
    coverage,
  };
}

/**
 * Lista treinos já PRESCRITOS (ExercisesPlan) dentro da janela [startIso, endIso].
 * Usa o mesmo blob da planilha que extractIdsHttp, mas filtra plans ao invés de dones.
 *
 * Útil antes de sobrescrever: "essa semana/janela já tem treino montado?"
 *
 *   genreName: filtro case-insensitive sobre GenreName (ex: 'Corrida'). null = todos.
 */
export async function fetchPlannedWorkoutsHttp(client, {
  userToken,
  sheetToken,
  startIso,
  endIso,
  genreName = null,
  includeDetail = false,
}) {
  if (!sheetToken && !userToken) throw new Error('fetchPlannedWorkoutsHttp: sheetToken ou userToken required');
  if (!startIso || !endIso) throw new Error('fetchPlannedWorkoutsHttp: startIso and endIso required (YYYY-MM-DD)');
  const resolvedSheetToken = sheetToken || (await resolveSheetTokenHttp(client, userToken));
  const { data, coverage } = await fetchSheetDataWindowHttp(client, {
    sheetToken: resolvedSheetToken,
    startIso,
    endIso,
  });
  const athlete = data.Athlete || {};
  const plans = data.PeriodizationView?.ExercisesPlan || [];
  const items = [];
  for (const p of plans) {
    const dateStr = String(p.Date || '').slice(0, 10);
    if (!dateStr || dateStr < startIso || dateStr > endIso) continue;
    if (genreName && p.GenreName && p.GenreName.toLowerCase() !== genreName.toLowerCase()) continue;
    const item = {
      date: dateStr,
      idExercise: p.IdExercise != null ? String(p.IdExercise) : null,
      order: Number(p.Order),
      typeName: p.TypeName || null,
      genreName: p.GenreName || null,
      briefing: (p.Briefing || '').toString(),
    };
    if (includeDetail) {
      item.rawPlan = p;
      item.detail = parseExercisePlanDetail(p.Detail);
    }
    items.push(item);
  }
  items.sort((a, b) => a.date.localeCompare(b.date));
  return {
    sheetToken: resolvedSheetToken,
    idAthleteNumeric: athlete.IdAthlete ? String(athlete.IdAthlete) : null,
    athleteName: athlete.Name || null,
    items,
    coverage,
  };
}

const TRAVA_DE_LOGIN_MS = 3 * 60 * 1000;

// Dois comandos com a sessão vencida ao mesmo tempo logariam duas vezes no mesmo arquivo; o segundo
// espera a trava e reaproveita a sessão que o primeiro gravou.
async function comTravaDeLogin(statePath, fn) {
  const trava = `${statePath}.login.lock`;
  const { openSync, closeSync, statSync, unlinkSync } = await import('node:fs');
  const inicio = Date.now();
  let esperou = false;
  for (;;) {
    try {
      closeSync(openSync(trava, 'wx'));
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const idade = (() => { try { return Date.now() - statSync(trava).mtimeMs; } catch { return 0; } })();
      if (idade > TRAVA_DE_LOGIN_MS || Date.now() - inicio > TRAVA_DE_LOGIN_MS) {
        try { unlinkSync(trava); } catch { /* outro processo já tirou */ }
        continue;
      }
      esperou = true;
      await sleep(500);
    }
  }
  try {
    return await fn(esperou);
  } finally {
    try { unlinkSync(trava); } catch { /* já removida */ }
  }
}

function falhaDeLogin(mensagem, cause) {
  const err = new Error(`Login automático do Treinus falhou: ${mensagem}`, { cause });
  err.code = 'TREINUS_RELOGIN_FAILED';
  return err;
}

/**
 * Valida se a sessão armazenada ainda está viva via HTTP (sem browser).
 * Bate em /Athlete/ExerciseSheet/Athletes (JSON barato, idempotente).
 * Sessão vencida: loga sozinho (navegador headless, usuário e senha do .env) e grava no mesmo arquivo.
 * allowRelogin=false só em diagnóstico que não pode abrir navegador.
 */
export async function ensureTreinusHttpSession({
  profileId,
  statePath,
  credentials,
  logger,
  allowRelogin = true,
  forceRelogin = false,
  deps = {},
} = {}) {
  if (!statePath) throw new Error('ensureTreinusHttpSession: statePath required');
  const { hasStoredSessionAtPath } = await import('./sessionManager.js');

  const login = deps.login ?? (async () => {
    const { treinusLogin } = await import('../skills/treinus-login/index.js');
    await treinusLogin({ statePath, credentials, profileId, force: true });
  });

  const probe = deps.probe ?? (async () => {
    try {
      const client = createTreinusHttpClient({ statePath });
      const r = await client.get('/Athlete/ExerciseSheet/Athletes');
      if (r.status === 200 && r.json?.success) return client;
      return null;
    } catch (err) {
      if (err.code === 'TREINUS_AUTH_STALE') return null;
      throw err;
    }
  });

  async function relogin() {
    if (!allowRelogin) {
      const err = new Error('Treinus HTTP session unavailable and browser relogin disabled');
      err.code = 'TREINUS_BROWSER_RELOGIN_DISABLED';
      throw err;
    }
    return comTravaDeLogin(statePath, async (esperou) => {
      if (esperou && !forceRelogin) {
        const renovada = await probe();
        if (renovada) return renovada;
      }
      logger?.warn?.('Treinus: logando de novo.');
      try {
        await login();
      } catch (err) {
        throw falhaDeLogin(err.message, err);
      }
      const client = await probe();
      if (!client) throw falhaDeLogin('o login rodou, mas o Treinus continua recusando a sessão');
      return client;
    });
  }

  if (!forceRelogin && hasStoredSessionAtPath(statePath)) {
    const client = await probe();
    if (client) {
      logger?.info?.('Treinus HTTP session valid.');
      return client;
    }
    logger?.warn?.('Treinus HTTP session stale — re-logging in.');
  }

  return relogin();
}

/**
 * POST persistente. Cria (IdExercise=0) ou edita (IdExercise>0).
 * USAR COM CUIDADO — grava treino de verdade.
 */
export async function saveExerciseSegmentedHttp(client, payload, { logger } = {}) {
  const endpoint = '/Athlete/ExerciseSegmented/Save';
  logTreinusPostRequest(logger, endpoint, payload);
  const r = await client.post(endpoint, payload);
  logTreinusPostResponse(logger, endpoint, r);
  if (r.status !== 200) throw new Error(`Save HTTP ${r.status}: ${r.text?.slice(0, 300)}`);
  if (!r.json) throw new Error(`Save não retornou JSON (ctype=${r.contentType})`);
  if (!r.json.success) throw new Error(`Save rejeitou payload: ${r.json.message || r.text?.slice(0, 300)}`);
  return r.json;
}

export async function deleteExercisePlanHttp(client, { idAthlete, idExercise }, { logger } = {}) {
  const endpoint = '/athlete/exercise/plan/delete';
  logger?.info?.('Treinus HTTP request', { endpoint, idAthlete, idExercise });
  const r = await client.post(endpoint, { idAthlete: Number(idAthlete), idExercise: Number(idExercise) });
  logger?.info?.('Treinus HTTP response', {
    endpoint,
    status: r.status,
    success: r.json?.success ?? null,
    message: r.json?.message ?? null,
  });
  if (r.status !== 200) throw new Error(`Delete plan HTTP ${r.status}: ${r.text?.slice(0, 300)}`);
  if (!r.json?.success) throw new Error(`Delete plan rejeitou: ${r.json?.message || r.text?.slice(0, 300)}`);
  return r.json;
}

function summarizeExerciseSegmentedPayload(payload = {}) {
  return {
    idTeam: payload.IdTeam ?? null,
    idAthlete: payload.IdAthlete ?? null,
    idExercise: payload.IdExercise ?? null,
    date: payload.Date ?? null,
    genre: payload.Genre ?? null,
    type: payload.Type ?? null,
    order: payload.Order ?? null,
    briefingChars: String(payload.Briefing || '').length,
    segments: Array.isArray(payload.Segments) ? payload.Segments.length : 0,
  };
}

function summarizeTreinusResponse(r = {}) {
  const data = r.json?.data;
  return {
    success: r.json?.success ?? null,
    message: r.json?.message ?? null,
    idExercise: data?.IdExercise ?? data?.idExercise ?? null,
    tsi: data?.TSI ?? null,
    is: data?.IS ?? null,
    textPreview: r.json ? null : String(r.text || '').slice(0, 240),
  };
}

function logTreinusPostRequest(logger, endpoint, payload) {
  logger?.info?.('Treinus HTTP request', {
    endpoint,
    payload: summarizeExerciseSegmentedPayload(payload),
  });
}

function logTreinusPostResponse(logger, endpoint, response) {
  logger?.info?.('Treinus HTTP response', {
    endpoint,
    status: response?.status ?? null,
    response: summarizeTreinusResponse(response),
  });
}
