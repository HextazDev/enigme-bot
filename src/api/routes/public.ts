import fs from 'node:fs/promises';
import { Client } from 'discord.js';
import { compareStarScore } from '../../domain/ranking';
import { Enigme, Joueur, Plateau, SeasonArchive } from '../../db/models';
import {
  BONUS_STAR_LABELS,
  homestretchThreshold,
  resolveAllItems,
  resolveSeasonConfig,
} from '../../domain/season-config';
import {
  hintHours,
  isBetDay,
  isBlackMarketDay,
  nextPublication,
  resolvePlanning,
  rewardBrackets,
} from '../../domain/schedule';
import { parseIslandBoardData } from '../../domain/persisted';
import { islandZoneLabelForCell, summarizeIslandBoard } from '../../gamemodes/ile_defis/board-meta';
import { getEnigmaFormat } from '../../enigmas/registry';
import { getActiveMode, getMode } from '../../gamemodes/registry';
import { getLockedUser } from '../../game/transaction';
import { getScheduledJobCount } from '../../game/cron';
import { getSeasonArchive, listSeasonArchives } from '../../services/history';
import { isSaturdayClosed, isSaturdayEventOpen, getNextSaturdayPlan } from '../../services/saturday';
import { resolveEffectiveRewards } from '../../services/enigma';
import { getScheduledSeason } from '../../services/season-schedule';
import { generateBoardImage, getBoardCacheGeneration } from '../../utils/canvas';
import { parisClock, parisDateKey } from '../../utils/time';
import { HttpApiError, stripLeadingEmoji } from '../http';

export interface PublicApiClient {
  isReady?: () => boolean;
  uptime?: number | null;
  users?: Pick<Client['users'], 'cache' | 'fetch'>;
}

interface ResolvedUserMeta {
  username: string;
  avatarUrl: string | null;
}

const USER_LOOKUP_BUDGET_MS = 1500;

async function resolveUserMetaMap(
  client: PublicApiClient | null | undefined,
  discordIds: string[],
  fallbackNames: Map<string, string> = new Map(),
): Promise<Map<string, ResolvedUserMeta>> {
  const unique = [...new Set(discordIds)];
  const map = new Map<string, ResolvedUserMeta>();
  const toFetch: string[] = [];

  for (const id of unique) {
    const cached = client?.users?.cache?.get(id);
    if (cached) {
      map.set(id, {
        username: cached.username,
        avatarUrl: typeof cached.displayAvatarURL === 'function' ? cached.displayAvatarURL({ extension: 'png', size: 128 }) : null,
      });
    } else {
      toFetch.push(id);
    }
  }

  if (toFetch.length && client?.users?.fetch) {
    const deadline = Date.now() + USER_LOOKUP_BUDGET_MS;
    for (const id of toFetch) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let timer: NodeJS.Timeout | undefined;
      try {
        const fetchPromise = client.users.fetch(id).catch(() => null);
        const user = await Promise.race([
          fetchPromise,
          new Promise<null>(resolve => {
            timer = setTimeout(() => resolve(null), Math.max(100, remaining));
            timer.unref();
          }),
        ]);
        if (user) {
          map.set(id, {
            username: user.username,
            avatarUrl: typeof user.displayAvatarURL === 'function' ? user.displayAvatarURL({ extension: 'png', size: 128 }) : null,
          });
        }
      } finally {
        clearTimeout(timer);
      }
    }
  }

  for (const id of unique) {
    if (!map.has(id)) {
      map.set(id, {
        username: fallbackNames.get(id) || `Joueur ${id.slice(-4)}`,
        avatarUrl: null,
      });
    }
  }

  return map;
}

export async function getPublicHealth(client: PublicApiClient | null | undefined, now: Date) {
  return {
    ok: true,
    botReady: client?.isReady ? client.isReady() : false,
    uptimeMs: client?.uptime ?? Math.round(process.uptime() * 1000),
    lockOwner: getLockedUser(),
    scheduledJobs: getScheduledJobCount(),
    serverTime: now.toISOString(),
  };
}

/** Public read-only snapshot of the current season. Strictly excludes answers, synonyms, unpublished hints and hidden blocks. */
/**
 * Next scheduled season for the public portal (#85). Strictly zero spoil: registry names and the preset id only, never
 * the detailed rules. A schedule the minute tick would fail (target retired, unreadable config) is not advertised.
 */
export async function getPublicNextSeason() {
  const schedule = await getScheduledSeason();
  if (!schedule || schedule.statut !== 'programmee' || !schedule.seasonConfig) return null;
  const mode = getMode(schedule.modeId);
  if (!mode || !Object.hasOwn(mode.variants, schedule.variantId) || !Object.hasOwn(mode.maps, schedule.mapId)) return null;
  return {
    startsAt: schedule.startsAt.toISOString(),
    mode: { id: mode.id, name: mode.name, emoji: mode.emoji },
    map: { id: schedule.mapId, name: mode.maps[schedule.mapId]!.name },
    rules: schedule.seasonConfig.preset,
  };
}

export async function getPublicSeason(client: PublicApiClient | null | undefined, now: Date) {
  const [plateau, players, latestArchives, nextSeason] = await Promise.all([
    Plateau.findByPk(1),
    Joueur.findAll(),
    listSeasonArchives({ limit: 1 }),
    getPublicNextSeason(),
  ]);

  const lastArchive = latestArchives[0] ?? null;
  const currentSeasonNumber = (lastArchive?.season_number ?? 0) + 1;

  if (!plateau || plateau.enigme_status === 'season_ended') {
    return {
      active: false,
      seasonNumber: lastArchive?.season_number ?? 0,
      lastSeason: lastArchive,
      nextSeason,
      serverTime: now.toISOString(),
    };
  }

  const mode = getActiveMode(plateau);
  const islandCases = mode.id === 'ile_defis' ? mode.getBoardCases(plateau.game_map) : null;
  const seasonConfig = resolveSeasonConfig(plateau);
  const planning = resolvePlanning(plateau);
  const maxTours = seasonConfig.season.maxTours;

  const activeEnigme = plateau.active_enigme_id !== null && plateau.active_enigme_id !== undefined
    ? await Enigme.findByPk(plateau.active_enigme_id, { attributes: ['id', 'titre', 'type', 'config_override'] })
    : null;

  const userMeta = await resolveUserMetaMap(client, players.map(p => p.discord_id));

  const activePlayers = players.filter(p => !p.est_fantome);
  const ghostPlayers = players.filter(p => p.est_fantome);

  const sortedActive = [...activePlayers].sort((a, b) => {
    if (!mode.hasStars) {
      return b.position - a.position || a.discord_id.localeCompare(b.discord_id);
    }
    return compareStarScore(a, b) || a.discord_id.localeCompare(b.discord_id);
  });

  const rankings = sortedActive.map((p, idx) => {
    const meta = userMeta.get(p.discord_id)!;
    const rawBonusDe = typeof p.mode_data.bonus_de === 'string' && p.mode_data.bonus_de !== 'none'
      ? p.mode_data.bonus_de
      : null;
    return {
      rank: idx + 1,
      discordId: p.discord_id,
      username: meta.username,
      avatarUrl: meta.avatarUrl,
      etoiles: p.etoiles,
      pieces: p.pieces,
      position: p.position,
      zone: islandCases ? islandZoneLabelForCell(islandCases, p.position) : null,
      playedToday: p.a_joue_ce_tour,
      canPlay: p.a_le_droit_de_jouer,
      foundEnigma: p.a_trouve_enigme,
      inventoryCount: p.inventaire.length,
      bonusDie: mode.id === 'ile_defis' ? rawBonusDe : (p.de_bonus_enigme ?? null),
    };
  });

  const ghosts = [...ghostPlayers]
    .sort((a, b) => compareStarScore(a, b) || a.discord_id.localeCompare(b.discord_id))
    .map(p => {
      const meta = userMeta.get(p.discord_id)!;
      return {
        discordId: p.discord_id,
        username: meta.username,
        avatarUrl: meta.avatarUrl,
        etoiles: p.etoiles,
        pieces: p.pieces,
        inactiveDays: p.jours_inactifs,
      };
    });

  // Published hints ONLY — never expose unpublished hints or answer!
  const publishedHints: Array<{ index: 1 | 2 | 3; text: string }> = [];
  if (plateau.enigme_status === 'active') {
    if (plateau.indice1_publie && plateau.enigme_indice1) publishedHints.push({ index: 1, text: plateau.enigme_indice1 });
    if (plateau.indice2_publie && plateau.enigme_indice2) publishedHints.push({ index: 2, text: plateau.enigme_indice2 });
    if (plateau.indice3_publie && plateau.enigme_indice3) publishedHints.push({ index: 3, text: plateau.enigme_indice3 });
  }

  const effectiveRewards = resolveEffectiveRewards(plateau, activeEnigme);
  const brackets = rewardBrackets(planning).map(b => ({
    index: b.index,
    startHour: b.startHour,
    endHour: b.endHour,
    tranche: b.tranche,
    pieces: effectiveRewards[b.index],
    bonusDie: b.bonusDie,
  }));

  const saturdayOpen = isSaturdayEventOpen(plateau);
  const saturdayClosed = isSaturdayClosed(plateau, now);
  const nextSat = getNextSaturdayPlan(plateau);
  const todayKey = parisDateKey(now);
  const blackMarketOpen = mode.hasShop && (
    plateau.mode_data.marche_noir_date === todayKey
    || (seasonConfig.events.sundayBlackMarket && isBlackMarketDay(now, planning) && parisClock(now).hour >= planning.blackMarket.openHour)
  );

  const moment: 'enigma' | 'saturday' | 'black_market' | 'board' =
    plateau.enigme_status === 'active'
      ? 'enigma'
      : (saturdayOpen || (mode.hasShop && saturdayClosed))
        ? 'saturday'
        : blackMarketOpen
          ? 'black_market'
          : 'board';

  const nextPub = nextPublication(now, planning);
  const resolvedItems = resolveAllItems(seasonConfig)
    .filter(item => item.enabled)
    .map(item => ({
      key: item.key,
      id: item.id,
      name: stripLeadingEmoji(item.name),
      price: item.price,
      description: item.description,
      sundayOnly: item.sundayOnly,
      dropOnly: Boolean(item.dropOnly),
      passive: Boolean(item.passive),
    }));

  const islandData = islandCases ? parseIslandBoardData(plateau.mode_data) : null;

  const activeEnigmeFormat = activeEnigme ? getEnigmaFormat(activeEnigme.type) : null;

  return {
    active: true,
    seasonNumber: currentSeasonNumber,
    nextSeason,
    startedAt: plateau.season_started_at ? new Date(plateau.season_started_at).toISOString() : null,
    tour: plateau.tour,
    maxTours,
    // Dernière Ligne Droite (Mario Party only): first homestretch turn, null when disabled or not applicable.
    lastTurnsThreshold: plateau.game_mode === 'mario_party' ? homestretchThreshold(seasonConfig) : null,
    mode: {
      id: mode.id,
      name: mode.name,
      description: mode.description,
      hasStars: mode.hasStars,
      hasShop: mode.hasShop,
      hasBoo: mode.hasBoo,
      isLinear: mode.isLinear,
      mapId: plateau.game_map,
      mapName: mode.maps[plateau.game_map]?.name ?? plateau.game_map,
      variantId: plateau.game_variant,
    },
    moment,
    starPosition: mode.hasStars ? plateau.position_etoile : null,
    enigma: {
      status: plateau.enigme_status,
      type: activeEnigme?.type ?? 'texte',
      uiMode: activeEnigmeFormat?.uiMode ?? 'discord',
      title: plateau.enigme_status === 'active' ? (activeEnigme?.titre ?? 'Énigme du jour') : null,
      statement: plateau.enigme_status === 'active' ? plateau.enigme_text : null,
      winnersCount: plateau.enigme_status === 'active' ? plateau.enigme_gagnants.length : 0,
      publishedHints,
      hintHours: hintHours(planning),
      closeTimestamp: plateau.enigme_status === 'active' && plateau.fin_enigme_timestamp
        ? Number(plateau.fin_enigme_timestamp)
        : null,
      nextPublicationAt: nextPub.nextPublication.toISOString(),
      nextPublicationLabel: nextPub.nextPublicationLabel,
      brackets,
    },
    saturday: {
      enabled: seasonConfig.events.saturdayBets && mode.hasShop,
      isOpen: saturdayOpen,
      isDay: isBetDay(now, planning),
      eventId: nextSat.event.id,
      eventName: nextSat.event.name,
      openHour: planning.bets.openHour,
      closeHour: planning.bets.closeHour,
    },
    island: islandCases && islandData ? summarizeIslandBoard(islandCases, islandData) : null,
    rules: {
      preset: seasonConfig.preset,
      maxTours: seasonConfig.season.maxTours,
      ghostAfterDays: seasonConfig.season.ghostAfterDays,
      bonusStarsCount: seasonConfig.season.bonusStarsCount,
      enabledBonusStars: seasonConfig.season.enabledBonusStars.map(id => ({
        id,
        label: stripLeadingEmoji(BONUS_STAR_LABELS[id]),
      })),
      starPrice: seasonConfig.economy.starPrice,
      booStarPrice: seasonConfig.economy.booStarPrice,
      blueCoins: seasonConfig.economy.blueCoins,
      redCoins: seasonConfig.economy.redCoins,
      inventoryLimit: seasonConfig.economy.inventoryLimit,
      enigmaRewards: seasonConfig.economy.enigmaRewards,
      events: seasonConfig.events,
      homestretch: seasonConfig.homestretch,
      items: resolvedItems,
    },
    planning,
    rankings,
    ghosts,
    serverTime: now.toISOString(),
  };
}

const BOARD_IMAGE_CACHE_TTL_MS = 10_000;
let cachedBoardImage: {
  key: string;
  generation: number;
  expiresAt: number;
  payload: { contentType: string; data: Buffer };
} | null = null;
const inFlightBoardRenders = new Map<string, Promise<{ contentType: string; data: Buffer }>>();

function buildBoardRenderKey(
  plateau: Plateau,
  players: Joueur[],
): string {
  if (!players.length || plateau.enigme_status === 'season_ended') {
    return `static:${plateau.game_mode}:${plateau.game_map}`;
  }
  const traps = (plateau.pieges_actifs ?? []).map(t => String(t?.position ?? '')).join(',');
  const playerSig = players
    .map(p => `${p.discord_id}:${p.position}:${p.etoiles}:${p.pieces}:${p.inventaire.length}`)
    .sort()
    .join('|');
  return `live:${plateau.game_mode}:${plateau.game_map}:${plateau.tour}:${plateau.position_etoile}:${traps}:${playerSig}`;
}

/** Render the live board JPEG (or map backdrop when no players yet), with coalescing and state-fingerprinted cache. */
export async function getPublicBoardImage(client: PublicApiClient | null | undefined): Promise<{ contentType: string; data: Buffer }> {
  const [plateau, players] = await Promise.all([
    Plateau.findByPk(1),
    Joueur.findAll(),
  ]);
  if (!plateau) {
    throw new HttpApiError(404, 'NO_BOARD', 'Aucun plateau actif.');
  }

  const generation = getBoardCacheGeneration();
  const key = buildBoardRenderKey(plateau, players);
  const nowMs = Date.now();
  if (
    cachedBoardImage
    && cachedBoardImage.key === key
    && cachedBoardImage.generation === generation
    && nowMs < cachedBoardImage.expiresAt
  ) {
    return cachedBoardImage.payload;
  }

  const inflightKey = `${generation}:${key}`;
  const existing = inFlightBoardRenders.get(inflightKey);
  if (existing) return existing;

  const task = (async () => {
    const mode = getActiveMode(plateau);
    let payload: { contentType: string; data: Buffer };
    if (!players.length || plateau.enigme_status === 'season_ended') {
      const filePath = mode.getBoardImagePath(plateau.game_map);
      const data = await fs.readFile(filePath);
      payload = { contentType: 'image/png', data };
    } else {
      const buffer = await generateBoardImage(
        players.map(p => ({
          discord_id: p.discord_id,
          position: p.position,
          etoiles: p.etoiles,
          pieces: p.pieces,
          inventaire: p.inventaire,
        })),
        plateau,
        client?.users ? { users: client.users as Client['users'] } : null,
      );
      payload = { contentType: 'image/jpeg', data: buffer };
    }
    cachedBoardImage = {
      key,
      generation,
      expiresAt: Date.now() + BOARD_IMAGE_CACHE_TTL_MS,
      payload,
    };
    return payload;
  })();

  inFlightBoardRenders.set(inflightKey, task);
  try {
    return await task;
  } finally {
    inFlightBoardRenders.delete(inflightKey);
  }
}

const HALL_OF_FAME_SEASONS_LIMIT = 50;

/** Public Hall of Fame with cumulative champions, archived seasons and all-time records (single DB query). */
export async function getPublicHallOfFame(client: PublicApiClient | null | undefined) {
  const allArchivesDesc = await listSeasonArchives();

  const ids = new Set<string>();
  const fallbackNames = new Map<string, string>();
  const bonusStarsCountByPlayer = new Map<string, number>();
  const totalEnigmasByPlayer = new Map<string, number>();

  interface ChampionAcc {
    discord_id: string;
    username: string | null;
    wins: number;
    podiums: number;
    seasonsPlayed: number;
    totalStars: number;
    totalCoins: number;
    lastWinSeason: number | null;
  }
  const byPlayer = new Map<string, ChampionAcc>();

  let maxStarsInSeason: { value: number; discordId: string; seasonNumber: number } | null = null;
  let maxCoinsInSeason: { value: number; discordId: string; seasonNumber: number } | null = null;

  // Iterate oldest-to-newest so latest username and lastWinSeason are accurate across all seasons.
  for (let i = allArchivesDesc.length - 1; i >= 0; i -= 1) {
    const archive = allArchivesDesc[i]!;
    for (const b of archive.bonus_stars) {
      for (const winnerId of b.winners) {
        ids.add(winnerId);
        bonusStarsCountByPlayer.set(winnerId, (bonusStarsCountByPlayer.get(winnerId) ?? 0) + 1);
      }
    }
    for (const r of archive.rankings) {
      ids.add(r.discord_id);
      if (r.username) fallbackNames.set(r.discord_id, r.username);
      if (r.est_fantome) continue;

      let acc = byPlayer.get(r.discord_id);
      if (!acc) {
        acc = {
          discord_id: r.discord_id,
          username: r.username,
          wins: 0,
          podiums: 0,
          seasonsPlayed: 0,
          totalStars: 0,
          totalCoins: 0,
          lastWinSeason: null,
        };
        byPlayer.set(r.discord_id, acc);
      } else if (r.username) {
        acc.username = r.username;
      }
      acc.seasonsPlayed += 1;
      acc.totalStars += r.etoiles;
      acc.totalCoins += r.pieces;
      if (r.rank === 1) {
        acc.wins += 1;
        acc.lastWinSeason = archive.season_number;
      }
      if (r.rank !== null && r.rank <= 3) {
        acc.podiums += 1;
      }

      if (!maxStarsInSeason || r.etoiles > maxStarsInSeason.value) {
        maxStarsInSeason = { value: r.etoiles, discordId: r.discord_id, seasonNumber: archive.season_number };
      }
      if (!maxCoinsInSeason || r.pieces > maxCoinsInSeason.value) {
        maxCoinsInSeason = { value: r.pieces, discordId: r.discord_id, seasonNumber: archive.season_number };
      }
      totalEnigmasByPlayer.set(
        r.discord_id,
        (totalEnigmasByPlayer.get(r.discord_id) ?? 0) + (r.stats?.enigmes_trouvees ?? 0),
      );
    }
  }

  let mostEnigmas: { value: number; discordId: string } | null = null;
  for (const [discordId, value] of totalEnigmasByPlayer) {
    if (!mostEnigmas || value > mostEnigmas.value) {
      mostEnigmas = { value, discordId };
    }
  }

  const userMeta = await resolveUserMetaMap(client, [...ids], fallbackNames);

  const champions = [...byPlayer.values()]
    .sort((a, b) =>
      b.wins - a.wins
      || b.podiums - a.podiums
      || b.totalStars - a.totalStars
      || b.totalCoins - a.totalCoins
      || a.discord_id.localeCompare(b.discord_id),
    )
    .map(c => {
      const meta = userMeta.get(c.discord_id);
      return {
        ...c,
        username: meta?.username ?? c.username ?? `Joueur ${c.discord_id.slice(-4)}`,
        avatarUrl: meta?.avatarUrl ?? null,
        bonusStarsWon: bonusStarsCountByPlayer.get(c.discord_id) ?? 0,
      };
    });

  const topTitleHolder = champions[0] ?? null;
  const recentArchives = allArchivesDesc.slice(0, HALL_OF_FAME_SEASONS_LIMIT);

  return {
    totalSeasons: allArchivesDesc.length,
    uniquePlayers: ids.size,
    records: {
      maxStarsInSeason: maxStarsInSeason
        ? { ...maxStarsInSeason, username: userMeta.get(maxStarsInSeason.discordId)?.username ?? 'Inconnu' }
        : null,
      maxCoinsInSeason: maxCoinsInSeason
        ? { ...maxCoinsInSeason, username: userMeta.get(maxCoinsInSeason.discordId)?.username ?? 'Inconnu' }
        : null,
      mostTitles: topTitleHolder && topTitleHolder.wins > 0
        ? { value: topTitleHolder.wins, discordId: topTitleHolder.discord_id, username: topTitleHolder.username }
        : null,
      mostEnigmas: mostEnigmas && mostEnigmas.value > 0
        ? { ...mostEnigmas, username: userMeta.get(mostEnigmas.discordId)?.username ?? 'Inconnu' }
        : null,
    },
    champions,
    seasons: recentArchives.map(a => ({
      ...a,
      podium: a.podium.map(p => ({
        ...p,
        username: userMeta.get(p.discord_id)?.username ?? p.username ?? `Joueur ${p.discord_id.slice(-4)}`,
        avatarUrl: userMeta.get(p.discord_id)?.avatarUrl ?? null,
      })),
      bonus_stars: a.bonus_stars.map(b => ({
        ...b,
        label: stripLeadingEmoji(b.name),
        winnerNames: b.winners.map(id => userMeta.get(id)?.username ?? `Joueur ${id.slice(-4)}`),
      })),
    })),
  };
}

export async function getPublicSeasonDetail(client: PublicApiClient | null | undefined, seasonNumber: number) {
  const archive = await getSeasonArchive(seasonNumber);
  if (!archive) throw new HttpApiError(404, 'NOT_FOUND', `Saison #${seasonNumber} introuvable.`);
  const ids = archive.rankings.map(r => r.discord_id);
  const fallbackNames = new Map<string, string>();
  for (const r of archive.rankings) {
    if (r.username) fallbackNames.set(r.discord_id, r.username);
  }
  const userMeta = await resolveUserMetaMap(client, ids, fallbackNames);
  return {
    ...archive,
    rankings: archive.rankings.map(r => ({
      ...r,
      username: userMeta.get(r.discord_id)?.username ?? r.username ?? `Joueur ${r.discord_id.slice(-4)}`,
      avatarUrl: userMeta.get(r.discord_id)?.avatarUrl ?? null,
    })),
    podium: archive.podium.map(r => ({
      ...r,
      username: userMeta.get(r.discord_id)?.username ?? r.username ?? `Joueur ${r.discord_id.slice(-4)}`,
      avatarUrl: userMeta.get(r.discord_id)?.avatarUrl ?? null,
    })),
    bonus_stars: archive.bonus_stars.map(b => ({
      ...b,
      label: stripLeadingEmoji(b.name),
      winnerNames: b.winners.map(id => userMeta.get(id)?.username ?? `Joueur ${id.slice(-4)}`),
    })),
  };
}

export async function getPublicPlayerProfile(client: PublicApiClient | null | undefined, discordId: string) {
  const [plateau, allPlayers, archives] = await Promise.all([
    Plateau.findByPk(1),
    Joueur.findAll(),
    SeasonArchive.findAll({ order: [['season_number', 'DESC']] }),
  ]);

  const currentPlayer = allPlayers.find(p => p.discord_id === discordId) ?? null;
  const fallbackNames = new Map<string, string>();

  const history: Array<{
    seasonNumber: number;
    gameMode: string;
    rank: number | null;
    tied: boolean;
    etoiles: number;
    pieces: number;
    position: number;
    estFantome: boolean;
    toursPlayed: number;
    dragonWinner?: boolean;
  }> = [];
  const bonusStars: Array<{ seasonNumber: number; category: string; label: string; desc: string }> = [];
  let titles = 0;

  for (const archive of archives) {
    const entry = archive.rankings.find(r => r.discord_id === discordId);
    if (entry) {
      if (entry.username && !fallbackNames.has(discordId)) fallbackNames.set(discordId, entry.username);
      if (!entry.est_fantome && entry.rank === 1) titles += 1;
      history.push({
        seasonNumber: archive.season_number,
        gameMode: archive.game_mode,
        rank: entry.rank,
        tied: entry.tied,
        etoiles: entry.etoiles,
        pieces: entry.pieces,
        position: entry.position,
        estFantome: entry.est_fantome,
        toursPlayed: archive.tours_played,
        ...(entry.dragon_winner !== undefined ? { dragonWinner: entry.dragon_winner } : {}),
      });
    }
    for (const star of archive.bonus_stars) {
      if (star.winners.includes(discordId)) {
        bonusStars.push({
          seasonNumber: archive.season_number,
          category: star.id ?? star.name,
          label: stripLeadingEmoji(star.name),
          desc: star.desc,
        });
      }
    }
  }

  if (!currentPlayer && !history.length) {
    throw new HttpApiError(404, 'NOT_FOUND', 'Joueur introuvable.');
  }

  const userMeta = await resolveUserMetaMap(client, [discordId], fallbackNames);
  const meta = userMeta.get(discordId)!;

  let currentSeason: Record<string, unknown> | null = null;
  if (currentPlayer && plateau && plateau.enigme_status !== 'season_ended') {
    const mode = getActiveMode(plateau);
    const cfg = resolveSeasonConfig(plateau);
    const activePlayers = allPlayers.filter(p => !p.est_fantome).sort((a, b) => (
      mode.hasStars
        ? (compareStarScore(a, b) || a.discord_id.localeCompare(b.discord_id))
        : (b.position - a.position || a.discord_id.localeCompare(b.discord_id))
    ));
    const idx = activePlayers.findIndex(p => p.discord_id === discordId);
    const nextSeasonNumber = (archives[0]?.season_number ?? 0) + 1;
    currentSeason = {
      seasonNumber: nextSeasonNumber,
      gameMode: mode.id,
      modeName: mode.name,
      tour: plateau.tour,
      maxTours: cfg.season.maxTours,
      bonusStarsCount: cfg.season.bonusStarsCount,
      rank: idx >= 0 ? idx + 1 : null,
      etoiles: currentPlayer.etoiles,
      pieces: currentPlayer.pieces,
      position: currentPlayer.position,
      estFantome: currentPlayer.est_fantome,
      playedToday: currentPlayer.a_joue_ce_tour,
      canPlay: currentPlayer.a_le_droit_de_jouer,
      inventaire: currentPlayer.inventaire.map(stripLeadingEmoji),
      stats: {
        enigmesTrouvees: currentPlayer.stat_enigmes_trouvees,
        casesAvancees: currentPlayer.stat_cases_avancees,
        casesChance: currentPlayer.stat_cases_chance,
        casesMalchance: currentPlayer.stat_cases_malchance,
        objetsUtilises: currentPlayer.stat_objets_utilises,
      },
    };
  }

  return {
    discordId,
    username: meta.username,
    avatarUrl: meta.avatarUrl,
    titles,
    seasonsPlayed: history.length + (currentSeason ? 1 : 0),
    currentSeason,
    history,
    bonusStars,
  };
}
