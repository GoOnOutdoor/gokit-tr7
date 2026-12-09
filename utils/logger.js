/**
 * Simple structured logger.
 * Prefixes every message with [app] and timestamp.
 * In production, can be swapped for pino without changing call sites.
 */

function timestamp() {
  return new Date().toISOString();
}

/**
 * Creates a logger instance for a specific skill/module.
 * @param {string} name - e.g. 'mfit-login', 'worker'
 */
export function createLogger(name) {
  const prefix = `[${name}]`;

  return {
    info(msg, data) {
      const line = data ? `${prefix} ${msg} ${JSON.stringify(data)}` : `${prefix} ${msg}`;
      console.log(`${timestamp()} ${line}`);
    },

    warn(msg, data) {
      const line = data ? `${prefix} WARN: ${msg} ${JSON.stringify(data)}` : `${prefix} WARN: ${msg}`;
      console.warn(`${timestamp()} ${line}`);
    },

    error(msg, error) {
      const detail = error instanceof Error ? error.message : error;
      console.error(`${timestamp()} ${prefix} ERROR: ${msg}`, detail || '');
    },

    step(stepNum, msg) {
      console.log(`${timestamp()} ${prefix} [Step ${stepNum}] ${msg}`);
    },
  };
}
