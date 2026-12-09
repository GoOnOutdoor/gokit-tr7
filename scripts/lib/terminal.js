import readline from 'node:readline/promises';

// Sem terminal interativo (agente rodando por script, CI) devolve null: os valores têm de vir por flag ou variável.
export function criarPerguntador() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return { perguntar: null, fechar() {} };
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  let mudo = false;
  const escreverOriginal = rl._writeToOutput.bind(rl);
  rl._writeToOutput = (texto) => escreverOriginal(mudo && !texto.includes('\n') ? '' : texto);
  return {
    async perguntar(texto, { segredo = false } = {}) {
      process.stdout.write(texto);
      mudo = segredo;
      try {
        return await rl.question('');
      } finally {
        mudo = false;
        if (segredo) process.stdout.write('\n');
      }
    },
    fechar: () => rl.close(),
  };
}
