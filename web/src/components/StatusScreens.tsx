import Link from 'next/link';
import type { PublicNextSeason, SeasonArchivePublic } from '@/lib/types';
import { formatParisDateTime, modeAccent } from '@/lib/format';
import { SCHEDULE_ELAPSED_REFRESH_MS, publicRulesLabel } from '@/lib/season-schedule';
import { LiveCountdown } from './LiveCountdown';
import { PortalHeader } from './PortalHeader';
import { PlayerAvatar } from './PlayerAvatar';
import { WifiOffIcon } from './Icons';

/** Countdown block of the next scheduled season (#85): registry names and preset label only (anti-spoil). */
function NextSeasonBlock({ nextSeason, serverTime }: { nextSeason: PublicNextSeason; serverTime: string }) {
  const accent = modeAccent(nextSeason.mode.id);
  return (
    <div className="card-live flex max-w-[520px] flex-col gap-2 p-5">
      <span className="lbl text-[#45C8FF]">Prochaine saison dans</span>
      <LiveCountdown
        targetIso={nextSeason.startsAt}
        serverNowIso={serverTime}
        format="days"
        refreshAfterElapsedMs={SCHEDULE_ELAPSED_REFRESH_MS}
        className="font-mono-code text-[40px] font-bold leading-none text-[#45C8FF] sm:text-[48px]"
      />
      <span className="text-[14px] text-[#E8ECF4]">
        Le {formatParisDateTime(nextSeason.startsAt)}
      </span>
      <span className="flex flex-wrap items-center gap-2 text-[13px] text-[#A3ADBF]">
        <span className="inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold" style={{ backgroundColor: `${accent.color}1F`, color: accent.color }}>
          {nextSeason.mode.name}
        </span>
        <span>{nextSeason.map.name}</span>
        <span aria-hidden="true">·</span>
        <span>{publicRulesLabel(nextSeason.rules)}</span>
      </span>
    </div>
  );
}

export function BetweenSeasonsScreen({
  lastSeason,
  nextSeason = null,
  serverTime,
  discordUrl,
}: {
  lastSeason: SeasonArchivePublic | null;
  nextSeason?: PublicNextSeason | null;
  serverTime?: string;
  discordUrl?: string;
}) {
  const p1 = lastSeason?.podium[0] ?? null;
  const p2 = lastSeason?.podium[1] ?? null;
  const p3 = lastSeason?.podium[2] ?? null;
  const accent = lastSeason ? modeAccent(lastSeason.game_mode) : null;

  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14]">
      <PortalHeader active="season" discordUrl={discordUrl} />
      <main className="mx-auto flex w-full max-w-[1280px] flex-1 flex-wrap items-center gap-12 px-5 py-12 sm:px-8">
        <section className="flex min-w-0 flex-[3_1_480px] flex-col gap-5">
          <div className="lbl">Entre deux saisons</div>
          <h1 className="font-display m-0 text-[64px] font-bold leading-[0.86] sm:text-[104px]">
            LE PLATEAU
            <br />
            SE REPOSE.
          </h1>
          <p className="m-0 max-w-[520px] text-[16px] leading-relaxed text-[#A3ADBF] sm:text-[17px]">
            {nextSeason
              ? `${lastSeason ? `La saison ${lastSeason.season_number} est terminée. ` : ''}La prochaine est programmée : sois là dès le premier tour, le bot la lance sur Discord.`
              : lastSeason
                ? `La saison ${lastSeason.season_number} est terminée. Le MJ prépare la suivante : l’annonce tombera sur Discord.`
                : 'Aucune saison n’est encore lancée. L’annonce de la prochaine partie tombera sur Discord.'}
          </p>
          {nextSeason && serverTime ? <NextSeasonBlock nextSeason={nextSeason} serverTime={serverTime} /> : null}
          <div className="flex flex-wrap gap-3 pt-1">
            <Link
              href="/hall-of-fame"
              className="inline-flex h-[52px] items-center rounded-xl bg-[#45C8FF] px-5.5 text-[15px] font-semibold text-[#04121A] no-underline hover:opacity-90"
            >
              Voir le Hall of Fame
            </Link>
            {discordUrl ? (
              <a
                href={discordUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-[52px] items-center rounded-xl border border-[#2E3849] bg-[#171D29] px-5.5 text-[15px] font-semibold text-[#E8ECF4] no-underline hover:bg-[#1E2635]"
              >
                Rejoindre le Discord
              </a>
            ) : null}
          </div>
        </section>

        {lastSeason && p1 ? (
          <aside className="card-surface flex min-w-0 flex-[2_1_360px] flex-col gap-5 p-6">
            <div className="flex items-center justify-between">
              <span className="lbl">Podium de la saison {lastSeason.season_number}</span>
              <span className="text-[12px] text-[#8A94A8]">{accent?.label}</span>
            </div>
            <div className="grid grid-cols-3 items-end gap-2.5">
              <div className="flex flex-col items-center gap-2">
                {p2 ? (
                  <>
                    <PlayerAvatar username={p2.username || '2e'} avatarUrl={p2.avatarUrl} size={48} />
                    <span className="truncate text-[14px] font-semibold">{p2.username || '2e'}</span>
                    <span className="grid h-[70px] w-full place-items-center rounded-t-[10px] bg-[#1A202C]">
                      <span className="font-display text-[30px] font-bold text-[#D5DBE6]">2</span>
                    </span>
                  </>
                ) : null}
              </div>
              <div className="flex flex-col items-center gap-2">
                <PlayerAvatar username={p1.username || '1er'} avatarUrl={p1.avatarUrl} size={60} ring="gold" />
                <span className="truncate text-[14px] font-semibold">{p1.username || '1er'}</span>
                <span className="grid h-[100px] w-full place-items-center rounded-t-[10px] border border-b-0 border-[#4A3B1A] bg-[#F4C152]/15">
                  <span className="font-display text-[34px] font-bold text-[#F4C152]">1</span>
                </span>
              </div>
              <div className="flex flex-col items-center gap-2">
                {p3 ? (
                  <>
                    <PlayerAvatar username={p3.username || '3e'} avatarUrl={p3.avatarUrl} size={48} />
                    <span className="truncate text-[14px] font-semibold">{p3.username || '3e'}</span>
                    <span className="grid h-[50px] w-full place-items-center rounded-t-[10px] bg-[#1A202C]">
                      <span className="font-display text-[30px] font-bold text-[#E0A273]">3</span>
                    </span>
                  </>
                ) : null}
              </div>
            </div>
          </aside>
        ) : null}
      </main>
    </div>
  );
}

export function BotOfflineScreen({ discordUrl }: { discordUrl?: string }) {
  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14]">
      <PortalHeader active="none" discordUrl={discordUrl} />
      <div role="status" className="border-b border-[#5A4318] bg-[#17130B]">
        <div className="mx-auto flex max-w-[1280px] items-center gap-2.5 px-5 py-2.5 text-[13px] text-[#C9D0DC] sm:px-8">
          <span className="h-2 w-2 rounded-full bg-[#FFB547]" />
          Le bot ne répond pas pour l’instant · nouvelle tentative automatique au rechargement
        </div>
      </div>
      <main className="mx-auto flex w-full max-w-[1280px] flex-1 items-center px-5 py-12 sm:px-8">
        <section className="flex max-w-[580px] flex-col gap-5">
          <div className="grid h-24 w-24 place-items-center rounded-[26px] border border-dashed border-[#6A4A1A]">
            <WifiOffIcon size={46} />
          </div>
          <h1 className="font-display m-0 text-[64px] font-bold leading-[0.86] sm:text-[104px]">
            LE BOT FAIT
            <br />
            UNE PAUSE.
          </h1>
          <p className="m-0 text-[16px] leading-relaxed text-[#A3ADBF] sm:text-[17px]">
            Impossible de joindre l’API interne du bot pour le moment. Rien n’est perdu : la partie reprend toute seule dès que le bot revient en ligne.
          </p>
          <div>
            <Link
              href="/"
              className="inline-flex h-[52px] items-center rounded-xl border border-[#2E3849] bg-[#171D29] px-5.5 text-[15px] font-semibold text-[#E8ECF4] no-underline hover:bg-[#1E2635]"
            >
              Réessayer
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}

export function NotFoundScreen() {
  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14]">
      <PortalHeader active="none" />
      <main className="mx-auto flex w-full max-w-[1280px] flex-1 items-center px-5 py-12 sm:px-8">
        <section className="flex flex-1 flex-wrap items-center gap-8 sm:gap-12">
          <div className="font-display text-[140px] font-bold leading-[0.8] text-[#1E2533] sm:text-[240px]">
            404
          </div>
          <div className="flex min-w-[280px] flex-1 flex-col gap-5">
            <h1 className="font-display m-0 text-[56px] font-bold leading-[0.88] sm:text-[88px]">
              CETTE CASE
              <br />
              N’EXISTE PAS.
            </h1>
            <p className="m-0 text-[16px] leading-relaxed text-[#A3ADBF] sm:text-[17px]">
              Le lien est peut-être faux, ou la page a changé de place.
            </p>
            <div>
              <Link
                href="/"
                className="inline-flex h-[52px] items-center rounded-xl bg-[#45C8FF] px-5.5 text-[15px] font-semibold text-[#04121A] no-underline hover:opacity-90"
              >
                Retour à la saison
              </Link>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
