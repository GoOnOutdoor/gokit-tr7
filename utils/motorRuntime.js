import fs from 'node:fs';
import { proximoPasso, proximoPassoDeErro } from './proximoPasso.js';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { prescriptionContentHash } from '../scripts/validate-running-contract.js';
import { createLocalAthleteRepository, ensureLocalProfileId } from './localAthletes.js';
import { createMagmafitProvider } from '../api/providers/magmafit.js';
import { createTreinusProvider } from '../api/providers/treinus.js';
import { createPlatformServices } from '../api/services.js';
import { fromRoot } from './projectRoot.js';

export function parseArgs(argv) {
  const out = { _: [] };
  for (const arg of argv) {
    const match = arg.match(/^--([^=]+)(?:=(.*))?$/);
    if (match) out[match[1]] = match[2] ?? true;
    else out._.push(arg);
  }
  return out;
}

export function profileIdFrom() {
  return ensureLocalProfileId({ file: fromRoot('data', 'atletas.json') });
}

export async function loadAthlete(profileId, athleteId) {
  if (!athleteId) throw new Error('--athlete-id=<uuid> obrigatório');
  const athlete = await createLocalAthleteRepository({ file: fromRoot('data', 'atletas.json') }).get({ profileId, athleteId });
  if (!athlete) throw new Error(`Atleta ${athleteId} não encontrado no profile ${profileId}`);
  return athlete;
}

export function slugify(name) {
  return String(name).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function nextMonday(today = new Date()) {
  const date = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate(), 12));
  date.setUTCDate(date.getUTCDate() + (((8 - date.getUTCDay()) % 7) || 7));
  return date.toISOString().slice(0, 10);
}

export function addDays(iso, days) {
  return new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}

export function artifactPath(athlete, weekStart, domain) {
  return fromRoot('output', 'motor', slugify(athlete.fullName), `${weekStart}-${domain}.json`);
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

// analyze-athlete é a agregação determinística já usada em produção; roda como processo
// porque é script com efeitos de console e arquivo.
export function runAnalyzeAthlete(profileId, athleteId) {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kit-analyze-')), 'analysis.json');
  const run = spawnSync(process.execPath, [
    fromRoot('scripts', 'analyze-athlete.js'),
    `--profile-id=${profileId}`,
    `--athlete-id=${athleteId}`,
    '--with-execution',
    `--out=${out}`,
  ], { encoding: 'utf8', cwd: fromRoot() });
  if (run.status !== 0) throw new Error(`analyze-athlete falhou: ${run.stderr || run.stdout}`);
  return readJson(out);
}

export function createServices() {
  return createPlatformServices({
    repository: createLocalAthleteRepository({ file: fromRoot('data', 'atletas.json') }),
    providers: {
      magmafit: createMagmafitProvider(),
      treinus: createTreinusProvider({ allowRelogin: true }),
    },
  });
}

export async function publishArtifact({ domain, file, confirm, assertArtifact }) {
  const artifact = readJson(file);
  const service = createServices()[domain === 'corrida' ? 'running' : 'strength'];
  const request = {
    profileId: artifact.profile_id,
    athleteId: artifact.athlete_id,
    artifact,
    ...(artifact.approval ? { approval: artifact.approval } : {}),
  };
  if (!confirm) {
    assertArtifact(artifact, { publication: false });
    const result = await service.preview(request);
    artifact.preflight = {
      ok: result.ok === true,
      at: new Date().toISOString(),
      content_hash: prescriptionContentHash(artifact),
      result,
    };
    writeJson(file, artifact);
    return { mode: 'dry-run', ...artifact.preflight };
  }
  assertArtifact(artifact, { publication: true });
  const result = await service.publish(request);
  artifact.publication = { ok: result.ok === true, at: new Date().toISOString(), result };
  writeJson(file, artifact);
  return { mode: 'publish', ...artifact.publication };
}

// --compacto: JSON numa linha, para agente ler o arquivo sem pagar a indentação em tokens.
export function formatCliResult(result, argv) {
  return argv.includes('--compacto') ? JSON.stringify(result) : JSON.stringify(result, null, 2);
}

export function runCli(main) {
  main(process.argv.slice(2))
    .then((result) => {
      console.log(formatCliResult(result ? { proximo_passo: `Próximo passo: ${proximoPasso({ motor: process.argv[1].includes('motor-forca') ? 'forca' : 'corrida', argv: process.argv.slice(2), resultado: result })}`, ...result } : result, process.argv.slice(2)));
      process.exitCode = result?.ok === false ? 1 : 0;
    })
    .catch((error) => {
      // A camada da API embrulha a falha da plataforma; o coach precisa ver o motivo real.
      console.error(error.cause?.message ? `${error.message}: ${error.cause.message}` : error.message);
      console.error(`Próximo passo: ${proximoPassoDeErro()}`);
      process.exitCode = 1;
    });
}
