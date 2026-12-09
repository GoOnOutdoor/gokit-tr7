import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Cadastro local: o mesmo contrato do repositório canônico (athletes + athlete_platforms),
// lido de um JSON por computador. Cada treinador guarda só os alunos que ele mesmo vinculou.
const PLATFORMS = ['treinus', 'magmafit'];

function read(file) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}

function load(file) {
  const data = read(file) ?? { profile_id: crypto.randomUUID(), athletes: [], platforms: [] };
  if (!data.profile_id) data.profile_id = crypto.randomUUID();
  return data;
}

export function ensureLocalProfileId({ file }) {
  const current = read(file);
  if (current?.profile_id) return current.profile_id;
  const data = load(file);
  write(file, data);
  return data.profile_id;
}

function platformMap(links, profileId) {
  const platforms = {};
  for (const link of links) {
    platforms[link.platform] = {
      externalId: link.external_id,
      status: link.status,
      profileId,
      athleteId: link.athlete_id,
      platform: link.platform,
    };
  }
  return platforms;
}

function canonicalAthlete(row, links, profileId) {
  return {
    id: row.id,
    profileId,
    fullName: row.full_name,
    level: row.level ?? null,
    status: row.status ?? null,
    platforms: platformMap(links.filter((link) => link.athlete_id === row.id), profileId),
  };
}

export function createLocalAthleteRepository({ file }) {
  const profileId = () => ensureLocalProfileId({ file });
  const own = (requested) => requested === profileId();

  return {
    profileId,

    register({ id, fullName, level = null, status = 'active', treinus, magmafit }) {
      const data = load(file);
      const links = { treinus, magmafit };
      const known = data.platforms.find((link) => PLATFORMS.some(
        (platform) => links[platform] && link.platform === platform && link.external_id === String(links[platform]),
      ));
      const current = data.athletes.find((row) => row.id === (known?.athlete_id ?? id));
      const row = { id: current?.id ?? id ?? crypto.randomUUID(), full_name: fullName, level, status };
      data.athletes = [...data.athletes.filter((item) => item !== current), row];
      for (const platform of PLATFORMS) {
        if (!links[platform]) continue;
        data.platforms = [
          ...data.platforms.filter((link) => !(link.athlete_id === row.id && link.platform === platform)),
          { athlete_id: row.id, platform, external_id: String(links[platform]), status: 'active' },
        ];
      }
      write(file, data);
      return { id: row.id };
    },

    async listAll({ profileId: requested }) {
      if (!requested) throw new Error('profileId obrigatório');
      if (!own(requested)) return [];
      const data = load(file);
      return data.athletes.map((row) => canonicalAthlete(row, data.platforms, requested));
    },

    async list({ profileId: requested, query = '', limit = 50 }) {
      const all = await this.listAll({ profileId: requested });
      const needle = query.toLowerCase();
      return all
        .filter((athlete) => Object.keys(athlete.platforms).length > 0)
        .filter((athlete) => athlete.fullName.toLowerCase().includes(needle))
        .slice(0, limit);
    },

    async get({ profileId: requested, athleteId }) {
      if (!own(requested)) return null;
      const data = load(file);
      const row = data.athletes.find((item) => item.id === athleteId);
      const links = data.platforms.filter((link) => link.athlete_id === athleteId);
      return row && links.length ? canonicalAthlete(row, links, requested) : null;
    },
  };
}
