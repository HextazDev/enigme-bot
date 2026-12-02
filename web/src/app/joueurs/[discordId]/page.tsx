import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BotApiError, fetchPlayerProfile } from '@/lib/bot-api';
import { modeAccent, ordinalFr } from '@/lib/format';
import { ChevronLeftIcon, CrownIcon, StarIcon } from '@/components/Icons';
import { PlayerAvatar } from '@/components/PlayerAvatar';
import { PortalHeader } from '@/components/PortalHeader';
import { BotOfflineScreen } from '@/components/StatusScreens';

export const dynamic = 'force-dynamic';

export default async function PlayerProfilePage({
  params,
}: {
  params: Promise<{ discordId: string }>;
}) {
  const { discordId } = await params;
  const discordUrl = process.env.DISCORD_INVITE_URL?.trim() || undefined;

  let profile;
  try {
    profile = await fetchPlayerProfile(discordId);
  } catch (error) {
    if (error instanceof BotApiError && error.status === 404) notFound();
    return <BotOfflineScreen discordUrl={discordUrl} />;
  }

  const cur = profile.currentSeason;

  return (
    <div className="flex min-h-screen flex-col bg-[#0A0D14]">
      <PortalHeader active="none" discordUrl={discordUrl} />
      <main className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-6 px-4 py-8 sm:px-8 sm:py-10">
        <Link
          href="/hall-of-fame"
          className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#45C8FF] no-underline hover:text-[#8BDDFF]"
        >
          <ChevronLeftIcon size={14} />
          Hall of Fame
        </Link>

        {/* Identity + Current Season KPIs */}
        <section className="flex flex-wrap items-stretch gap-5">
          <div className="card-surface flex min-w-[280px] flex-[1_1_420px] items-center gap-6 p-6 sm:p-7">
            <PlayerAvatar
              username={profile.username}
              avatarUrl={profile.avatarUrl}
              size={104}
              ring={cur?.estFantome ? 'ghost' : cur?.rank === 1 ? 'gold' : 'none'}
            />
            <div className="flex min-w-0 flex-col gap-3">
              <h1 className="font-display m-0 truncate text-[52px] font-bold uppercase leading-[0.9] sm:text-[68px]">
                {profile.username}
              </h1>
              <div className="flex flex-wrap gap-2">
                {profile.titles > 0 ? (
                  <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#F4C152]/12 px-3 text-[13px] font-semibold text-[#F4C152]">
                    <CrownIcon size={14} />
                    {profile.titles} titre{profile.titles > 1 ? 's' : ''}
                  </span>
                ) : null}
                <span className="inline-flex h-7 items-center rounded-full bg-[#171D29] px-3 text-[13px] font-semibold text-[#A3ADBF]">
                  {profile.seasonsPlayed} saison{profile.seasonsPlayed > 1 ? 's' : ''} jouée
                  {profile.seasonsPlayed > 1 ? 's' : ''}
                </span>
                {cur ? (
                  cur.estFantome ? (
                    <span className="inline-flex h-7 items-center rounded-full border border-dashed border-[#4A5468] px-3 text-[13px] font-semibold text-[#8A94A8]">
                      Fantôme
                    </span>
                  ) : cur.playedToday ? (
                    <span className="inline-flex h-7 items-center rounded-full bg-[#3DD68C]/12 px-3 text-[13px] font-semibold text-[#3DD68C]">
                      A joué aujourd’hui
                    </span>
                  ) : (
                    <span className="inline-flex h-7 items-center rounded-full bg-[#45C8FF]/12 px-3 text-[13px] font-semibold text-[#45C8FF]">
                      À jouer
                    </span>
                  )
                ) : null}
              </div>
            </div>
          </div>

          {cur ? (
            <div className="grid min-w-[280px] flex-[1_1_460px] grid-cols-3 gap-3.5">
              <div className="card-gold flex flex-col justify-between p-5">
                <div className="lbl text-[#C9A14A]">Rang · saison {cur.seasonNumber}</div>
                <div className="font-display text-[64px] font-bold leading-[0.9] text-[#F4C152]">
                  {cur.rank ? ordinalFr(cur.rank) : '—'}
                </div>
              </div>
              <div className="card-surface flex flex-col justify-between p-5">
                <div className="lbl">Étoiles</div>
                <div className="font-display text-[64px] font-bold leading-[0.9]">{cur.etoiles}</div>
              </div>
              <div className="card-surface flex flex-col justify-between p-5">
                <div className="lbl">Pièces</div>
                <div className="font-display text-[64px] font-bold leading-[0.9]">{cur.pieces}</div>
              </div>
            </div>
          ) : null}
        </section>

        {/* Current season detailed stats */}
        {cur ? (
          <section className="card-surface px-6 py-2">
            {[
              ['Inventaire', cur.inventaire.length ? cur.inventaire.join(', ') : 'Vide'],
              ['Position actuelle', `Case ${cur.position}`],
              ['Énigmes trouvées', String(cur.stats.enigmesTrouvees)],
              ['Cases parcourues', String(cur.stats.casesAvancees)],
              ['Cases Chance / Malchance', `${cur.stats.casesChance} / ${cur.stats.casesMalchance}`],
              ['Objets utilisés', String(cur.stats.objetsUtilises)],
            ].map(([label, val]) => (
              <div key={label} className="flex justify-between border-b border-[#1A202C] py-3.5 text-[14px] last:border-b-0">
                <span className="text-[#A3ADBF]">{label}</span>
                <span className="font-semibold">{val}</span>
              </div>
            ))}
          </section>
        ) : null}

        {/* Parcours */}
        <section className="flex flex-col gap-3.5">
          <h2 className="font-display m-0 text-[28px] font-bold">PARCOURS</h2>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            {cur ? (
              <div className="card-live flex flex-col gap-1.5 p-5">
                <div className="flex items-center justify-between">
                  <span className="font-display text-[24px] font-bold">SAISON {cur.seasonNumber}</span>
                  <span className="h-2.5 w-2.5 rounded-[3px]" style={{ backgroundColor: modeAccent(cur.gameMode).color }} />
                </div>
                <div className="text-[12px] text-[#8A94A8]">{cur.modeName} · en cours</div>
                <div className="font-display mt-1.5 text-[46px] font-bold leading-none text-[#45C8FF]">
                  {cur.rank ? ordinalFr(cur.rank) : 'Fantôme'}
                </div>
                <div className="text-[13px] text-[#A3ADBF]">
                  Tour {cur.tour}/{cur.maxTours} · {cur.etoiles} ★
                </div>
              </div>
            ) : null}

            {profile.history.map(h => {
              const accent = modeAccent(h.gameMode);
              const isWinner = !h.estFantome && h.rank === 1;
              return (
                <Link
                  key={h.seasonNumber}
                  href={`/hall-of-fame/${h.seasonNumber}`}
                  className={`flex flex-col gap-1.5 p-5 text-[#E8ECF4] no-underline ${isWinner ? 'card-gold' : 'card-surface'}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-display text-[24px] font-bold">SAISON {h.seasonNumber}</span>
                    <span className="h-2.5 w-2.5 rounded-[3px]" style={{ backgroundColor: accent.color }} />
                  </div>
                  <div className="text-[12px] text-[#8A94A8]">{accent.label}</div>
                  <div
                    className={`font-display mt-1.5 text-[46px] font-bold leading-none ${
                      isWinner ? 'text-[#F4C152]' : 'text-[#A3ADBF]'
                    }`}
                  >
                    {isWinner ? 'Titre' : h.rank ? ordinalFr(h.rank) : 'Fantôme'}
                  </div>
                  <div className="text-[13px] text-[#A3ADBF]">
                    {h.gameMode === 'ile_defis'
                      ? h.dragonWinner
                        ? `Dragon vaincu · ${h.toursPlayed} tours`
                        : `Case ${h.position}`
                      : `${h.etoiles} ★ · ${h.pieces} pièces`}
                  </div>
                </Link>
              );
            })}
          </div>
        </section>

        {/* Bonus stars */}
        {profile.bonusStars.length > 0 ? (
          <section className="flex flex-wrap gap-3.5">
            {profile.bonusStars.map((b, idx) => (
              <div key={idx} className="card-gold flex min-w-[260px] flex-1 items-center gap-3.5 p-5">
                <StarIcon size={26} className="text-[#F4C152]" />
                <div>
                  <div className="lbl text-[#C9A14A]">Étoile bonus</div>
                  <div className="mt-1 text-[16px] font-semibold">
                    {b.label} · saison {b.seasonNumber}
                  </div>
                </div>
              </div>
            ))}
          </section>
        ) : null}
      </main>
    </div>
  );
}
