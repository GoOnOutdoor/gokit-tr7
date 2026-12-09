#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { vincular } from './lib/vinculo.js';
import { depsVinculoReais } from './lib/vinculo-real.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: { nome: { type: 'string' }, 'treinus-id': { type: 'string' }, 'magmafit-id': { type: 'string' }, 'sem-magmafit': { type: 'boolean' } },
});

if (!values.nome?.trim()) {
  console.error('Faltou o nome do aluno.');
  console.error('Próximo passo: pergunte o nome ao treinador e rode npm run vincular -- --nome="<nome>".');
  process.exit(1);
}

const deps = depsVinculoReais(raiz);
let resultado;
try {
  resultado = await vincular(
    { nome: values.nome, treinusId: values['treinus-id'], magmafitId: values['magmafit-id'], semMagmafit: values['sem-magmafit'] },
    { repo: await deps.repositorio(), treinus: deps.treinus, magmafit: deps.magmafit },
  );
} catch (erro) {
  console.error(`Não consegui ler os alunos do Treinus: ${erro.message}`);
  console.error('Próximo passo: rode npm run verificar e faça a correção que ele indicar. Se persistir, mostre o erro ao treinador e pare.');
  process.exit(1);
}
console.log(resultado.linhas.join('\n'));
process.exitCode = resultado.ok ? 0 : 1;
