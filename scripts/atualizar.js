#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// No Windows o npm é um .cmd, que só abre por shell.
const SHELL = process.platform === 'win32';

function executar(comando, args) {
  return spawnSync(comando, args, { cwd: RAIZ, encoding: 'utf8', shell: SHELL, stdio: ['ignore', 'pipe', 'pipe'] });
}

function npm(...args) {
  return spawnSync('npm', args, { cwd: RAIZ, stdio: 'inherit', shell: SHELL });
}

const hash = (arquivo) => {
  const caminho = path.join(RAIZ, arquivo);
  return fs.existsSync(caminho) ? createHash('sha1').update(fs.readFileSync(caminho)).digest('hex') : null;
};

function falhar(mensagem, proximo) {
  console.error(mensagem);
  console.error(`Próximo passo: ${proximo}`);
  process.exit(1);
}

const antes = { lock: hash('package-lock.json'), instrucao: hash('AGENTS.md') };
const versaoAntes = executar('git', ['rev-parse', 'HEAD']);
if (versaoAntes.status !== 0) {
  falhar('Esta pasta não veio de um git clone, então não dá para atualizar.',
    'peça ao treinador para apagar esta pasta e baixar de novo com git clone, como na mensagem que ele recebeu.');
}

const puxar = executar('git', ['pull', '--ff-only']);
if (puxar.status !== 0) {
  falhar(`Não consegui baixar a versão nova:\n${puxar.stderr || puxar.stdout}`,
    'mostre este erro ao treinador. Não apague nem mude arquivos para tentar consertar. Confira a internet e rode npm run atualizar de novo.');
}

const versaoDepois = executar('git', ['rev-parse', 'HEAD']).stdout.trim();
const mudou = versaoAntes.stdout.trim() !== versaoDepois;
console.log(mudou ? `Versão nova baixada (${versaoDepois.slice(0, 7)}).` : 'Já está na versão mais nova.');

if (hash('package-lock.json') !== antes.lock || !fs.existsSync(path.join(RAIZ, 'node_modules'))) {
  console.log('Instalando as dependências...');
  if (npm('ci', '--no-audit', '--no-fund').status !== 0) {
    falhar('A instalação das dependências falhou.', 'mostre o erro acima ao treinador e rode npm run atualizar de novo. Se falhar outra vez, pare.');
  }
}

const verificacao = npm('run', 'verificar');
if (verificacao.status !== 0) {
  falhar('O verificar achou um problema.',
    'faça a correção que o verificar indicou acima e rode npm run verificar de novo. Se ele mandou rodar npm run instalar, é a primeira vez nesta pasta: siga a seção "Primeira vez" do AGENTS.md.');
}

if (hash('AGENTS.md') !== antes.instrucao) {
  console.log('O AGENTS.md mudou nesta atualização.');
  console.log('Próximo passo: leia o AGENTS.md inteiro de novo, agora, antes de responder ao treinador. Depois pergunte o que ele quer montar.');
} else {
  console.log('Próximo passo: siga o AGENTS.md. Tudo pronto: pergunte ao treinador o que ele quer montar.');
}
