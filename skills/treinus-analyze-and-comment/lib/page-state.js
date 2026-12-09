import { gotoAthleteIndex, ensureAthleteIndexReady } from '../../hub-atletas-churn-sync/lib/treinusIndexNavigation.js';

import { treinusBaseUrl } from '../../../utils/treinusEquipe.js';

export class TreinusFlowError extends Error {
  constructor(message, { category, retryable = false, step = null, url = null, evidence = null } = {}) {
    super(message);
    this.name = new.target.name;
    this.category = category;
    this.retryable = retryable;
    this.step = step;
    this.url = url;
    this.evidence = evidence;
  }
}

export class RetryableTreinusError extends TreinusFlowError {
  constructor(message, options = {}) {
    super(message, { category: 'treinus_transient', retryable: true, ...options });
  }
}

export class TreinusUnexpectedErrorPage extends RetryableTreinusError {
  constructor(message = 'Treinus returned an unexpected error page', options = {}) {
    super(message, { category: 'treinus_unexpected_error_page', ...options });
  }
}

export class TreinusLoginRequiredError extends TreinusFlowError {
  constructor(message = 'Treinus login is required', options = {}) {
    super(message, { category: 'treinus_login_required', retryable: false, ...options });
  }
}

function normalizeText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function preview(value, max = 500) {
  const text = normalizeText(value);
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function isLoginUrl(url) {
  return /default\.aspx.*gobackurl/i.test(url || '') || /login|entrar|account/i.test(url || '');
}

function isExerciseSheetUrl(url) {
  return /\/Athlete\/ExerciseSheet\/Index/i.test(url || '');
}

export function classifyTreinusDomSnapshot(snapshot = {}) {
  const url = snapshot.url || '';
  const bodyText = normalizeText(snapshot.bodyText);
  const bodyLower = bodyText.toLowerCase();
  const evidence = {
    title: snapshot.title || null,
    bodyPreview: preview(bodyText),
    exerciseContainers: snapshot.exerciseContainers ?? 0,
    hasExerciseSheetMarker: !!snapshot.hasExerciseSheetMarker,
  };

  if (snapshot.hasPasswordInput || snapshot.hasLoginForm || isLoginUrl(url)) {
    return {
      state: 'login_required',
      retryable: false,
      url,
      reason: 'login_form_or_login_url',
      evidence,
    };
  }

  if (
    /ocorreu um erro inesperado/i.test(bodyText) ||
    /erro inesperado/i.test(bodyText) ||
    /unexpected error/i.test(bodyText)
  ) {
    return {
      state: 'unexpected_error',
      retryable: true,
      url,
      reason: 'unexpected_error_text',
      evidence,
    };
  }

  if (
    (snapshot.exerciseContainers ?? 0) > 0 ||
    (snapshot.hasExerciseSheetMarker && /dia de treino|mensal|semanal|corrida/i.test(bodyText))
  ) {
    return {
      state: 'healthy',
      retryable: false,
      url,
      reason: 'exercise_sheet_markers_found',
      evidence,
    };
  }

  if (
    isExerciseSheetUrl(url) &&
    ((snapshot.exerciseContainers ?? 0) === 0 || !snapshot.hasExerciseSheetMarker) &&
    (bodyText.length < 800 || /carregando|loading|aguarde/i.test(bodyLower))
  ) {
    return {
      state: 'empty_or_partial',
      retryable: true,
      url,
      reason: 'exercise_sheet_without_loaded_markers',
      evidence,
    };
  }

  return {
    state: 'unknown',
    retryable: true,
    url,
    reason: 'unrecognized_page',
    evidence,
  };
}

export async function detectTreinusPageState(page) {
  try {
    const snapshot = await page.evaluate(() => ({
      url: window.location.href,
      title: document.title,
      bodyText: document.body?.innerText?.slice(0, 5000) || '',
      hasPasswordInput: !!document.querySelector('input[type="password"]'),
      hasLoginForm: !!document.querySelector(
        'form input[type="password"], form[action*="Default"], #txtUsuario, #txtSenha, #txtEmail',
      ),
      hasExerciseSheetMarker: !!document.querySelector(
        '.exercise-read-container, .exercise-sheet-day-container, .trs-icon-sheet-monthly-mode, [id*="highlights-container-exercise"]',
      ),
      exerciseContainers: document.querySelectorAll(
        '.exercise-read-container[data-type="exercise"], [id*="highlights-container-exercise"]',
      ).length,
    }));
    return classifyTreinusDomSnapshot(snapshot);
  } catch (error) {
    return {
      state: 'unknown',
      retryable: true,
      url: typeof page.url === 'function' ? page.url() : null,
      reason: 'state_detection_failed',
      evidence: { message: error.message },
    };
  }
}

export function assertAuthenticatedState(state, { step = 'auth' } = {}) {
  if (state.state === 'login_required') {
    throw new TreinusLoginRequiredError('Treinus session is not authenticated', {
      step,
      url: state.url,
      evidence: state.evidence,
    });
  }
  if (state.state === 'unexpected_error') {
    throw new TreinusUnexpectedErrorPage(undefined, {
      step,
      url: state.url,
      evidence: state.evidence,
    });
  }
  return state;
}

export async function validateAuthenticatedSession(
  page,
  { authenticatedUrl = `${treinusBaseUrl()}/Admin/Athlete/Index`, step = 'session-validate' } = {},
) {
  await gotoAthleteIndex(page, { url: authenticatedUrl, skillName: 'treinus-session' });
  const state = await detectTreinusPageState(page);
  if (state.state !== 'login_required') {
    await ensureAthleteIndexReady(page);
  }
  const finalState = state.state === 'login_required' ? state : await detectTreinusPageState(page);
  return assertAuthenticatedState(finalState, { step });
}
