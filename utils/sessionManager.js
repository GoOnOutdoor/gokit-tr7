import fs from 'fs';
import path from 'path';

import { fromRoot } from './projectRoot.js';

const STATE_DIR = fromRoot('state');

/**
 * Returns the absolute path to a state file.
 * Multi-user: pass userId to get per-user sessions.
 * @param {string} app - 'mfit' or 'treinus'
 * @param {string} [userId] - Profile UUID for multi-user sessions
 * @returns {string}
 */
export function getStatePath(app, userId) {
  if (!fs.existsSync(STATE_DIR)) fs.mkdirSync(STATE_DIR, { recursive: true });
  const filename = userId ? `${userId}-${app}-state.json` : `${app}-state.json`;
  return path.join(STATE_DIR, filename);
}

export function treinusLoginCommand(profileId) {
  return `npm run skill:treinus-login -- --profile-id=${profileId} --force`;
}

// Só chega aqui quando o login automático falhou (senha trocada, Treinus fora do ar).
export function treinusLoginFailedMessage(profileId, erro) {
  return `Sessão Treinus vencida e o login automático falhou (${erro.message}): precisa do Wesley, que confere a senha no .env e roda \`${treinusLoginCommand(profileId)}\`.`;
}

/**
 * Reads a Playwright storage state file.
 * Returns null for missing or corrupt files.
 * @param {string} statePath
 * @returns {object|null}
 */
export function readSessionState(statePath) {
  if (!statePath || !fs.existsSync(statePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf-8'));
  } catch {
    return null;
  }
}

/**
 * Checks only whether a storage state file is structurally usable.
 * This does not prove that the remote platform session is authenticated.
 * @param {string} statePath
 * @returns {boolean}
 */
export function hasStoredSessionAtPath(statePath) {
  const state = readSessionState(statePath);
  return Array.isArray(state?.cookies) && state.cookies.length > 0;
}

/**
 * Marks a state file as suspicious for later diagnosis.
 * @param {string} statePath
 * @param {string} reason
 * @param {object} [metadata]
 */
export function markSessionSuspiciousByPath(statePath, reason, metadata = {}) {
  if (!statePath) return null;
  const markerPath = `${statePath}.suspect.json`;
  const dir = path.dirname(markerPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const payload = {
    reason,
    markedAt: new Date().toISOString(),
    ...metadata,
  };
  fs.writeFileSync(markerPath, JSON.stringify(payload, null, 2));
  return markerPath;
}

/**
 * Deletes a storage state file and its diagnostic marker.
 * @param {string} statePath
 */
export function clearSessionByPath(statePath) {
  if (!statePath) return;
  if (fs.existsSync(statePath)) {
    fs.unlinkSync(statePath);
  }
  const markerPath = `${statePath}.suspect.json`;
  if (fs.existsSync(markerPath)) {
    fs.unlinkSync(markerPath);
  }
}
