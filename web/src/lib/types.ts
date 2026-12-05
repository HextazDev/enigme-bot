export type WebRole = 'mj' | 'concepteur' | 'none';
export type MagicLinkScope = 'motus' | 'quiz_duel' | 'blind_test';
export type EnigmaStatus = 'brouillon' | 'en_stock' | 'planifiee' | 'active' | 'terminee';
export type SeasonPresetId = 'standard' | 'turbo' | 'chaos' | 'custom';
export type BuiltinSeasonPresetId = 'standard' | 'turbo' | 'chaos';
export type BonusStarId = 'chance' | 'malchance' | 'voyageur' | 'paresseux' | 'genie' | 'acheteur';

export interface GamePlanning {
  enigma: {
    days: number[];
    reminderHour: number;
    publishHour: number;
    hintOffsets: [number, number, number];
    closeHour: number;
  };
  bets: {
    day: number;
    reminderHour: number;
    openHour: number;
    closeHour: number;
  };
  blackMarket: {
    day: number;
    openHour: number;
  };
}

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
  avatarUrl?: string | null;
  rank: number | null;
  tied: boolean;
  etoiles: number;
  pieces: number;
  position: number;
  est_fantome: boolean;
  dragon_winner?: boolean;
  stats?: ArchivedPlayerStats;
}

export interface ArchivedBonusStarPublic {
  id?: BonusStarId;
  name: string;
  desc: string;
  label: string;
  winners: string[];
  winnerNames: string[];
}

export interface SeasonArchivePublic {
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
  bonus_stars: ArchivedBonusStarPublic[];
  config_summary: {
    preset: SeasonPresetId;
    maxTours: number;
    ghostAfterDays: number;
    bonusStarsCount: number;
    starPrice: number;
    inventoryLimit: number;
  };
}

export interface PublicRankingRow {
  rank: number;
  discordId: string;
  username: string;
  avatarUrl: string | null;
  etoiles: number;
  pieces: number;
  position: number;
  zone: 'Plage' | 'Volcan' | 'Sommet' | null;
  playedToday: boolean;
  canPlay: boolean;
  foundEnigma: boolean;
  inventoryCount: number;
  bonusDie: string | null;
}

export interface PublicGhostRow {
  discordId: string;
  username: string;
  avatarUrl: string | null;
  etoiles: number;
  pieces: number;
  inactiveDays: number;
}

export interface PublicSeasonItem {
  key: string;
  id: string;
  name: string;
  price: number;
  description: string;
  sundayOnly: boolean;
  dropOnly: boolean;
  passive: boolean;
}

/** Next scheduled season (#85): registry names and preset id only, never the detailed rules (anti-spoil). */
export interface PublicNextSeason {
  startsAt: string;
  mode: { id: string; name: string; emoji: string };
  map: { id: string; name: string };
  rules: SeasonPresetId;
}

export interface PublicSeasonInactive {
  active: false;
  seasonNumber: number;
  lastSeason: SeasonArchivePublic | null;
  nextSeason: PublicNextSeason | null;
  serverTime: string;
}

export interface PublicSeasonActive {
  active: true;
  seasonNumber: number;
  nextSeason: PublicNextSeason | null;
  startedAt: string | null;
  tour: number;
  maxTours: number;
  /** First turn of the Dernière Ligne Droite; null when disabled or outside Mario Party. */
  lastTurnsThreshold: number | null;
  mode: {
    id: string;
    name: string;
    description: string;
    hasStars: boolean;
    hasShop: boolean;
    hasBoo: boolean;
    isLinear: boolean;
    mapId: string;
    mapName: string;
    variantId: string;
  };
  moment: 'enigma' | 'saturday' | 'black_market' | 'board';
  starPosition: number | null;
  enigma: {
    status: string;
    type: string;
    uiMode?: 'discord' | 'web';
    title: string | null;
    statement: string | null;
    winnersCount: number;
    publishedHints: Array<{ index: 1 | 2 | 3; text: string }>;
    hintHours: [number, number, number];
    closeTimestamp: number | null;
    nextPublicationAt: string;
    nextPublicationLabel: string;
    brackets: Array<{
      index: 0 | 1 | 2 | 3;
      startHour: number;
      endHour: number;
      tranche: string;
      pieces: number;
      bonusDie: string;
    }>;
  };
  saturday: {
    enabled: boolean;
    isOpen: boolean;
    isDay: boolean;
    eventId: string;
    eventName: string;
    openHour: number;
    closeHour: number;
  };
  island: {
    totalCells: number;
    portailPlageOuvert: boolean;
    portailVolcanOuvert: boolean;
    cascadeDesactivee: boolean;
    dragonWinnersCount: number;
  } | null;
  rules: {
    preset: SeasonPresetId;
    maxTours: number;
    ghostAfterDays: number;
    bonusStarsCount: number;
    enabledBonusStars: Array<{ id: BonusStarId; label: string }>;
    starPrice: number;
    booStarPrice: number;
    blueCoins: number;
    redCoins: number;
    inventoryLimit: number;
    enigmaRewards: [number, number, number, number];
    events: {
      hiddenBlocks: boolean;
      saturdayBets: boolean;
      sundayBlackMarket: boolean;
      bowser: boolean;
      coupDuSort: boolean;
      miniGames: boolean;
      specialDice: boolean;
      enigmaBonusDice: boolean;
    };
    homestretch: HomestretchRules;
    items: PublicSeasonItem[];
  };
  planning: GamePlanning;
  rankings: PublicRankingRow[];
  ghosts: PublicGhostRow[];
  serverTime: string;
}

export type PublicSeasonResponse = PublicSeasonActive | PublicSeasonInactive;

export interface HallOfFameResponse {
  totalSeasons: number;
  uniquePlayers: number;
  records: {
    maxStarsInSeason: { value: number; discordId: string; username: string; seasonNumber: number } | null;
    maxCoinsInSeason: { value: number; discordId: string; username: string; seasonNumber: number } | null;
    mostTitles: { value: number; discordId: string; username: string } | null;
    mostEnigmas: { value: number; discordId: string; username: string } | null;
  };
  champions: Array<{
    discord_id: string;
    username: string;
    avatarUrl: string | null;
    wins: number;
    podiums: number;
    seasonsPlayed: number;
    totalStars: number;
    totalCoins: number;
    bonusStarsWon: number;
    lastWinSeason: number | null;
  }>;
  seasons: SeasonArchivePublic[];
}

export interface PlayerProfileResponse {
  discordId: string;
  username: string;
  avatarUrl: string | null;
  titles: number;
  seasonsPlayed: number;
  currentSeason: {
    seasonNumber: number;
    gameMode: string;
    modeName: string;
    tour: number;
    maxTours: number;
    bonusStarsCount: number;
    rank: number | null;
    etoiles: number;
    pieces: number;
    position: number;
    estFantome: boolean;
    playedToday: boolean;
    canPlay: boolean;
    inventaire: string[];
    stats: {
      enigmesTrouvees: number;
      casesAvancees: number;
      casesChance: number;
      casesMalchance: number;
      objetsUtilises: number;
    };
  } | null;
  history: Array<{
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
  }>;
  bonusStars: Array<{
    seasonNumber: number;
    category: string;
    label: string;
    desc: string;
  }>;
}

export interface BankEnigmaRecord {
  id: number;
  titre: string;
  type: string;
  payload: {
    enonce?: string;
    indices?: [string | null, string | null, string | null];
    autoValidate?: boolean;
    maxAttempts?: number;
    revealFirstLetter?: boolean;
    rewardsByAttempt?: number[];
    participationReward?: number;
    [key: string]: unknown;
  };
  reponse_principale: string;
  synonymes_acceptes: string[];
  config_override: { enigmaRewards?: [number, number, number, number] } | null;
  date_programmee: string | null;
  statut: EnigmaStatus;
  auteur_id: string | null;
}

export interface EnigmaBankSummary {
  enStock: number;
  planifiees: number;
  expiredPlanifiees: number;
  brouillons: number;
  actives: number;
  terminees: number;
  available: number;
  threshold: number;
  isLow: boolean;
}

export interface AdminSupervisionResponse {
  serverTime: string;
  bot: {
    ready: boolean;
    uptimeMs: number;
    lockOwner: string | null;
    scheduledJobs: number;
  };
  season: {
    active: boolean;
    seasonNumber: number;
    tour: number;
    maxTours: number;
    preset: SeasonPresetId;
    modeId: string;
    modeName: string;
    mapId: string;
    enigmeStatus: string;
  };
  players: {
    total: number;
    active: number;
    ghosts: number;
    nearGhost: number;
    list: Array<{
      discordId: string;
      username: string;
      estFantome: boolean;
      etoiles: number;
      pieces: number;
    }>;
  };
  enigma: {
    status: string;
    title: string | null;
    type: string;
    winnersCount: number;
  };
  stock: EnigmaBankSummary;
  planning: GamePlanning;
  steps: Array<{
    time: string;
    label: string;
    detail: string;
    state: 'done' | 'now' | 'next' | 'later';
  }>;
}

export interface HomestretchRules {
  turns: number;
  doubleBlueRed: boolean;
  lastPlaceBonus: { enabled: boolean; pieces: number; giveRandomItem: boolean };
  blackMarketShop: boolean;
  sameSpaceDuel: boolean;
}

/** Case Événement (#75): mirror of EVENT_SPACE_EFFECTS in src/domain/season-config.ts. */
export interface EventSpaceEffect {
  id: string;
  category: 'positive' | 'negative' | 'chaotic';
  tier: 'always' | 'homestretch';
  label: string;
}

/** Board duels (#74): stakes of the `Duel` space and question count of the 1v1 quiz. */
export interface DuelRules {
  defaultStake: number;
  homestretchStake: number;
  quizQuestionCount: number;
}

export interface SeasonConfig {
  preset: SeasonPresetId;
  season: {
    maxTours: number;
    ghostAfterDays: number;
    bonusStarsCount: number;
    enabledBonusStars: BonusStarId[];
  };
  economy: {
    starPrice: number;
    booStarPrice: number;
    blueCoins: number;
    redCoins: number;
    inventoryLimit: number;
    enigmaRewards: [number, number, number, number];
  };
  items: Record<string, { enabled: boolean; price?: number; sundayOnly?: boolean }>;
  events: {
    hiddenBlocks: boolean;
    saturdayBets: boolean;
    sundayBlackMarket: boolean;
    bowser: boolean;
    coupDuSort: boolean;
    miniGames: boolean;
    specialDice: boolean;
    enigmaBonusDice: boolean;
  };
  saturday: {
    rotation: string[];
    eventConfigs: Record<string, Record<string, unknown>>;
  };
  homestretch: HomestretchRules;
  duel: DuelRules;
  eventSpace: { enabledEffects: string[] };
}

export type SeasonScheduleStatus = 'programmee' | 'lancee' | 'annulee' | 'echouee';
export type SeasonScheduleFailure = 'SEASON_ACTIVE' | 'OVERDUE' | 'INVALID_CONFIG' | 'ERROR';

/** Back-office view of a season schedule (#85). All dates are ISO 8601 UTC instants. */
export interface AdminSeasonSchedule {
  id: number;
  status: SeasonScheduleStatus;
  startsAt: string;
  modeId: string;
  variantId: string;
  mapId: string;
  /** `null` when the stored config is unreadable: the launch will fail with `INVALID_CONFIG`. */
  seasonConfig: SeasonConfig | null;
  /** `null` while not announced (e.g. created while the Discord client was down): a later move re-announces it. */
  announcedAt: string | null;
  reminderSentAt: string | null;
  launchedAt: string | null;
  failureReason: SeasonScheduleFailure | null;
  acknowledgedAt: string | null;
  createdAt: string;
  /** Optimistic-concurrency token: send it back unchanged on update (`409 SCHEDULE_STALE` otherwise). */
  updatedAt: string;
  /** Only for a pending schedule with a readable planning. */
  preview: { firstEnigmaAt: string; firstEnigmaSameDay: boolean } | null;
}

export interface AdminSeasonScheduleResponse {
  schedule: AdminSeasonSchedule;
}

/** Read-only recap of a launch date: warnings only, never blocking. */
export interface AdminSeasonSchedulePreview {
  startsAt: string;
  firstEnigmaAt: string;
  /** `false`: launch after the day's publication or on a day without enigma (season waits at turn 0). */
  firstEnigmaSameDay: boolean;
  currentSeasonEnd: string | null;
  overlapsCurrentSeason: boolean;
  enigmaStock: number;
  /** Stock left once the running season has played its remaining turns (conservative upper bound of its needs). */
  enigmaStockForSeason: number;
  /** `enigmaStockForSeason < maxTours`; `null` when `maxTours` was not given. */
  stockShort: boolean | null;
}

export interface AdminSeasonOptionsResponse {
  /** `maxTours` is `null` when the running season's stored config is unreadable. */
  season: { active: boolean; tour: number; maxTours: number | null };
  /** Pending schedule, else the latest failure not yet acknowledged, else `null`. */
  schedule: AdminSeasonSchedule | null;
  /** Enigmas available for the next turns (`en_stock` + `planifiee` from today). */
  enigmaStock: number;
  planningPreview: { currentSeasonEnd: string | null };
  /** Game clock of the bot (`gameNow()`): base of the back-office countdown. */
  serverTime: string;
  /** Rules-editor catalogs, resolved against the base items (the wizard customises a preset). */
  catalog: Pick<AdminConfigResponse, 'items' | 'eventSpaceEffects'>;
  modes: Array<{
    id: string;
    name: string;
    emoji: string;
    description: string;
    hasStars: boolean;
    variants: Array<{ id: string; name: string }>;
    maps: Array<{ id: string; name: string; cases: number }>;
  }>;
  presets: Array<{
    id: BuiltinSeasonPresetId;
    name: string;
    emoji: string;
    description: string;
    config: SeasonConfig;
  }>;
}

export interface AdminSeasonStartResponse {
  modeId: string;
  variantId: string;
  mapId: string;
  preset: string;
  maxTours: number;
  star: number | null;
}

export interface AdminConfigResponse {
  seasonActive: boolean;
  tour: number;
  gameMode: string;
  enigmeStatus: string;
  saturdayOpen: boolean;
  seasonConfig: SeasonConfig;
  planning: GamePlanning;
  presets: Array<{
    id: BuiltinSeasonPresetId;
    name: string;
    description: string;
    config: SeasonConfig;
  }>;
  bonusStarCategories: Array<{ id: BonusStarId; label: string }>;
  items: Array<{
    key: string;
    id: string;
    name: string;
    description: string;
    price: number;
    enabled: boolean;
    sundayOnly: boolean;
    dropOnly: boolean;
    isPack: boolean;
  }>;
  eventSpaceEffects: EventSpaceEffect[];
}

export type QuizQuestionStatus = 'en_stock' | 'archivee';

export interface QuizBankThemeCount {
  theme: string;
  inStock: number;
  archived: number;
}

export interface QuizBankSummary {
  totalInStock: number;
  totalArchived: number;
  themes: QuizBankThemeCount[];
}

export interface QuizQuestionRecord {
  id: number;
  theme: string;
  question: string;
  choices: [string, string, string, string];
  correct_index: number;
  statut: QuizQuestionStatus;
  auteur_id: string | null;
  created_at: string;
}

export interface AdminQuizQuestionsResponse {
  serverTime: string;
  role: WebRole;
  summary: QuizBankSummary;
  questions: QuizQuestionRecord[];
}

export interface AdminSaturdayResponse {
  enabled: boolean;
  modeSupportsSaturday: boolean;
  canOpen: boolean;
  isOpen: boolean;
  active: {
    eventId: string;
    status: string;
    saturdayKey: string;
    openedAt: string;
    fromOverride: boolean;
  } | null;
  planning: GamePlanning;
  rotation: string[];
  eventConfigs: Record<string, Record<string, unknown>>;
  quizBank: QuizBankSummary;
  nextPlan: {
    source: 'override' | 'rotation';
    eventId: string;
    eventName: string;
    config: Record<string, unknown>;
    rotationIndex: number;
    lastCompletedDate: string | null;
  };
  registeredEvents: Array<{
    id: string;
    name: string;
    uiMode: 'discord' | 'web';
    description: string;
  }>;
}

export interface AdminEnigmasListResponse {
  serverTime: string;
  role: WebRole;
  formats: Array<{ id: string; label: string; uiMode: 'discord' | 'web' }>;
  summary: EnigmaBankSummary;
  enigmas: BankEnigmaRecord[];
}

/** Player-facing recap of one answer (no question id nor choice indices: anti answer-sharing). */
export interface QuizAnswerEntry {
  questionIndex: number;
  isCorrect: boolean;
  expired: boolean;
  timeMs: number;
}

export interface QuizAnswerFeedback {
  questionIndex: number;
  selectedIndex: number | null;
  correctIndex: number;
  isCorrect: boolean;
  expired: boolean;
  timeMs: number;
}

export interface QuizPlayState {
  sessionId: number;
  contextType: 'saturday_ffa' | 'board_duel';
  contextKey: string;
  phase: 'ready' | 'playing' | 'completed';
  theme: string | null;
  totalQuestions: number;
  timePerQuestionSec: number;
  piecesPerCorrectAnswer: number;
  rankingRewards: [
    { pieces: number; etoiles: number },
    { pieces: number; etoiles: number },
    { pieces: number; etoiles: number },
  ];
  serverTime: string;
  answeredCount: number;
  currentScore: number;
  currentQuestion?: {
    index: number;
    total: number;
    theme: string;
    question: string;
    choices: [string, string, string, string];
  };
  questionStartedAt?: string;
  deadlineAt?: string;
  remainingMs?: number;
  summary?: {
    score: number;
    totalQuestions: number;
    totalTimeMs: number;
    effectiveTimeMs: number;
    answers: QuizAnswerEntry[];
  };
  provisionalStanding?: {
    rank: number;
    totalCompleted: number;
    tied: boolean;
  } | null;
  /** Board duel only: stakes and outcome for this player. */
  duel?: {
    stake: number;
    pot: number;
    rivalDone: boolean;
    outcome: 'pending' | 'won' | 'lost' | 'tie' | 'cancelled';
  } | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Runtime guard for the bot's quiz play state: the WebApp never renders an unchecked payload. */
export function isQuizPlayState(value: unknown): value is QuizPlayState {
  if (!isRecord(value)) return false;
  if (value.phase !== 'ready' && value.phase !== 'playing' && value.phase !== 'completed') return false;
  if (typeof value.sessionId !== 'number' || typeof value.serverTime !== 'string') return false;
  if (typeof value.totalQuestions !== 'number' || typeof value.timePerQuestionSec !== 'number') return false;
  if (!Array.isArray(value.rankingRewards) || value.rankingRewards.length !== 3) return false;
  if (value.phase === 'playing') {
    const q = value.currentQuestion;
    if (!isRecord(q) || typeof q.index !== 'number' || typeof q.question !== 'string') return false;
    if (!Array.isArray(q.choices) || q.choices.length !== 4 || !q.choices.every(c => typeof c === 'string')) return false;
    if (typeof value.deadlineAt !== 'string') return false;
  }
  if (value.phase === 'completed') {
    const summary = value.summary;
    if (!isRecord(summary) || typeof summary.score !== 'number' || !Array.isArray(summary.answers)) return false;
  }
  return true;
}

export interface PlaySessionResponse {
  session: {
    id: number;
    discordId: string;
    scope: MagicLinkScope;
    targetId: string;
    expiresAt: string;
    createdAt: string;
  };
  handlerReady: boolean;
  state: Record<string, unknown> | null;
}

export interface AuthSessionUser {
  discordId: string;
  username: string;
  avatarUrl: string | null;
  role: WebRole;
}

export type MotusLetterStatus = 'correct' | 'present' | 'absent';

export interface MotusEvaluatedAttempt {
  word: string;
  statuses: MotusLetterStatus[];
}

export interface MotusPlayState {
  enigmaId: number;
  titre: string;
  wordLength: number;
  firstLetter: string | null;
  revealFirstLetter: boolean;
  maxAttempts: number;
  rewardsByAttempt: number[];
  participationReward: number;
  attempts: MotusEvaluatedAttempt[];
  solved: boolean;
  completed: boolean;
  rewardPieces: number;
  bonusDie: string | null;
  bonusDieLabel: string | null;
  winnerRank: number | null;
  completedAt: string | null;
  secretWord: string | null;
  expiresAt: string;
  closeHour: number;
  gameMode: string;
  bonusDiceEnabled: boolean;
  currentBracketTranche: string;
  currentBracketBonusDie: string | null;
  serverTime: string;
  player: {
    discordId: string;
    username: string;
    avatarUrl: string | null;
  };
}

export interface BlindTestStageState {
  stage: number;
  durationSeconds: number;
  reward: number;
  unlocked: boolean;
  guess: string | null;
  skipped: boolean;
  correct: boolean;
}

/** Blind test play state (#51): the answer is null until the player's game is over, clips are fetched by stage. */
export interface BlindTestPlayState {
  enigmaId: number;
  titre: string;
  stages: BlindTestStageState[];
  currentStage: number | null;
  solved: boolean;
  solvedStage: number | null;
  completed: boolean;
  rewardPieces: number;
  participationReward: number;
  bonusDie: string | null;
  bonusDieLabel: string | null;
  winnerRank: number | null;
  answer: string | null;
  expiresAt: string;
  closeHour: number;
  gameMode: string;
  bonusDiceEnabled: boolean;
  currentBracketTranche: string;
  currentBracketBonusDie: string | null;
  serverTime: string;
  player: { discordId: string; username: string; avatarUrl: string | null };
}

/** Runtime guard for the bot's blind test play state. */
export function isBlindTestPlayState(value: unknown): value is BlindTestPlayState {
  if (!isRecord(value)) return false;
  if (typeof value.enigmaId !== 'number' || typeof value.completed !== 'boolean' || typeof value.solved !== 'boolean') return false;
  if (value.currentStage !== null && typeof value.currentStage !== 'number') return false;
  if (!Array.isArray(value.stages) || value.stages.length === 0) return false;
  return value.stages.every(s => isRecord(s)
    && typeof s.stage === 'number'
    && typeof s.durationSeconds === 'number'
    && typeof s.reward === 'number'
    && typeof s.unlocked === 'boolean');
}
