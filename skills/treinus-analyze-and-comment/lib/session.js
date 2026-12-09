import { launchBrowser } from '../../../utils/playwrightSetup.js';
import {
  clearSessionByPath,
  hasStoredSessionAtPath,
  markSessionSuspiciousByPath,
} from '../../../utils/sessionManager.js';
import { treinusLogin } from '../../treinus-login/index.js';
import {
  TreinusLoginRequiredError,
  validateAuthenticatedSession,
} from './page-state.js';

function logInfo(logger, message, data) {
  if (logger?.info) logger.info(message, data);
}

function logWarn(logger, message, data) {
  if (logger?.warn) logger.warn(message, data);
  else if (logger?.info) logger.info(message, data);
}

/**
 * Validates a stored Treinus browser state against a real authenticated route.
 * If the state is missing or redirects to login, it runs the login skill and
 * saves a fresh state. Other classified Treinus failures bubble up to the job
 * executor so retry policy can handle them.
 */
export async function ensureTreinusAuthenticatedSession({
  profileId,
  statePath,
  credentials,
  logger,
  deps = {},
} = {}) {
  const hasStored = deps.hasStoredSessionAtPath || hasStoredSessionAtPath;
  const login = deps.treinusLogin || treinusLogin;
  const launch = deps.launchBrowser || launchBrowser;
  const validate = deps.validateAuthenticatedSession || validateAuthenticatedSession;
  const clear = deps.clearSessionByPath || clearSessionByPath;
  const markSuspicious = deps.markSessionSuspiciousByPath || markSessionSuspiciousByPath;

  const loginOptions = { statePath, credentials };

  if (!hasStored(statePath)) {
    logInfo(logger, 'No stored Treinus session. Running login...', { profileId });
    await login(loginOptions);
    return { refreshed: true, reason: 'missing_state' };
  }

  let browser;
  try {
    const launched = await launch({ statePath, headless: true });
    browser = launched.browser;
    await validate(launched.page);
    logInfo(logger, 'Stored Treinus session validated.', { profileId });
    return { refreshed: false, reason: 'validated' };
  } catch (error) {
    if (!(error instanceof TreinusLoginRequiredError)) throw error;

    logWarn(logger, 'Stored Treinus session is stale. Clearing state and logging in...', {
      profileId,
      statePath,
    });
    if (browser) {
      await browser.close().catch(() => {});
      browser = null;
    }
    markSuspicious(statePath, error.category, {
      profileId,
      url: error.url,
      evidence: error.evidence,
    });
    clear(statePath);
    await login(loginOptions);
    return { refreshed: true, reason: 'login_required' };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
