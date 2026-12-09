/**
 * Soma N dias a uma data ISO (YYYY-MM-DD) e retorna ISO.
 * Aritmética em UTC puro: independe de fuso/DST.
 * @param {string} iso
 * @param {number} days
 * @returns {string}
 */
export function addDaysIso(iso, days) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function parseDdMmYyyy(raw) {
  const m = typeof raw === 'string' && raw.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}
