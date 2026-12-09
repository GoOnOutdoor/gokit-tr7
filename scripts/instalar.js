#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { instalar } from './lib/instalacao.js';
import { depsReais } from './lib/instalacao-real.js';
import { criarPerguntador } from './lib/terminal.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const terminal = criarPerguntador();

try {
  const resultado = await instalar({ raiz, argv: process.argv.slice(2), env: process.env, perguntar: terminal.perguntar, deps: depsReais(raiz) });
  process.exitCode = resultado.pronto ? 0 : 1;
} finally {
  terminal.fechar();
}
