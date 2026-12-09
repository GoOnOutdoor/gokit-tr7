import { createHash } from 'node:crypto';

export function publicActivityId(parts) {
  const digest = createHash('sha256').update(parts.join('\u001f')).digest('hex').slice(0, 16);
  return `activity_${digest}`;
}

export function activityKind(value) {
  const normalized = String(value || '').toLocaleLowerCase('pt-BR');
  if (normalized.includes('corrida') || normalized.includes('running')) return 'running';
  if (normalized.includes('muscula') || normalized.includes('força')) return 'strength';
  return 'activity';
}
