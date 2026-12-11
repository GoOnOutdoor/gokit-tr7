const PASSO_ERRO = 'veja a seção "Erros que você resolve" do AGENTS.md e resolva sozinho se o erro estiver lá (erro de aluno: confira com npm run alunos). Se não estiver, ou se falhar 3 vezes, mostre o erro ao treinador em uma frase e pare.';

function publicar({ motor, comando, arquivo, confirm, resultado }) {
  if (!confirm && resultado.ok === false) {
    const nomes = motor === 'forca'
      ? 'Exercício que não existe na biblioteca: troque sozinho, sem perguntar, pelo nome exato de um dos "parecidos" com a mesma função e o mesmo equipamento, ou procure com '
        + `${comando} exercicios --busca="<exercício>". Não peça ao treinador para cadastrar exercício; no resumo, diga o que trocou. `
      : '';
    return `a simulação falhou: corrija no Artefato cada item de result.problems. ${nomes}Depois rode ${comando} validar ${arquivo} e simule de novo.`;
  }
  if (!confirm) {
    return 'mostre ao treinador o resumo das decisões e dos treinos. Pergunte: "Posso publicar?". Só com o "sim" dele: preencha approval no Artefato e rode '
      + `${comando} publicar ${arquivo} --confirm. Qualquer mudança no Artefato volta para a simulação.`;
  }
  if (resultado.ok === false) return 'diga ao treinador que NÃO publicou, mostre o motivo acima e pare. Não tente de novo sem ele pedir.';
  return 'diga ao treinador o que foi conferido na plataforma (veja publication). Se o aluno também faz força e esta era a corrida, siga para o motor-forca.';
}

function apagar({ comando, argv, confirm, resultado }) {
  if (resultado.ok === false) return 'diga ao treinador que NÃO apagou tudo, mostre not_deleted e pare.';
  if (!confirm) return `mostre ao treinador o que seria apagado (would_delete). Pergunte: "Posso apagar?". Só com o "sim": rode de novo o mesmo comando com --confirm (${comando} ${argv.join(' ')} --confirm).`;
  return 'diga ao treinador o que foi apagado e peça o que ele quer fazer agora.';
}

export function proximoPasso({ motor, argv, resultado }) {
  const comando = `npm run motor:${motor} --`;
  const [nome, arquivo] = argv.filter((arg) => !arg.startsWith('--'));
  const confirm = argv.includes('--confirm');
  if (nome === 'contexto') {
    return `escreva o Artefato no caminho de artifact_path, no formato da seção "Operação" do skills/motor-${motor}/SKILL.md. Depois rode ${comando} validar <caminho>.`;
  }
  if (nome === 'validar') {
    return resultado.ok
      ? `rode ${comando} publicar ${arquivo} (simulação, não envia nada ao aluno).`
      : `corrija no Artefato cada item de errors e rode ${comando} validar ${arquivo} de novo. Nunca pule o validar.`;
  }
  if (nome === 'publicar') return publicar({ motor, comando, arquivo, confirm, resultado });
  if (nome === 'apagar-treinos' || nome === 'apagar-rotinas') return apagar({ comando, argv, confirm, resultado });
  if (nome === 'exercicios') return 'use no Artefato o nome exatamente como aparece em exercicios; se nenhum servir, busque com outras palavras.';
  if (nome === 'equipamentos') return `com os equipamentos conferidos, rode ${comando} contexto --athlete-id=<id>.`;
  if (nome === 'magmafit-login') {
    return resultado.ok === false
      ? 'mostre o erro ao treinador e pare.'
      : 'se um código foi enviado, peça o código ao treinador (chega no WhatsApp) e rode npm run motor:forca -- magmafit-login --codigo=<código>. Se a sessão foi gravada, rode npm run verificar.';
  }
  return PASSO_ERRO;
}

export function proximoPassoDeErro() {
  return PASSO_ERRO;
}
