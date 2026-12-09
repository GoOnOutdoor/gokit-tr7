import dotenv from 'dotenv';
import { resolve } from 'path';

// quiet: o banner do dotenv ia para stdout e corrompia a saída JSON dos scripts.
dotenv.config({ path: resolve(import.meta.dirname, '../.env'), quiet: true });

/**
 * Returns credentials for a given platform.
 * @param {'mfit' | 'treinus'} platform
 * @returns {{ email: string, password: string, loginUrl: string }}
 */
export function getCredentials(platform) {
  if (platform === 'mfit') {
    return {
      email: process.env.MFIT_LOGIN_EMAIL,
      password: process.env.MFIT_LOGIN_PASSWORD,
      loginUrl: process.env.MFIT_LOGIN_URL,
    };
  }

  if (platform === 'treinus') {
    return {
      email: process.env.TREINUS_EMAIL,
      password: process.env.TREINUS_PASSWORD,
      loginUrl: process.env.TREINUS_LOGIN_URL,
    };
  }

  throw new Error(`Unknown platform: ${platform}`);
}

/**
 * Returns Minimax API credentials.
 * @returns {{ apiKey: string, model: string }}
 */
export function getMinimaxCredentials() {
  return {
    apiKey: getEnv('VITE_MINIMAX_API_KEY'),
    model: getEnv('VITE_MINIMAX_MODEL'),
  };
}

/**
 * Returns a specific env variable or throws if missing.
 * @param {string} key
 * @returns {string}
 */
export function getEnv(key) {
  const value = process.env[key];
  if (!value) throw new Error(`Missing env variable: ${key}`);
  return value;
}
