'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { AdminSeasonSchedule, AdminSeasonScheduleResponse } from '@/lib/types';
import { callAdminRoute } from '@/lib/admin-fetch';
import { formatParisDateTime } from '@/lib/format';
import { SCHEDULE_ELAPSED_REFRESH_MS, type ScheduleRegistry, scheduleFailureLabel, scheduleSummary } from '@/lib/season-schedule';
import { LiveCountdown } from '@/components/LiveCountdown';
import { CalendarIcon, PencilIcon } from '@/components/Icons';

/** Failed launch not yet acknowledged (#85): stays on Supervision and « Nouvelle saison » until acknowledged. */
export function ScheduleFailureBanner({ schedule }: { schedule: AdminSeasonSchedule }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function acknowledge() {
    setBusy(true);
    setError(null);
    const result = await callAdminRoute<AdminSeasonScheduleResponse>(`/api/admin/season/schedule/${schedule.id}/ack`, 'POST', {});
    setBusy(false);
    // Already acknowledged elsewhere (409): refreshing hides the banner all the same.
    if (!result.ok && result.failure.status !== 409) {
      setError(result.failure.message);
      return;
    }
    router.refresh();
  }

  return (
    <div role="alert" className="card-danger flex flex-wrap items-start justify-between gap-3 p-4">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-[14px] font-semibold text-[#FF8A8A]">
          Le lancement programmé du {formatParisDateTime(schedule.startsAt)} a échoué
        </span>
        <span className="text-[13px] leading-relaxed text-[#A3ADBF]">
          {schedule.failureReason ? scheduleFailureLabel(schedule.failureReason) : 'Raison inconnue.'} Tu peux reprogrammer une saison depuis{' '}
          <Link href="/admin/saison">Nouvelle saison</Link>.
        </span>
        {error ? <span className="text-[12px] text-[#FF8A8A]">{error}</span> : null}
      </div>
      <button
        type="button"
        onClick={acknowledge}
        disabled={busy}
        className="h-11 rounded-[10px] border border-[#6A3030] px-4 text-[14px] font-semibold text-[#FF8A8A] disabled:opacity-50"
      >
        {busy ? 'Acquittement…' : 'Acquitter'}
      </button>
    </div>
  );
}

/** Pending schedule card of « Nouvelle saison »: summary, countdown, announcement state, edit / cancel. */
export function ScheduledSeasonCard({
  schedule,
  registry,
  serverTime,
  onEdit,
  editing,
}: {
  schedule: AdminSeasonSchedule;
  registry: ScheduleRegistry;
  serverTime: string;
  onEdit: () => void;
  editing: boolean;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const summary = scheduleSummary(schedule, registry);

  async function cancel() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await callAdminRoute<AdminSeasonScheduleResponse>(`/api/admin/season/schedule/${schedule.id}`, 'DELETE');
    setBusy(false);
    setConfirming(false);
    if (!result.ok) {
      setError(
        result.failure.code === 'SCHEDULE_STALE'
          ? 'Cette programmation n’est plus en attente (lancée, échouée ou annulée entre-temps) : la page est rechargée.'
          : result.failure.message,
      );
      if (result.failure.code === 'SCHEDULE_STALE') router.refresh();
      return;
    }
    router.refresh();
  }

  const rows = [
    { k: 'Mode', v: summary.mode },
    { k: 'Map', v: summary.map },
    { k: 'Variante', v: summary.variant },
    { k: 'Règles', v: summary.rules },
    { k: '1re énigme', v: schedule.preview ? formatParisDateTime(schedule.preview.firstEnigmaAt) : '—' },
  ];

  return (
    <section className="card-live flex flex-col gap-4 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="lbl flex items-center gap-1.5 text-[#45C8FF]"><CalendarIcon size={14} /> Saison programmée</span>
          <span className="text-[17px] font-semibold">{formatParisDateTime(schedule.startsAt)}</span>
          <span className="text-[12px] text-[#8A94A8]">
            {schedule.announcedAt ? 'Annoncée sur Discord' : 'Pas encore annoncée sur Discord (bot déconnecté) : une modification la republiera'}
            {' · '}
            {schedule.reminderSentAt ? 'Rappel J-1 envoyé' : 'Rappel J-1 prévu la veille'}
          </span>
        </div>
        <div className="flex flex-col items-start gap-0.5 sm:items-end">
          <span className="lbl">Lancement dans</span>
          <LiveCountdown
            targetIso={schedule.startsAt}
            serverNowIso={serverTime}
            format="days"
            refreshAfterElapsedMs={SCHEDULE_ELAPSED_REFRESH_MS}
            className="font-mono-code text-[30px] font-bold leading-none text-[#45C8FF]"
          />
        </div>
      </div>

      {schedule.seasonConfig === null ? (
        <div className="card-warn px-4 py-3 text-[13px] text-[#FFB547]">
          Les règles enregistrées sont illisibles : le lancement échouera. Modifie la programmation pour les redéfinir.
        </div>
      ) : null}
      {schedule.preview && !schedule.preview.firstEnigmaSameDay ? (
        <p className="m-0 text-[12px] text-[#FFB547]">
          Pas d’énigme le jour du lancement à cette heure : la saison attend au tour 0 jusqu’à la prochaine publication.
        </p>
      ) : null}

      <dl className="m-0 grid grid-cols-1 gap-x-6 sm:grid-cols-2">
        {rows.map(r => (
          <div key={r.k} className="flex items-center justify-between gap-3 border-b border-[#1F4A5E]/50 py-2">
            <dt className="text-[12px] text-[#8A94A8]">{r.k}</dt>
            <dd className="m-0 text-right text-[14px] font-semibold">{r.v}</dd>
          </div>
        ))}
      </dl>

      {error ? (
        <div role="alert" className="rounded-[10px] border border-[#6A3030] bg-[#160E10] px-3 py-2 text-[13px] text-[#FF8A8A]">{error}</div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onEdit}
          disabled={busy || editing}
          className="inline-flex h-11 items-center gap-2 rounded-[10px] bg-[#45C8FF] px-4 text-[14px] font-semibold text-[#04121A] disabled:opacity-50"
        >
          <PencilIcon size={14} /> {editing ? 'Modification en cours' : 'Modifier'}
        </button>
        <button
          type="button"
          onClick={cancel}
          disabled={busy}
          className={`h-11 rounded-[10px] border px-4 text-[14px] font-semibold disabled:opacity-50 ${
            confirming ? 'border-[#6A3030] bg-[#160E10] text-[#FF8A8A]' : 'border-[#2E3849] bg-[#171D29] text-[#E8ECF4]'
          }`}
        >
          {busy ? 'Annulation…' : confirming ? 'Confirmer l’annulation' : 'Annuler la programmation'}
        </button>
        {confirming && !busy ? (
          <button type="button" onClick={() => setConfirming(false)} className="text-[13px] text-[#A3ADBF]">
            Garder
          </button>
        ) : null}
      </div>
      {confirming ? (
        <p className="m-0 text-[12px] text-[#A3ADBF]">
          {schedule.announcedAt
            ? 'Le bot publiera sur Discord que le lancement est annulé.'
            : 'Elle n’avait pas été annoncée : l’annulation est silencieuse.'}
        </p>
      ) : null}
    </section>
  );
}
