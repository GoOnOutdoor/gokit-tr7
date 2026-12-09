#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { verificar } from './lib/instalacao.js';
import { depsReais } from './lib/instalacao-real.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const resultado = await verificar({ raiz, deps: depsReais(raiz) });
process.exitCode = resultado.pronto ? 0 : 1;
