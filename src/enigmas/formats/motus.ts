import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageCreateOptions } from 'discord.js';
import { isMarioBonusDie, marioBonusDieLabel } from '../../domain/dice';
import { formatHour } from '../../domain/schedule';
import { GameRuleError, JsonObject } from '../../domain/types';
import { EnigmaCloseContext, EnigmaFormat, EnigmaPublishContext } from '../format-interface';

export type MotusLetterStatus = 'correct' | 'present' | 'absent';

export interface MotusEnigmaPayload extends JsonObject {
  maxAttempts: number;
  revealFirstLetter: boolean;
  rewardsByAttempt: number[];
  participationReward: number;
}

export interface MotusGuessEvaluation {
  normalizedGuess: string;
  statuses: MotusLetterStatus[];
  solved: boolean;
}

export const MIN_MOTUS_WORD_LENGTH = 4;
export const MAX_MOTUS_WORD_LENGTH = 12;
export const MIN_MOTUS_ATTEMPTS = 2;
export const MAX_MOTUS_ATTEMPTS = 10;
export const DEFAULT_MOTUS_MAX_ATTEMPTS = 6;
export const DEFAULT_MOTUS_REWARDS: readonly number[] = Object.freeze([10, 10, 7, 7, 4, 2]);
export const DEFAULT_MOTUS_PARTICIPATION_REWARD = 1;
export const PLAY_ENIGMA_WEB_BUTTON_ID = 'play_enigma_web';

const PAYLOAD_KEYS = new Set(['maxAttempts', 'revealFirstLetter', 'rewardsByAttempt', 'participationReward']);
const DISCORD_MAX_MESSAGE_LENGTH = 1950;

/** Default piece reward scale for a given maxAttempts count. */
export function defaultMotusRewardsFor(maxAttempts: number): number[] {
  if (maxAttempts === 6) return [...DEFAULT_MOTUS_REWARDS];
  const out: number[] = [];
  for (let i = 0; i < maxAttempts; i += 1) {
    const ratio = maxAttempts <= 1 ? 0 : i / (maxAttempts - 1);
    out.push(Math.max(1, Math.round(10 - ratio * 8)));
  }
  return out;
}

/**
 * Normalize a Motus word (French ligatures, diacritics, uppercase) and reject any non-letter character.
 * Returns null if empty or containing spaces, digits, hyphens or symbols.
 */
export function normalizeMotusWord(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw
    .trim()
    .replace(/œ/gi, 'OE')
    .replace(/æ/gi, 'AE')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  if (!normalized || !/^[A-Z]+$/.test(normalized)) return null;
  return normalized;
}

/** Validate and normalize a Motus secret word (4 to 12 pure A-Z letters). */
export function validateMotusSecretWord(answer: string): string {
  const normalized = normalizeMotusWord(answer);
  if (!normalized) {
    throw new GameRuleError(
      'MOTUS_SECRET',
      'Le mot secret Motus ne doit contenir que des lettres (aucun espace, chiffre ni tiret).',
    );
  }
  if (normalized.length < MIN_MOTUS_WORD_LENGTH || normalized.length > MAX_MOTUS_WORD_LENGTH) {
    throw new GameRuleError(
      'MOTUS_SECRET',
      `Le mot secret Motus doit contenir entre ${MIN_MOTUS_WORD_LENGTH} et ${MAX_MOTUS_WORD_LENGTH} lettres (reçu : ${normalized.length}).`,
    );
  }
  return normalized;
}

/**
 * Pure Motus evaluation algorithm:
 * - Normalizes accents, ligatures and casing on both secret and guess.
 * - Rejects non-alphabetic words (`MOTUS_WORD`) and wrong length (`MOTUS_LENGTH`) before consuming an attempt.
 * - Pass 1 marks exact position matches (`correct`) and counts leftover secret letters.
 * - Pass 2 marks misplaced letters (`present`) strictly up to remaining occurrences, else `absent`.
 */
export function evaluateMotusGuess(secretRaw: string, guessRaw: string): MotusGuessEvaluation {
  const secret = normalizeMotusWord(secretRaw);
  if (!secret) {
    throw new GameRuleError('MOTUS_SECRET', 'Mot secret Motus invalide.');
  }
  const normalizedGuess = normalizeMotusWord(guessRaw);
  if (!normalizedGuess) {
    throw new GameRuleError('MOTUS_WORD', 'Le mot proposé ne doit contenir que des lettres (A–Z).');
  }
  if (normalizedGuess.length !== secret.length) {
    throw new GameRuleError('MOTUS_LENGTH', `Le mot doit contenir exactement ${secret.length} lettres.`);
  }

  const len = secret.length;
  const statuses: MotusLetterStatus[] = new Array<MotusLetterStatus>(len).fill('absent');
  const remaining = new Map<string, number>();

  for (let i = 0; i < len; i += 1) {
    if (normalizedGuess[i] === secret[i]) {
      statuses[i] = 'correct';
    } else {
      const ch = secret[i]!;
      remaining.set(ch, (remaining.get(ch) ?? 0) + 1);
    }
  }

  for (let i = 0; i < len; i += 1) {
    if (statuses[i] === 'correct') continue;
    const ch = normalizedGuess[i]!;
    const count = remaining.get(ch) ?? 0;
    if (count > 0) {
      statuses[i] = 'present';
      remaining.set(ch, count - 1);
    }
  }

  return {
    normalizedGuess,
    statuses,
    solved: statuses.every(s => s === 'correct'),
  };
}

/** Compute piece reward from the Motus payload scale for a completed/closed attempt. */
export function resolveMotusReward(
  payload: MotusEnigmaPayload,
  solved: boolean,
  attemptsCount: number,
): number {
  if (attemptsCount <= 0) return 0;
  if (!solved) return payload.participationReward;
  const idx = Math.max(0, Math.min(attemptsCount - 1, payload.rewardsByAttempt.length - 1));
  return payload.rewardsByAttempt[idx] ?? 0;
}

/** Format a single evaluated Motus row into spoiler-free colored squares for Discord recap. */
export function formatMotusEmojiRow(statuses: readonly MotusLetterStatus[]): string {
  return statuses
    .map(s => (s === 'correct' ? '🟥' : s === 'present' ? '🟨' : '⬛'))
    .join('');
}

function validateMotusPayload(raw: unknown): MotusEnigmaPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new GameRuleError('PAYLOAD', 'Le payload Motus doit être un objet JSON.');
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!PAYLOAD_KEYS.has(key)) {
      throw new GameRuleError('PAYLOAD', `Clé inconnue dans le payload Motus : ${key}`);
    }
  }

  let maxAttempts = DEFAULT_MOTUS_MAX_ATTEMPTS;
  if (obj.maxAttempts !== undefined) {
    if (
      typeof obj.maxAttempts !== 'number'
      || !Number.isSafeInteger(obj.maxAttempts)
      || obj.maxAttempts < MIN_MOTUS_ATTEMPTS
      || obj.maxAttempts > MAX_MOTUS_ATTEMPTS
    ) {
      throw new GameRuleError(
        'PAYLOAD',
        `maxAttempts doit être un entier entre ${MIN_MOTUS_ATTEMPTS} et ${MAX_MOTUS_ATTEMPTS}.`,
      );
    }
    maxAttempts = obj.maxAttempts;
  }

  let revealFirstLetter = true;
  if (obj.revealFirstLetter !== undefined) {
    if (typeof obj.revealFirstLetter !== 'boolean') {
      throw new GameRuleError('PAYLOAD', 'revealFirstLetter doit être un booléen.');
    }
    revealFirstLetter = obj.revealFirstLetter;
  }

  let rewardsByAttempt: number[];
  if (obj.rewardsByAttempt === undefined) {
    rewardsByAttempt = defaultMotusRewardsFor(maxAttempts);
  } else {
    if (!Array.isArray(obj.rewardsByAttempt) || obj.rewardsByAttempt.length !== maxAttempts) {
      throw new GameRuleError(
        'PAYLOAD',
        `rewardsByAttempt doit contenir exactement ${maxAttempts} entier(s) (un par essai).`,
      );
    }
    rewardsByAttempt = obj.rewardsByAttempt.map((v, idx) => {
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 1000) {
        throw new GameRuleError('PAYLOAD', `rewardsByAttempt[${idx}] doit être un entier entre 0 et 1000.`);
      }
      return v;
    });
  }

  let participationReward = DEFAULT_MOTUS_PARTICIPATION_REWARD;
  if (obj.participationReward !== undefined) {
    if (
      typeof obj.participationReward !== 'number'
      || !Number.isSafeInteger(obj.participationReward)
      || obj.participationReward < 0
      || obj.participationReward > 100
    ) {
      throw new GameRuleError('PAYLOAD', 'participationReward doit être un entier entre 0 et 100.');
    }
    participationReward = obj.participationReward;
  }

  return {
    maxAttempts,
    revealFirstLetter,
    rewardsByAttempt,
    participationReward,
  };
}

function summarizeRewardScale(payload: MotusEnigmaPayload): string {
  const groups: Array<{ start: number; end: number; coins: number }> = [];
  for (let i = 0; i < payload.rewardsByAttempt.length; i += 1) {
    const coins = payload.rewardsByAttempt[i]!;
    const last = groups[groups.length - 1];
    if (last && last.coins === coins) {
      last.end = i + 1;
    } else {
      groups.push({ start: i + 1, end: i + 1, coins });
    }
  }
  const parts = groups.map(g => (
    g.start === g.end ? `Essai ${g.start} → ${g.coins}p` : `Essais ${g.start}–${g.end} → ${g.coins}p`
  ));
  if (payload.participationReward > 0) {
    parts.push(`Participation → ${payload.participationReward}p`);
  }
  return parts.join(' | ');
}

function publishMotus(ctx: EnigmaPublishContext<MotusEnigmaPayload>): MessageCreateOptions {
  const closeLabel = formatHour(ctx.planning.enigma.closeHour);
  const firstLetterText = ctx.payload.revealFirstLetter
    ? 'la **1re lettre est révélée**'
    : 'aucune lettre révélée au départ';
  const content =
    `${ctx.rolePing}🟩 **MOTUS DU JOUR — Tour ${ctx.tour}/${ctx.maxTours}**\n\n`
    + `Trouve le mot secret en **${ctx.payload.maxAttempts} essais max** (${firstLetterText}) sur la WebApp !\n`
    + `Clique sur le bouton ci-dessous pour recevoir ton **lien magique personnel** (visible par toi seul).\n`
    + `🪙 **Barème :** ${summarizeRewardScale(ctx.payload)}\n`
    + `⏰ Clôture et révélation du mot à **${closeLabel}**.`;

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(PLAY_ENIGMA_WEB_BUTTON_ID)
      .setLabel('🎮 Jouer au Motus')
      .setStyle(ButtonStyle.Primary),
  );

  return { content, components: [row] };
}

function closeMotus(ctx: EnigmaCloseContext<MotusEnigmaPayload>): string {
  const publishLabel = formatHour(ctx.planning.enigma.publishHour);
  const ile = ctx.gameMode === 'ile_defis';
  const maxAttempts = ctx.payload?.maxAttempts ?? DEFAULT_MOTUS_MAX_ATTEMPTS;
  const normalizedSecret = normalizeMotusWord(ctx.reponsePrincipale) ?? ctx.reponsePrincipale.toUpperCase();

  const prefix = ctx.roleEnigmeId ? `<@&${ctx.roleEnigmeId}>\n` : '';
  const header = `${prefix}⏰ **FIN DU MOTUS !** Le mot secret était : **${normalizedSecret}**\n\n`;
  const footer = `\n🎲 **Le plateau est maintenant ouvert !** Vous pouvez utiliser \`/jouer\` jusqu'à ${publishLabel} demain.`;

  const participants = (ctx.attempts ?? []).filter(a => a.attempts.length > 0);
  const lines: string[] = [];

  if (participants.length > 0) {
    const sorted = [...participants].sort((a, b) => {
      if (a.solved !== b.solved) return a.solved ? -1 : 1;
      if (a.solved && b.solved && a.attempts.length !== b.attempts.length) {
        return a.attempts.length - b.attempts.length;
      }
      const ta = a.completed_at ? new Date(a.completed_at).getTime() : Number.MAX_SAFE_INTEGER;
      const tb = b.completed_at ? new Date(b.completed_at).getTime() : Number.MAX_SAFE_INTEGER;
      return ta - tb || a.discord_id.localeCompare(b.discord_id);
    });

    lines.push('🏆 **Récapitulatif des participants :**');
    for (const entry of sorted) {
      const lastWord = entry.attempts[entry.attempts.length - 1]!;
      let gridSquares = '';
      try {
        gridSquares = ` ${formatMotusEmojiRow(evaluateMotusGuess(normalizedSecret, lastWord).statuses)}`;
      } catch {
        gridSquares = '';
      }
      const scoreLabel = entry.solved ? `${entry.attempts.length}/${maxAttempts}` : `X/${maxAttempts}`;
      let rewardPart = '';
      if (ile) {
        rewardPart = entry.solved && entry.bonus_die
          ? ` — **${ctx.diceLabel(entry.bonus_die, ctx.planning)}**`
          : '';
      } else {
        const dieSuffix = entry.solved && isMarioBonusDie(entry.bonus_die)
          ? ` + **${marioBonusDieLabel(entry.bonus_die)}**`
          : '';
        rewardPart = entry.reward_pieces > 0
          ? ` — **+${entry.reward_pieces} pièce${entry.reward_pieces > 1 ? 's' : ''}**${dieSuffix}`
          : '';
      }
      lines.push(`• <@${entry.discord_id}> **${scoreLabel}**${gridSquares}${rewardPart}`);
    }
  } else if (ctx.gagnants.length > 0) {
    lines.push('🏆 **Gagnants :**');
    for (const g of ctx.gagnants) {
      const pieces = Number(g.pieces ?? 0);
      lines.push(`• <@${g.discord_id}> — **+${pieces} pièce${pieces > 1 ? 's' : ''}**`);
    }
  } else {
    lines.push("😢 *Personne n'a tenté le Motus aujourd'hui...*");
  }

  let body = '';
  let omitted = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const candidate = `${body}${lines[i]!}\n`;
    const reserve = omitted > 0 || i < lines.length - 1 ? 45 : 0;
    if (header.length + candidate.length + footer.length + reserve > DISCORD_MAX_MESSAGE_LENGTH) {
      omitted = lines.length - i;
      break;
    }
    body = candidate;
  }
  if (omitted > 0) {
    body += `… et ${omitted} autre${omitted > 1 ? 's' : ''} participant${omitted > 1 ? 's' : ''}.\n`;
  }

  return `${header}${body}${footer}`;
}

export const motusFormat: EnigmaFormat<MotusEnigmaPayload> = Object.freeze({
  id: 'motus',
  label: 'Motus',
  uiMode: 'web',
  defaultConfig: Object.freeze({}),
  validatePayload: validateMotusPayload,
  validateAnswer: (answer: string) => validateMotusSecretWord(answer),
  publish: publishMotus,
  close: closeMotus,
  extractMirror: () => ({
    text: 'Motus du jour — clique sur le bouton dans le salon énigme pour jouer sur la WebApp !',
    hints: [null, null, null] as [string | null, string | null, string | null],
  }),
});
