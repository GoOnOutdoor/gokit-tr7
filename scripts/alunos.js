#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { alunosVinculados } from './lib/vinculo.js';
import { depsVinculoReais } from './lib/vinculo-real.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const deps = depsVinculoReais(raiz);
console.log((await alunosVinculados({ repo: await deps.repositorio() })).linhas.join('\n'));
