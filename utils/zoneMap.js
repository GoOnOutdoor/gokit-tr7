/** Mapeia a prescrição nova para Z1..Z5 e interpreta zonas A apenas na entrada histórica. */

export const LEGACY_A_TO_Z = Object.freeze({
  A1: 'Z1',
  A2: 'Z1',
  A3: 'Z2',
  A4: 'Z3',
  A5: 'Z4',
  A6: 'Z5',
});

const ZONES = new Set(['Z1', 'Z2', 'Z3', 'Z4', 'Z5']);

export function normalizeTrainingZone(zone) {
  if (zone == null || zone === '') return null;
  const key = String(zone).trim().toUpperCase();
  if (ZONES.has(key)) return key;
  return LEGACY_A_TO_Z[key] || null;
}

export function requireTrainingZone(zone, label = 'zona') {
  const normalized = normalizeTrainingZone(zone);
  if (!normalized) throw new Error(`${label} inválida: ${zone} (use Z1, Z2, Z3, Z4 ou Z5)`);
  return normalized;
}

export function trainingZoneLevel(zone) {
  const normalized = normalizeTrainingZone(zone);
  return normalized ? Number(normalized.slice(1)) : 0;
}

export function rewriteLegacyZonesInText(text = '') {
  if (text == null) return '';
  return String(text).replace(/\bA([1-6])\b/gi, (match) => LEGACY_A_TO_Z[match.toUpperCase()]);
}

export const ROLE_TO_ZONE = {
  easy: 'Z2',
  long: 'Z2',
  tempo: 'Z3',
  tempo_short: 'Z3',
  interval: 'Z4',
  strides: 'Z3',
  race: 'Z4',
  off: null,
  cross: 'Z2',
};

export function zoneFor(role) {
  return ROLE_TO_ZONE[role] ?? null;
}

export const ROLE_TO_TREINUS_TYPE = {
  easy: 'CL',
  long: 'LR',
  tempo: 'TR',
  tempo_short: 'TR',
  interval: 'II',
  strides: 'FTK',
  race: 'R',
  cross: 'REG',
  off: null,
};
