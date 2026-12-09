/**
 * Fonte de identidade e ciclos do analyze-athlete no pacote do treinador: cadastro local no
 * lugar do repositório central, e macros/micros lidos ao vivo do Treinus no lugar do espelho.
 */
import { createLocalAthleteRepository, ensureLocalProfileId } from '../../utils/localAthletes.js';
import { fetchLiveTreinusSnapshot } from '../../utils/treinusLive.js';
import { fromRoot } from '../../utils/projectRoot.js';

const file = () => fromRoot('data', 'atletas.json');

export async function loadIdentity({ athleteId, profileId }) {
  const athlete = await createLocalAthleteRepository({ file: file() }).get({ profileId, athleteId });
  if (!athlete) throw new Error(`Atleta ${athleteId} não está vinculado a este computador`);
  return {
    canonical: { id: athlete.id, full_name: athlete.fullName, primary_goal: null, level: athlete.level },
    platforms: Object.values(athlete.platforms).map((link) => ({
      platform: link.platform,
      external_id: link.externalId,
      status: link.status,
      link_confidence: null,
      link_method: 'local',
      last_synced_at: null,
    })),
  };
}

export async function loadCycles({ externalId }) {
  const { cycles } = await fetchLiveTreinusSnapshot({
    profileId: ensureLocalProfileId({ file: file() }),
    userToken: externalId,
    includeZones: false,
    allowMissingMacro: true,
  });
  const current = cycles.current_macro;
  return {
    macro: current && {
      id: null,
      number: current.macro_number,
      start: current.start_date,
      end: current.end_date,
      status: current.status,
      orientation: current.orientation,
      n_micros: cycles.micros.length,
    },
    micros: cycles.micros,
    orientationText: current?.orientation || null,
  };
}

export async function loadTreinusProfile() {
  return null;
}
