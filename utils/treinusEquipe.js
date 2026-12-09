import './configLoader.js';

// O endereço do Treinus da equipe vem do .env (TREINUS_LOGIN_URL, gravado pelo instalador); não fica no código.
export function treinusBaseUrl() {
  const loginUrl = process.env.TREINUS_LOGIN_URL;
  if (!loginUrl) throw new Error('TREINUS_LOGIN_URL ausente no .env; rode npm run instalar');
  return new URL(loginUrl).origin;
}

export const treinusHost = () => new URL(treinusBaseUrl()).host;
