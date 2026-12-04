import { MessageCreateOptions } from 'discord.js';
import { GamePlanning } from '../domain/schedule';
import { GameRuleError, JsonObject } from '../domain/types';

export type EnigmaUiMode = 'discord' | 'web';
export const ENIGMA_UI_MODES: readonly EnigmaUiMode[] = Object.freeze(['discord', 'web']);

export type EnigmaStatus = 'brouillon' | 'en_stock' | 'planifiee' | 'active' | 'terminee';
export const ENIGMA_STATUSES: readonly EnigmaStatus[] = Object.freeze([
  'brouillon',
  'en_stock',
  'planifiee',
  'active',
  'terminee',
]);

export interface EnigmaConfigOverride {
  enigmaRewards?: [number, number, number, number];
}

export interface EnigmaFormatDefaultConfig {
  enigmaRewards?: readonly [number, number, number, number];
}

export interface EnigmaPublishContext<TPayload extends JsonObject = JsonObject> {
  enigmaId: number | null;
  titre: string;
  tour: number;
  maxTours: number;
  payload: TPayload;
  planning: GamePlanning;
  rewards: readonly [number, number, number, number];
  rolePing: string;
  configOverride: EnigmaConfigOverride | null;
}

export interface EnigmaCloseAttempt {
  discord_id: string;
  attempts: readonly string[];
  solved: boolean;
  reward_pieces: number;
  bonus_die: string | null;
  completed_at: Date | string | null;
}

export interface EnigmaCloseContext<TPayload extends JsonObject = JsonObject> {
  enigmaId: number | null;
  titre: string | null;
  payload: TPayload | null;
  reponsePrincipale: string;
  gagnants: readonly JsonObject[];
  attempts?: readonly EnigmaCloseAttempt[];
  gameMode: string;
  planning: GamePlanning;
  roleEnigmeId: string | undefined;
  diceLabel: (trancheOrDie: string, planning?: GamePlanning) => string;
}

export interface GuessEvaluation {
  matched: boolean;
  autoValidated: boolean;
}

export interface EnigmaBoardMirror {
  text: string;
  hints: [string | null, string | null, string | null];
}

/** Opaque media id: lowercase UUID v4, as produced by crypto.randomUUID(). */
export const ENIGMA_MEDIA_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Moment of the enigma day where media may be attached to a Discord message. */
export type EnigmaMediaStage = 'publish' | 'hint1' | 'hint2' | 'hint3' | 'close';

/**
 * Declarative media attachment for one stage. Names are neutral attachment base names
 * (the extension is added from the stored MIME type); opaque media ids never reach players.
 */
export type EnigmaMediaPlan =
  | { kind: 'files'; images: readonly { id: string; name: string }[] }
  | { kind: 'grid'; imageIds: readonly string[]; revealed: number; name: string };

/**
 * A media file referenced by a payload: `kind` is the media kind the format expects (an image layout
 * never accepts an audio clip), `requiresDecoding` = the bot must decode it server-side (grid).
 */
export interface EnigmaMediaReference {
  id: string;
  kind: 'image' | 'audio';
  requiresDecoding: boolean;
  /** Audio only: longest length allowed for this clip (blind test stage), checked against `duration_ms`. */
  maxDurationSeconds?: number;
  /** Where the media sits, for error messages (e.g. "palier 2"). */
  label?: string;
}

export interface EnigmaFormat<TPayload extends JsonObject = JsonObject> {
  readonly id: string;
  readonly label: string;
  /** Each format declares a single canonical UI: Discord native or WebApp magic-link. */
  readonly uiMode: EnigmaUiMode;
  readonly defaultConfig: EnigmaFormatDefaultConfig;
  validatePayload(raw: unknown): TPayload;
  validateAnswer?(answer: string, payload: TPayload): string;
  publish(ctx: EnigmaPublishContext<TPayload>): string | MessageCreateOptions;
  close(ctx: EnigmaCloseContext<TPayload>): string | MessageCreateOptions;
  evaluateGuess?(
    guess: string,
    enigma: { payload: TPayload; reponse_principale: string; synonymes_acceptes: readonly string[] },
  ): GuessEvaluation;
  extractMirror?(payload: TPayload): EnigmaBoardMirror;
  /** Media to attach at a given stage (hint stages return null unless the hint reveals something new). */
  mediaPlan?(payload: TPayload, stage: EnigmaMediaStage): EnigmaMediaPlan | null;
  /** Every media file referenced by the payload, checked against the media registry on save. */
  mediaReferences?(payload: TPayload): EnigmaMediaReference[];
}

const CONFIG_OVERRIDE_KEYS = new Set(['enigmaRewards']);
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isEnigmaUiMode(value: unknown): value is EnigmaUiMode {
  return value === 'discord' || value === 'web';
}

export function isEnigmaStatus(value: unknown): value is EnigmaStatus {
  return typeof value === 'string' && (ENIGMA_STATUSES as readonly string[]).includes(value);
}

export function validateEnigmaStatus(value: unknown, strict = false): EnigmaStatus {
  if (!isEnigmaStatus(value)) {
    const message = `Statut d'énigme invalide : ${String(value)}`;
    throw strict ? new TypeError(message) : new GameRuleError('ENIGMA_STATUS', message);
  }
  return value;
}

export function validateDateProgrammee(value: unknown, strict = false): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') {
    const message = 'date_programmee doit être une date YYYY-MM-DD ou null.';
    throw strict ? new TypeError(message) : new GameRuleError('ENIGMA_DATE', message);
  }
  const trimmed = value.trim();
  const match = DATE_KEY_RE.exec(trimmed);
  if (!match) {
    const message = `Format de date invalide "${trimmed}" (attendu YYYY-MM-DD).`;
    throw strict ? new TypeError(message) : new GameRuleError('ENIGMA_DATE', message);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() + 1 !== month
    || check.getUTCDate() !== day
  ) {
    const message = `Date calendaire invalide : ${trimmed}.`;
    throw strict ? new TypeError(message) : new GameRuleError('ENIGMA_DATE', message);
  }
  return trimmed;
}

export function validateSynonyms(value: unknown, strict = false): string[] {
  if (!Array.isArray(value) || !value.every(v => typeof v === 'string')) {
    const message = 'synonymes_acceptes doit être un tableau de chaînes.';
    throw strict ? new TypeError(message) : new GameRuleError('ENIGMA_SYNONYMS', message);
  }
  return value.map(s => s.trim()).filter(Boolean);
}

export function validateConfigOverride(value: unknown, strict = false): EnigmaConfigOverride | null {
  if (value === null || value === undefined) return null;
  const makeError = (message: string) => (strict ? new TypeError(message) : new GameRuleError('ENIGMA_CONFIG', message));
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw makeError('config_override doit être un objet JSON ou null.');
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!CONFIG_OVERRIDE_KEYS.has(key)) {
      throw makeError(`Clé inconnue dans config_override : ${key}`);
    }
  }
  const result: EnigmaConfigOverride = {};
  if (obj.enigmaRewards !== undefined) {
    if (!Array.isArray(obj.enigmaRewards) || obj.enigmaRewards.length !== 4) {
      throw makeError('config_override.enigmaRewards doit contenir exactement 4 tranches.');
    }
    const rewards = obj.enigmaRewards.map((v, idx): number => {
      if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 1000) {
        throw makeError(`config_override.enigmaRewards[${idx}] doit être un entier entre 0 et 1000.`);
      }
      return v;
    });
    result.enigmaRewards = [rewards[0]!, rewards[1]!, rewards[2]!, rewards[3]!];
  }
  return result;
}
