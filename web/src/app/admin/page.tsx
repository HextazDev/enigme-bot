import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth';
import { fetchAdminSeasonOptions, fetchAdminSupervision } from '@/lib/bot-api';
import { formatParisDateTime, formatParisHeaderDate, formatUptimeFr, modeAccent, stockGaugeTone } from '@/lib/format';
import { AdminShell } from '@/components/AdminShell';
import { BotOfflineScreen } from '@/components/StatusScreens';
import { SupervisionActions } from '@/components/admin/SupervisionActions';
import { ScheduleFailureBanner } from '@/components/admin/SeasonScheduleCards';
import { SCHEDULE_ELAPSED_REFRESH_MS, scheduleSummary } from '@/lib/season-schedule';
import { LiveCountdown } from '@/components/LiveCountdown';
import { CalendarIcon } from '@/components/Icons';

export const dynamic = 'force-dynamic';

export default async function AdminSupervisionPage() {
  const session = await getServerSession();
  if (!session || session.role === 'none') redirect('/admin/login');
  if (session.role === 'concepteur') redirect('/admin/concepteur');

  // The season schedule (#85) is secondary here: if its read fails, Supervision still renders, without the banner.
  const optionsPromise = fetchAdminSeasonOptions(session.discordId).catch(() => null);
  let sup;
  try {
    sup = await fetchAdminSupervision(session.discordId);
  } catch {
    return <BotOfflineScreen />;
  }
  const options = await optionsPromise;
  const schedule = options?.schedule ?? null;
  const summary = options && schedule ? scheduleSummary(schedule, options) : null;

  const tone = stockGaugeTone(sup.stock.available);
  const accent = modeAccent(sup.season.modeId);
  const progressPct = sup.season.maxTours > 0 ? Math.min(100, Math.round((sup.season.tour / sup.season.maxTours) * 100)) : 0;

  return (
    <AdminShell user={session} active="supervision" stockAvailable={sup.stock.available}>
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="lbl">{formatParisHeaderDate(sup.serverTime)}</div>
            <h1 className="font-display m-0 mt-1.5 text-[44px] font-bold leading-none">SUPERVISION</h1>
          </div>
          <span
            className={`inline-flex h-8 items-center gap-2 rounded-full px-3 text-[13px] font-semibold ${
              sup.bot.ready ? 'bg-[#3DD68C]/12 text-[#3DD68C]' : 'bg-[#FFB547]/12 text-[#FFB547]'
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${sup.bot.ready ? 'bg-[#3DD68C]' : 'bg-[#FFB547]'}`} />
            {sup.bot.ready ? 'Bot en ligne · tout est nominal' : 'Bot connecté · en attente'}
          </span>
        </div>

        {schedule?.status === 'echouee' ? <ScheduleFailureBanner schedule={schedule} /> : null}
        {options && schedule?.status === 'programmee' ? (
          <Link
            href="/admin/saison"
            className="card-live flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-[#E8ECF4] no-underline"
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="lbl flex items-center gap-1.5 text-[#45C8FF]"><CalendarIcon size={14} /> Prochaine saison programmée</span>
              <span className="text-[15px] font-semibold">
                {formatParisDateTime(schedule.startsAt)} · {summary?.mode} · {summary?.map}
              </span>
              {schedule.seasonConfig === null ? (
                <span className="text-[12px] text-[#FFB547]">Règles illisibles : le lancement échouera, modifie la programmation.</span>
              ) : null}
            </span>
            <LiveCountdown
              targetIso={schedule.startsAt}
              serverNowIso={options.serverTime}
              format="days"
              refreshAfterElapsedMs={SCHEDULE_ELAPSED_REFRESH_MS}
              className="font-mono-code text-[24px] font-bold leading-none text-[#45C8FF]"
            />
          </Link>
        ) : null}

        {/* 4 KPI cards */}
        <section className="grid grid-cols-2 gap-3.5 xl:grid-cols-4">
          <div className="card-surface flex flex-col gap-2.5 p-4.5">
            <div className="lbl">
              {sup.season.active ? `Saison ${sup.season.seasonNumber} · ${accent.label}` : 'Hors saison'}
            </div>
            <div className="font-display text-[48px] font-bold leading-none">
              {sup.season.tour}
              <span className="text-[24px] text-[#8A94A8]">/{sup.season.maxTours}</span>
            </div>
            <div className="h-1 rounded bg-[#232B3A]">
              <div className="h-1 rounded" style={{ width: `${progressPct}%`, backgroundColor: accent.color }} />
            </div>
          </div>

          <div className="card-surface flex flex-col gap-2.5 p-4.5">
            <div className="lbl">Joueurs</div>
            <div className="font-display text-[48px] font-bold leading-none">
              {sup.players.active}
              <span className="text-[20px] text-[#8A94A8]"> actifs</span>
            </div>
            <div className="text-[12px] text-[#A3ADBF]">
              {sup.players.ghosts} fantôme{sup.players.ghosts > 1 ? 's' : ''} · {sup.players.nearGhost} proche
              {sup.players.nearGhost > 1 ? 's' : ''} du seuil
            </div>
          </div>

          <div className={`${tone.cardClass} flex flex-col gap-2.5 p-4.5`}>
            <div className="lbl" style={{ color: tone.level === 'warn' ? '#D9A24A' : undefined }}>
              Stock d’énigmes
            </div>
            <div className="flex items-center gap-2.5">
              <span className="h-3.5 w-3.5 rounded-[3px]" style={{ backgroundColor: tone.color }} />
              <span className="font-display text-[48px] font-bold leading-none">{sup.stock.available}</span>
            </div>
            <Link href="/admin/enigmes" className="text-[12px] font-semibold text-[#45C8FF] no-underline">
              {sup.stock.planifiees} planifiée{sup.stock.planifiees > 1 ? 's' : ''} + {sup.stock.enStock} en stock · Gérer
            </Link>
          </div>

          <div className="card-surface flex flex-col gap-2.5 p-4.5">
            <div className="lbl">Énigme du jour</div>
            <div className="truncate text-[16px] font-semibold">
              {sup.enigma.title || (sup.enigma.status === 'finished' ? 'Plateau ouvert' : 'Aucune active')}
            </div>
            <div className="text-[12px] text-[#A3ADBF]">
              {sup.enigma.status === 'active'
                ? `${sup.enigma.winnersCount} gagnant(s) · format ${sup.enigma.type}`
                : `Statut : ${sup.enigma.status}`}
            </div>
          </div>
        </section>

        {/* Daily planning + System & Actions */}
        <section className="flex flex-col items-start gap-4 lg:flex-row">
          <div className="card-surface w-full min-w-0 flex-1 overflow-hidden">
            <div className="flex items-center justify-between border-b border-[#232B3A] px-5 py-4">
              <h2 className="m-0 text-[15px] font-semibold">Planning du jour</h2>
              <Link href="/admin/config" className="text-[13px] font-semibold text-[#45C8FF] no-underline">
                Modifier le planning
              </Link>
            </div>
            {sup.steps.length === 0 ? (
              <div className="px-5 py-6 text-[13px] text-[#8A94A8]">Aucune étape planifiée aujourd’hui.</div>
            ) : (
              <ol className="m-0 list-none px-5 py-2">
                {sup.steps.map(s => (
                  <li key={`${s.time}-${s.label}`} className="flex items-center gap-4 border-b border-[#1A202C] py-3 last:border-b-0">
                    <span className="font-mono-code w-12 text-[13px] font-bold">{s.time}</span>
                    <span
                      className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                        s.state === 'done'
                          ? 'bg-[#3DD68C]'
                          : s.state === 'now'
                            ? 'bg-[#FF6B6B] ring-4 ring-[#FF6B6B]/20'
                            : s.state === 'next'
                              ? 'border-2 border-[#45C8FF]'
                              : 'border-2 border-[#4A5468]'
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] font-semibold">{s.label}</div>
                      <div className="text-[12px] text-[#8A94A8]">{s.detail}</div>
                    </div>
                    <span
                      className={`inline-flex h-6 items-center rounded-full px-2.5 text-[12px] font-semibold ${
                        s.state === 'done'
                          ? 'bg-[#3DD68C]/12 text-[#3DD68C]'
                          : s.state === 'now'
                            ? 'bg-[#FF6B6B]/12 text-[#FF8A8A]'
                            : s.state === 'next'
                              ? 'bg-[#45C8FF]/12 text-[#45C8FF]'
                              : 'bg-[#171D29] text-[#A3ADBF]'
                      }`}
                    >
                      {s.state === 'done' ? 'Fait' : s.state === 'now' ? 'En cours' : 'Programmé'}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div className="flex w-full shrink-0 flex-col gap-4 lg:w-[340px]">
            <div className="card-surface px-5 py-2">
              <h2 className="mt-3 mb-1.5 text-[15px] font-semibold">Système</h2>
              <div className="flex items-center justify-between border-b border-[#1A202C] py-2.5 text-[13px]">
                <span className="text-[#A3ADBF]">Verrou de jeu</span>
                <span
                  className={`inline-flex items-center gap-1.5 font-semibold ${
                    sup.bot.lockOwner ? 'text-[#FFB547]' : 'text-[#3DD68C]'
                  }`}
                >
                  <span className={`h-2 w-2 rounded-full ${sup.bot.lockOwner ? 'bg-[#FFB547]' : 'bg-[#3DD68C]'}`} />
                  {sup.bot.lockOwner ? `Occupé (${sup.bot.lockOwner})` : 'Libre'}
                </span>
              </div>
              <div className="flex justify-between border-b border-[#1A202C] py-2.5 text-[13px]">
                <span className="text-[#A3ADBF]">Tâches planifiées</span>
                <span className="font-semibold">{sup.bot.scheduledJobs} armées</span>
              </div>
              <div className="flex justify-between border-b border-[#1A202C] py-2.5 text-[13px]">
                <span className="text-[#A3ADBF]">Preset actif</span>
                <span className="font-semibold capitalize">{sup.season.preset}</span>
              </div>
              <div className="flex justify-between py-2.5 text-[13px]">
                <span className="text-[#A3ADBF]">Bot en ligne depuis</span>
                <span className="font-mono-code text-[12px] font-semibold">{formatUptimeFr(sup.bot.uptimeMs)}</span>
              </div>
            </div>

            <SupervisionActions players={sup.players.list} seasonActive={sup.season.active} />
          </div>
        </section>
      </div>
    </AdminShell>
  );
}
