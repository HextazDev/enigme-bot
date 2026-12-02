import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { fetchActorRole } from './bot-api';
import type { AuthSessionUser, WebRole } from './types';

export const SESSION_COOKIE_NAME = 'enigme_session';
export const OAUTH_STATE_COOKIE_NAME = 'enigme_oauth_state';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

interface SessionPayload {
  discordId: string;
  username: string;
  avatarUrl: string | null;
  exp: number;
}

function getSessionSecret(): string {
  const secret = process.env.NEXTAUTH_SECRET?.trim() || '';
  if (secret.length < 16) {
    throw new Error('NEXTAUTH_SECRET doit être défini (>= 16 caractères).');
  }
  return secret;
}

function signData(data: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(data, 'utf8').digest('base64url');
}

function verifySignature(data: string, signature: string, secret: string): boolean {
  const expected = signData(data, secret);
  const a = Buffer.from(signature, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createSignedSessionToken(user: {
  discordId: string;
  username: string;
  avatarUrl: string | null;
}): string {
  const secret = getSessionSecret();
  const payload: SessionPayload = {
    discordId: user.discordId,
    username: user.username,
    avatarUrl: user.avatarUrl,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signData(encoded, secret);
  return `${encoded}.${sig}`;
}

export function parseSignedSessionToken(raw: string | undefined): SessionPayload | null {
  if (!raw) return null;
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch {
    return null;
  }
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig || !verifySignature(encoded, sig, secret)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (
      typeof parsed.discordId !== 'string'
      || typeof parsed.username !== 'string'
      || typeof parsed.exp !== 'number'
      || parsed.exp <= Math.floor(Date.now() / 1000)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function createOAuthStateToken(): string {
  const secret = getSessionSecret();
  const nonce = crypto.randomBytes(24).toString('base64url');
  const sig = signData(nonce, secret);
  return `${nonce}.${sig}`;
}

export function verifyOAuthStateToken(raw: string | undefined, expected: string | undefined): boolean {
  if (!raw || !expected || raw !== expected) return false;
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch {
    return false;
  }
  const parts = raw.split('.');
  if (parts.length !== 2) return false;
  return verifySignature(parts[0]!, parts[1]!, secret);
}

export function getPublicOrigin(): string {
  return (process.env.WEB_PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

export function getDiscordOAuthConfig() {
  const clientId = process.env.DISCORD_CLIENT_ID?.trim() || '';
  const clientSecret = process.env.DISCORD_CLIENT_SECRET?.trim() || '';
  const redirectUri = `${getPublicOrigin()}/api/auth/callback/discord`;
  return { clientId, clientSecret, redirectUri };
}

export function isSecureCookie(): boolean {
  return getPublicOrigin().startsWith('https://');
}

/**
 * Resolve the authenticated user from the signed HttpOnly cookie AND verify their live role
 * directly against the bot internal API (so Discord role revocations take effect immediately).
 */
export async function getServerSession(): Promise<AuthSessionUser | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const payload = parseSignedSessionToken(raw);
  if (!payload) return null;

  let role: WebRole = 'none';
  try {
    role = await fetchActorRole(payload.discordId);
  } catch {
    role = 'none';
  }

  return {
    discordId: payload.discordId,
    username: payload.username,
    avatarUrl: payload.avatarUrl,
    role,
  };
}
