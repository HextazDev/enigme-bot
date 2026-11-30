import { BONUS_STAR_IDS, BonusStarId, SeasonPresetId } from './season-config';
import { integer, record, strings } from './persisted';

const BONUS_STAR_ID_SET = new Set<string>(BONUS_STAR_IDS);
const PRESET_SET = new Set<string>(['standard', 'turbo', 'chaos', 'custom']);

export interface ArchivedPlayerStats {
  cases_chance: number;
  cases_malchance: number;
  cases_avancees: number;
  enigmes_trouvees: number;
  objets_utilises: number;
}

export interface ArchivedPlayerEntry {
  discord_id: string;
  username: string | null;
  rank: number | null;
  tied: boolean;
  etoiles: number;
  pieces: number;
  position: number;
  est_fantome: boolean;
  dragon_winner?: boolean;
  stats?: ArchivedPlayerStats;
}

export interface ArchivedBonusStar {
  id?: BonusStarId;
  name: string;
  desc: string;
  winners: string[];
}

export interface ArchivedConfigSummary {
  preset: SeasonPresetId;
  maxTours: number;
  ghostAfterDays: number;
  bonusStarsCount: number;
  starPrice: number;
  inventoryLimit: number;
}

export interface SeasonArchiveDTO {
  id: number;
  season_number: number;
  started_at: string | null;
  ended_at: string;
  game_mode: string;
  game_variant: string;
  game_map: string;
  tours_played: number;
  winner_discord_id: string | null;
  podium: ArchivedPlayerEntry[];
  rankings: ArchivedPlayerEntry[];
  bonus_stars: ArchivedBonusStar[];
  config_summary: ArchivedConfigSummary;
}

export interface HallOfFameChampion {
  discord_id: string;
  username: string | null;
  wins: number;
  podiums: number;
  seasonsPlayed: number;
  totalStars: number;
  totalCoins: number;
  lastWinSeason: number | null;
}

export interface HallOfFameWinner {
  discord_id: string;
  username: string | null;
}

export interface HallOfFameSeasonSummary {
  season_number: number;
  started_at: string | null;
  ended_at: string;
  game_mode: string;
  game_variant: string;
  game_map: string;
  tours_played: number;
  winner_discord_id: string | null;
  winner_username: string | null;
  winners: HallOfFameWinner[];
  player_count: number;
  active_player_count: number;
  preset: SeasonPresetId;
}

export interface HallOfFameSummary {
  totalSeasons: number;
  champions: HallOfFameChampion[];
  recentSeasons: HallOfFameSeasonSummary[];
}

/** Standard competition ranking (1, 1, 3 or 1, 2, 2) over a pre-sorted sequence. */
export function assignCompetitionRanks<T>(
  sorted: readonly T[],
  isTiedWith: (a: T, b: T) => boolean,
): Array<{ item: T; rank: number; tied: boolean }> {
  const ranks: number[] = [];
  for (let i = 0; i < sorted.length; i += 1) {
    if (i === 0) {
      ranks.push(1);
    } else {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      ranks.push(prev !== undefined && curr !== undefined && isTiedWith(prev, curr) ? (ranks[i - 1] ?? 1) : i + 1);
    }
  }
  const counts = new Map<number, number>();
  for (const r of ranks) counts.set(r, (counts.get(r) ?? 0) + 1);
  return sorted.map((item, i) => {
    const rank = ranks[i] ?? i + 1;
    return { item, rank, tied: (counts.get(rank) ?? 0) > 1 };
  });
}

export function assertArchivedPlayers(value: unknown, label: string): ArchivedPlayerEntry[] {
  if (!Array.isArray(value)) throw new TypeError(`Données invalides : ${label}`);
  return value.map(raw => {
    const data = record(raw, label);
    if (typeof data.discord_id !== 'string' || !data.discord_id) throw new TypeError(`Identifiant invalide dans ${label}`);
    if (data.username !== undefined && data.username !== null && typeof data.username !== 'string') {
      throw new TypeError(`Pseudo invalide dans ${label}`);
    }
    const rank = data.rank === null ? null : integer(data.rank, `${label}.rank`, 1);
    if (typeof data.tied !== 'boolean') throw new TypeError(`Indicateur ex-æquo invalide dans ${label}`);
    if (typeof data.est_fantome !== 'boolean') throw new TypeError(`Indicateur fantôme invalide dans ${label}`);
    if (data.est_fantome && rank !== null) {
      throw new TypeError(`Un fantôme ne peut pas être classé dans ${label}`);
    }
    if (!data.est_fantome && rank === null) {
      throw new TypeError(`Un joueur actif doit avoir un rang dans ${label}`);
    }
    if (data.dragon_winner !== undefined && typeof data.dragon_winner !== 'boolean') {
      throw new TypeError(`Indicateur dragon invalide dans ${label}`);
    }
    const entry: ArchivedPlayerEntry = {
      discord_id: data.discord_id,
      username: typeof data.username === 'string' ? data.username : null,
      rank,
      tied: data.tied,
      etoiles: integer(data.etoiles, `${label}.etoiles`),
      pieces: integer(data.pieces, `${label}.pieces`),
      position: integer(data.position, `${label}.position`, 1),
      est_fantome: data.est_fantome,
    };
    if (data.dragon_winner !== undefined) entry.dragon_winner = data.dragon_winner;
    if (data.stats !== undefined) {
      const s = record(data.stats, `${label}.stats`);
      entry.stats = {
        cases_chance: integer(s.cases_chance, `${label}.stats.cases_chance`),
        cases_malchance: integer(s.cases_malchance, `${label}.stats.cases_malchance`),
        cases_avancees: integer(s.cases_avancees, `${label}.stats.cases_avancees`),
        enigmes_trouvees: integer(s.enigmes_trouvees, `${label}.stats.enigmes_trouvees`),
        objets_utilises: integer(s.objets_utilises, `${label}.stats.objets_utilises`),
      };
    }
    return entry;
  });
}

export function assertArchivedBonusStars(value: unknown, label = 'bonus_stars'): ArchivedBonusStar[] {
  if (!Array.isArray(value)) throw new TypeError(`Données invalides : ${label}`);
  return value.map(raw => {
    const data = record(raw, label);
    if (typeof data.name !== 'string' || typeof data.desc !== 'string') {
      throw new TypeError(`Étoile bonus invalide dans ${label}`);
    }
    if (data.id !== undefined && (typeof data.id !== 'string' || !BONUS_STAR_ID_SET.has(data.id))) {
      throw new TypeError(`Identifiant d'étoile bonus invalide dans ${label}`);
    }
    return {
      ...(typeof data.id === 'string' ? { id: data.id as BonusStarId } : {}),
      name: data.name,
      desc: data.desc,
      winners: strings(data.winners, `${label}.winners`),
    };
  });
}

export function assertArchivedConfigSummary(value: unknown, label = 'config_summary'): ArchivedConfigSummary {
  const data = record(value, label);
  if (typeof data.preset !== 'string' || !PRESET_SET.has(data.preset)) {
    throw new TypeError(`Preset invalide dans ${label}`);
  }
  return {
    preset: data.preset as SeasonPresetId,
    maxTours: integer(data.maxTours, `${label}.maxTours`, 1),
    ghostAfterDays: integer(data.ghostAfterDays, `${label}.ghostAfterDays`, 1),
    bonusStarsCount: integer(data.bonusStarsCount, `${label}.bonusStarsCount`, 0),
    starPrice: integer(data.starPrice, `${label}.starPrice`, 0),
    inventoryLimit: integer(data.inventoryLimit, `${label}.inventoryLimit`, 1),
  };
}
