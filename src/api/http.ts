import { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { GameRuleError } from '../domain/types';
import { GameBusyError } from '../game/transaction';
import { MagicLinkError } from '../services/magic-link';

export class HttpApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(statusCode: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'HttpApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

const MAX_JSON_BODY_BYTES = 64 * 1024;

export async function readJsonBody(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpApiError(413, 'PAYLOAD_TOO_LARGE', 'Corps de requête trop volumineux.');
    }
    chunks.push(buf);
  }
  if (total === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpApiError(400, 'INVALID_JSON', 'JSON invalide.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpApiError(400, 'INVALID_BODY', 'Le corps JSON doit être un objet.');
  }
  return parsed as Record<string, unknown>;
}

/**
 * Read a raw binary body with a hard size cap (checked on Content-Length first, then while streaming).
 * Exceeding the cap answers 413 before buffering the rest of an oversized upload.
 */
export async function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpApiError(413, 'MEDIA_TOO_LARGE', `Fichier trop volumineux (max ${Math.floor(maxBytes / 1024)} Ko).`);
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpApiError(413, 'MEDIA_TOO_LARGE', `Fichier trop volumineux (max ${Math.floor(maxBytes / 1024)} Ko).`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/** Strip leading decorative emojis from Discord labels for clean WebApp typography. */
export function stripLeadingEmoji(label: string): string {
  return label.replace(/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, '').trim() || label;
}

export function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export function sendBinary(
  res: ServerResponse,
  statusCode: number,
  contentType: string,
  data: Buffer,
  extraHeaders: Record<string, string> = {},
): void {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(statusCode, {
    ...extraHeaders,
    'Content-Type': contentType,
    'Content-Length': String(data.length),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

/**
 * Stream a binary body of known length (blind test clips): memory stays bounded whatever the file size.
 * Resolves once the body is sent or the transfer stopped; a client that hangs up is not an error, and a
 * failure after the headers can only cut the connection (the length announced no longer holds).
 */
export async function sendStream(
  res: ServerResponse,
  statusCode: number,
  contentType: string,
  size: number,
  stream: Readable,
  extraHeaders: Record<string, string> = {},
): Promise<void> {
  if (res.headersSent || res.writableEnded) {
    stream.destroy();
    return;
  }
  res.writeHead(statusCode, {
    ...extraHeaders,
    'Content-Type': contentType,
    'Content-Length': String(size),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  try {
    await pipeline(stream, res);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      console.warn('[WARN] API interne : envoi du flux interrompu :', error);
    }
    res.destroy();
  }
}

function statusForGameRule(code: string): number {
  if (code === 'NOT_FOUND' || code === 'PLAYER_MISSING' || code === 'NO_BOARD') return 404;
  if (code === 'ACTIVE' || code === 'BETS_OPEN' || code === 'SEASON_ACTIVE' || code === 'CLOSED' || code === 'ALREADY' || code === 'IN_USE'
    || code === 'SCHEDULE_EXISTS' || code === 'SCHEDULE_STALE' || code === 'SCHEDULE_PENDING') return 409;
  if (code === 'FORBIDDEN' || code === 'DEV_ONLY' || code === 'STAGE_LOCKED') return 403;
  if (code === 'MEDIA_TOO_LARGE') return 413;
  if (code === 'MEDIA_TYPE') return 415;
  return 400;
}

export function sendError(res: ServerResponse, error: unknown): void {
  if (res.headersSent || res.writableEnded) {
    console.error('[ERROR] API interne (après envoi des en-têtes) :', error);
    return;
  }
  if (error instanceof HttpApiError) {
    sendJson(res, error.statusCode, {
      error: error.code,
      message: error.message,
      ...(error.details ?? {}),
    });
    return;
  }
  if (error instanceof MagicLinkError) {
    sendJson(res, error.statusCode, {
      error: error.code,
      message: error.message,
      ...(error.scope ? { scope: error.scope } : {}),
    });
    return;
  }
  if (error instanceof GameBusyError) {
    sendJson(res, 409, { error: 'BUSY', message: error.message });
    return;
  }
  if (error instanceof GameRuleError) {
    sendJson(res, statusForGameRule(error.code), { error: error.code, message: error.message });
    return;
  }
  console.error('[ERROR] API interne :', error);
  sendJson(res, 500, { error: 'INTERNAL_ERROR', message: 'Erreur interne du bot.' });
}
