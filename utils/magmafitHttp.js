// Cliente HTTP do MagmaFit (api.magmafit.com.br). Contrato e achados em
// docs/agent/api-map/magmafit.md. O login é sem senha: o código chega no e-mail da conta.
// Desde dez/2026 a API só aceita a sessão OAuth do app: toda chamada leva X-Client-Id e
// X-Client-Platform, o token de acesso tem `sid` e vida curta, e o refresh token o renova em
// POST /connect/token. O JWT antigo (sem `sid`) dá 401 e não migra mais. A sessão fica em
// state/<profile>-magmafit-state.json (fora do git) e é regravada a cada renovação.
import fs from 'node:fs';

import { getStatePath, readSessionState } from './sessionManager.js';

export const MAGMAFIT_API = 'https://api.magmafit.com.br';
export const ZERO_ID = '00000000-0000-0000-0000-000000000000';
const accountEmail = () => {
  if (!process.env.MAGMAFIT_EMAIL) throw new Error('MAGMAFIT_EMAIL ausente no .env');
  return process.env.MAGMAFIT_EMAIL;
};
const CLIENT_ID = 'magmafit-app';
const CLIENT_HEADERS = { 'X-Client-Id': CLIENT_ID, 'X-Client-Platform': 'web' };
const RENOVA_ANTES_MS = 60_000;
const LOGIN_DE_NOVO = 'rode `npm run motor:forca -- magmafit-login` e depois `--codigo=<código do e-mail>`';

// GET com 5xx repete: o MagmaFit devolve 500 de vez em quando numa leitura que passa logo depois.
async function call(method, path, opts = {}, tentativa = 1) {
  try {
    return await callOnce(method, path, opts);
  } catch (error) {
    if (method !== 'GET' || !(error.status >= 500) || tentativa >= 3) throw error;
    await new Promise((resolve) => setTimeout(resolve, 1500 * tentativa));
    return call(method, path, opts, tentativa + 1);
  }
}

async function callOnce(method, path, { token, body, form } = {}) {
  const res = await fetch(`${MAGMAFIT_API}${path}`, {
    method,
    headers: {
      ...CLIENT_HEADERS,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(form === undefined ? {} : { 'Content-Type': 'application/x-www-form-urlencoded' }),
    },
    body: form !== undefined ? new URLSearchParams(form).toString() : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // corpo vazio ou texto puro (DeleteById devolve "")
  }
  if (!res.ok) {
    const detalhe = data?.Message ?? data?.error_description ?? data?.error;
    const error = new Error(`MagmaFit ${method} ${path} → ${res.status}${detalhe ? `: ${detalhe}` : ''}`);
    error.status = res.status;
    error.oauthError = data?.error;
    throw error;
  }
  return { status: res.status, data };
}

function erroDeSessao(mensagem) {
  return Object.assign(new Error(mensagem), { status: 401 });
}

function tokenClaims(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

function idDoTreinador(claims, user) {
  return JSON.parse(claims.ApplicationUser || '{}').Id ?? user?.Id ?? user?.IdUser ?? null;
}

function gravarSessao(statePath, sessao) {
  fs.writeFileSync(statePath, JSON.stringify(sessao), { mode: 0o600 });
}

// Trava entre processos (cron e agente na mesma VPS) para dois não gastarem o mesmo refresh token.
async function comTrava(trava, fn) {
  for (let espera = 0; ; espera += 200) {
    try {
      fs.closeSync(fs.openSync(trava, 'wx'));
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const idade = (() => { try { return Date.now() - fs.statSync(trava).mtimeMs; } catch { return 0; } })();
      if (idade > 30_000 || espera > 30_000) fs.rmSync(trava, { force: true });
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(trava, { force: true });
  }
}

// O login e o /connect/token devolvem o mesmo par em formatos diferentes (Pascal x snake).
function sessaoDaResposta({ email, accessToken, refreshToken, user, anterior = {} }) {
  if (!accessToken) throw new Error('MagmaFit não devolveu token de acesso');
  const claims = tokenClaims(accessToken);
  if (!claims.sid || !refreshToken) {
    throw new Error(`MagmaFit devolveu sessão antiga (sid: ${Boolean(claims.sid)}, refresh token: ${Boolean(refreshToken)}); a API recusa esse formato`);
  }
  return {
    email,
    token: accessToken,
    refresh_token: refreshToken,
    expires_at: new Date(claims.exp * 1000).toISOString(),
    user_id: idDoTreinador(claims, user) ?? anterior.user_id ?? null,
  };
}

export async function requestMagmafitCode({ email = accountEmail() } = {}) {
  await call('POST', '/api/Account/SendOtpCode', { body: { Email: email } });
  return { ok: true, sent_to: email };
}

export async function loginMagmafit({ profileId, code, email = accountEmail() }) {
  const { data } = await call('POST', '/api/Account/login', { body: { Email: email, OtpCode: String(code).trim() } });
  if (!data?.AccessToken) throw new Error(`Login MagmaFit sem token na resposta (campos: ${Object.keys(data || {}).join(', ')})`);
  const sessao = sessaoDaResposta({ email, accessToken: data.AccessToken, refreshToken: data.RefreshToken, user: data.User });
  gravarSessao(getStatePath('magmafit', profileId), sessao);
  return { ok: true, email, renova_sozinho: true };
}

export function createMagmafitClient({ profileId }) {
  const statePath = getStatePath('magmafit', profileId);
  let sessao = readSessionState(statePath);
  if (!sessao?.token) throw erroDeSessao(`Sem sessão MagmaFit: ${LOGIN_DE_NOVO}`);
  if (!sessao.refresh_token || !tokenClaims(sessao.token).sid) {
    throw erroDeSessao(`Sessão MagmaFit no formato antigo, que a API recusa desde dez/2026: ${LOGIN_DE_NOVO}`);
  }
  let renovando = null;

  function renovar() {
    renovando ??= comTrava(`${statePath}.refresh.lock`, async () => {
      // Outro processo pode ter renovado antes: o refresh token gira e o antigo morre.
      const noDisco = readSessionState(statePath);
      if (noDisco?.token && noDisco.token !== sessao.token && Date.parse(noDisco.expires_at) - RENOVA_ANTES_MS > Date.now()) {
        sessao = noDisco;
        return;
      }
      let data;
      try {
        ({ data } = await call('POST', '/connect/token', {
          form: { grant_type: 'refresh_token', refresh_token: sessao.refresh_token, client_id: CLIENT_ID },
        }));
      } catch (error) {
        if (error.status === 400 || error.status === 401) {
          throw erroDeSessao(`Sessão MagmaFit encerrada pelo servidor (${error.message}): ${LOGIN_DE_NOVO}`);
        }
        throw error;
      }
      sessao = sessaoDaResposta({
        email: sessao.email,
        accessToken: data.access_token,
        refreshToken: data.refresh_token ?? sessao.refresh_token,
        user: data.user,
        anterior: sessao,
      });
      gravarSessao(statePath, sessao);
    }).finally(() => {
      renovando = null;
    });
    return renovando;
  }

  async function tokenValido() {
    if (Date.parse(sessao.expires_at) - RENOVA_ANTES_MS <= Date.now()) await renovar();
    return sessao.token;
  }

  async function pedir(method, path, body) {
    const token = await tokenValido();
    try {
      return (await call(method, path, { token, body })).data;
    } catch (error) {
      if (error.status !== 401) throw error;
      if (sessao.token === token) await renovar();
      return (await call(method, path, { token: sessao.token, body })).data;
    }
  }

  const userId = sessao.user_id ?? idDoTreinador(tokenClaims(sessao.token));
  const get = (path) => pedir('GET', path);
  const post = (path, body) => pedir('POST', path, body);
  const del = (path) => pedir('DELETE', path);

  // Listas paginadas OData: { Data, PageNumber, TotalPages }.
  async function all(path) {
    const out = [];
    for (let page = 1; ; page += 1) {
      const sep = path.includes('?') ? '&' : '?';
      const res = await get(`${path}${sep}PageSize=200&PageNumber=${page}`);
      out.push(...(res.Data ?? []));
      if (!res.TotalPages || page >= res.TotalPages) return out;
    }
  }

  return {
    userId,
    get,
    post,
    all,
    student: (trainerStudentId) => get(`/api/Trainer/GetMyStudentById/${trainerStudentId}`),
    studentPlans: async (trainerStudentId) => {
      const res = await get(`/api/TrainingPlan/GetStudentTrainingPlans/${trainerStudentId}?PageSize=100&$orderby=StartDate desc`);
      return res.Data ?? res;
    },
    plan: (id) => get(`/api/TrainingPlan/GetStudentTrainingPlanById/${id}`),
    savePlan: (plan) => post('/api/TrainingPlan/Save', plan),
    deletePlan: (id) => del(`/api/TrainingPlan/DeleteById/${id}`),
    // Só os exercícios que a equipe subiu (IsOfferedByApp false): regra do coach desde 2026-11-26,
    // os do catálogo do app não entram na prescrição. Nome é a chave.
    exercises: () => all('/api/Exercise/GetAllByUserId/?$filter=IsOfferedByApp eq false&$orderby=Name'),
    setMethods: async () => (await get(`/api/ExerciseSetMethod/GetAll?PageSize=99&userId=${userId}`)).Data,
    goals: async () => (await get(`/api/TrainingGoal/GetAll?PageSize=99&userId=${userId}`)).Data,
  };
}
