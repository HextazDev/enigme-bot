import Link from 'next/link';
import { BotApiError, BotOfflineError, fetchPlaySession } from '@/lib/bot-api';
import { isBlindTestPlayState, isQuizPlayState, type MagicLinkScope, type MotusPlayState } from '@/lib/types';
import { BrandWordmark } from '@/components/BrandLogo';
import { HourglassIcon } from '@/components/Icons';
import { BlindTestGameClient } from '@/components/play/BlindTestGameClient';
import { MotusGameClient } from '@/components/play/MotusGameClient';
import { QuizSessionClient } from '@/components/play/QuizSessionClient';
import { BotOfflineScreen } from '@/components/StatusScreens';

export const dynamic = 'force-dynamic';

function fallbackReasonFor(scope?: MagicLinkScope): string {
  switch (scope) {
    case 'motus':
      return 'Ce Motus a été clôturé ou ce lien personnel n’est plus actif.';
    case 'blind_test':
      return 'Ce Blind Test a été clôturé ou ce lien personnel n’est plus actif.';
    case 'quiz_duel':
      return 'Ce Grand Quiz est terminé ou ce lien personnel n’est plus actif.';
    default:
      return 'Ce lien personnel de jeu a expiré ou n’est plus valide.';
  }
}

function scopeDisplayName(scope: MagicLinkScope): string {
  switch (scope) {
    case 'motus':
      return 'Motus du jour';
    case 'blind_test':
      return 'Blind Test progressif';
    case 'quiz_duel':
      return 'Grand Quiz';
  }
}

export default async function MagicLinkPlayPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const discordUrl = process.env.DISCORD_INVITE_URL?.trim() || undefined;

  let resolved;
  let apiError: BotApiError | null = null;

  try {
    resolved = await fetchPlaySession(token);
  } catch (error) {
    if (error instanceof BotOfflineError) {
      return <BotOfflineScreen discordUrl={discordUrl} />;
    }
    if (error instanceof BotApiError) {
      apiError = error;
    } else {
      return <BotOfflineScreen discordUrl={discordUrl} />;
    }
  }

  if (apiError || !resolved) {
    const codeLabel = apiError?.status === 403 ? 'ACCÈS BLOQUÉ · 403' : apiError?.status === 401 ? 'LIEN INVALIDE · 401' : 'LIEN EXPIRÉ · 410';
    const why = apiError?.message?.trim() || fallbackReasonFor(apiError?.scope);

    return (
      <div className="flex min-h-screen flex-col bg-[#0A0D14]">
        <header className="border-b border-[#1A202C]">
          <div className="mx-auto flex max-w-[1200px] items-center px-5 py-3.5 sm:px-8">
            <Link href="/" className="no-underline">
              <BrandWordmark subtitle="Lien personnel de jeu" />
            </Link>
          </div>
        </header>
        <main className="mx-auto flex w-full max-w-[1200px] flex-1 flex-wrap items-center gap-10 px-5 py-12 sm:px-8">
          <section className="flex min-w-0 flex-[3_1_520px] flex-col gap-5">
            <div className="grid h-24 w-24 place-items-center rounded-[26px] border border-dashed border-[#4A5468] text-[#A3ADBF]">
              <HourglassIcon size={48} />
            </div>
            <div className="font-mono-code text-[13px] font-bold tracking-[0.08em] text-[#FFB547]">
              {codeLabel}
            </div>
            <h1 className="font-display m-0 text-[64px] font-bold leading-[0.86] sm:text-[104px]">
              LE SABLIER
              <br />
              EST VIDE.
            </h1>
            <p className="m-0 max-w-[560px] text-[16px] leading-relaxed text-[#A3ADBF] sm:text-[17px]">
              {why} Les liens sont personnels et ne servent que pour une partie : celui-ci ne marche plus.
            </p>
            <div className="flex flex-wrap gap-3">
              {discordUrl ? (
                <a
                  href={discordUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-[52px] items-center rounded-xl bg-[#45C8FF] px-5.5 text-[15px] font-semibold text-[#04121A] no-underline hover:opacity-90"
                >
                  Retourner sur Discord
                </a>
              ) : null}
              <Link
                href="/"
                className="inline-flex h-[52px] items-center rounded-xl border border-[#2E3849] bg-[#171D29] px-5.5 text-[15px] font-semibold text-[#E8ECF4] no-underline hover:bg-[#1E2635]"
              >
                Voir le classement
              </Link>
            </div>
          </section>

          <aside className="min-w-0 flex-[2_1_320px]">
            <div className="card-surface flex flex-col gap-3 p-6">
              <div className="text-[16px] font-semibold">Il te faut un nouveau lien ?</div>
              <div className="text-[14px] leading-relaxed text-[#A3ADBF]">
                Relance le jeu depuis Discord : le bot t’en envoie un en message privé, visible par toi seul.
              </div>
              <div className="border-t border-[#1A202C] pt-3 text-[13px] leading-relaxed text-[#8A94A8]">
                Un lien expire à la clôture du jeu (21:00), à la fin de la saison, ou dès que ta partie est terminée.
              </div>
            </div>
          </aside>
        </main>
      </div>
    );
  }

  if (resolved.session.scope === 'motus' && resolved.handlerReady && resolved.state) {
    return (
      <MotusGameClient
        token={token}
        initialState={resolved.state as unknown as MotusPlayState}
        discordUrl={discordUrl}
      />
    );
  }

  if (resolved.session.scope === 'blind_test' && resolved.handlerReady && isBlindTestPlayState(resolved.state)) {
    return <BlindTestGameClient token={token} initialState={resolved.state} discordUrl={discordUrl} />;
  }

  const quizState = resolved.session.scope === 'quiz_duel' && resolved.handlerReady && isQuizPlayState(resolved.state)
    ? resolved.state
    : null;

  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14]">
      <header className="border-b border-[#1A202C]">
        <div className="mx-auto flex max-w-[1200px] items-center justify-between px-5 py-3.5 sm:px-8">
          <BrandWordmark subtitle={scopeDisplayName(resolved.session.scope)} />
          <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#3DD68C]/12 px-3 text-[12px] font-semibold text-[#3DD68C]">
            <span className="h-2 w-2 rounded-full bg-[#3DD68C]" />
            Session vérifiée
          </span>
        </div>
      </header>
      {quizState ? (
        <QuizSessionClient token={token} initialState={quizState} />
      ) : (
        <main className="mx-auto flex w-full max-w-[820px] flex-1 flex-col justify-center gap-5 px-5 py-12 sm:px-8">
          <div className="card-live flex flex-col gap-4 p-7">
            <div className="lbl text-[#45C8FF]">{scopeDisplayName(resolved.session.scope)}</div>
            <h1 className="font-display m-0 text-[48px] font-bold leading-none">
              TA SESSION EST PRÊTE.
            </h1>
            <p className="m-0 text-[15px] leading-relaxed text-[#A3ADBF]">
              Ton lien personnel a bien été authentifié côté serveur sans connexion Discord supplémentaire.
              {!resolved.handlerReady
                ? ` Le module interactif « ${scopeDisplayName(resolved.session.scope)} » sera branché automatiquement dès son activation sur le bot.`
                : null}
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <Link
                href="/"
                className="inline-flex h-11 items-center rounded-[10px] border border-[#2E3849] bg-[#171D29] px-4.5 text-[14px] font-semibold text-[#E8ECF4] no-underline"
              >
                Retour au portail
              </Link>
            </div>
          </div>
        </main>
      )}
    </div>
  );
}
