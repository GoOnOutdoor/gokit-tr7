// Cliente HTTP do MagmaFit (api.magmafit.com.br). Contrato e achados em
// docs/agent/api-map/magmafit.md. O login é sem senha: o código chega no e-mail da conta e o
// JWT devolvido vale cerca de 1 ano; fica em state/<profile>-magmafit-state.json (fora do git).
import fs from 'node:fs';

import { getStatePath, readSessionState } from './sessionManager.js';

export const MAGMAFIT_API = 'https://api.magmafit.com.br';
export const ZERO_ID = '00000000-0000-0000-0000-000000000000';
const accountEmail = () => {
  if (!process.env.MAGMAFIT_EMAIL) throw new Error('MAGMAFIT_EMAIL ausente no .env');
  return process.env.MAGMAFIT_EMAIL;
};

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

async function callOnce(method, path, { token, body } = {}) {
  const res = await fetch(`${MAGMAFIT_API}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // corpo vazio ou texto puro (DeleteById devolve "")
  }
  if (!res.ok) {
    const error = new Error(`MagmaFit ${method} ${path} → ${res.status}${data?.Message ? `: ${data.Message}` : ''}`);
    error.status = res.status;
    throw error;
  }
  return { status: res.status, data };
}

function tokenClaims(token) {
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
}

export async function requestMagmafitCode({ email = accountEmail() } = {}) {
  await call('POST', '/api/Account/SendOtpCode', { body: { Email: email } });
  return { ok: true, sent_to: email };
}

export async function loginMagmafit({ profileId, code, email = accountEmail() }) {
  const { data } = await call('POST', '/api/Account/login', { body: { Email: email, OtpCode: String(code).trim() } });
  const token = data?.AccessToken;
  if (!token) throw new Error(`Login MagmaFit sem token na resposta (campos: ${Object.keys(data || {}).join(', ')})`);
  const claims = tokenClaims(token);
  const statePath = getStatePath('magmafit', profileId);
  fs.writeFileSync(statePath, JSON.stringify({ email, token, expires_at: new Date(claims.exp * 1000).toISOString() }), { mode: 0o600 });
  return { ok: true, email, expires_at: new Date(claims.exp * 1000).toISOString() };
}

export function createMagmafitClient({ profileId }) {
  const state = readSessionState(getStatePath('magmafit', profileId));
  if (!state?.token) {
    throw new Error('Sem sessão MagmaFit: rode `npm run motor:forca -- magmafit-login` e depois `--codigo=<código do e-mail>`');
  }
  if (Date.parse(state.expires_at) < Date.now() + 86_400_000) {
    throw new Error(`Sessão MagmaFit vence em ${state.expires_at}: faça o login por código de novo`);
  }
  const { token } = state;
  const userId = JSON.parse(tokenClaims(token).ApplicationUser || '{}').Id;
  const get = async (path) => (await call('GET', path, { token })).data;
  const post = async (path, body) => (await call('POST', path, { token, body })).data;
  const del = async (path) => (await call('DELETE', path, { token })).data;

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
