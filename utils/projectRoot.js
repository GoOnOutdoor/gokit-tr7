import path from 'node:path';

/**
 * Raiz do projeto resolvida pelo módulo, não pelo cwd.
 * Sem isso, rodar uma skill de fora da raiz quebra o catálogo de templates,
 * o diretório de sessão e os artefatos — falha comum quando o processo é
 * disparado por outro diretório (Windows, launchd, spawn).
 */
export const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

export function fromRoot(...segments) {
  return path.join(PROJECT_ROOT, ...segments);
}
