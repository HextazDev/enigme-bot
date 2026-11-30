import { Client } from 'discord.js';
import { Transaction } from 'sequelize';
import { Joueur, Plateau, SeasonArchive } from '../db/models';
import {
  ArchivedBonusStar,
  ArchivedConfigSummary,
  ArchivedPlayerEntry,
  HallOfFameChampion,
  HallOfFameSeasonSummary,
  HallOfFameSummary,
  SeasonArchiveDTO,
} from '../domain/history';
import { resolveSeasonConfig } from '../domain/season-config';
import { endgame as ileEndgame } from '../gamemodes/ile_defis/endgame';
import { endgame as marioEndgame } from '../gamemodes/mario_party/endgame';
import { gameNow } from '../utils/clock';

export interface ArchiveSeasonParams {
  plateau: Plateau;
  players: Joueur[];
  summary: unknown;
  endedAt?: Date;
  client?: Pick<Client, 'users'> | null;
  transaction: Transaction;
}

function cachedUsername(client: Pick<Client, 'users'> | null | undefined, discordId: string): string | null {
  const user = client?.users?.cache?.get(discordId);
  return typeof user?.username === 'string' && user.username.length > 0 ? user.username : null;
}

function toIsoDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('Date archivée invalide');
  return date.toISOString();
}

function assignCompetitionRanks<T>(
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

function toPlayerEntry(
  player: Joueur,
  rank: number | null,
  tied: boolean,
  client: Pick<Client, 'users'> | null | undefined,
  dragonWinner?: boolean,
): ArchivedPlayerEntry {
  const entry: ArchivedPlayerEntry = {
    discord_id: player.discord_id,
    username: cachedUsername(client, player.discord_id),
    rank,
    tied,
    etoiles: player.etoiles,
    pieces: player.pieces,
    position: Math.max(1, player.position),
    est_fantome: player.est_fantome,
    stats: {
      cases_chance: player.stat_cases_chance,
      cases_malchance: player.stat_cases_malchance,
      cases_avancees: player.stat_cases_avancees,
      enigmes_trouvees: player.stat_enigmes_trouvees,
      objets_utilises: player.stat_objets_utilises,
    },
  };
  if (dragonWinner !== undefined) entry.dragon_winner = dragonWinner;
  return entry;
}

function buildConfigSummary(plateau: Plateau): ArchivedConfigSummary {
  const cfg = resolveSeasonConfig(plateau);
  return {
    preset: cfg.preset,
    maxTours: cfg.season.maxTours,
    ghostAfterDays: cfg.season.ghostAfterDays,
    bonusStarsCount: cfg.season.bonusStarsCount,
    starPrice: cfg.economy.starPrice,
    inventoryLimit: cfg.economy.inventoryLimit,
  };
}

function toArchiveDTO(row: SeasonArchive): SeasonArchiveDTO {
  return {
    id: row.id,
    season_number: row.season_number,
    started_at: row.started_at ? toIsoDate(row.started_at) : null,
    ended_at: toIsoDate(row.ended_at),
    game_mode: row.game_mode,
    game_variant: row.game_variant,
    game_map: row.game_map,
    tours_played: row.tours_played,
    winner_discord_id: row.winner_discord_id ?? null,
    podium: structuredClone(row.podium),
    rankings: structuredClone(row.rankings),
    bonus_stars: structuredClone(row.bonus_stars),
    config_summary: structuredClone(row.config_summary),
  };
}

/**
 * Snapshot a closing season into `season_archives` inside the caller's Sequelize transaction.
 * Returns null without writing when 0 players participated (avoids polluting the Hall of Fame).
 */
export async function archiveSeasonInTransaction({
  plateau,
  players,
  summary,
  endedAt = gameNow(),
  client,
  transaction,
}: ArchiveSeasonParams): Promise<SeasonArchive | null> {
  if (!players.length) return null;

  const activePlayers = players.filter(p => !p.est_fantome);
  const ghostPlayers = [...players.filter(p => p.est_fantome)]
    .sort((a, b) => a.discord_id.localeCompare(b.discord_id));

  let rankedActive: ArchivedPlayerEntry[] = [];
  let bonusStars: ArchivedBonusStar[] = [];
  let winnerDiscordId: string | null = null;

  if (plateau.game_mode === 'ile_defis') {
    const parsed = ileEndgame.parseSummary(summary);
    const dragonSet = new Set(parsed.dragonWinners);
    const sorted = [...activePlayers].sort((a, b) =>
      Number(dragonSet.has(b.discord_id)) - Number(dragonSet.has(a.discord_id))
      || b.position - a.position
      || a.discord_id.localeCompare(b.discord_id),
    );
    const ranked = assignCompetitionRanks(sorted, (a, b) => {
      const aDragon = dragonSet.has(a.discord_id);
      const bDragon = dragonSet.has(b.discord_id);
      if (aDragon || bDragon) return aDragon === bDragon;
      return a.position === b.position;
    });
    rankedActive = ranked.map(({ item, rank, tied }) =>
      toPlayerEntry(item, rank, tied, client, dragonSet.has(item.discord_id)),
    );
    const activeDragonWinner = parsed.dragonWinners.find(id => activePlayers.some(p => p.discord_id === id));
    winnerDiscordId = activeDragonWinner ?? rankedActive[0]?.discord_id ?? null;
  } else {
    const parsed = plateau.game_mode === 'mario_party' ? marioEndgame.parseSummary(summary) : null;
    if (parsed) {
      bonusStars = parsed.bonus.map(b => ({
        ...(b.id ? { id: b.id } : {}),
        name: b.name,
        desc: b.desc,
        winners: [...b.winners],
      }));
    }
    const sorted = [...activePlayers].sort((a, b) =>
      b.etoiles - a.etoiles
      || b.pieces - a.pieces
      || a.discord_id.localeCompare(b.discord_id),
    );
    const ranked = assignCompetitionRanks(sorted, (a, b) => a.etoiles === b.etoiles && a.pieces === b.pieces);
    rankedActive = ranked.map(({ item, rank, tied }) => toPlayerEntry(item, rank, tied, client));
    winnerDiscordId = rankedActive[0]?.discord_id ?? null;
  }

  const podium = rankedActive.slice(0, 3);
  const rankings: ArchivedPlayerEntry[] = [
    ...rankedActive,
    ...ghostPlayers.map(p => toPlayerEntry(p, null, false, client)),
  ];

  const maxSeason = await SeasonArchive.max<number, SeasonArchive>('season_number', { transaction });
  const seasonNumber = (typeof maxSeason === 'number' && Number.isSafeInteger(maxSeason) ? maxSeason : 0) + 1;

  return SeasonArchive.create({
    season_number: seasonNumber,
    started_at: plateau.season_started_at ?? null,
    ended_at: endedAt,
    game_mode: plateau.game_mode,
    game_variant: plateau.game_variant,
    game_map: plateau.game_map,
    tours_played: plateau.tour,
    winner_discord_id: winnerDiscordId,
    podium,
    rankings,
    bonus_stars: bonusStars,
    config_summary: buildConfigSummary(plateau),
  }, { transaction });
}

/** List archived seasons (newest first) as plain serializable DTOs for Discord and WebApp consumers. */
export async function listSeasonArchives(options?: { limit?: number; offset?: number }): Promise<SeasonArchiveDTO[]> {
  const limit = options?.limit;
  const offset = options?.offset;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new RangeError('limit doit être un entier strictement positif.');
  }
  if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) {
    throw new RangeError('offset doit être un entier positif ou nul.');
  }
  const rows = await SeasonArchive.findAll({
    order: [['season_number', 'DESC']],
    ...(limit !== undefined ? { limit } : {}),
    ...(offset !== undefined ? { offset } : {}),
  });
  return rows.map(toArchiveDTO);
}

/** Fetch a single archived season by its 1-based season number. */
export async function getSeasonArchive(seasonNumber: number): Promise<SeasonArchiveDTO | null> {
  if (!Number.isSafeInteger(seasonNumber) || seasonNumber < 1) return null;
  const row = await SeasonArchive.findOne({ where: { season_number: seasonNumber } });
  return row ? toArchiveDTO(row) : null;
}

/** Compute the global Hall of Fame (cumulative champions + recent seasons) across all archived seasons. */
export async function getHallOfFame(options?: { recentLimit?: number }): Promise<HallOfFameSummary> {
  const recentLimit = options?.recentLimit ?? 10;
  if (!Number.isSafeInteger(recentLimit) || recentLimit < 1) {
    throw new RangeError('recentLimit doit être un entier strictement positif.');
  }

  const rows = await SeasonArchive.findAll({ order: [['season_number', 'ASC']] });
  const archives = rows.map(toArchiveDTO);
  const byPlayer = new Map<string, HallOfFameChampion>();

  for (const archive of archives) {
    for (const entry of archive.rankings) {
      if (entry.est_fantome) continue;
      let stats = byPlayer.get(entry.discord_id);
      if (!stats) {
        stats = {
          discord_id: entry.discord_id,
          username: entry.username,
          wins: 0,
          podiums: 0,
          seasonsPlayed: 0,
          totalStars: 0,
          totalCoins: 0,
          lastWinSeason: null,
        };
        byPlayer.set(entry.discord_id, stats);
      } else if (entry.username) {
        stats.username = entry.username;
      }
      stats.seasonsPlayed += 1;
      stats.totalStars += entry.etoiles;
      stats.totalCoins += entry.pieces;
      if (entry.rank === 1) {
        stats.wins += 1;
        stats.lastWinSeason = archive.season_number;
      }
      if (entry.rank !== null && entry.rank <= 3) {
        stats.podiums += 1;
      }
    }
  }

  const champions = [...byPlayer.values()].sort((a, b) =>
    b.wins - a.wins
    || b.podiums - a.podiums
    || b.totalStars - a.totalStars
    || b.totalCoins - a.totalCoins
    || a.discord_id.localeCompare(b.discord_id),
  );

  const recentSeasons: HallOfFameSeasonSummary[] = [...archives]
    .reverse()
    .slice(0, recentLimit)
    .map(archive => {
      const winnerEntry = archive.winner_discord_id
        ? archive.rankings.find(r => r.discord_id === archive.winner_discord_id) ?? null
        : null;
      return {
        season_number: archive.season_number,
        started_at: archive.started_at,
        ended_at: archive.ended_at,
        game_mode: archive.game_mode,
        game_variant: archive.game_variant,
        game_map: archive.game_map,
        tours_played: archive.tours_played,
        winner_discord_id: archive.winner_discord_id,
        winner_username: winnerEntry?.username ?? null,
        player_count: archive.rankings.length,
        active_player_count: archive.rankings.filter(r => !r.est_fantome).length,
        preset: archive.config_summary.preset,
      };
    });

  return {
    totalSeasons: archives.length,
    champions,
    recentSeasons,
  };
}
