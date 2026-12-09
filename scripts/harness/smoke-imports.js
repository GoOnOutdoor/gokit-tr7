import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CARREGAR = [
  ['skills/motor-corrida/index.js', 'main'],
  ['skills/motor-forca/index.js', 'main'],
  ['utils/localAthletes.js', 'createLocalAthleteRepository'],
  ['api/services.js', 'createPlatformServices'],
];

let falhas = 0;
for (const [arquivo, exportado] of CARREGAR) {
  try {
    const modulo = await import(pathToFileURL(path.join(RAIZ, arquivo)).href);
    if (typeof modulo[exportado] !== 'function') throw new Error(`falta ${exportado}`);
    console.log(`  ok ${arquivo}`);
  } catch (erro) {
    falhas += 1;
    console.error(`  falhou ${arquivo}: ${erro.message}`);
  }
}

if (falhas) {
  console.error(`[harness:smoke] ${falhas} módulo(s) não carregaram.`);
  process.exit(1);
}
console.log('[harness:smoke] tudo carregou.');
