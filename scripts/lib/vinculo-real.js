// Ligações reais do vínculo: lista de alunos do Treinus (treinador logado) e do MagmaFit (conta da equipe).
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function depsVinculoReais(raiz) {
  const carregar = (relativo) => import(pathToFileURL(path.join(raiz, relativo)).href);
  const arquivo = path.join(raiz, 'data', 'atletas.json');
  let repoCache;
  const repositorio = async () => {
    repoCache ??= (await carregar('utils/localAthletes.js')).createLocalAthleteRepository({ file: arquivo });
    return repoCache;
  };

  return {
    repositorio,

    async treinus() {
      const { ensureTreinusHttpSession, encodeTreinusTokenOnce } = await carregar('utils/treinusHttp.js');
      const { getStatePath } = await carregar('utils/sessionManager.js');
      const profileId = (await repositorio()).profileId();
      const client = await ensureTreinusHttpSession({ profileId, statePath: getStatePath('treinus', profileId) });
      const resposta = await client.get('/Admin/Athlete/GetActiveAthletes');
      if (resposta.status !== 200 || !Array.isArray(resposta.json?.data)) {
        throw new Error(`O Treinus não devolveu a lista de alunos (HTTP ${resposta.status})`);
      }
      return resposta.json.data
        .map((linha) => {
          const token = String(linha.UserProfileUrl ?? linha.IdUser ?? '').match(/IdUser=([^&]+)/i)?.[1] ?? linha.UserProfileUrl ?? linha.IdUser;
          return token && linha.Name ? { id: encodeTreinusTokenOnce(token), nome: String(linha.Name).trim(), email: linha.email ?? null } : null;
        })
        .filter(Boolean);
    },

    async magmafit() {
      const { createMagmafitClient } = await carregar('utils/magmafitHttp.js');
      const client = createMagmafitClient({ profileId: (await repositorio()).profileId() });
      const alunos = await client.all('/api/Trainer/GetAllMyStudents?$filter=StudentActive eq true');
      return alunos.map((aluno) => ({ id: aluno.Id, nome: String(aluno.StudentDisplayName ?? '').trim(), email: aluno.StudentEmail ?? null }));
    },
  };
}
