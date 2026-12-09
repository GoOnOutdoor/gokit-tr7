import fs from 'node:fs';
import path from 'node:path';

import Database from 'better-sqlite3';

import { fromRoot } from './projectRoot.js';

export const DEFAULT_EQUIPMENT_DB_PATH = fromRoot('data', 'motor-forca', 'equipamentos.sqlite');

// Inventário de ambientes de treino por atleta. Local por decisão do coach (2026-10-25);
// a chave inclui profile_id para manter o multi-tenant.
export function openEquipmentStore(file = DEFAULT_EQUIPMENT_DB_PATH) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.exec(`CREATE TABLE IF NOT EXISTS ambientes (
    profile_id TEXT NOT NULL,
    athlete_id TEXT NOT NULL,
    nome TEXT NOT NULL,
    tipo TEXT NOT NULL,
    dias TEXT NOT NULL,
    equipamentos TEXT NOT NULL,
    confirmado_por TEXT NOT NULL,
    confirmado_em TEXT NOT NULL,
    PRIMARY KEY (profile_id, athlete_id, nome)
  )`);

  const toEnvironment = (row) => ({
    nome: row.nome,
    tipo: row.tipo,
    dias: JSON.parse(row.dias),
    equipamentos: JSON.parse(row.equipamentos),
    confirmado_por: row.confirmado_por,
    confirmado_em: row.confirmado_em,
  });

  return {
    // Uma lista nova do coach substitui a anterior inteira.
    set({ profileId, athleteId, nome, tipo, dias, equipamentos, confirmadoPor, at = new Date().toISOString() }) {
      if (!profileId || !athleteId || !nome || !tipo) throw new Error('profileId, athleteId, nome e tipo são obrigatórios');
      if (!Array.isArray(dias) || !Array.isArray(equipamentos) || !equipamentos.length) {
        throw new Error('dias e equipamentos devem ser listas; equipamentos não pode ser vazia');
      }
      if (!confirmadoPor) throw new Error('confirmadoPor obrigatório');
      db.prepare(`INSERT INTO ambientes (profile_id, athlete_id, nome, tipo, dias, equipamentos, confirmado_por, confirmado_em)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (profile_id, athlete_id, nome) DO UPDATE SET
          tipo = excluded.tipo, dias = excluded.dias, equipamentos = excluded.equipamentos,
          confirmado_por = excluded.confirmado_por, confirmado_em = excluded.confirmado_em`)
        .run(profileId, athleteId, nome, tipo, JSON.stringify(dias), JSON.stringify(equipamentos), confirmadoPor, at);
      return this.list({ profileId, athleteId }).find((environment) => environment.nome === nome);
    },
    list({ profileId, athleteId }) {
      return db.prepare('SELECT * FROM ambientes WHERE profile_id = ? AND athlete_id = ? ORDER BY nome')
        .all(profileId, athleteId).map(toEnvironment);
    },
    close() {
      db.close();
    },
  };
}
