'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import type { AdminEnigmasListResponse, BankEnigmaRecord } from '@/lib/types';
import { stockGaugeTone } from '@/lib/format';
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon } from '../Icons';

const WEEKDAYS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
const MONTHS_FR = [
  'Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
  'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre',
];

function dateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function typeColor(type: string): string {
  if (type === 'motus') return '#45C8FF';
  if (type === 'blind_test') return '#B48CFF';
  if (type === 'quiz') return '#4FE0B0';
  return '#A3ADBF';
}

export function EnigmaBankClient({
  initial,
  todayKey,
}: {
  initial: AdminEnigmasListResponse;
  todayKey: string;
}) {
  const router = useRouter();
  const [enigmas, setEnigmas] = useState<BankEnigmaRecord[]>(initial.enigmas);
  const [filterType, setFilterType] = useState<string>('all');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const initialParts = todayKey.split('-').map(Number);
  const [year, setYear] = useState(initialParts[0] || 2026);
  const [month, setMonth] = useState((initialParts[1] || 1) - 1);

  const tone = stockGaugeTone(initial.summary.available);
  const drafts = enigmas.filter(e => e.statut === 'brouillon');
  const inStock = enigmas.filter(e => e.statut === 'en_stock');

  const plannedByDate = useMemo(() => {
    const map = new Map<string, BankEnigmaRecord>();
    for (const e of enigmas) {
      if (filterType !== 'all' && e.type !== filterType) continue;
      if (e.date_programmee) map.set(e.date_programmee, e);
    }
    return map;
  }, [enigmas, filterType]);

  // Next empty weekday >= todayKey
  const nextEmptyWeekday = useMemo(() => {
    const base = new Date(`${todayKey}T12:00:00Z`);
    for (let offset = 0; offset < 45; offset += 1) {
      const d = new Date(base.getTime() + offset * 86_400_000);
      const dow = d.getUTCDay();
      if (dow === 0 || dow === 6) continue;
      const key = d.toISOString().slice(0, 10);
      if (!plannedByDate.has(key)) return key;
    }
    return null;
  }, [todayKey, plannedByDate]);

  const calendarCells = useMemo(() => {
    const first = new Date(Date.UTC(year, month, 1));
    const startDow = (first.getUTCDay() + 6) % 7; // 0=Mon..6=Sun
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const totalCells = Math.ceil((startDow + daysInMonth) / 7) * 7;
    const cells: Array<{
      key: string;
      day: number;
      inMonth: boolean;
      dow: number;
      enigma: BankEnigmaRecord | null;
      isToday: boolean;
      isPast: boolean;
    }> = [];

    for (let i = 0; i < totalCells; i += 1) {
      const d = new Date(Date.UTC(year, month, 1 - startDow + i));
      const key = dateKey(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      const inMonth = d.getUTCMonth() === month;
      const dow = i % 7;
      cells.push({
        key,
        day: d.getUTCDate(),
        inMonth,
        dow,
        enigma: plannedByDate.get(key) ?? null,
        isToday: key === todayKey,
        isPast: key < todayKey,
      });
    }
    return cells;
  }, [year, month, plannedByDate, todayKey]);

  function prevMonth() {
    if (month === 0) { setYear(y => y - 1); setMonth(11); }
    else setMonth(m => m - 1);
  }
  function nextMonth() {
    if (month === 11) { setYear(y => y + 1); setMonth(0); }
    else setMonth(m => m + 1);
  }

  async function quickUpdate(enigma: BankEnigmaRecord, patch: { statut: string; date_programmee: string | null }) {
    setBusyId(enigma.id);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/admin/enigmas/${enigma.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = (await res.json()) as BankEnigmaRecord & { message?: string };
      if (!res.ok) throw new Error(data.message || 'Mise à jour impossible.');
      setEnigmas(prev => prev.map(item => (item.id === enigma.id ? data : item)));
      router.refresh();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Erreur inattendue.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="lbl">Énigmes du jour · réserve et calendrier</div>
          <h1 className="font-display m-0 mt-1.5 text-[42px] font-bold leading-none">BANQUE D’ÉNIGMES</h1>
        </div>
        <Link
          href="/admin/enigmes/nouvelle"
          className="inline-flex h-11 items-center gap-2 rounded-[10px] bg-[#45C8FF] px-4.5 text-[14px] font-semibold text-[#04121A] no-underline hover:opacity-90"
        >
          <PlusIcon size={16} />
          Nouvelle énigme
        </Link>
      </div>

      {errorMsg ? (
        <div className="card-danger px-4 py-3 text-[13px] text-[#FF8A8A]">{errorMsg}</div>
      ) : null}

      {/* Stock gauge + counters */}
      <section className="flex flex-wrap gap-3.5">
        <div className={`${tone.cardClass} flex min-w-[280px] flex-[2_1_400px] flex-col gap-3.5 p-5`}>
          <div className="flex items-center justify-between">
            <div className="lbl" style={{ color: tone.level === 'warn' ? '#D9A24A' : undefined }}>
              Jours de semaine couverts
            </div>
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: tone.color }}>
              <span className="h-2.5 w-2.5 rounded-[2px]" style={{ backgroundColor: tone.color }} />
              {tone.label}
            </span>
          </div>
          <div className="flex items-end gap-4">
            <span className="font-display text-[60px] font-bold leading-[0.85]">{initial.summary.available}</span>
            <span className="pb-1 text-[13px] text-[#A3ADBF]">
              énigmes prêtes : {initial.summary.planifiees} programmée{initial.summary.planifiees > 1 ? 's' : ''} + {initial.summary.enStock} en stock.
              {nextEmptyWeekday ? (
                <>
                  <br />
                  Première date vide : <span className="font-mono-code text-[#E8ECF4]">{nextEmptyWeekday}</span>
                </>
              ) : null}
            </span>
          </div>
          <div className="grid grid-cols-10 gap-1" aria-hidden="true">
            {Array.from({ length: 10 }, (_, idx) => {
              const filled = idx < Math.min(10, initial.summary.available);
              return (
                <div
                  key={idx}
                  className="h-2.5 rounded-[3px]"
                  style={{
                    backgroundColor: filled ? tone.color : idx < 3 ? '#2B1618' : idx < 6 ? '#2E2614' : '#1C2A20',
                  }}
                />
              );
            })}
          </div>
          <div className="flex justify-between text-[11px] text-[#8A94A8]">
            <span>Rouge sous 3</span>
            <span>Orange de 3 à 5</span>
            <span>Vert au-delà de 5</span>
          </div>
        </div>

        <div className="card-surface flex min-w-[140px] flex-1 flex-col gap-1.5 p-5">
          <div className="lbl">Brouillons</div>
          <div className="font-display text-[44px] font-bold leading-none">{initial.summary.brouillons}</div>
          <div className="text-[12px] text-[#A3ADBF]">à relire</div>
        </div>
        <div className="card-surface flex min-w-[140px] flex-1 flex-col gap-1.5 p-5">
          <div className="lbl">En stock</div>
          <div className="font-display text-[44px] font-bold leading-none">{initial.summary.enStock}</div>
          <div className="text-[12px] text-[#A3ADBF]">prêtes, sans date</div>
        </div>
        <div className="card-surface flex min-w-[140px] flex-1 flex-col gap-1.5 p-5">
          <div className="lbl">Programmées</div>
          <div className="font-display text-[44px] font-bold leading-none">{initial.summary.planifiees}</div>
          <div className="text-[12px] text-[#A3ADBF]">à venir</div>
        </div>
      </section>

      {/* Calendar + Side queues */}
      <section className="flex flex-col items-start gap-4 xl:flex-row">
        <div className="card-surface w-full min-w-0 flex-1 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232B3A] px-4 py-3.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={prevMonth}
                aria-label="Mois précédent"
                className="grid h-9 w-9 place-items-center rounded-lg border border-[#2E3849] text-[#E8ECF4] hover:bg-[#171D29]"
              >
                <ChevronLeftIcon size={16} />
              </button>
              <h2 className="font-display mx-2 my-0 text-[26px] font-bold uppercase">
                {MONTHS_FR[month]} {year}
              </h2>
              <button
                type="button"
                onClick={nextMonth}
                aria-label="Mois suivant"
                className="grid h-9 w-9 place-items-center rounded-lg border border-[#2E3849] text-[#E8ECF4] hover:bg-[#171D29]"
              >
                <ChevronRightIcon size={16} />
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {[
                { id: 'all', label: 'Tous' },
                ...initial.formats.map(f => ({ id: f.id, label: f.label.replace('Énigme ', '') })),
              ].map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterType(tab.id)}
                  className={`h-8 rounded-lg px-3 text-[12px] font-semibold ${
                    filterType === tab.id
                      ? 'bg-[#E8ECF4] text-[#0A0D14]'
                      : 'border border-[#2E3849] text-[#A3ADBF]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <div className="min-w-[620px]">
              <div className="grid grid-cols-7 border-b border-[#232B3A]">
                {WEEKDAYS.map(w => (
                  <div key={w} className="lbl px-3 py-2.5">
                    {w}
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-7">
                {calendarCells.map(cell => {
                  const isWeekend = cell.dow === 5 || cell.dow === 6;
                  return (
                    <div
                      key={cell.key}
                      className={`flex min-h-[104px] flex-col gap-1.5 border-b border-r border-[#1A202C] p-2 ${
                        !cell.inMonth ? 'bg-[#0D1119]/60 opacity-45' : isWeekend ? 'bg-[#0D1119]/40' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className={`grid h-6 min-w-6 place-items-center rounded-full px-1 text-[12px] font-bold ${
                            cell.isToday ? 'bg-[#45C8FF] text-[#04121A]' : 'text-[#A3ADBF]'
                          }`}
                        >
                          {cell.day}
                        </span>
                      </div>
                      {cell.enigma ? (
                        <Link
                          href={`/admin/enigmes/${cell.enigma.id}`}
                          className={`rounded-lg border p-2 no-underline transition-colors hover:border-[#45C8FF] ${
                            cell.enigma.statut === 'active'
                              ? 'border-[#45C8FF] bg-[#0E1B25]'
                              : 'border-[#232B3A] bg-[#171D29]'
                          }`}
                        >
                          <div
                            className="text-[10px] font-bold uppercase tracking-[0.06em]"
                            style={{ color: typeColor(cell.enigma.type) }}
                          >
                            {cell.enigma.type}
                          </div>
                          <div className="mt-0.5 line-clamp-2 text-[12px] font-semibold leading-tight text-[#E8ECF4]">
                            {cell.enigma.titre}
                          </div>
                        </Link>
                      ) : cell.inMonth && !isWeekend && !cell.isPast ? (
                        <Link
                          href={`/admin/enigmes/nouvelle?date=${cell.key}`}
                          className="rounded-lg border border-dashed border-[#6A3030] px-2 py-2 text-center text-[11px] font-semibold text-[#FF8A8A] no-underline hover:border-[#45C8FF] hover:text-[#45C8FF]"
                        >
                          À programmer
                        </Link>
                      ) : cell.inMonth && cell.dow === 5 ? (
                        <div className="text-[11px] text-[#8A94A8]">Samedi · événement</div>
                      ) : cell.inMonth && cell.dow === 6 ? (
                        <div className="text-[11px] text-[#8A94A8]">Marché Noir</div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Right sidebar: drafts & stock */}
        <aside className="flex w-full shrink-0 flex-col gap-3.5 xl:w-[320px]">
          <div className="card-surface overflow-hidden">
            <div className="flex items-center justify-between border-b border-[#232B3A] px-4 py-3.5">
              <h2 className="m-0 text-[15px] font-semibold">À relire</h2>
              <span className="text-[12px] text-[#8A94A8]">brouillons ({drafts.length})</span>
            </div>
            {drafts.length === 0 ? (
              <div className="px-4 py-5 text-[13px] text-[#8A94A8]">Aucun brouillon en attente.</div>
            ) : (
              drafts.map(d => (
                <div key={d.id} className="flex flex-col gap-2 border-b border-[#1A202C] px-4 py-3.5 last:border-b-0">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-bold uppercase tracking-[0.06em]" style={{ color: typeColor(d.type) }}>
                      {d.type}
                    </span>
                    <span className="text-[#8A94A8]">{d.auteur_id ? `ID ${d.auteur_id.slice(-4)}` : 'MJ'}</span>
                  </div>
                  <div className="text-[14px] font-semibold">{d.titre}</div>
                  <div className="flex gap-2">
                    <Link
                      href={`/admin/enigmes/${d.id}`}
                      className="inline-flex h-8.5 items-center rounded-lg border border-[#2E3849] bg-[#171D29] px-3 text-[12px] font-semibold text-[#E8ECF4] no-underline"
                    >
                      Relire
                    </Link>
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      onClick={() => quickUpdate(d, { statut: 'en_stock', date_programmee: null })}
                      className="h-8.5 rounded-lg bg-[#3DD68C]/15 px-3 text-[12px] font-semibold text-[#3DD68C] disabled:opacity-50"
                    >
                      Mettre en stock
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="card-surface overflow-hidden">
            <div className="flex items-center justify-between border-b border-[#232B3A] px-4 py-3.5">
              <h2 className="m-0 text-[15px] font-semibold">En stock</h2>
              <span className="text-[12px] text-[#8A94A8]">{inStock.length} prête{inStock.length > 1 ? 's' : ''}</span>
            </div>
            {inStock.length === 0 ? (
              <div className="px-4 py-5 text-[13px] text-[#8A94A8]">Réserve vide.</div>
            ) : (
              inStock.map(item => (
                <div key={item.id} className="flex items-center gap-3 border-b border-[#1A202C] px-4 py-3.5 last:border-b-0">
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] font-bold uppercase tracking-[0.06em]" style={{ color: typeColor(item.type) }}>
                      {item.type}
                    </div>
                    <Link
                      href={`/admin/enigmes/${item.id}`}
                      className="mt-0.5 block truncate text-[14px] font-semibold text-[#E8ECF4] no-underline hover:text-[#45C8FF]"
                    >
                      {item.titre}
                    </Link>
                  </div>
                  {nextEmptyWeekday ? (
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => quickUpdate(item, { statut: 'planifiee', date_programmee: nextEmptyWeekday })}
                      className="h-8.5 shrink-0 rounded-lg border border-[#2E3849] px-2.5 text-[12px] font-semibold text-[#45C8FF] hover:bg-[#171D29] disabled:opacity-50"
                    >
                      Au {nextEmptyWeekday.slice(5)}
                    </button>
                  ) : null}
                </div>
              ))
            )}
          </div>

          <p className="m-0 text-[12px] leading-relaxed text-[#8A94A8]">
            Si une date reste vide, le bot pioche une énigme en stock à l’heure de publication. Sans stock, le tour avance et le plateau reste ouvert.
          </p>
        </aside>
      </section>
    </div>
  );
}
