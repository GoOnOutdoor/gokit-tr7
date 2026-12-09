import { treinusBaseUrl } from '../../../utils/treinusEquipe.js';
import { screenshotOnError } from '../../../utils/playwrightSetup.js';
import { sleep } from '../../../utils/waits.js';

const BACKOFF_MS = [2000, 5000];
const GRID_SELECTOR = '.dx-datagrid-rowsview .dx-data-row';

export async function ensureAthleteIndexReady(page, { timeout = 30_000, attempts = 2 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await page.waitForSelector(GRID_SELECTOR, { timeout });
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        console.warn(
          `[hub-atletas-churn-sync] grid Athlete/Index tentativa ${attempt}/${attempts} sem linhas; retry em 2000ms`,
        );
        await sleep(2000);
      }
    }
  }
  throw lastError;
}

export async function gotoAthleteIndex(page, {
  url = `${treinusBaseUrl()}/Admin/Athlete/Index`,
  timeoutMs = 60_000,
  attempts = 3,
  waitUntil = 'domcontentloaded',
  skillName = 'hub-atletas-churn-sync',
} = {}) {
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await page.goto(url, { waitUntil, timeout: timeoutMs });
      return;
    } catch (error) {
      lastError = error;
      if (attempt < attempts) {
        const delay = BACKOFF_MS[attempt - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1];
        console.warn(
          `[${skillName}] goto Athlete/Index tentativa ${attempt}/${attempts} falhou: ${error.message}; retry em ${delay}ms`,
        );
        await sleep(delay);
      }
    }
  }

  await screenshotOnError(page, skillName, { step: 'goto-athlete-index' });
  throw new Error(
    `goto Athlete/Index falhou após ${attempts} tentativas: ${lastError?.message || 'erro desconhecido'}`,
  );
}
