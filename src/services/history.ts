import { Client } from 'discord.js';
import { Transaction } from 'sequelize';
import { Joueur, Plateau, SeasonArchive } from '../db/models';
import {
  ArchivedConfigSummary,
  ArchivedPlayerEntry,
  HallOfFameChampion,
  HallOfFameSeasonSummary,
  HallOfFameSummary,
  HallOfFameWinner,
  SeasonArchiveDTO,
} from '../domain/history';
import { resolveSeasonConfig } from '../domain/season-config';
import { getActiveMode } from '../gamemodes/registry';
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

  const ghostPlayers = [...players.filter(p => p.est_fantome)]
    .sort((a, b) => a.discord_id.localeCompare(b.discord_id));

  const modeData = getActiveMode(plateau).getEndgame().buildArchiveData(players, plateau, summary);
  const rankedActive: ArchivedPlayerEntry[] = modeData.rankedActive.map(({ player, rank, tied, dragonWinner }) =>
    toPlayerEntry(player, rank, tied, client, dragonWinner),
  );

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
    winner_discord_id: modeData.winnerDiscordId,
    podium,
    rankings,
    bonus_stars: modeData.bonusStars,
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

  // Project only columns needed for aggregation to avoid loading/cloning podium & bonus_stars under lock.
  const rows = await SeasonArchive.findAll({
    attributes: [
      'season_number',
      'started_at',
      'ended_at',
      'game_mode',
      'game_variant',
      'game_map',
      'tours_played',
      'winner_discord_id',
      'rankings',
      'config_summary',
    ],
    order: [['season_number', 'ASC']],
  });
  const byPlayer = new Map<string, HallOfFameChampion>();

  for (const row of rows) {
    for (const entry of row.rankings) {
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
        stats.lastWinSeason = row.season_number;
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

  const recentSeasons: HallOfFameSeasonSummary[] = [...rows]
    .reverse()
    .slice(0, recentLimit)
    .map(row => {
      const winners: HallOfFameWinner[] = row.rankings
        .filter(r => !r.est_fantome && r.rank === 1)
        .map(r => ({ discord_id: r.discord_id, username: r.username }));
      if (!winners.length && row.winner_discord_id) {
        const fallback = row.rankings.find(r => r.discord_id === row.winner_discord_id) ?? null;
        winners.push({ discord_id: row.winner_discord_id, username: fallback?.username ?? null });
      }
      const primaryWinner = row.winner_discord_id
        ? row.rankings.find(r => r.discord_id === row.winner_discord_id) ?? null
        : null;
      return {
        season_number: row.season_number,
        started_at: row.started_at ? toIsoDate(row.started_at) : null,
        ended_at: toIsoDate(row.ended_at),
        game_mode: row.game_mode,
        game_variant: row.game_variant,
        game_map: row.game_map,
        tours_played: row.tours_played,
        winner_discord_id: row.winner_discord_id ?? null,
        winner_username: primaryWinner?.username ?? winners[0]?.username ?? null,
        winners,
        player_count: row.rankings.length,
        active_player_count: row.rankings.filter(r => !r.est_fantome).length,
        preset: row.config_summary.preset,
      };
    });

  return {
    totalSeasons: rows.length,
    champions,
    recentSeasons,
  };
}
