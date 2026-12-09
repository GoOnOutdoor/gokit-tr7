// Roteiro do `npm run instalar` e do `npm run verificar`. Só módulos do Node no topo: o instalador
// roda antes de existir node_modules. O que toca rede, navegador e npm entra por `deps`
// (instalacao-real.js) para o roteiro ser testável sem nada disso.
import fs from 'node:fs';
import path from 'node:path';

const CAMINHO_LOGIN_TREINUS = '/Default.aspx?GoBackURL=%2fAdmin%2fAthlete%2fIndex';
const MINUTOS_ENTRE_CODIGOS = 10;
const TENTATIVAS = 3;

const ARQUIVO_ENV = (raiz) => path.join(raiz, '.env');
const ARQUIVO_PEDIDO = (raiz) => path.join(raiz, 'state', 'magmafit-codigo-pedido.json');

export function lerEnv(arquivo) {
  if (!fs.existsSync(arquivo)) return {};
  const valores = {};
  for (const linha of fs.readFileSync(arquivo, 'utf8').split(/\r?\n/)) {
    const m = linha.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const bruto = m[2];
    const aspas = bruto[0];
    valores[m[1]] = bruto.length > 1 && "'\"`".includes(aspas) && bruto.endsWith(aspas) ? bruto.slice(1, -1) : bruto.replace(/\s+#.*$/, '');
  }
  return valores;
}

function formatarValor(valor) {
  if (/^[A-Za-z0-9_@.+:/=%-]*$/.test(valor)) return valor;
  const aspas = ["'", '"', '`'].find((candidata) => !valor.includes(candidata));
  if (!aspas || /[\r\n]/.test(valor)) throw new Error('Esse valor tem caracteres que o .env não guarda (aspas dos três tipos ou quebra de linha).');
  return `${aspas}${valor}${aspas}`;
}

export function gravarEnv(arquivo, valores) {
  const linhas = fs.existsSync(arquivo) ? fs.readFileSync(arquivo, 'utf8').split(/\r?\n/) : [];
  if (linhas.at(-1) === '') linhas.pop();
  for (const [chave, valor] of Object.entries(valores)) {
    const nova = `${chave}=${formatarValor(valor)}`;
    const indice = linhas.findIndex((linha) => new RegExp(`^\\s*${chave}\\s*=`).test(linha));
    if (indice >= 0) linhas[indice] = nova;
    else linhas.push(nova);
  }
  fs.writeFileSync(arquivo, `${linhas.join('\n')}\n`, { mode: 0o600 });
  fs.chmodSync(arquivo, 0o600);
}

// O endereço da equipe no Treinus não vai no código do pacote: o treinador informa e ele fica só no .env.
export function loginUrlDoTreinus(digitado) {
  try {
    const url = new URL(/^https?:\/\//i.test(digitado) ? digitado : `https://${digitado}`);
    if (url.protocol !== 'https:' || !/^[a-z0-9-]+\.treinus\.com\.br$/i.test(url.hostname)) return null;
    return `${url.origin}${CAMINHO_LOGIN_TREINUS}`;
  } catch {
    return null;
  }
}

function flag(argv, nome) {
  const prefixo = `--${nome}=`;
  return argv.find((a) => a.startsWith(prefixo))?.slice(prefixo.length);
}

function versaoNodeOk(versao) {
  const [maior, menor] = versao.split('.').map(Number);
  return (maior === 22 && menor >= 3) || (maior > 22 && maior < 25);
}

function falha(problema, correcao) {
  return { pronto: false, problema, correcao };
}

function textoFinal(resultado) {
  return resultado.pronto
    ? 'pronto_para_usar: true'
    : `pronto_para_usar: false | problema: ${resultado.problema} | correção: ${resultado.correcao}`;
}

function encerrar(escrever, resultado, proximoPasso) {
  if (resultado.pronto) escrever(`proximo_passo: ${proximoPasso}`);
  else escrever(`proximo_passo: corrija o problema acima e rode de novo ${proximoPasso.includes('verificar') ? 'npm run verificar' : 'npm run instalar'}.`);
  escrever(textoFinal(resultado));
  return resultado;
}

const CORRECAO_NODE = 'Instale o Node 22 LTS (Windows: winget install OpenJS.NodeJS.LTS --version 22.12.0; Mac: https://nodejs.org) e abra um terminal novo.';

export function traduzirFalhaTreinus(erro) {
  const msg = String(erro?.message ?? erro);
  if (/still on login page|continua recusando a sessão|credenc|senha|password/i.test(msg)) {
    return { problema: 'o e-mail ou a senha do Treinus não foram aceitos', recusado: true };
  }
  if (/Executable doesn't exist|browserType\.launch|Chromium|chrome/i.test(msg)) {
    return { problema: 'não consegui abrir o navegador que faz o login do Treinus', navegador: true };
  }
  return { problema: `o Treinus não respondeu como esperado (${msg.split('\n')[0].slice(0, 160)})` };
}

function pedidoRecente(raiz, agora) {
  try {
    const { pedido_em: pedidoEm } = JSON.parse(fs.readFileSync(ARQUIVO_PEDIDO(raiz), 'utf8'));
    const minutos = Math.floor((agora - Date.parse(pedidoEm)) / 60_000);
    return minutos >= 0 && minutos < MINUTOS_ENTRE_CODIGOS ? minutos : null;
  } catch {
    return null;
  }
}

function anotarPedido(raiz, agora) {
  fs.mkdirSync(path.dirname(ARQUIVO_PEDIDO(raiz)), { recursive: true });
  fs.writeFileSync(ARQUIVO_PEDIDO(raiz), JSON.stringify({ pedido_em: new Date(agora).toISOString() }));
}

function liberarPedido(raiz) {
  fs.rmSync(ARQUIVO_PEDIDO(raiz), { force: true });
}

async function coletarCredenciais({ raiz, argv, env, perguntar, forcarPergunta = false }) {
  const doArquivo = lerEnv(ARQUIVO_ENV(raiz));
  const fonte = (flagNome, envNome) => flag(argv, flagNome) ?? env[envNome] ?? undefined;
  const novas = {
    treinusEmail: fonte('treinus-email', 'TREINUS_EMAIL'),
    treinusSenha: fonte('treinus-senha', 'TREINUS_PASSWORD'),
    magmafitEmail: fonte('magmafit-email', 'MAGMAFIT_EMAIL'),
    enderecoTreinus: fonte('treinus-url', 'TREINUS_URL'),
  };
  const guardadas = {
    treinusEmail: doArquivo.TREINUS_EMAIL,
    treinusSenha: doArquivo.TREINUS_PASSWORD,
    magmafitEmail: doArquivo.MAGMAFIT_EMAIL,
    enderecoTreinus: doArquivo.TREINUS_LOGIN_URL,
  };
  const campos = [
    ['treinusEmail', 'E-mail do Treinus: ', false],
    ['treinusSenha', 'Senha do Treinus (não aparece enquanto digita): ', true],
    ['magmafitEmail', 'E-mail do MagmaFit da equipe: ', false],
    ['enderecoTreinus', 'Endereço do Treinus da equipe (o que aparece na barra do navegador quando você entra; termina em treinus.com.br): ', false],
  ];
  const valores = {};
  for (const [campo, pergunta, segredo] of campos) {
    valores[campo] = forcarPergunta && perguntar && campo.startsWith('treinus')
      ? (await perguntar(pergunta, { segredo })).trim()
      : novas[campo] ?? guardadas[campo];
    if (!valores[campo] && perguntar) valores[campo] = (await perguntar(pergunta, { segredo })).trim();
  }
  return { valores, guardadas };
}

const NOMES_CAMPOS = { treinusEmail: 'e-mail do Treinus', treinusSenha: 'senha do Treinus', magmafitEmail: 'e-mail do MagmaFit', enderecoTreinus: 'endereço do Treinus' };

async function entrarNoTreinus({ deps, valores, guardadas, profileId, raiz, argv, env, perguntar, escrever }) {
  let atual = valores;
  for (let tentativa = 1; tentativa <= TENTATIVAS; tentativa += 1) {
    const mudou = atual.treinusEmail !== guardadas.treinusEmail || atual.treinusSenha !== guardadas.treinusSenha;
    try {
      await deps.testarTreinus({ profileId, email: atual.treinusEmail, senha: atual.treinusSenha, loginUrl: atual.loginUrl, forcar: mudou });
      return { ok: true, valores: atual };
    } catch (erro) {
      const traducao = traduzirFalhaTreinus(erro);
      if (!(traducao.recusado && perguntar && tentativa < TENTATIVAS)) return { ok: false, traducao };
      escrever(`[problema] ${traducao.problema}. Digite de novo.`);
      const refeitas = await coletarCredenciais({ raiz, argv: [], env: {}, perguntar, forcarPergunta: true });
      atual = { ...atual, treinusEmail: refeitas.valores.treinusEmail, treinusSenha: refeitas.valores.treinusSenha };
    }
  }
  return { ok: false, traducao: { problema: 'o Treinus não aceitou o login' } };
}

async function entrarNoMagmafit({ deps, raiz, profileId, email, argv, env, perguntar, escrever }) {
  if ((await deps.sessaoMagmafit(profileId)).ok) return { ok: true };

  let codigo = flag(argv, 'magmafit-codigo') ?? env.MAGMAFIT_CODIGO;
  if (!codigo) {
    const minutos = pedidoRecente(raiz, deps.agora());
    if (minutos === null) {
      await deps.pedirCodigoMagmafit({ email });
      anotarPedido(raiz, deps.agora());
      escrever('[ok] Código do MagmaFit pedido; chega pelo WhatsApp do treinador.');
    } else {
      escrever(`[ok] O código do MagmaFit já foi pedido há ${minutos} min; não peço outro.`);
    }
    if (!perguntar) {
      return {
        ok: false,
        problema: minutos === null
          ? 'falta o código do MagmaFit; ele acaba de ser pedido e chega pelo WhatsApp do treinador'
          : `falta o código do MagmaFit; ele já foi pedido há ${minutos} min e chega pelo WhatsApp do treinador`,
        correcao: 'com o código na mão, rode: npm run instalar -- --magmafit-codigo=<código> (ele vale por poucos minutos)',
      };
    }
  }

  for (let tentativa = 1; tentativa <= TENTATIVAS; tentativa += 1) {
    codigo ??= (await perguntar('Código do MagmaFit (chegou no WhatsApp): ')).trim();
    try {
      await deps.entrarMagmafit({ profileId, email, codigo });
      liberarPedido(raiz);
      return { ok: true };
    } catch (erro) {
      if (![400, 401, 403].includes(erro?.status)) {
        return { ok: false, problema: `o MagmaFit não respondeu como esperado (${String(erro.message).slice(0, 160)})`, correcao: 'confira a internet e rode npm run instalar de novo' };
      }
      if (!perguntar || tentativa === TENTATIVAS) {
        liberarPedido(raiz);
        return { ok: false, problema: 'o código do MagmaFit está errado ou vencido', correcao: 'rode npm run instalar (sem código) para pedir um novo e use-o logo que chegar' };
      }
      escrever('[problema] código do MagmaFit errado ou vencido. Digite de novo.');
      codigo = undefined;
    }
  }
  return { ok: false, problema: 'o código do MagmaFit não foi aceito', correcao: 'rode npm run instalar de novo' };
}

/**
 * Instala o necessário e confere os dois logins. Sem terminal (`perguntar` nulo), os valores têm de vir
 * por flags (`--treinus-email=`, `--treinus-senha=`, `--magmafit-email=`, `--magmafit-codigo=`) ou pelas
 * variáveis TREINUS_EMAIL, TREINUS_PASSWORD, MAGMAFIT_EMAIL e MAGMAFIT_CODIGO; o que faltar vira o problema.
 */
export async function instalar({ raiz, argv = [], env = {}, perguntar = null, deps, escrever = console.log }) {
  const ok = (texto) => escrever(`[ok] ${texto}`);
  const parar = (problema, correcao) => encerrar(escrever, falha(problema, correcao), 'npm run instalar');

  const versao = deps.versaoNode();
  if (!versaoNodeOk(versao)) return parar(`o Node ${versao} não serve (precisa do 22.3 até o 24)`, CORRECAO_NODE);
  ok(`Node ${versao}`);

  const { valores, guardadas } = await coletarCredenciais({ raiz, argv, env, perguntar });
  const faltando = Object.entries(valores).filter(([, v]) => !v).map(([campo]) => NOMES_CAMPOS[campo]);
  if (faltando.length) {
    return parar(
      `faltam ${faltando.join(', ')}`,
      'sem terminal interativo, passe os valores assim: npm run instalar -- --treinus-email=<e-mail> --treinus-senha=<senha> --magmafit-email=<e-mail da conta do MagmaFit> --treinus-url=<endereço do Treinus da equipe> (ou use as variáveis TREINUS_EMAIL, TREINUS_PASSWORD, MAGMAFIT_EMAIL e TREINUS_URL, que deixam a senha fora do histórico)',
    );
  }

  const loginUrl = loginUrlDoTreinus(valores.enderecoTreinus);
  if (!loginUrl) {
    return parar('o endereço do Treinus não parece certo', 'use o endereço que aparece na barra do navegador quando o treinador entra no Treinus (termina em treinus.com.br), por exemplo: --treinus-url=https://nome-da-equipe.treinus.com.br');
  }

  if (!await deps.dependenciasOk()) {
    escrever('Instalando dependências (npm ci), pode levar alguns minutos...');
    try { await deps.instalarDependencias(); } catch (erro) {
      return parar(`a instalação das dependências falhou (${String(erro.message).slice(0, 200)})`, 'confira a internet e rode npm run instalar de novo');
    }
  }
  ok('Dependências instaladas');

  if (!await deps.chromiumOk()) {
    escrever('Baixando o navegador usado no login do Treinus (cerca de 150 MB)...');
    try { await deps.baixarChromium(); } catch (erro) {
      return parar(`o download do navegador falhou (${String(erro.message).slice(0, 200)})`, 'confira a internet e rode npm run instalar de novo');
    }
  }
  ok('Navegador do login pronto');

  const profileId = await deps.perfil();
  gravarEnv(ARQUIVO_ENV(raiz), {
    MAGMAFIT_EMAIL: valores.magmafitEmail,
    TREINUS_LOGIN_URL: loginUrl,
    HEADLESS: 'true',
  });

  const treinus = await entrarNoTreinus({ deps, valores: { ...valores, loginUrl }, guardadas, profileId, raiz, argv, env, perguntar, escrever });
  if (!treinus.ok) {
    const { traducao } = treinus;
    return parar(traducao.problema, traducao.recusado
      ? 'rode de novo com os dados certos: npm run instalar -- --treinus-email=<e-mail> --treinus-senha=<senha> (confira entrando no site do Treinus)'
      : 'rode npm run instalar de novo; se repetir, mostre esta mensagem a quem te passou o pacote');
  }
  gravarEnv(ARQUIVO_ENV(raiz), { TREINUS_EMAIL: treinus.valores.treinusEmail, TREINUS_PASSWORD: treinus.valores.treinusSenha });
  ok('Login do Treinus funcionando');

  const magmafit = await entrarNoMagmafit({ deps, raiz, profileId, email: valores.magmafitEmail, argv, env, perguntar, escrever });
  if (!magmafit.ok) return parar(magmafit.problema, magmafit.correcao);
  ok('Login do MagmaFit funcionando');

  return encerrar(escrever, { pronto: true }, 'rode npm run verificar para conferir tudo e depois siga o AGENTS.md (vincular o primeiro aluno).');
}

/** Confere tudo sem perguntar nada; para no primeiro problema. */
export async function verificar({ raiz, deps, escrever = console.log }) {
  const parar = (problema, correcao) => encerrar(escrever, falha(problema, correcao), 'npm run verificar');
  const ok = (texto) => escrever(`[ok] ${texto}`);
  const instalador = 'rode npm run instalar';

  const versao = deps.versaoNode();
  if (!versaoNodeOk(versao)) return parar(`o Node ${versao} não serve (precisa do 22.3 até o 24)`, CORRECAO_NODE);
  ok(`Node ${versao}`);

  if (!await deps.dependenciasOk()) return parar('faltam as dependências do pacote', `${instalador}`);
  ok('Dependências instaladas');

  const env = lerEnv(ARQUIVO_ENV(raiz));
  const faltando = ['TREINUS_EMAIL', 'TREINUS_PASSWORD', 'TREINUS_LOGIN_URL', 'MAGMAFIT_EMAIL'].filter((chave) => !env[chave]);
  if (!fs.existsSync(ARQUIVO_ENV(raiz))) return parar('não existe o arquivo .env com os logins', `${instalador}`);
  if (faltando.length) return parar(`o .env está sem ${faltando.join(', ')}`, `${instalador}`);
  ok('Arquivo .env completo');

  if (!await deps.chromiumOk()) return parar('o navegador do login do Treinus não está baixado', `${instalador}`);
  ok('Navegador do login pronto');

  const profileId = await deps.perfil();
  try {
    await deps.testarTreinus({ profileId, email: env.TREINUS_EMAIL, senha: env.TREINUS_PASSWORD, loginUrl: env.TREINUS_LOGIN_URL, forcar: false });
  } catch (erro) {
    const traducao = traduzirFalhaTreinus(erro);
    return parar(traducao.problema, traducao.recusado
      ? 'a senha do Treinus mudou? rode npm run instalar -- --treinus-email=<e-mail> --treinus-senha=<senha>'
      : 'rode npm run verificar de novo; se repetir, rode npm run instalar');
  }
  ok('Sessão do Treinus válida');

  if (!(await deps.sessaoMagmafit(profileId)).ok) {
    return parar('a sessão do MagmaFit não existe ou está perto de vencer', 'rode npm run instalar para pedir o código novo do MagmaFit');
  }
  ok('Sessão do MagmaFit válida');

  return encerrar(escrever, { pronto: true }, 'siga o AGENTS.md (vincular o aluno e montar o treino).');
}
