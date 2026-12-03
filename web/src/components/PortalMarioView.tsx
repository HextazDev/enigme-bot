'use client';

import Link from 'next/link';
import { useState } from 'react';
import type { PublicSeasonActive } from '@/lib/types';
import { avatarColorFor, formatHourFr, initialsFor } from '@/lib/format';
import { CloseIcon, GhostIcon, StarIcon } from './Icons';
import { LiveCountdown } from './LiveCountdown';
import { PlayerAvatar } from './PlayerAvatar';

const RANK_COLORS = ['#F4C152', '#D5DBE6', '#E0A273'];

export function PortalMarioView({ season }: { season: PublicSeasonActive }) {
  const [sortBy, setSortBy] = useState<'stars' | 'coins'>('stars');
  const [zoomOpen, setZoomOpen] = useState(false);

  const sortedRankings =
    sortBy === 'stars'
      ? season.rankings
      : [...season.rankings].sort((a, b) => b.pieces - a.pieces || b.etoiles - a.etoiles);

  // Star race chart
  const starValues = season.rankings.map(r => r.etoiles);
  const minStars = starValues.length ? Math.min(...starValues) : 0;
  const maxStars = starValues.length ? Math.max(...starValues) : 1;
  const span = Math.max(1, maxStars - minStars);
  const axisValues: number[] = [];
  for (let n = minStars; n <= Math.max(minStars + 1, maxStars); n += 1) {
    axisValues.push(n);
  }
  const stackCount: Record<number, number> = {};
  const starDots = season.rankings.map(p => {
    const level = stackCount[p.etoiles] ?? 0;
    stackCount[p.etoiles] = level + 1;
    const leftPct = axisValues.length <= 1 ? 50 : ((p.etoiles - minStars) / span) * 84 + 8;
    return {
      ...p,
      level,
      leftPct,
      isLeader: p.etoiles === maxStars && maxStars > 0,
    };
  });

  const ticks = Array.from({ length: season.maxTours }, (_, i) => i + 1);
  const isEnigma = season.moment === 'enigma';
  const isSaturday = season.moment === 'saturday';
  const isBlackMarket = season.moment === 'black_market';

  const countdownTarget =
    isEnigma && season.enigma.closeTimestamp
      ? new Date(season.enigma.closeTimestamp).toISOString()
      : season.enigma.nextPublicationAt;

  const shopItems = season.rules.items.filter(i => !i.sundayOnly && !i.dropOnly);
  const blackMarketItems = season.rules.items.filter(i => i.sundayOnly && !i.dropOnly);

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-6 px-4 py-6 sm:gap-7 sm:px-8 sm:py-10">
      {/* Top 3 hero cards */}
      <section className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {/* Turn card */}
        <div className="card-surface flex flex-col gap-4 p-6 sm:p-7">
          <div className="flex flex-wrap gap-2">
            <span className="inline-flex h-[26px] items-center gap-1.5 rounded-full border border-[#2E3849] px-2.5 text-[12px] font-semibold">
              <span className="h-2 w-2 rounded-[2px] bg-[#B48CFF]" />
              {season.mode.name} · {season.mode.mapName}
            </span>
            <span className="inline-flex h-[26px] items-center rounded-full bg-[#171D29] px-2.5 text-[12px] font-semibold text-[#A3ADBF]">
              Saison {season.seasonNumber} · preset {season.rules.preset}
            </span>
          </div>

          <div className="flex items-end justify-between gap-4">
            <div className="font-display text-[88px] font-bold leading-[0.82] sm:text-[108px]">
              {season.tour}
              <span className="text-[40px] text-[#8A94A8] sm:text-[48px]">/{season.maxTours}</span>
            </div>
            <div className="pb-1.5 text-right text-[13px] text-[#A3ADBF]">
              <div className="font-display text-[24px] font-bold leading-none text-[#E8ECF4]">
                {Math.max(0, season.maxTours - season.tour)}
              </div>
              <div>tours restants</div>
            </div>
          </div>

          <div
            className="grid gap-[3px]"
            style={{ gridTemplateColumns: `repeat(${Math.min(season.maxTours, 40)}, minmax(0, 1fr))` }}
            aria-hidden="true"
          >
            {ticks.slice(0, 40).map(t => (
              <div
                key={t}
                className="h-2.5 rounded-[2px]"
                style={{
                  backgroundColor:
                    t < season.tour
                      ? '#B48CFF'
                      : t === season.tour
                        ? '#E8ECF4'
                        : season.lastTurnsThreshold !== null && t >= season.lastTurnsThreshold
                          ? '#2E2440'
                          : '#232B3A',
                }}
              />
            ))}
          </div>

          {season.lastTurnsThreshold !== null ? (
            <div className="text-[12px] text-[#8A94A8]">
              Dernière Ligne Droite : tours {season.lastTurnsThreshold} à {season.maxTours}
              {season.rules.homestretch.doubleBlueRed ? ' (cases bleues et rouges doublées)' : ''}.
            </div>
          ) : null}
        </div>

        {/* Live moment / countdown card */}
        <div className={`flex flex-col gap-4 p-6 sm:p-7 ${isEnigma ? 'card-live' : 'card-surface'}`}>
          <div className="flex items-center justify-between gap-2">
            {isEnigma ? (
              <span className="inline-flex h-[26px] items-center gap-1.5 rounded-full bg-[#FF6B6B]/12 px-2.5 text-[12px] font-semibold text-[#FF8A8A]">
                <span className="h-[7px] w-[7px] rounded-full bg-[#FF6B6B]" />
                Énigme en cours
              </span>
            ) : isSaturday ? (
              <span className="inline-flex h-[26px] items-center gap-1.5 rounded-full bg-[#FFB547]/12 px-2.5 text-[12px] font-semibold text-[#FFB547]">
                <span className="h-[7px] w-[7px] rounded-full bg-[#FFB547]" />
                Samedi · {season.saturday.eventName}
              </span>
            ) : isBlackMarket ? (
              <span className="inline-flex h-[26px] items-center gap-1.5 rounded-full bg-[#B48CFF]/15 px-2.5 text-[12px] font-semibold text-[#B48CFF]">
                <span className="h-[7px] w-[7px] rounded-full bg-[#B48CFF]" />
                Marché Noir ouvert
              </span>
            ) : (
              <span className="inline-flex h-[26px] items-center gap-1.5 rounded-full bg-[#3DD68C]/12 px-2.5 text-[12px] font-semibold text-[#3DD68C]">
                <span className="h-[7px] w-[7px] rounded-full bg-[#3DD68C]" />
                Plateau ouvert
              </span>
            )}
            <span className="text-[12px] text-[#8A94A8]">
              {isEnigma
                ? `Plateau verrouillé jusqu’à ${formatHourFr(season.planning.enigma.closeHour)}`
                : isSaturday
                  ? `Clôture à ${formatHourFr(season.saturday.closeHour)}`
                  : `Ferme ${season.enigma.nextPublicationLabel}`}
            </span>
          </div>

          <div>
            <div className="text-[14px] text-[#A3ADBF]">
              {isEnigma ? 'Clôture de l’énigme dans' : 'Prochaine énigme dans'}
            </div>
            <LiveCountdown targetIso={countdownTarget} serverNowIso={season.serverTime} />
          </div>

          <div className="grid grid-cols-4 gap-2">
            {(() => {
              const parisHour = Number(
                new Intl.DateTimeFormat('en-GB', {
                  timeZone: 'Europe/Paris',
                  hour: '2-digit',
                  hour12: false,
                }).format(new Date(season.serverTime)),
              );
              const activeIdx = isEnigma
                ? season.enigma.brackets.findIndex(b => parisHour >= b.startHour && parisHour < b.endHour)
                : -1;
              return season.enigma.brackets.map((b, idx) => (
                <div
                  key={b.tranche}
                  className={`rounded-[10px] py-2.5 text-center ${
                    isEnigma && idx === activeIdx
                      ? 'bg-[#45C8FF] text-[#04121A]'
                      : 'border border-[#232B3A] bg-[#0D1119]/60 text-[#A3ADBF]'
                  }`}
                >
                  <div className="font-mono-code text-[12px] font-bold">{b.startHour}h</div>
                  <div className="text-[11px] font-semibold">{b.pieces} p.</div>
                </div>
              ));
            })()}
          </div>

          {isEnigma ? (
            <div className="text-[13px] text-[#A3ADBF]">
              {season.enigma.winnersCount} joueur{season.enigma.winnersCount > 1 ? 's ont' : ' a'} déjà trouvé.{' '}
              {season.enigma.type === 'motus' || season.enigma.uiMode === 'web' ? (
                <>Clique sur « Jouer au Motus » dans le salon énigme Discord pour obtenir ton lien personnel.</>
              ) : (
                <>
                  Réponds sur Discord avec <span className="font-mono-code text-[#E8ECF4]">/deviner</span>.
                </>
              )}
            </div>
          ) : (
            <div className="text-[13px] text-[#A3ADBF]">
              Ton tour, ton dé : lance <span className="font-mono-code text-[#E8ECF4]">/jouer</span> sur Discord avant la prochaine énigme.
            </div>
          )}

          {isEnigma && season.enigma.publishedHints.length > 0 ? (
            <div className="flex flex-col gap-1.5 border-t border-[#1F4A5E] pt-3">
              <div className="lbl">Indices publiés</div>
              {season.enigma.publishedHints.map(hint => (
                <div key={hint.index} className="text-[13px] text-[#E8ECF4]">
                  <span className="font-mono-code mr-2 text-[11px] text-[#45C8FF]">#{hint.index}</span>
                  {hint.text}
                </div>
              ))}
            </div>
          ) : null}
        </div>

        {/* Star Race dot distribution */}
        <div className="card-surface flex flex-col gap-3.5 p-6 sm:p-7 md:col-span-2 xl:col-span-1">
          <div className="flex items-baseline justify-between">
            <div className="lbl">La course aux étoiles</div>
            <span className="text-[12px] text-[#8A94A8]">
              écart 1er–dernier : {Math.max(0, maxStars - minStars)} ★
            </span>
          </div>

          <div
            className="relative h-[185px]"
            role="img"
            aria-label={`Répartition des joueurs par nombre d'étoiles, de ${minStars} à ${maxStars}`}
          >
            <div className="absolute inset-x-0 bottom-[26px] h-px bg-[#2E3849]" />
            {axisValues.map(n => {
              const leftPct = axisValues.length <= 1 ? 50 : ((n - minStars) / span) * 84 + 8;
              return (
                <div
                  key={n}
                  style={{ left: `${leftPct}%` }}
                  className="absolute bottom-0 -translate-x-1/2"
                >
                  <span className="font-display text-[16px] font-semibold text-[#8A94A8]">{n}</span>
                </div>
              );
            })}
            {starDots.map(p => (
              <Link
                key={p.discordId}
                href={`/joueurs/${encodeURIComponent(p.discordId)}`}
                title={`${p.username} · ${p.etoiles} étoile(s)`}
                style={{
                  left: `${p.leftPct}%`,
                  bottom: `${36 + Math.min(p.level, 3) * 36}px`,
                  backgroundColor: avatarColorFor(p.username),
                  borderColor: p.isLeader ? '#F4C152' : '#0A0D14',
                }}
                className="absolute grid h-[34px] w-[34px] -translate-x-1/2 place-items-center rounded-full border-2 text-[11px] font-bold text-[#E8ECF4] no-underline transition-transform hover:z-10 hover:scale-110"
              >
                {initialsFor(p.username)}
              </Link>
            ))}
          </div>

          <div className="text-[12px] text-[#8A94A8]">
            Chaque pastille est un joueur, placée selon ses étoiles.
          </div>
        </div>
      </section>

      {/* Main split: Leaderboard + Sidebar */}
      <section className="flex flex-col items-start gap-5 lg:flex-row">
        <div className="card-surface w-full min-w-0 flex-1 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232B3A] px-5 py-4 sm:px-6 sm:py-5">
            <div>
              <h2 className="font-display m-0 text-[30px] font-bold leading-none tracking-[0.02em] sm:text-[32px]">
                CLASSEMENT
              </h2>
              <span className="text-[12px] text-[#8A94A8]">Étoiles, puis pièces · mis à jour en direct</span>
            </div>
            <div className="inline-flex rounded-[10px] border border-[#232B3A] bg-[#0A0D14] p-0.5">
              <button
                type="button"
                onClick={() => setSortBy('stars')}
                className={`h-8 rounded-lg px-3 text-[12px] font-semibold transition-colors ${
                  sortBy === 'stars' ? 'bg-[#E8ECF4] text-[#0A0D14]' : 'text-[#A3ADBF]'
                }`}
              >
                Étoiles
              </button>
              <button
                type="button"
                onClick={() => setSortBy('coins')}
                className={`h-8 rounded-lg px-3 text-[12px] font-semibold transition-colors ${
                  sortBy === 'coins' ? 'bg-[#E8ECF4] text-[#0A0D14]' : 'text-[#A3ADBF]'
                }`}
              >
                Pièces
              </button>
            </div>
          </div>

          {sortedRankings.length === 0 && season.ghosts.length === 0 ? (
            <div className="px-6 py-12 text-center text-[14px] text-[#8A94A8]">
              Aucun joueur n’a encore rejoint le plateau cette saison. Tape <span className="font-mono-code text-[#E8ECF4]">/jouer</span> sur Discord pour entrer dans la partie.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] border-collapse">
                <thead>
                  <tr className="text-left">
                    <th className="lbl px-5 py-3 font-semibold sm:px-6">#</th>
                    <th className="lbl px-2 py-3 font-semibold">Joueur</th>
                    <th className="lbl px-2 py-3 font-semibold">Aujourd’hui</th>
                    <th className="lbl px-2 py-3 font-semibold">Case</th>
                    <th className="lbl px-2 py-3 text-right font-semibold">Étoiles</th>
                    <th className="lbl px-5 py-3 text-right font-semibold sm:px-6">Pièces</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedRankings.map((r, idx) => (
                    <tr
                      key={r.discordId}
                      className={`border-t border-[#1A202C] transition-colors hover:bg-[#171D29]/45 ${
                        idx === 0 && sortBy === 'stars' ? 'row-leader' : ''
                      }`}
                    >
                      <td
                        className="font-display w-14 px-5 py-3 font-bold leading-none sm:px-6"
                        style={{
                          fontSize: idx < 3 ? 34 : 26,
                          color: idx < 3 ? RANK_COLORS[idx] : '#8A94A8',
                        }}
                      >
                        {r.rank}
                      </td>
                      <td className="px-2 py-3">
                        <Link
                          href={`/joueurs/${encodeURIComponent(r.discordId)}`}
                          className="flex items-center gap-3 text-[#E8ECF4] no-underline hover:text-[#45C8FF]"
                        >
                          <PlayerAvatar
                            username={r.username}
                            avatarUrl={r.avatarUrl}
                            size={38}
                            ring={r.rank === 1 ? 'gold' : 'none'}
                          />
                          <div className="min-w-0">
                            <div className="truncate text-[15px] font-semibold">{r.username}</div>
                            <div className="text-[12px] text-[#8A94A8]">
                              {r.inventoryCount} objet{r.inventoryCount > 1 ? 's' : ''}
                              {r.bonusDie ? ` · Dé ${r.bonusDie}` : ''}
                            </div>
                          </div>
                        </Link>
                      </td>
                      <td className="px-2 py-3">
                        {r.playedToday ? (
                          <span className="inline-flex h-6 items-center rounded-full bg-[#3DD68C]/12 px-2.5 text-[12px] font-semibold text-[#3DD68C]">
                            A joué
                          </span>
                        ) : (
                          <span className="inline-flex h-6 items-center rounded-full bg-[#45C8FF]/12 px-2.5 text-[12px] font-semibold text-[#45C8FF]">
                            À jouer
                          </span>
                        )}
                      </td>
                      <td className="font-mono-code px-2 py-3 text-[13px] text-[#A3ADBF]">
                        {String(r.position).padStart(2, '0')}
                      </td>
                      <td className="px-2 py-3 text-right">
                        <span className="inline-flex items-center gap-1.5">
                          <StarIcon size={17} className="text-[#F4C152]" />
                          <span className="font-display text-[30px] font-bold leading-none text-[#F4C152]">
                            {r.etoiles}
                          </span>
                        </span>
                      </td>
                      <td className="font-display px-5 py-3 text-right text-[22px] font-semibold sm:px-6">
                        {r.pieces}
                      </td>
                    </tr>
                  ))}

                  {season.ghosts.length > 0 ? (
                    <>
                      <tr>
                        <td colSpan={6} className="border-t border-[#232B3A] bg-[#0D1119] px-5 py-3 sm:px-6">
                          <span className="lbl inline-flex items-center gap-2">
                            <GhostIcon size={13} />
                            Fantômes · hors podium
                          </span>
                        </td>
                      </tr>
                      {season.ghosts.map(g => (
                        <tr key={g.discordId} className="border-t border-[#1A202C] text-[#A3ADBF] opacity-80">
                          <td className="px-5 py-3 sm:px-6" />
                          <td className="px-2 py-3">
                            <Link
                              href={`/joueurs/${encodeURIComponent(g.discordId)}`}
                              className="flex items-center gap-3 text-[#A3ADBF] no-underline hover:text-[#E8ECF4]"
                            >
                              <PlayerAvatar username={g.username} avatarUrl={g.avatarUrl} size={36} ring="ghost" />
                              <span className="font-semibold">{g.username}</span>
                            </Link>
                          </td>
                          <td className="px-2 py-3 text-[12px] text-[#8A94A8]">
                            Inactif · {g.inactiveDays} j
                          </td>
                          <td className="font-mono-code px-2 py-3 text-[13px] text-[#8A94A8]">—</td>
                          <td className="font-display px-2 py-3 text-right text-[24px] font-semibold">
                            {g.etoiles}
                          </td>
                          <td className="font-display px-5 py-3 text-right text-[20px] sm:px-6">
                            {g.pieces}
                          </td>
                        </tr>
                      ))}
                    </>
                  ) : null}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right column: Board preview + Bonus stars + Rules summary */}
        <aside className="flex w-full shrink-0 flex-col gap-5 lg:w-[360px]">
          <div className="card-surface overflow-hidden">
            <img
              src="/api/board-image"
              alt={`Plateau ${season.mode.mapName} avec la position des joueurs`}
              className="block h-[210px] w-full bg-[#0D1119] object-cover"
            />
            <div className="flex items-center justify-between px-5 py-4">
              <div>
                <div className="font-semibold">Plateau</div>
                <div className="text-[12px] text-[#8A94A8]">
                  {season.starPosition !== null ? `Étoile en case ${season.starPosition}` : season.mode.mapName}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setZoomOpen(true)}
                className="text-[13px] font-semibold text-[#45C8FF] hover:text-[#8BDDFF]"
              >
                Agrandir
              </button>
            </div>
          </div>

          <div className="card-surface flex flex-col gap-3.5 p-5">
            <div className="lbl">Règles de la saison</div>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-[#1A202C] bg-[#0D1119] p-3">
                <div className="lbl">Prix de l’Étoile</div>
                <div className="mt-1 text-[15px] font-semibold">{season.rules.starPrice} pièces</div>
              </div>
              <div className="rounded-xl border border-[#1A202C] bg-[#0D1119] p-3">
                <div className="lbl">Inventaire</div>
                <div className="mt-1 text-[15px] font-semibold">{season.rules.inventoryLimit} objets max</div>
              </div>
              <div className="rounded-xl border border-[#1A202C] bg-[#0D1119] p-3">
                <div className="lbl">Seuil fantôme</div>
                <div className="mt-1 text-[15px] font-semibold">{season.rules.ghostAfterDays} tours</div>
              </div>
              <div className="rounded-xl border border-[#1A202C] bg-[#0D1119] p-3">
                <div className="lbl">Objets actifs</div>
                <div className="mt-1 text-[15px] font-semibold">
                  {shopItems.length} + {blackMarketItems.length} MN
                </div>
              </div>
            </div>
            <Link href="/regles" className="text-[13px] font-semibold text-[#45C8FF] no-underline hover:text-[#8BDDFF]">
              Voir toutes les règles et objets actifs
            </Link>
          </div>

          <div className="card-surface flex flex-col gap-3.5 p-5">
            <div className="lbl">Étoiles bonus de fin de saison</div>
            <p className="m-0 text-[13px] leading-relaxed text-[#A3ADBF]">
              {season.rules.bonusStarsCount} catégorie{season.rules.bonusStarsCount > 1 ? 's' : ''} tirée
              {season.rules.bonusStarsCount > 1 ? 's' : ''} au sort parmi {season.rules.enabledBonusStars.length}, révélée
              {season.rules.bonusStarsCount > 1 ? 's' : ''} au tour {season.maxTours}.
            </p>
            <div className="flex flex-wrap gap-2">
              {season.rules.enabledBonusStars.map(star => (
                <span
                  key={star.id}
                  className="rounded-lg border border-[#2E3849] px-2.5 py-1.5 text-[12px] font-semibold text-[#E8ECF4]"
                >
                  {star.label.replace(/^Étoile (de la |du |de l')/i, '')}
                </span>
              ))}
            </div>
          </div>
        </aside>
      </section>

      {zoomOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Aperçu agrandi du plateau"
          onClick={() => setZoomOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
        >
          <div className="relative max-h-[92vh] max-w-[95vw]" onClick={e => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setZoomOpen(false)}
              aria-label="Fermer"
              className="absolute right-3 top-3 grid h-10 w-10 place-items-center rounded-full border border-[#2E3849] bg-[#0A0D14]/90 text-[#E8ECF4]"
            >
              <CloseIcon size={18} />
            </button>
            <img
              src="/api/board-image"
              alt="Plateau agrandi"
              className="max-h-[88vh] max-w-[92vw] rounded-2xl border border-[#232B3A] object-contain"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
