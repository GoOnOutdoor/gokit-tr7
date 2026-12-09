// Ligações reais do instalador: npm, download do navegador, Treinus e MagmaFit.
// Só módulos do Node no topo: roda antes de existir node_modules.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PACOTES = ['dotenv', 'playwright-core', 'better-sqlite3'];

function rodar(comando, argumentos, cwd) {
  const windows = process.platform === 'win32';
  const resultado = spawnSync(windows && comando === 'npm' ? 'npm.cmd' : comando, argumentos, { cwd, encoding: 'utf8', shell: windows && comando === 'npm' });
  if (resultado.status !== 0) {
    const fim = `${resultado.stderr || ''}${resultado.stdout || ''}`.trim().split(/\r?\n/).slice(-3).join(' | ');
    throw new Error(resultado.error?.message ?? (fim || `saiu com código ${resultado.status}`));
  }
}

export function depsReais(raiz) {
  const carregar = (relativo) => import(pathToFileURL(path.join(raiz, relativo)).href);
  const estado = async (app, profileId) => (await carregar('utils/sessionManager.js')).getStatePath(app, profileId);

  return {
    versaoNode: () => process.versions.node,
    agora: () => Date.now(),

    dependenciasOk: () => PACOTES.every((nome) => fs.existsSync(path.join(raiz, 'node_modules', nome, 'package.json'))),
    instalarDependencias: () => rodar('npm', ['ci', '--no-audit', '--no-fund'], raiz),

    async chromiumOk() {
      const { chromium } = await carregar('node_modules/playwright-core/index.mjs');
      try {
        await (await chromium.launch({ headless: true })).close();
        return true;
      } catch {
        return false;
      }
    },
    baixarChromium: () => rodar(process.execPath, [path.join(raiz, 'node_modules', 'playwright-core', 'cli.js'), 'install', 'chromium'], raiz),

    async perfil() {
      const { ensureLocalProfileId } = await carregar('utils/localAthletes.js');
      return ensureLocalProfileId({ file: path.join(raiz, 'data', 'atletas.json') });
    },

    async testarTreinus({ profileId, email, senha, loginUrl, forcar }) {
      process.env.TREINUS_LOGIN_URL = loginUrl;
      const { ensureTreinusHttpSession } = await carregar('utils/treinusHttp.js');
      await ensureTreinusHttpSession({
        profileId,
        statePath: await estado('treinus', profileId),
        credentials: { email, password: senha, loginUrl },
        forceRelogin: forcar,
      });
    },

    async sessaoMagmafit(profileId) {
      const { createMagmafitClient } = await carregar('utils/magmafitHttp.js');
      let cliente;
      try {
        cliente = createMagmafitClient({ profileId });
      } catch {
        return { ok: false };
      }
      try {
        await cliente.get('/api/Exercise/GetAllByUserId/?$filter=IsOfferedByApp eq false&PageSize=1');
        return { ok: true };
      } catch (erro) {
        if ([401, 403].includes(erro.status)) return { ok: false };
        throw erro;
      }
    },
    async pedirCodigoMagmafit({ email }) {
      await (await carregar('utils/magmafitHttp.js')).requestMagmafitCode({ email });
    },
    async entrarMagmafit({ profileId, email, codigo }) {
      await (await carregar('utils/magmafitHttp.js')).loginMagmafit({ profileId, email, code: codigo });
    },
  };
}
