import { chromium } from 'playwright-core';
import fs from 'fs';
import path from 'path';
import { readSessionState } from './sessionManager.js';

const LOGS_DIR = path.resolve(import.meta.dirname, '../logs');
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;

function safeSegment(value) {
  return String(value || 'run')
    .replace(/[^a-z0-9._-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'run';
}

export function createArtifactDir({ skillName = 'automation', jobId = null, rootDir = LOGS_DIR } = {}) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = [stamp, safeSegment(skillName), jobId ? safeSegment(jobId) : null]
    .filter(Boolean)
    .join('-');
  const dir = path.join(rootDir, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveLoginStatePath(statePath, force = false) {
  return force ? undefined : statePath;
}

/**
 * Launches Chrome browser and creates a context.
 * Headless mode controlled by HEADLESS env var (default: false for local dev).
 * @param {object} options
 * @param {string} [options.statePath] - Path to state.json for session restoration
 * @param {boolean} [options.headless] - Override headless mode (otherwise uses env var)
 * @param {string} [options.artifactDir] - Directory for traces/screenshots
 * @param {number} [options.defaultTimeoutMs] - Playwright action timeout
 * @param {number} [options.defaultNavigationTimeoutMs] - Playwright navigation timeout
 * @param {boolean} [options.trace] - Start Playwright tracing for this context
 * @returns {Promise<{browser: import('playwright-core').Browser, context: import('playwright-core').BrowserContext, page: import('playwright-core').Page}>}
 */
/**
 * playwright-core não traz browser embutido: usa o do sistema pelo canal.
 * Chrome é o padrão; Edge é o fallback porque está em todo Windows 10/11.
 */
async function launchChromium(isHeadless) {
  const launchArgs = {
    headless: isHeadless,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
    ],
  };

  const executablePath = process.env.TREINUS_BROWSER_EXECUTABLE;
  if (executablePath) return chromium.launch({ ...launchArgs, executablePath });

  try {
    return await chromium.launch(launchArgs);
  } catch {
    // sem o Chromium do instalador: cai para o Chrome ou o Edge do PC
  }

  const channel = process.env.TREINUS_BROWSER_CHANNEL || 'chrome';
  try {
    return await chromium.launch({ ...launchArgs, channel });
  } catch (err) {
    if (channel !== 'chrome') throw err;
    console.warn('[browser] Google Chrome não encontrado; tentando Microsoft Edge.');
    return chromium.launch({ ...launchArgs, channel: 'msedge' });
  }
}

export async function launchBrowser({
  statePath,
  headless,
  artifactDir = null,
  defaultTimeoutMs = DEFAULT_TIMEOUT_MS,
  defaultNavigationTimeoutMs = DEFAULT_NAVIGATION_TIMEOUT_MS,
  trace = process.env.PLAYWRIGHT_TRACE === 'true',
} = {}) {
  const isHeadless = headless ?? (process.env.HEADLESS === 'true');
  const browser = await launchChromium(isHeadless);

  const contextOptions = {
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
  };

  if (statePath) {
    const state = readSessionState(statePath);
    if (state) contextOptions.storageState = state;
  }

  const context = await browser.newContext(contextOptions);
  context.setDefaultTimeout(defaultTimeoutMs);
  context.setDefaultNavigationTimeout(defaultNavigationTimeoutMs);
  if (trace && artifactDir) {
    fs.mkdirSync(artifactDir, { recursive: true });
    await context.tracing.start({ screenshots: true, snapshots: true });
  }
  const page = await context.newPage();

  return { browser, context, page, artifactDir };
}

/**
 * Saves the current session state to a JSON file.
 * @param {import('playwright-core').BrowserContext} context
 * @param {string} statePath
 */
export async function saveSession(context, statePath) {
  const state = await context.storageState();
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

/**
 * Takes a screenshot on error. Call this in catch blocks before re-throwing.
 * @param {import('playwright-core').Page} page
 * @param {string} skillName - e.g. 'mfit-login'
 * @returns {Promise<string|null>} Path to screenshot or null if failed
 */
export async function screenshotOnError(page, skillName, { artifactDir = LOGS_DIR, step = null } = {}) {
  try {
    if (!fs.existsSync(artifactDir)) fs.mkdirSync(artifactDir, { recursive: true });
    const parts = ['error', safeSegment(skillName), step ? safeSegment(step) : null, Date.now()]
      .filter(Boolean);
    const filename = `${parts.join('-')}.png`;
    const filepath = path.join(artifactDir, filename);
    await page.screenshot({ path: filepath, fullPage: true });
    return filepath;
  } catch {
    return null;
  }
}

export async function saveHtmlSnapshot(page, skillName, { artifactDir = LOGS_DIR, step = null } = {}) {
  try {
    if (!fs.existsSync(artifactDir)) fs.mkdirSync(artifactDir, { recursive: true });
    const parts = ['page', safeSegment(skillName), step ? safeSegment(step) : null, Date.now()]
      .filter(Boolean);
    const filepath = path.join(artifactDir, `${parts.join('-')}.html`);
    fs.writeFileSync(filepath, await page.content(), 'utf-8');
    return filepath;
  } catch {
    return null;
  }
}
