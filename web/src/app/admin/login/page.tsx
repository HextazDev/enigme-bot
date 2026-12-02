import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { fetchPublicSeason } from '@/lib/bot-api';
import { BrandWordmark } from '@/components/BrandLogo';
import { KeyIcon, LockIcon, PencilIcon } from '@/components/Icons';
import { PlayerAvatar } from '@/components/PlayerAvatar';

export const dynamic = 'force-dynamic';

export default async function AdminLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const [{ error }, session] = await Promise.all([searchParams, getServerSession()]);

  if (session?.role === 'mj') redirect('/admin');
  if (session?.role === 'concepteur') redirect('/admin/concepteur');

  const isDenied = Boolean(session && session.role === 'none') || error === 'denied';

  let seasonSummary: { tour: number; maxTours: number; activePlayers: number } | null = null;
  try {
    const s = await fetchPublicSeason();
    if (s.active) {
      seasonSummary = { tour: s.tour, maxTours: s.maxTours, activePlayers: s.rankings.length };
    }
  } catch {
    // Non-blocking on login page
  }

  return (
    <div className="flex min-h-screen flex-wrap bg-[#0A0D14] text-[#E8ECF4]">
      {/* Left hero column */}
      <section className="flex min-w-0 flex-[1_1_480px] flex-col justify-between gap-12 border-b border-[#1A202C] bg-[#0D1119] px-6 py-10 sm:px-16 sm:py-14 lg:border-b-0 lg:border-r">
        <Link href="/" className="no-underline">
          <BrandWordmark size="lg" />
        </Link>

        <div className="flex flex-col gap-5">
          <div className="lbl">Back-office</div>
          <h1 className="font-display m-0 text-[64px] font-bold leading-[0.86] sm:text-[96px]">
            DANS LES
            <br />
            COULISSES
            <br />
            <span className="text-[#45C8FF]">DU JEU.</span>
          </h1>
          <p className="m-0 max-w-[420px] text-[16px] leading-relaxed text-[#A3ADBF]">
            Programme les énigmes, règle la saison, prépare les samedis. Le bot garde la main sur la partie : chaque changement passe par lui.
          </p>
        </div>

        <div className="flex flex-wrap gap-7">
          {seasonSummary ? (
            <>
              <div>
                <div className="font-display text-[34px] font-bold leading-none">
                  {seasonSummary.tour}
                  <span className="text-[18px] text-[#8A94A8]">/{seasonSummary.maxTours}</span>
                </div>
                <div className="text-[12px] text-[#8A94A8]">tour en cours</div>
              </div>
              <div>
                <div className="font-display text-[34px] font-bold leading-none">{seasonSummary.activePlayers}</div>
                <div className="text-[12px] text-[#8A94A8]">joueurs actifs</div>
              </div>
            </>
          ) : (
            <div className="text-[13px] text-[#8A94A8]">Accès réservé au MJ et aux Concepteurs du serveur.</div>
          )}
        </div>
      </section>

      {/* Right auth column */}
      <section className="flex min-w-0 flex-[1_1_440px] items-center justify-center px-6 py-12 sm:px-10">
        {isDenied ? (
          <div className="flex w-full max-w-[420px] flex-col gap-5">
            <div className="grid h-16 w-16 place-items-center rounded-[18px] border border-dashed border-[#6A4A1A] text-[#FFB547]">
              <LockIcon size={28} />
            </div>
            <div className="font-mono-code text-[12px] font-bold tracking-[0.08em] text-[#FFB547]">
              ACCÈS RÉSERVÉ · 403
            </div>
            <h2 className="font-display m-0 text-[48px] font-bold leading-[0.95]">
              PAS DE RÔLE,
              <br />
              PAS DE COULISSES.
            </h2>
            {session ? (
              <div className="card-surface flex items-center gap-3 px-3.5 py-3">
                <PlayerAvatar username={session.username} avatarUrl={session.avatarUrl} size={36} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-semibold">{session.username}</div>
                  <div className="text-[12px] text-[#8A94A8]">Connecté avec Discord</div>
                </div>
              </div>
            ) : null}
            <p className="m-0 text-[15px] leading-relaxed text-[#A3ADBF]">
              Ce compte n’a ni le rôle MJ ni le rôle Concepteur d’énigmes sur le serveur. Demande au MJ si tu veux proposer des énigmes.
            </p>
            <div className="flex flex-wrap gap-2.5">
              <Link
                href="/"
                className="inline-flex h-[46px] items-center rounded-xl bg-[#45C8FF] px-4.5 text-[14px] font-semibold text-[#04121A] no-underline"
              >
                Aller au portail
              </Link>
              <a
                href="/api/auth/discord"
                className="inline-flex h-[46px] items-center rounded-xl border border-[#2E3849] bg-[#171D29] px-4.5 text-[14px] font-semibold text-[#E8ECF4] no-underline"
              >
                Changer de compte
              </a>
            </div>
          </div>
        ) : (
          <div className="flex w-full max-w-[420px] flex-col gap-6">
            <div>
              <h2 className="font-display m-0 text-[40px] font-bold leading-none">CONNEXION</h2>
              <p className="mt-2.5 mb-0 text-[15px] leading-relaxed text-[#A3ADBF]">
                Avec ton compte Discord du serveur. Ton rôle décide de ce que tu peux faire.
              </p>
            </div>

            {error && error !== 'denied' ? (
              <div className="card-danger px-4 py-3 text-[13px] text-[#FF8A8A]">
                {error === 'oauth_unconfigured'
                  ? 'Discord OAuth2 n’est pas encore configuré sur cette instance (DISCORD_CLIENT_ID / SECRET).'
                  : 'La connexion Discord a échoué ou a expiré. Réessaie.'}
              </div>
            ) : null}

            <a
              href="/api/auth/discord"
              className="flex h-[52px] items-center justify-center gap-2.5 rounded-xl bg-[#45C8FF] text-[15px] font-semibold text-[#04121A] no-underline transition-opacity hover:opacity-90"
            >
              <KeyIcon size={18} />
              Continuer avec Discord
            </a>

            <div className="flex flex-col gap-2.5">
              <div className="card-surface flex gap-3.5 px-4 py-3.5">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-[#1E3550] text-[11px] font-bold">
                  MJ
                </span>
                <div>
                  <div className="text-[14px] font-semibold">Maître du Jeu</div>
                  <div className="text-[13px] leading-snug text-[#8A94A8]">
                    Tout : supervision, saison, samedis, banque d’énigmes.
                  </div>
                </div>
              </div>
              <div className="card-surface flex gap-3.5 px-4 py-3.5">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] bg-[#2D2550] text-[#E8ECF4]">
                  <PencilIcon size={16} />
                </span>
                <div>
                  <div className="text-[14px] font-semibold">Concepteur d’énigmes</div>
                  <div className="text-[13px] leading-snug text-[#8A94A8]">
                    Propose des énigmes en brouillon ou en stock pour la banque.
                  </div>
                </div>
              </div>
            </div>

            <p className="m-0 text-[13px] leading-relaxed text-[#8A94A8]">
              Tu es joueur ? Pas besoin de compte ici : le bot t’envoie un lien personnel quand un jeu se joue sur le web. Le{' '}
              <Link href="/" className="font-semibold text-[#45C8FF] no-underline hover:text-[#8BDDFF]">
                portail public
              </Link>{' '}
              est ouvert à tous.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
