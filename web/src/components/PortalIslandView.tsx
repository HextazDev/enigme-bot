'use client';

import Link from 'next/link';
import type { PublicSeasonActive } from '@/lib/types';
import { avatarColorFor, bonusDieLabelFr, formatHourFr, initialsFor } from '@/lib/format';
import { GhostIcon } from './Icons';
import { LiveCountdown } from './LiveCountdown';
import { PlayerAvatar } from './PlayerAvatar';

const RANK_COLORS = ['#F4C152', '#D5DBE6', '#E0A273'];

export function PortalIslandView({ season }: { season: PublicSeasonActive }) {
  const leader = season.rankings[0] ?? null;
  const totalCells = season.island?.totalCells ?? 73;
  const distanceToDragon = leader ? Math.max(0, totalCells - leader.position) : totalCells;
  const isEnigma = season.moment === 'enigma';
  const countdownTarget =
    isEnigma && season.enigma.closeTimestamp
      ? new Date(season.enigma.closeTimestamp).toISOString()
      : season.enigma.nextPublicationAt;

  const specialCells: Record<number, string> = {
    12: '#5A6478',
    14: '#5A6478',
    20: season.island?.portailPlageOuvert ? '#4FE0B0' : '#FFB547',
    38: season.island?.cascadeDesactivee ? '#4FE0B0' : '#FFB547',
    44: '#5A6478',
    48: season.island?.portailVolcanOuvert ? '#4FE0B0' : '#FFB547',
    52: '#5A6478',
    73: '#FF6B6B',
  };

  const obstacles = [
    {
      cell: '20',
      name: 'Portail de la Plage',
      detail: '4+ sur 1d6 pour ouvrir',
      open: Boolean(season.island?.portailPlageOuvert),
      openLabel: 'Ouvert',
      closedLabel: 'Fermé',
    },
    {
      cell: '38',
      name: 'Cascade',
      detail: '5+ sur 1d6 pour désactiver',
      open: Boolean(season.island?.cascadeDesactivee),
      openLabel: 'Désactivée',
      closedLabel: 'Active',
    },
    {
      cell: '48',
      name: 'Portail du Volcan',
      detail: '4+ sur 1d6 pour ouvrir',
      open: Boolean(season.island?.portailVolcanOuvert),
      openLabel: 'Ouvert',
      closedLabel: 'Fermé',
    },
    {
      cell: '73',
      name: 'Dragon',
      detail: '1d6 + dé bonus ≥ 6',
      open: (season.island?.dragonWinnersCount ?? 0) > 0,
      openLabel: 'Vaincu',
      closedLabel: 'Invaincu',
      isDragon: true,
    },
  ];

  const zoneColor = (zone: string | null) =>
    zone === 'Plage' ? '#7FD1E6' : zone === 'Volcan' ? '#FF9A6B' : '#C9D0DC';

  return (
    <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-6 px-4 py-6 sm:px-8 sm:py-10">
      <section className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
        {/* Distance to Dragon hero card (DESIGN.md §5) */}
        <div className="card-island flex flex-col gap-4 p-6 sm:p-7">
          <div className="flex flex-wrap gap-2">
            <span className="inline-flex h-[26px] items-center gap-1.5 rounded-full border border-[#2E3849] px-2.5 text-[12px] font-semibold">
              <span className="h-2 w-2 rounded-[2px] bg-[#4FE0B0]" />
              {season.mode.name} · {season.mode.mapName}
            </span>
            <span className="inline-flex h-[26px] items-center rounded-full bg-[#171D29] px-2.5 text-[12px] font-semibold text-[#A3ADBF]">
              Saison {season.seasonNumber}
            </span>
          </div>

          <div>
            <div className="lbl">Distance du Dragon</div>
            <div className="mt-1.5 flex items-end gap-3.5">
              <span className="font-display text-[96px] font-bold leading-[0.82] text-[#4FE0B0] sm:text-[112px]">
                {distanceToDragon}
              </span>
              <span className="pb-2 text-[14px] leading-snug text-[#A3ADBF]">
                {leader ? (
                  <>
                    cases pour {leader.username},
                    <br />
                    en tête en case {leader.position}
                  </>
                ) : (
                  'cases jusqu’au sommet'
                )}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-[10px] border border-[#1F4A40] px-3 py-2.5 text-[12px] text-[#A3ADBF]">
            <span>
              <strong className="text-[#E8ECF4]">Tour {season.tour}</strong> · arrêt au tour {season.maxTours} si le Dragon tient encore
            </span>
            <span className="font-mono-code whitespace-nowrap text-[#8A94A8]">
              {Math.max(0, season.maxTours - season.tour)} restants
            </span>
          </div>
        </div>

        {/* Countdown & bonus dice card */}
        <div className={`flex flex-col gap-4 p-6 sm:p-7 ${isEnigma ? 'card-live' : 'card-surface'}`}>
          <div className="flex items-center justify-between gap-2">
            <span
              className={`inline-flex h-[26px] items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold ${
                isEnigma ? 'bg-[#FF6B6B]/12 text-[#FF8A8A]' : 'bg-[#3DD68C]/12 text-[#3DD68C]'
              }`}
            >
              <span className={`h-[7px] w-[7px] rounded-full ${isEnigma ? 'bg-[#FF6B6B]' : 'bg-[#3DD68C]'}`} />
              {isEnigma ? 'Énigme en cours' : 'Plateau ouvert'}
            </span>
            <span className="text-[12px] text-[#8A94A8]">
              {isEnigma ? `Clôture à ${formatHourFr(season.planning.enigma.closeHour)}` : `Ferme ${season.enigma.nextPublicationLabel}`}
            </span>
          </div>
          <div>
            <div className="text-[14px] text-[#A3ADBF]">
              {isEnigma ? 'Clôture de l’énigme dans' : 'Prochaine énigme dans'}
            </div>
            <LiveCountdown targetIso={countdownTarget} serverNowIso={season.serverTime} />
          </div>
          <div className="grid grid-cols-4 gap-2">
            {[
              { name: 'OR', range: '1–8', color: '#F4C152', gold: true },
              { name: 'ARGENT', range: '1–3', color: '#D5DBE6', gold: false },
              { name: 'BRONZE', range: '1–2', color: '#E0A273', gold: false },
              { name: 'CHOCOLAT', range: '1–2', color: '#B98B6A', gold: false },
            ].map((tier, idx) => (
              <div
                key={tier.name}
                className={`rounded-[10px] py-2.5 text-center ${
                  tier.gold ? 'border border-[#4A3B1A] bg-[#16130C]' : 'border border-[#2E3849]'
                }`}
              >
                <div className="text-[10px] font-bold" style={{ color: tier.color }}>
                  {tier.name}
                </div>
                <div className="font-mono-code text-[13px] font-bold">{tier.range}</div>
                <div className="text-[10px] text-[#8A94A8]">
                  {season.enigma.brackets[idx]?.tranche ?? ''}
                </div>
              </div>
            ))}
          </div>
          <div className="text-[13px] text-[#A3ADBF]">
            Le dé bonus s’ajoute à ton 1d6. S’il fait le même score : double, et un lancer gratuit.
          </div>
        </div>

        {/* Obstacles */}
        <div className="card-surface flex flex-col gap-0.5 px-6 py-5 md:col-span-2 xl:col-span-1">
          <div className="lbl mb-2">Obstacles</div>
          {obstacles.map(o => (
            <div key={o.cell} className="flex items-center gap-3 border-b border-[#1A202C] py-2.5 last:border-b-0">
              <span className="font-mono-code w-6 text-[12px] font-bold text-[#8A94A8]">{o.cell}</span>
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-semibold">{o.name}</div>
                <div className="text-[12px] text-[#8A94A8]">{o.detail}</div>
              </div>
              <span
                className={`inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-semibold ${
                  o.open
                    ? 'bg-[#3DD68C]/12 text-[#3DD68C]'
                    : o.isDragon
                      ? 'bg-[#FF6B6B]/12 text-[#FF8A8A]'
                      : 'bg-[#FFB547]/12 text-[#FFB547]'
                }`}
              >
                {o.open ? o.openLabel : o.closedLabel}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* 73-cell Course schematic */}
      <section className="card-surface flex flex-col gap-4 p-5 sm:p-7">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display m-0 text-[32px] font-bold tracking-[0.02em]">LA COURSE</h2>
          <div className="flex flex-wrap gap-4 text-[12px] text-[#A3ADBF]">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-[2px] bg-[#4FE0B0]" />
              Ouvert pour tous
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-[2px] bg-[#FFB547]" />
              À ouvrir
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-[2px] bg-[#5A6478]" />
              Liane, intersection
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-[2px] bg-[#FF6B6B]" />
              Dragon
            </span>
          </div>
        </div>

        <div className="overflow-x-auto pb-1">
          <div className="flex min-w-[920px] flex-col gap-1.5">
            <div className="grid h-9 items-end" style={{ gridTemplateColumns: `repeat(${totalCells}, minmax(0, 1fr))` }}>
              {season.rankings.map((p, idx) => (
                <Link
                  key={p.discordId}
                  href={`/joueurs/${encodeURIComponent(p.discordId)}`}
                  title={`${p.username} · case ${p.position}`}
                  style={{
                    gridColumn: `${Math.min(totalCells, Math.max(1, p.position))} / span 1`,
                    backgroundColor: avatarColorFor(p.username),
                    borderColor: idx === 0 ? '#4FE0B0' : '#0A0D14',
                  }}
                  className="mx-auto grid h-7 w-7 place-items-center rounded-full border-2 text-[10px] font-bold text-[#E8ECF4] no-underline"
                >
                  {initialsFor(p.username)}
                </Link>
              ))}
            </div>
            <div className="grid gap-[2px]" style={{ gridTemplateColumns: `repeat(${totalCells}, minmax(0, 1fr))` }}>
              {Array.from({ length: totalCells }, (_, i) => i + 1).map(cell => {
                const bg =
                  specialCells[cell] ??
                  (cell <= 30 ? '#182830' : cell <= 50 ? '#2D1C18' : '#1E2430');
                const tall = Boolean(specialCells[cell]);
                return (
                  <div
                    key={cell}
                    style={{ backgroundColor: bg }}
                    className={`rounded-[2px] ${tall ? 'h-4' : 'mt-1 h-2.5'}`}
                  />
                );
              })}
            </div>
            <div className="mt-1 grid gap-0.5" style={{ gridTemplateColumns: '30fr 20fr 23fr' }}>
              <div className="flex justify-between border-t-2 border-[#2B5560] pt-1.5">
                <span className="font-display text-[18px] font-bold text-[#7FD1E6]">PLAGE</span>
                <span className="font-mono-code text-[11px] text-[#8A94A8]">1–30</span>
              </div>
              <div className="flex justify-between border-t-2 border-[#6A3A26] pt-1.5">
                <span className="font-display text-[18px] font-bold text-[#FF9A6B]">VOLCAN</span>
                <span className="font-mono-code text-[11px] text-[#8A94A8]">31–50</span>
              </div>
              <div className="flex justify-between border-t-2 border-[#3A4250] pt-1.5">
                <span className="font-display text-[18px] font-bold text-[#C9D0DC]">SOMMET</span>
                <span className="font-mono-code text-[11px] text-[#8A94A8]">51–73</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Leaderboard & Legend */}
      <section className="flex flex-col items-start gap-5 lg:flex-row">
        <div className="card-surface w-full min-w-0 flex-1 overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#232B3A] px-6 py-5">
            <h2 className="font-display m-0 text-[32px] font-bold tracking-[0.02em]">CLASSEMENT</h2>
            <span className="text-[12px] text-[#8A94A8]">Par position sur le parcours</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse">
              <thead>
                <tr className="text-left">
                  <th className="lbl px-6 py-3 font-semibold">#</th>
                  <th className="lbl px-2 py-3 font-semibold">Joueur</th>
                  <th className="lbl px-2 py-3 font-semibold">Aujourd’hui</th>
                  <th className="lbl px-2 py-3 font-semibold">Dé bonus</th>
                  <th className="lbl px-2 py-3 font-semibold">Zone</th>
                  <th className="lbl px-6 py-3 text-right font-semibold">Case</th>
                </tr>
              </thead>
              <tbody>
                {season.rankings.map((r, idx) => (
                  <tr
                    key={r.discordId}
                    className={`border-t border-[#1A202C] ${idx === 0 ? 'row-leader-ile' : ''}`}
                  >
                    <td
                      className="font-display w-14 px-6 py-3 font-bold leading-none"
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
                        <PlayerAvatar username={r.username} avatarUrl={r.avatarUrl} size={38} ring={idx === 0 ? 'ile' : 'none'} />
                        <span className="text-[15px] font-semibold">{r.username}</span>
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
                    <td className="px-2 py-3 text-[13px] font-semibold text-[#F4C152]">
                      {bonusDieLabelFr(r.bonusDie)}
                    </td>
                    <td className="px-2 py-3 text-[13px] font-semibold" style={{ color: zoneColor(r.zone) }}>
                      {r.zone ?? '—'}
                    </td>
                    <td className="px-6 py-3 text-right">
                      <span className="font-display text-[30px] font-bold leading-none text-[#4FE0B0]">
                        {r.position}
                      </span>
                      <span className="text-[13px] text-[#8A94A8]"> /{totalCells}</span>
                    </td>
                  </tr>
                ))}

                {season.ghosts.length > 0 ? (
                  <>
                    <tr>
                      <td colSpan={6} className="border-t border-[#232B3A] bg-[#0D1119] px-6 py-3">
                        <span className="lbl inline-flex items-center gap-2">
                          <GhostIcon size={13} />
                          Fantômes · hors podium
                        </span>
                      </td>
                    </tr>
                    {season.ghosts.map(g => (
                      <tr key={g.discordId} className="border-t border-[#1A202C] text-[#A3ADBF] opacity-80">
                        <td className="px-6 py-3" />
                        <td className="px-2 py-3">
                          <div className="flex items-center gap-3">
                            <PlayerAvatar username={g.username} avatarUrl={g.avatarUrl} size={36} ring="ghost" />
                            <span>{g.username}</span>
                          </div>
                        </td>
                        <td className="px-2 py-3 text-[12px]">Inactif · {g.inactiveDays} j</td>
                        <td className="px-2 py-3">—</td>
                        <td className="px-2 py-3">—</td>
                        <td className="px-6 py-3 text-right">—</td>
                      </tr>
                    ))}
                  </>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>

        <aside className="flex w-full shrink-0 flex-col gap-5 lg:w-[340px]">
          <div className="card-surface flex flex-col gap-2.5 p-5">
            <div className="lbl">Cases d’arrivée</div>
            <div className="flex justify-between border-b border-[#1A202C] py-1.5 text-[14px]">
              <span className="font-semibold">Élan</span>
              <span className="text-[#A3ADBF]">+2 ou +3 cases</span>
            </div>
            <div className="flex justify-between border-b border-[#1A202C] py-1.5 text-[14px]">
              <span className="font-semibold">Glissade</span>
              <span className="text-[#A3ADBF]">−2 ou −3 cases</span>
            </div>
            <div className="flex justify-between border-b border-[#1A202C] py-1.5 text-[14px]">
              <span className="font-semibold">Rocher</span>
              <span className="text-[#A3ADBF]">toute la zone recule de 5</span>
            </div>
            <div className="flex justify-between py-1.5 text-[14px]">
              <span className="font-semibold">Échange</span>
              <span className="text-[#A3ADBF]">1d6 : échange avec un joueur</span>
            </div>
          </div>
        </aside>
      </section>
    </div>
  );
}
