// Vínculo de aluno pelo nome: busca no Treinus do treinador e no MagmaFit da conta e grava no
// cadastro local. Só o texto sai daqui; quem imprime e define o código de saída é o comando.

const normalizar = (texto) => String(texto ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// Nome igual (sem acento nem maiúscula) vale mais que nome parecido; parecido = cada palavra
// pedida é o começo de uma palavra do nome.
function candidatos(lista, nome) {
  const alvo = normalizar(nome);
  const exatos = lista.filter((item) => normalizar(item.nome) === alvo);
  if (exatos.length) return exatos;
  const palavras = alvo.split(' ');
  return lista.filter((item) => {
    const doNome = normalizar(item.nome).split(' ');
    return palavras.every((palavra) => doNome.some((candidata) => candidata.startsWith(palavra)));
  });
}

// O token do Treinus vem codificado (%3D). A flag mostra e aceita a forma decodificada, porque % quebra
// no cmd do Windows; as duas formas valem como o mesmo aluno.
function decodificar(id) {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}
const mesmoId = (a, b) => decodificar(a) === decodificar(b);

const descrever = (item) => `${item.nome}${item.email ? ` (${item.email})` : ''}`;

function pergunta({ noTreinus, noMagmafit, ambiguaTreinus, ambiguaMagmafit }) {
  const linhas = ['Mais de um aluno com esse nome. Nada foi gravado.'];
  const listar = (titulo, lista, flag) => {
    linhas.push(`${titulo}:`);
    for (const item of lista) linhas.push(`  ${descrever(item)} -> ${flag}="${decodificar(item.id)}"`);
  };
  if (ambiguaTreinus) listar('Treinus', noTreinus, '--treinus-id');
  if (ambiguaMagmafit) listar('MagmaFit', noMagmafit, '--magmafit-id');
  const flags = [ambiguaTreinus && '--treinus-id=<id>', ambiguaMagmafit && '--magmafit-id=<id>'].filter(Boolean).join(' ');
  linhas.push(`Próximo passo: pergunte ao treinador qual é cada aluno (use e-mail ou outro dado da lista). Depois rode de novo o mesmo vincular com ${flags}. Se o aluno não existe no MagmaFit, use --sem-magmafit.`);
  return { ok: false, linhas };
}

function escolher(lista, id, plataforma) {
  if (!id) return { lista };
  const achado = lista.find((item) => mesmoId(item.id, id));
  if (!achado) return { erro: `A id ${id} não é um dos candidatos do ${plataforma} para esse nome.` };
  return { lista: [achado] };
}

const falha = (...linhas) => ({ ok: false, linhas });

export async function vincular({ nome, treinusId, magmafitId, semMagmafit = false }, { repo, treinus, magmafit }) {
  const deTreinus = escolher(candidatos(await treinus(), nome), treinusId, 'Treinus');
  if (deTreinus.erro) return falha(deTreinus.erro, 'Próximo passo: confira as ids em npm run vincular -- --nome="<nome>" e escolha uma da lista.');
  const noTreinus = deTreinus.lista;
  if (!noTreinus.length) {
    return falha(`Não achei "${nome}" no Treinus (alunos deste treinador). Nada foi gravado.`,
      'Próximo passo: peça ao treinador o nome como aparece no Treinus e rode npm run vincular de novo.');
  }

  let noMagmafit = [];
  if (!semMagmafit) {
    let lista;
    try {
      lista = await magmafit();
    } catch (erro) {
      return falha(`Não consegui ler os alunos do MagmaFit: ${erro.message}. Nada foi gravado.`,
        'Próximo passo: rode npm run verificar e faça a correção. Se o treinador quiser vincular só a corrida agora, rode de novo o mesmo comando com --sem-magmafit.');
    }
    const deMagmafit = escolher(candidatos(lista, nome), magmafitId, 'MagmaFit');
    if (deMagmafit.erro) return falha(deMagmafit.erro, 'Próximo passo: confira as ids em npm run vincular -- --nome="<nome>" e escolha uma da lista.');
    noMagmafit = deMagmafit.lista;
  }

  const ambiguaTreinus = noTreinus.length > 1;
  const ambiguaMagmafit = noMagmafit.length > 1;
  if (ambiguaTreinus || ambiguaMagmafit) return pergunta({ noTreinus, noMagmafit, ambiguaTreinus, ambiguaMagmafit });

  const [t] = noTreinus;
  const [m] = noMagmafit;
  const { id } = repo.register({ fullName: t.nome, treinus: t.id, magmafit: m?.id });
  const forca = m
    ? `MagmaFit: vinculado (${m.nome})`
    : `MagmaFit: não encontrado${semMagmafit ? ' (pedido do treinador)' : ''}. A força fica indisponível para este aluno até ele existir no MagmaFit.`;
  return {
    ok: true,
    linhas: [
      `Aluno vinculado: ${t.nome} (id ${id})`,
      `Treinus: vinculado (${t.nome})`,
      forca,
      `Próximo passo: rode npm run motor:corrida -- contexto --athlete-id=${id}${m ? ' e depois npm run motor:forca -- contexto com o mesmo id' : ' (força indisponível: avise o treinador)'}.`,
    ],
  };
}

export async function alunosVinculados({ repo }) {
  const alunos = (await repo.listAll({ profileId: repo.profileId() }))
    .filter((aluno) => Object.keys(aluno.platforms).length)
    .sort((a, b) => a.fullName.localeCompare(b.fullName, 'pt-BR'));
  if (!alunos.length) {
    return { ok: true, linhas: ['Nenhum aluno vinculado neste computador.', 'Próximo passo: pergunte ao treinador o nome do aluno e rode npm run vincular -- --nome="<nome>".'] };
  }
  return {
    ok: true,
    linhas: [
      ...alunos.map((aluno) => `${aluno.id} | ${aluno.fullName} | corrida: ${aluno.platforms.treinus ? 'sim' : 'indisponível'} | força: ${aluno.platforms.magmafit ? 'sim' : 'indisponível'}`),
      'Próximo passo: use o id do aluno escolhido nos comandos dos motores (--athlete-id=<id>). Aluno que não está na lista: npm run vincular -- --nome="<nome>".',
    ],
  };
}
