import { NextRequest, NextResponse } from 'next/server';
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  createSignedSessionToken,
  getDiscordOAuthConfig,
  getPublicOrigin,
  isSecureCookie,
  verifyOAuthStateToken,
} from '@/lib/auth';
import { fetchActorRole } from '@/lib/bot-api';

export const dynamic = 'force-dynamic';

interface DiscordTokenResponse {
  access_token?: string;
}

interface DiscordUserResponse {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

const DISCORD_OAUTH_TIMEOUT_MS = 8000;

function redirectAuthError(origin: string, errorCode: string): NextResponse {
  const res = NextResponse.redirect(`${origin}/admin/login?error=${encodeURIComponent(errorCode)}`);
  res.cookies.delete(OAUTH_STATE_COOKIE_NAME);
  return res;
}

export async function GET(request: NextRequest) {
  const origin = getPublicOrigin();
  const code = request.nextUrl.searchParams.get('code');
  const state = request.nextUrl.searchParams.get('state') ?? undefined;
  const expectedState = request.cookies.get(OAUTH_STATE_COOKIE_NAME)?.value;

  if (!code || !verifyOAuthStateToken(state, expectedState)) {
    return redirectAuthError(origin, 'invalid_state');
  }

  const { clientId, clientSecret, redirectUri } = getDiscordOAuthConfig();
  if (!clientId || !clientSecret) {
    return redirectAuthError(origin, 'oauth_unconfigured');
  }

  try {
    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(DISCORD_OAUTH_TIMEOUT_MS),
    });

    if (!tokenRes.ok) {
      return redirectAuthError(origin, 'oauth_exchange');
    }
    const tokenJson = (await tokenRes.json()) as DiscordTokenResponse;
    if (!tokenJson.access_token) {
      return redirectAuthError(origin, 'oauth_exchange');
    }

    const userRes = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(DISCORD_OAUTH_TIMEOUT_MS),
    });
    if (!userRes.ok) {
      return redirectAuthError(origin, 'oauth_user');
    }

    const user = (await userRes.json()) as DiscordUserResponse;
    const avatarUrl = user.avatar
      ? `https://cdn.discordapp.com/avatars/${encodeURIComponent(user.id)}/${encodeURIComponent(user.avatar)}.png?size=128`
      : null;

    const sessionToken = createSignedSessionToken({
      discordId: user.id,
      username: user.global_name || user.username,
      avatarUrl,
    });

    const role = await fetchActorRole(user.id).catch(() => 'none' as const);
    const targetPath =
      role === 'mj'
        ? '/admin'
        : role === 'concepteur'
          ? '/admin/concepteur'
          : '/admin/login?error=denied';

    const response = NextResponse.redirect(`${origin}${targetPath}`);
    response.cookies.delete(OAUTH_STATE_COOKIE_NAME);
    response.cookies.set(SESSION_COOKIE_NAME, sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isSecureCookie(),
      path: '/',
      maxAge: 60 * 60 * 24 * 7,
    });
    return response;
  } catch {
    return redirectAuthError(origin, 'oauth_failed');
  }
}
