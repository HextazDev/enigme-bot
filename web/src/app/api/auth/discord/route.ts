import { NextResponse } from 'next/server';
import {
  OAUTH_STATE_COOKIE_NAME,
  createOAuthStateToken,
  getDiscordOAuthConfig,
  getPublicOrigin,
  isSecureCookie,
} from '@/lib/auth';

export const dynamic = 'force-dynamic';

export function GET() {
  const { clientId, redirectUri } = getDiscordOAuthConfig();
  if (!clientId) {
    return NextResponse.redirect(`${getPublicOrigin()}/admin/login?error=oauth_unconfigured`);
  }

  let state: string;
  try {
    state = createOAuthStateToken();
  } catch {
    return NextResponse.redirect(`${getPublicOrigin()}/admin/login?error=oauth_unconfigured`);
  }
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: 'identify',
    state,
    prompt: 'none',
  });

  const response = NextResponse.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
  response.cookies.set(OAUTH_STATE_COOKIE_NAME, state, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isSecureCookie(),
    path: '/',
    maxAge: 600,
  });
  return response;
}
