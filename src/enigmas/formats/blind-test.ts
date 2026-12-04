import { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageCreateOptions } from 'discord.js';
import { isMarioBonusDie, marioBonusDieLabel } from '../../domain/dice';
import { formatHour } from '../../domain/schedule';
import { GameRuleError, JsonObject } from '../../domain/types';
import {
  ENIGMA_MEDIA_ID_RE,
  EnigmaCloseAttempt,
  EnigmaCloseContext,
  EnigmaFormat,
  EnigmaMediaReference,
  EnigmaPublishContext,
} from '../format-interface';
import { PLAY_ENIGMA_WEB_BUTTON_ID } from './motus';
import { normalizeAnswer } from './texte';

/**
 * Blind test (#51): three opaque audio clips of growing length (1 s / 3 s / 5 s by default) played on the
 * WebApp through a magic link. One answer (or "skip") per stage; a wrong answer unlocks the next clip.
 * Clips are never attached on Discord and their ids never reach players (served by stage, server-side gated).
 */
export interface BlindTestPayload extends JsonObject {
  clips: string[];
  durations: number[];
  rewardsByStage: number[];
  participationReward: number;
}

export const BLIND_TEST_STAGES = 3;
export const DEFAULT_BLIND_TEST_DURATIONS: readonly number[] = Object.freeze([1, 3, 5]);
export const DEFAULT_BLIND_TEST_REWARDS: readonly number[] = Object.freeze([10, 7, 4]);
export const MAX_BLIND_TEST_DURATION_SECONDS = 60;
export const MAX_BLIND_TEST_ANSWER_LENGTH = 200;
/** Recorded in `enigma_attempts.attempts` for a stage the player skipped. */
export const BLIND_TEST_SKIP = '';

const PAYLOAD_KEYS = new Set(['clips', 'durations', 'rewardsByStage', 'participationReward']);
const DISCORD_MAX_MESSAGE_LENGTH = 1950;
const MAX_MENTIONS_PER_STAGE = 25;

function payloadError(message: string): GameRuleError {
  return new GameRuleError('PAYLOAD', `Blind test : ${message}`);
}

function integerList(value: unknown, label: string, min: number, max: number): number[] {
  if (!Array.isArray(value) || value.length !== BLIND_TEST_STAGES) {
    throw payloadError(`${label} doit contenir exactement ${BLIND_TEST_STAGES} entiers.`);
  }
  return value.map((v, idx) => {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) {
      throw payloadError(`${label}[${idx}] doit être un entier entre ${min} et ${max}.`);
    }
    return v;
  });
}

function validateBlindTestPayload(raw: unknown): BlindTestPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw payloadError('le payload doit être un objet JSON.');
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!PAYLOAD_KEYS.has(key)) throw payloadError(`clé inconnue : ${key}`);
  }
  if (!Array.isArray(obj.clips) || obj.clips.length !== BLIND_TEST_STAGES) {
    throw payloadError(`il faut exactement ${BLIND_TEST_STAGES} extraits audio (un par palier).`);
  }
  const clips = obj.clips.map((id, idx) => {
    if (typeof id !== 'string' || !ENIGMA_MEDIA_ID_RE.test(id)) {
      throw payloadError(`l'extrait n°${idx + 1} doit être un identifiant de média valide.`);
    }
    return id;
  });
  if (new Set(clips).size !== clips.length) throw payloadError('chaque palier doit avoir son propre extrait.');

  const durations = obj.durations === undefined
    ? [...DEFAULT_BLIND_TEST_DURATIONS]
    : integerList(obj.durations, 'durations', 1, MAX_BLIND_TEST_DURATION_SECONDS);
  for (let i = 1; i < durations.length; i += 1) {
    if (durations[i]! <= durations[i - 1]!) throw payloadError('les durées des paliers doivent être strictement croissantes.');
  }
  const rewardsByStage = obj.rewardsByStage === undefined
    ? [...DEFAULT_BLIND_TEST_REWARDS]
    : integerList(obj.rewardsByStage, 'rewardsByStage', 0, 1000);

  let participationReward = 0;
  if (obj.participationReward !== undefined) {
    const v = obj.participationReward;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 100) {
      throw payloadError('participationReward doit être un entier entre 0 et 100.');
    }
    participationReward = v;
  }
  return { clips, durations, rewardsByStage, participationReward };
}

function validateBlindTestAnswer(answer: string): string {
  const trimmed = typeof answer === 'string' ? answer.trim() : '';
  if (!normalizeAnswer(trimmed)) throw payloadError('la réponse attendue (titre ou artiste) est obligatoire.');
  if (trimmed.length > MAX_BLIND_TEST_ANSWER_LENGTH) {
    throw payloadError(`la réponse ne doit pas dépasser ${MAX_BLIND_TEST_ANSWER_LENGTH} caractères.`);
  }
  return trimmed;
}

/** Typos tolerated for a normalized answer of this length: none under 5 characters, 1 up to 9, 2 beyond. */
export function blindTestTypoTolerance(length: number): number {
  if (length < 5) return 0;
  return length < 10 ? 1 : 2;
}

/** Levenshtein distance, giving up (returning max + 1) as soon as it exceeds `max`. */
function boundedDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
      current.push(value);
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > max) return max + 1;
    previous = current;
  }
  return previous[b.length]!;
}

/** Accents, case, punctuation and leading articles ignored; bounded typos accepted on each accepted answer. */
export function matchBlindTestAnswer(guess: string, acceptedAnswers: readonly string[]): boolean {
  const normalizedGuess = normalizeAnswer(guess);
  if (!normalizedGuess) return false;
  return acceptedAnswers.some(answer => {
    const target = normalizeAnswer(answer);
    if (!target) return false;
    const tolerance = blindTestTypoTolerance(target.length);
    return boundedDistance(normalizedGuess, target, tolerance) <= tolerance;
  });
}

function stageLabel(seconds: number): string {
  return `${seconds} s`;
}

function summarizeStages(payload: BlindTestPayload): string {
  return payload.durations
    .map((seconds, idx) => `${stageLabel(seconds)} → ${payload.rewardsByStage[idx]}p`)
    .join(' | ')
    + (payload.participationReward > 0 ? ` | Participation → ${payload.participationReward}p` : '');
}

function publishBlindTest(ctx: EnigmaPublishContext<BlindTestPayload>): MessageCreateOptions {
  const [first, second, third] = ctx.payload.durations;
  const content =
    `${ctx.rolePing}🎵 **BLIND TEST DU JOUR — Tour ${ctx.tour}/${ctx.maxTours}**\n\n`
    + `Écoute **${first} seconde${first! > 1 ? 's' : ''}** d'extrait et trouve le titre ! Raté ? Tu débloques ${second} s, puis ${third} s.\n`
    + `Clique sur le bouton ci-dessous pour recevoir ton **lien magique personnel** (visible par toi seul).\n`
    + `🪙 **Barème :** ${summarizeStages(ctx.payload)}\n`
    + `⏰ Clôture et révélation de la réponse à **${formatHour(ctx.planning.enigma.closeHour)}**.`;
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(PLAY_ENIGMA_WEB_BUTTON_ID)
      .setLabel('🎵 Jouer au Blind Test')
      .setStyle(ButtonStyle.Primary),
  );
  return { content, components: [row] };
}

/** Stage (0-based) at which a solved attempt found the answer: its last recorded entry. */
export function solvedStageIndex(attempt: Pick<EnigmaCloseAttempt, 'attempts' | 'solved'>): number | null {
  return attempt.solved && attempt.attempts.length > 0 ? attempt.attempts.length - 1 : null;
}

/** True when the player typed at least one real answer (skips alone never earn the participation reward). */
export function hasRealGuess(attempts: readonly string[]): boolean {
  return attempts.some(entry => entry !== BLIND_TEST_SKIP);
}

function closeBlindTest(ctx: EnigmaCloseContext<BlindTestPayload>): string {
  const durations = ctx.payload?.durations ?? [...DEFAULT_BLIND_TEST_DURATIONS];
  const ile = ctx.gameMode === 'ile_defis';
  const prefix = ctx.roleEnigmeId ? `<@&${ctx.roleEnigmeId}>\n` : '';
  const header = `${prefix}⏰ **FIN DU BLIND TEST !** La réponse était : **${ctx.reponsePrincipale}**\n\n`;
  const footer = `\n🎲 **Le plateau est maintenant ouvert !** Vous pouvez utiliser \`/jouer\` jusqu'à ${formatHour(ctx.planning.enigma.publishHour)} demain.`;

  const participants = (ctx.attempts ?? []).filter(a => a.attempts.length > 0);
  const lines: string[] = [];
  if (participants.length === 0) {
    lines.push("😢 *Personne n'a tenté le Blind Test aujourd'hui...*");
  } else {
    const byTime = (a: EnigmaCloseAttempt, b: EnigmaCloseAttempt) => {
      const ta = a.completed_at ? new Date(a.completed_at).getTime() : Number.MAX_SAFE_INTEGER;
      const tb = b.completed_at ? new Date(b.completed_at).getTime() : Number.MAX_SAFE_INTEGER;
      return ta - tb || a.discord_id.localeCompare(b.discord_id);
    };
    durations.forEach((seconds, stage) => {
      const winners = participants.filter(a => solvedStageIndex(a) === stage).sort(byTime);
      if (winners.length === 0) return;
      const shown = winners.slice(0, MAX_MENTIONS_PER_STAGE).map(entry => {
        if (ile) return entry.bonus_die ? `<@${entry.discord_id}> (${ctx.diceLabel(entry.bonus_die, ctx.planning)})` : `<@${entry.discord_id}>`;
        const die = isMarioBonusDie(entry.bonus_die) ? ` + ${marioBonusDieLabel(entry.bonus_die)}` : '';
        return `<@${entry.discord_id}> (+${entry.reward_pieces}p${die})`;
      });
      const more = winners.length > shown.length ? ` … et ${winners.length - shown.length} autre(s)` : '';
      lines.push(`🎵 **Trouvé à ${stageLabel(seconds)} :** ${shown.join(', ')}${more}`);
    });
    const losers = participants.filter(a => !a.solved).length;
    if (lines.length === 0) lines.push('🙈 *Personne n\'a trouvé la réponse !*');
    if (losers > 0) lines.push(`😶 **Sans réponse trouvée :** ${losers} participant${losers > 1 ? 's' : ''}`);
  }

  let body = '';
  for (const line of lines) {
    const candidate = `${body}${line}\n`;
    if (header.length + candidate.length + footer.length > DISCORD_MAX_MESSAGE_LENGTH) {
      body += '…\n';
      break;
    }
    body = candidate;
  }
  return `${header}${body}${footer}`;
}

function blindTestMediaReferences(payload: BlindTestPayload): EnigmaMediaReference[] {
  return payload.clips.map((id, idx) => ({
    id,
    requiresDecoding: false,
    kind: 'audio' as const,
    maxDurationSeconds: payload.durations[idx],
    label: `palier ${idx + 1}`,
  }));
}

export const blindTestFormat: EnigmaFormat<BlindTestPayload> = Object.freeze({
  id: 'blind_test',
  label: 'Blind Test',
  uiMode: 'web',
  defaultConfig: Object.freeze({}),
  validatePayload: validateBlindTestPayload,
  validateAnswer: (answer: string) => validateBlindTestAnswer(answer),
  publish: publishBlindTest,
  close: closeBlindTest,
  mediaReferences: blindTestMediaReferences,
  extractMirror: () => ({
    text: 'Blind Test du jour — clique sur le bouton dans le salon énigme pour écouter l\'extrait sur la WebApp !',
    hints: [null, null, null] as [string | null, string | null, string | null],
  }),
});
