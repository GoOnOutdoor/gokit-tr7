import { encodeTreinusTokenOnce, ensureTreinusHttpSession } from '../../../utils/treinusHttp.js';
import { treinusBaseUrl } from '../../../utils/treinusEquipe.js';
import { getStatePath, treinusLoginFailedMessage } from '../../../utils/sessionManager.js';
import { launchBrowser } from '../../../utils/playwrightSetup.js';
import { sleep } from '../../../utils/waits.js';
import { ensureTreinusAuthenticatedSession } from '../../treinus-analyze-and-comment/lib/session.js';
import {
  parseGeneralTab,
  parseTrainersTab,
  parseFinancePlans,
  slugifyName,
  normalizeCommercialPlan,
} from './treinusParsers.js';

function isProfileParseSuspect(general) {
  if (!general?.name) return true;
  if (/:$/.test(general.sex || '')) return true;
  if (general.height === 'm' || general.weight === 'kg') return true;
  if (general.nickname === 'Nascimento:') return true;
  if (/senha para entrar/i.test(general.email || '')) return true;
  return false;
}

function isProfileBetter(candidate, current) {
  if (!candidate?.name) return false;
  if (isProfileParseSuspect(candidate)) return false;
  if (!current?.name || isProfileParseSuspect(current)) return true;
  return false;
}

function isFinanceBetter(candidate, current) {
  if (!candidate?.currentPlan) return false;
  if (!current?.currentPlan) return true;
  return false;
}

async function fetchDetailsPlaywright(page, idUser) {
  const profileUrl = `${treinusBaseUrl()}/Private/User/UserProfile.aspx?GoBackURL=%2fAdmin%2fAthlete%2fIndex&IdUser=${idUser}`;
  await page.goto(profileUrl, { waitUntil: 'domcontentloaded' });
  await sleep(1500);
  const generalText = await page.evaluate(() => document.body.innerText);
  const general = parseGeneralTab(generalText);

  await page.evaluate(() => {
    const link = Array.from(document.querySelectorAll('.dxtc-link')).find(
      (a) => a.textContent.trim() === 'Treinadores',
    );
    if (link) link.click();
  });
  await sleep(1500);
  const trainersText = await page.evaluate(() => document.body.innerText);
  const trainers = parseTrainersTab(trainersText);

  const financeUrl = `${treinusBaseUrl()}/Private/Athlete/AthleteFinance.aspx?IdUser=${idUser}`;
  await page.goto(financeUrl, { waitUntil: 'domcontentloaded' });
  await sleep(1800);
  await page.evaluate(() => {
    const cand = Array.from(document.querySelectorAll('.dxtc-link, span, li')).find(
      (e) => (e.textContent || '').trim() === 'Planos' && e.children.length <= 2,
    );
    if (cand) cand.click();
  });
  await sleep(1800);
  const financeText = await page.evaluate(() => document.body.innerText);
  const finance = parseFinancePlans(financeText);

  return { general, trainers, finance };
}

const DEFAULT_PROFILE_ID = process.env.TREINUS_PROFILE_ID;

export function stripHtmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/ +/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function profileIdsFromHtml(html) {
  const value = (id) => {
    const match = html.match(new RegExp(`id=["'][^"']*${id}["'][^>]*value=["'](\\d+)["']`, 'i'));
    return match ? Number(match[1]) : null;
  };
  return {
    idTeam: value('hfCurrentIdTeam'),
    idAthlete: value('hfCurrentIdAthlete'),
    idUser: value('hfCurrentIdUser'),
  };
}

function profileFromData(data) {
  const user = data?.UserInfo || {};
  const coaches = Array.isArray(data?.AthleteCoaches) ? data.AthleteCoaches : [];
  const unit = (value, suffix) => value == null ? null : `${value} ${suffix}`;
  const sex = user.Sex === 'M' ? 'Masculino' : user.Sex === 'F' ? 'Feminino' : user.Sex || null;

  return {
    general: {
      name: user.Name || null,
      nickname: user.NickName?.trim() || null,
      birthDate: user.BirthDate?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] || null,
      sex,
      email: user.Email || null,
      addressStreet: user.Address || null,
      addressComplement: user.AddressCompl || null,
      addressDistrict: user.District || null,
      addressCity: user.City || null,
      addressState: user.State || null,
      addressCountry: user.Country || null,
      addressZip: user.ZIPCode || null,
      phonePrimary: user.MobilePhone || user.Phone || null,
      phoneSecondary: user.MobilePhone && user.Phone ? user.Phone : null,
      identityDoc: user.PersonId || null,
      cpf: user.TaxpayerId || null,
      height: unit(user.Height, 'm'),
      weight: unit(user.Weight, 'kg'),
    },
    trainers: {
      mainTrainer: coaches.find((coach) => coach.IsMainCoach)?.CoachName || null,
      auxiliaryTrainers: coaches
        .filter((coach) => !coach.IsMainCoach && coach.CoachName)
        .map((coach) => coach.CoachName),
    },
  };
}

export async function fetchProfileHttp(client, idUser) {
  const encoded = encodeTreinusTokenOnce(idUser);
  const pagePath = `/User/Profile/Index?GoBackURL=%2fAdmin%2fAthlete%2fIndex&IdUser=${encoded}`;
  const page = await client.getHtml(pagePath);
  if (page.status !== 200) throw new Error(`User/Profile/Index HTTP ${page.status}`);

  const ids = profileIdsFromHtml(page.text);
  if (!ids.idUser) throw new Error('User/Profile/Index sem hfCurrentIdUser');

  const response = await client.get(`/User/Profile/GetData?idUser=${ids.idUser}`);
  if (response.status !== 200) throw new Error(`User/Profile/GetData HTTP ${response.status}`);
  if (!response.json?.success) {
    throw new Error(`User/Profile/GetData falhou: ${response.json?.message || 'resposta inválida'}`);
  }

  return { ...profileFromData(response.json.data), ids, rawText: null };
}

export async function fetchFinanceHttp(client, idUser) {
  const encoded = encodeTreinusTokenOnce(idUser);
  const path = `/Private/Athlete/AthleteFinance.aspx?IdUser=${encoded}`;
  const r = await client.getHtml(path);
  if (r.status !== 200) throw new Error(`AthleteFinance HTTP ${r.status}`);
  const text = stripHtmlToText(r.text);
  return { finance: parseFinancePlans(text), rawText: text.slice(0, 8000) };
}

function parseJsonValue(value) {
  if (value == null) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function optionLabel(options, key) {
  return options?.Items?.find((item) => String(item.Key) === String(key))?.Value || key;
}

function formatFormValue(definition, rawValue) {
  const value = parseJsonValue(rawValue);
  const options = parseJsonValue(definition.Options) || {};

  if (definition.FieldType === 6 && Array.isArray(value)) {
    const rows = new Map((options.Rows || []).map((item) => [String(item.Key), item.Value]));
    const columns = new Map((options.Columns || []).map((item) => [String(item.Key), item.Value]));
    return Object.fromEntries(value.map((item) => [
      rows.get(String(item.Row)) || item.Row,
      columns.get(String(item.Column)) || item.Column,
    ]));
  }

  if (definition.FieldType === 8 && Array.isArray(value)) {
    const days = {
      1: 'Domingo',
      2: 'Segunda',
      3: 'Terça',
      4: 'Quarta',
      5: 'Quinta',
      6: 'Sexta',
      7: 'Sábado',
    };
    const periods = { Morning: 'Manhã', Afternoon: 'Tarde', Night: 'Noite' };
    const availability = {};
    for (const item of value) {
      const day = days[item.Row] || item.Row;
      if (!availability[day]) availability[day] = [];
      availability[day].push(periods[item.Column] || item.Column);
    }
    return availability;
  }

  if (Array.isArray(value)) return value.map((item) => optionLabel(options, item));
  if (typeof value === 'string') return optionLabel(options, value);
  return value;
}

function fieldsFromFormData(data) {
  const definitions = new Map(
    (data?.Template?.Detail?.Items || []).map((item) => [item.IdItem, item]),
  );
  const fields = {};
  for (const item of data?.Detail?.Items || []) {
    if (item.Value == null) continue;
    const definition = definitions.get(item.IdItem);
    if (!definition?.Caption || definition.FieldType === 18) continue;
    fields[definition.Caption] = formatFormValue(definition, item.Value);
  }
  return fields;
}

export async function fetchFormHttp(client, idUserNumeric) {
  const list = await client.get(`/User/Form/GetForms?idUser=${idUserNumeric}`);
  if (list.status !== 200) throw new Error(`User/Form/GetForms HTTP ${list.status}`);
  if (!list.json?.success) {
    throw new Error(`User/Form/GetForms falhou: ${list.json?.message || 'resposta inválida'}`);
  }

  const forms = [...(list.json.data?.Forms || [])]
    .sort((a, b) => String(b.SubmitDate || b.CloseDate || '').localeCompare(String(a.SubmitDate || a.CloseDate || '')));
  const selected = forms.find((form) => form.HasSubmit) || forms[0];
  if (!selected?.Url) return { filled: false, fields: {}, rawText: null };

  const idForm = new URL(selected.Url, treinusBaseUrl()).searchParams.get('IdForm');
  if (!idForm) throw new Error('User/Form/GetForms sem IdForm na URL');

  const response = await client.get(`/User/Form/Get?IdForm=${encodeTreinusTokenOnce(idForm)}`);
  if (response.status !== 200) throw new Error(`User/Form/Get HTTP ${response.status}`);
  if (!response.json?.success) {
    throw new Error(`User/Form/Get falhou: ${response.json?.message || 'resposta inválida'}`);
  }

  const data = response.json.data;
  const fields = fieldsFromFormData(data);
  return {
    filled: Boolean(data?.HasSubmit || selected.HasSubmit),
    templateName: data?.Template?.Name || null,
    submittedAt: data?.SubmitDate || selected.SubmitDate || null,
    fields,
    rawText: Object.entries(fields)
      .map(([caption, value]) => `${caption}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join('\n'),
  };
}

async function fetchTrainersPlaywright(page, idUser) {
  const profileUrl = `${treinusBaseUrl()}/Private/User/UserProfile.aspx?GoBackURL=%2fAdmin%2fAthlete%2fIndex&IdUser=${idUser}`;
  await page.goto(profileUrl, { waitUntil: 'domcontentloaded' });
  await sleep(1200);
  await page.evaluate(() => {
    const link = Array.from(document.querySelectorAll('.dxtc-link')).find(
      (a) => a.textContent.trim() === 'Treinadores',
    );
    if (link) link.click();
  });
  await sleep(1500);
  const trainersText = await page.evaluate(() => document.body.innerText);
  return parseTrainersTab(trainersText);
}

// semLogin: lê só por HTTP. Sessão vencida loga sozinha (headless, usuário e senha do .env); perfil ilegível ou
// plano não lido não abrem navegador para ler: o que faltou entra em `avisos`. `deps` existe para provar isso nos testes.
async function collectSemLogin({ ensureHttpSession, idUser, statePath, profileId, logger }) {
  let client;
  try {
    client = await ensureHttpSession({ statePath, profileId, logger });
  } catch (erro) {
    throw erro.code === 'TREINUS_RELOGIN_FAILED' ? new Error(treinusLoginFailedMessage(profileId, erro)) : erro;
  }

  const profile = await fetchProfileHttp(client, idUser);
  if (isProfileParseSuspect(profile.general)) {
    throw new Error('Perfil do aluno ilegível na leitura HTTP do Treinus; a releitura pelo navegador não roda sem login.');
  }
  const [financeResult, form] = await Promise.all([
    fetchFinanceHttp(client, idUser),
    fetchFormHttp(client, profile.ids.idUser).catch((err) => {
      logger?.warn?.(`Form/Get falhou via HTTP: ${err.message}`);
      return { filled: false, fields: {}, rawText: null, error: err.message };
    }),
  ]);

  const avisos = [];
  if (!financeResult.finance?.currentPlan) avisos.push('plano em andamento não lido pela leitura HTTP (a releitura pelo navegador não roda sem login)');
  if (!profile.trainers.mainTrainer) avisos.push('treinador principal não lido pela leitura HTTP (a conferência pelo navegador não roda sem login)');
  return { profile, financeResult, trainers: profile.trainers, form, avisos };
}

export async function collectTreinusIntake({
  idUser,
  statePath = getStatePath('treinus'),
  profileId = DEFAULT_PROFILE_ID,
  usePlaywrightForTrainers = false,
  usePlaywright = false,
  semLogin = false,
  logger,
  deps = {},
} = {}) {
  if (!idUser) throw new Error('collectTreinusIntake: idUser required');
  if (semLogin && (usePlaywright || usePlaywrightForTrainers)) throw new Error('--sem-login não combina com --playwright nem --playwright-trainers.');

  const ensureHttpSession = deps.ensureHttpSession ?? ensureTreinusHttpSession;
  const launch = deps.launchBrowser ?? launchBrowser;
  const ensureAuthenticatedSession = deps.ensureAuthenticatedSession ?? ensureTreinusAuthenticatedSession;

  const encoded = encodeTreinusTokenOnce(idUser);
  let profile;
  let financeResult;
  let trainers;
  let form;
  let avisos = [];

  if (semLogin) {
    ({ profile, financeResult, trainers, form, avisos } = await collectSemLogin({ ensureHttpSession, idUser, statePath, profileId, logger }));
  } else if (usePlaywright || usePlaywrightForTrainers) {
    const { browser, page } = await launch({ headless: true });
    try {
      await ensureAuthenticatedSession({ page, statePath, profileId });
      const details = await fetchDetailsPlaywright(page, encoded);
      profile = { general: details.general, trainers: details.trainers, rawText: null };
      trainers = details.trainers;
      financeResult = { finance: details.finance, rawText: null };
      const client = await ensureHttpSession({ statePath, profileId, logger });
      const httpProfile = await fetchProfileHttp(client, idUser);
      form = await fetchFormHttp(client, httpProfile.ids.idUser)
        .catch((err) => ({ filled: false, fields: {}, rawText: null, error: err.message }));
    } finally {
      await browser.close();
    }
  } else {
    const client = await ensureHttpSession({ statePath, profileId, logger });
    profile = await fetchProfileHttp(client, idUser);
    [financeResult, form] = await Promise.all([
      fetchFinanceHttp(client, idUser),
      fetchFormHttp(client, profile.ids.idUser).catch((err) => {
        logger?.warn?.(`Form/Get falhou via HTTP: ${err.message}`);
        return { filled: false, fields: {}, rawText: null, error: err.message };
      }),
    ]);
    trainers = profile.trainers;

    if (isProfileParseSuspect(profile.general) || !financeResult.finance?.currentPlan) {
      logger?.warn?.('Parse HTTP suspeito — refazendo perfil/finance via Playwright.');
      const { browser, page } = await launch({ headless: true });
      try {
        await ensureAuthenticatedSession({ page, statePath, profileId });
        const details = await fetchDetailsPlaywright(page, encoded);
        if (isProfileBetter(details.general, profile.general)) profile.general = details.general;
        if (details.trainers?.mainTrainer) trainers = details.trainers;
        if (isFinanceBetter(details.finance, financeResult.finance)) financeResult.finance = details.finance;
      } finally {
        await browser.close();
      }
    } else if (usePlaywrightForTrainers || !trainers.mainTrainer) {
      const { browser, page } = await launch({ headless: true });
      try {
        await ensureAuthenticatedSession({ page, statePath, profileId });
        trainers = await fetchTrainersPlaywright(page, encoded);
      } finally {
        await browser.close();
      }
    }
  }

  const plan = normalizeCommercialPlan(financeResult.finance?.currentPlan?.plan);
  const slug = slugifyName(profile.general.name);

  return {
    idUser,
    slug,
    collectedAt: new Date().toISOString(),
    profile: profile.general,
    trainers,
    finance: financeResult.finance,
    form,
    plan,
    ...(avisos.length && { avisos }),
    // O formulário Treinus não pergunta nenhum dos dois; o slot existe para o treinador
    // preencher à mão e passar em --intake. Vazio é restritivo, não é "ainda não sei".
    terrain_available: [],
    equipment: null,
    urls: {
      profile: `${treinusBaseUrl()}/User/Profile/Index?IdUser=${encodeTreinusTokenOnce(idUser)}`,
      finance: `${treinusBaseUrl()}/Private/Athlete/AthleteFinance.aspx?IdUser=${encodeTreinusTokenOnce(idUser)}`,
      form: `${treinusBaseUrl()}/User/Form/Index?IdUser=${encodeTreinusTokenOnce(idUser)}`,
    },
  };
}
