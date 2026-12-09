import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, resolveLoginStatePath, saveSession, screenshotOnError } from '../../utils/playwrightSetup.js';
import { getStatePath, hasStoredSessionAtPath } from '../../utils/sessionManager.js';
import { sleep } from '../../utils/waits.js';
import { setInputValue, clickElement } from '../../utils/domHelpers.js';
import { getCredentials } from '../../utils/configLoader.js';
import { createLogger } from '../../utils/logger.js';
import { resolveProfileId } from '../../cli/command.js';

const APP = 'treinus';
const log = createLogger('treinus-login');

/**
 * Authenticates to Treinus and saves the session.
 * Skips if a valid session already exists.
 * @param {object} [options]
 * @param {string} [options.statePath] - Override state file path (for multi-user)
 * @param {object} [options.credentials] - Override credentials (for multi-user)
 */
export async function treinusLogin(options = {}) {
  const statePath = options.statePath || getStatePath(APP);

  if (!options.force && hasStoredSessionAtPath(statePath)) {
    log.info('Stored session found. Skipping login.', { statePath });
    return;
  }

  const credentials = options.credentials || getCredentials(APP);
  const { browser, context, page } = await launchBrowser({
    statePath: resolveLoginStatePath(statePath, options.force),
  });

  try {
    log.step(1, 'Navigating to login page...');
    await page.goto(credentials.loginUrl, { waitUntil: 'domcontentloaded' });
    await sleep(3000);

    log.step(2, 'Filling email...');
    await setInputValue(page, 'input[type="text"], input[name*="email"], input[name*="user"], input[name*="login"], #txtUsuario, #txtEmail', credentials.email);
    await sleep(1000);

    log.step(3, 'Filling password...');
    await setInputValue(page, 'input[type="password"]', credentials.password);
    await sleep(1000);

    log.step(4, 'Clicking login button...');
    await clickElement(page, 'input[type="submit"], button[type="submit"], input[value*="Entrar"], button:has-text("Entrar"), #btnEntrar');
    await sleep(4000);

    log.step(5, 'Waiting for dashboard...');
    try {
      await page.waitForSelector('body:not(:has(form))', { state: 'attached', timeout: 20000 });
    } catch {
      const currentUrl = page.url();
      if (currentUrl.includes('Default.aspx') || currentUrl.includes('login')) {
        throw new Error('Login failed — still on login page after submit');
      }
    }

    log.info('Login successful. Saving session...');
    await saveSession(context, statePath);
    log.info('Session saved. Done.');
  } catch (error) {
    const screenshot = await screenshotOnError(page, 'treinus-login');
    if (screenshot) log.error(`Screenshot saved: ${screenshot}`);
    log.error('Login failed:', error);
    throw error;
  } finally {
    await browser.close();
  }
}

// Sem --profile-id o login grava o arquivo sem perfil e pula se ele existe. O time lê o arquivo do perfil:
// `--profile-id=<uuid> --force` renova exatamente esse, mesmo com a sessão vencida já salva.
export function opcoesDoLogin(argv) {
  const profileId = resolveProfileId(argv, {}, { required: false });
  return { ...(profileId && { statePath: getStatePath(APP, profileId) }), ...(argv.includes('--force') && { force: true }) };
}

// ─── CLI entry point ───────────────────────────────────────────────
const isDirectRun = process.argv[1]
  && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isDirectRun) {
  treinusLogin(opcoesDoLogin(process.argv.slice(2))).catch((err) => {
    console.error('[treinus-login] Fatal error:', err);
    process.exit(1);
  });
}
