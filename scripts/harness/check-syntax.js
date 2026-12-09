import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PULAR = new Set(['node_modules', '.git', 'data', 'state', 'output', 'logs']);

function listar(dir, saida = []) {
  for (const entrada of fs.readdirSync(dir, { withFileTypes: true })) {
    if (PULAR.has(entrada.name)) continue;
    const caminho = path.join(dir, entrada.name);
    if (entrada.isDirectory()) listar(caminho, saida);
    else if (entrada.name.endsWith('.js')) saida.push(caminho);
  }
  return saida;
}

const arquivos = listar(RAIZ);
const falhas = arquivos.filter((arquivo) => spawnSync(process.execPath, ['--check', arquivo], { encoding: 'utf8' }).status !== 0);

if (falhas.length) {
  console.error(`[harness:syntax] erro de sintaxe em:\n${falhas.map((f) => `  ${path.relative(RAIZ, f)}`).join('\n')}`);
  process.exit(1);
}
console.log(`[harness:syntax] ${arquivos.length} arquivos conferidos.`);
