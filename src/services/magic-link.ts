import crypto from 'node:crypto';
import { Op, Transaction, WhereOptions } from 'sequelize';
import { Joueur, MAGIC_LINK_SCOPES, MagicLinkScope, MagicLinkToken, Plateau, sequelize } from '../db/models';
import { GameRuleError, JsonObject } from '../domain/types';
import { withGameLock } from '../game/transaction';
import { gameNow } from '../utils/clock';
import config = require('../config');

export { MAGIC_LINK_SCOPES };
export type { MagicLinkScope };

export type MagicLinkErrorCode = 'INVALID' | 'EXPIRED' | 'REVOKED' | 'USED' | 'GHOST' | 'SEASON_ENDED' | 'SCOPE';

export class MagicLinkError extends Error {
  readonly code: MagicLinkErrorCode;
  readonly statusCode: 401 | 403 | 410;
  readonly scope?: MagicLinkScope;

  constructor(code: MagicLinkErrorCode, statusCode: 401 | 403 | 410, message: string, scope?: MagicLinkScope) {
    super(message);
    this.name = 'MagicLinkError';
    this.code = code;
    this.statusCode = statusCode;
    this.scope = scope;
  }
}

export function isMagicLinkScope(value: unknown): value is MagicLinkScope {
  return typeof value === 'string' && (MAGIC_LINK_SCOPES as readonly string[]).includes(value);
}

/** Hash a raw magic-link token using SHA-256 hex. Raw tokens are never stored in SQLite or logged. */
export function hashMagicToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export interface CreateMagicLinkInput {
  discordId: string;
  scope: MagicLinkScope;
  targetId: string;
  expiresAt: Date;
  now?: Date;
  publicBaseUrl?: string;
}

export interface CreatedMagicLink {
  id: number;
  token: string;
  url: string | null;
  discordId: string;
  scope: MagicLinkScope;
  targetId: string;
  expiresAt: string;
}

export interface ResolvedMagicLink {
  id: number;
  discordId: string;
  scope: MagicLinkScope;
  targetId: string;
  expiresAt: string;
  createdAt: string;
}

export interface MagicLinkRevokeFilter {
  scope?: MagicLinkScope | readonly MagicLinkScope[];
  targetId?: string;
  discordId?: string;
}

/** JSON-serializable response body of a play session handler (sent as-is by the internal API). */
export type PlaySessionPayload = object;

export interface PlaySessionContext {
  client?: {
    users?: Pick<import('discord.js').Client['users'], 'cache' | 'fetch'>;
    /** Board channel access for post-commit announcements (board duel verdicts). */
    channels?: import('../discord/channels').ChannelHost['channels'];
  } | null;
}

export interface PlaySessionHandler {
  readonly scope: MagicLinkScope;
  getState(session: ResolvedMagicLink, now: Date, context?: PlaySessionContext): Promise<PlaySessionPayload>;
  handleAction(session: ResolvedMagicLink, payload: JsonObject, now: Date, context?: PlaySessionContext): Promise<PlaySessionPayload>;
}

const playHandlers = new Map<MagicLinkScope, PlaySessionHandler>();

export function registerPlaySessionHandler(handler: PlaySessionHandler): void {
  if (!isMagicLinkScope(handler.scope)) {
    throw new TypeError(`Scope de session de jeu inconnu : ${String(handler.scope)}`);
  }
  if (playHandlers.has(handler.scope)) {
    throw new Error(`Handler de session déjà enregistré : ${handler.scope}`);
  }
  playHandlers.set(handler.scope, handler);
}

export function unregisterPlaySessionHandler(scope: MagicLinkScope): boolean {
  return playHandlers.delete(scope);
}

export function getPlaySessionHandler(scope: MagicLinkScope): PlaySessionHandler | null {
  return playHandlers.get(scope) ?? null;
}

function buildPublicPlayUrl(token: string, explicitBase?: string): string | null {
  const base = (explicitBase ?? config.webPublicUrl).trim();
  if (!base) return null;
  const normalized = base.replace(/\/+$/, '');
  return `${normalized}/play/${encodeURIComponent(token)}`;
}

function toResolved(row: MagicLinkToken): ResolvedMagicLink {
  return {
    id: row.id,
    discordId: row.discord_id,
    scope: row.scope,
    targetId: row.target_id,
    expiresAt: new Date(row.expires_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * Generate a cryptographically random magic-link token inside an existing SQL transaction.
 * Stores only its SHA-256 hash; raw tokens are never persisted or logged.
 */
export async function createMagicLinkTokenInTransaction(
  transaction: Transaction,
  input: CreateMagicLinkInput,
): Promise<CreatedMagicLink> {
  const now = input.now ?? gameNow();
  const discordId = input.discordId.trim();
  const targetId = input.targetId.trim();
  if (!discordId) throw new GameRuleError('MAGIC_LINK', 'discordId est obligatoire.');
  if (!isMagicLinkScope(input.scope)) throw new GameRuleError('MAGIC_LINK', `Scope de lien magique invalide : ${String(input.scope)}`);
  if (!targetId) throw new GameRuleError('MAGIC_LINK', 'targetId est obligatoire.');
  if (!(input.expiresAt instanceof Date) || Number.isNaN(input.expiresAt.getTime()) || input.expiresAt.getTime() <= now.getTime()) {
    throw new GameRuleError('MAGIC_LINK', "La date d'expiration du lien magique doit être dans le futur.");
  }

  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashMagicToken(rawToken);

  const created = await MagicLinkToken.create({
    token_hash: tokenHash,
    discord_id: discordId,
    scope: input.scope,
    target_id: targetId,
    expires_at: input.expiresAt,
    revoked_at: null,
    used_at: null,
    created_at: now,
  }, { transaction });

  return {
    id: created.id,
    token: rawToken,
    url: buildPublicPlayUrl(rawToken, input.publicBaseUrl),
    discordId,
    scope: input.scope,
    targetId,
    expiresAt: input.expiresAt.toISOString(),
  };
}

/**
 * Generate a cryptographically random magic-link token for a player and store only its SHA-256 hash.
 * Must be sent exclusively via an ephemeral Discord message.
 */
export async function createMagicLinkToken(input: CreateMagicLinkInput): Promise<CreatedMagicLink> {
  return withGameLock('magic-link', () => sequelize.transaction(transaction => (
    createMagicLinkTokenInTransaction(transaction, input)
  )));
}

async function loadAndVerifyToken(rawToken: string, now: Date, transaction?: Transaction): Promise<MagicLinkToken> {
  const trimmed = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!trimmed || trimmed.length > 256) {
    throw new MagicLinkError('INVALID', 401, 'Lien de jeu invalide.');
  }
  const tokenHash = hashMagicToken(trimmed);
  const row = await MagicLinkToken.findOne({ where: { token_hash: tokenHash }, transaction });
  if (!row) {
    throw new MagicLinkError('INVALID', 401, 'Lien de jeu introuvable ou invalide.');
  }
  if (row.revoked_at !== null) {
    throw new MagicLinkError('REVOKED', 410, 'Ce lien personnel a été clôturé.', row.scope);
  }
  if (row.used_at !== null) {
    throw new MagicLinkError('USED', 410, 'Ce lien personnel a déjà été utilisé pour cette partie.', row.scope);
  }
  if (new Date(row.expires_at).getTime() <= now.getTime()) {
    throw new MagicLinkError('EXPIRED', 410, 'Ce lien personnel a expiré.', row.scope);
  }
  const plateau = await Plateau.findByPk(1, { attributes: ['id', 'enigme_status'], transaction });
  if (plateau && plateau.enigme_status === 'season_ended') {
    throw new MagicLinkError('SEASON_ENDED', 410, 'La saison est terminée : ce lien ne fonctionne plus.', row.scope);
  }
  const joueur = await Joueur.findByPk(row.discord_id, { attributes: ['discord_id', 'est_fantome'], transaction });
  if (joueur?.est_fantome) {
    throw new MagicLinkError('GHOST', 403, 'Tu es en mode fantôme : utilise /jouer sur Discord pour te débloquer.', row.scope);
  }
  return row;
}

/** Verify a magic-link token without consuming it (read-only session bootstrap). */
export async function resolveMagicLinkToken(rawToken: string, now: Date = gameNow()): Promise<ResolvedMagicLink> {
  const row = await loadAndVerifyToken(rawToken, now);
  return toResolved(row);
}

/** Atomically verify and mark a magic-link token as used under the global game lock. */
export async function consumeMagicLinkToken(rawToken: string, now: Date = gameNow()): Promise<ResolvedMagicLink> {
  return withGameLock('magic-link', () => sequelize.transaction(async transaction => {
    const row = await loadAndVerifyToken(rawToken, now, transaction);
    row.used_at = now;
    await row.save({ transaction });
    return toResolved(row);
  }));
}

/** Revoke matching active magic links inside an existing SQL transaction (enigma close, Saturday close, season end/start). */
export async function revokeMagicLinksInTransaction(
  transaction: Transaction,
  filter: MagicLinkRevokeFilter = {},
  now: Date = gameNow(),
): Promise<number> {
  const where: WhereOptions = { revoked_at: { [Op.is]: null } };
  if (filter.scope !== undefined) {
    where.scope = Array.isArray(filter.scope)
      ? { [Op.in]: [...filter.scope] }
      : filter.scope;
  }
  if (filter.targetId !== undefined) {
    where.target_id = filter.targetId;
  }
  if (filter.discordId !== undefined) {
    where.discord_id = filter.discordId;
  }
  const [updated] = await MagicLinkToken.update({ revoked_at: now }, { where, transaction });
  return updated;
}

/** Revoke matching active magic links atomically under the global game lock. */
export async function revokeMagicLinks(
  filter: MagicLinkRevokeFilter = {},
  now: Date = gameNow(),
): Promise<number> {
  return withGameLock('magic-link', () => sequelize.transaction(async transaction => (
    revokeMagicLinksInTransaction(transaction, filter, now)
  )), true);
}
