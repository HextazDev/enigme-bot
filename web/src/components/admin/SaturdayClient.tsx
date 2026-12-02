'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { AdminSaturdayResponse } from '@/lib/types';
import { formatHourFr } from '@/lib/format';

interface YoshiConfigState {
  mode: 'bets' | 'event_ranking';
  freeBet: number;
  maxBet: number;
  rankingRewards: [
    { pieces: number; etoiles: number },
    { pieces: number; etoiles: number },
    { pieces: number; etoiles: number },
  ];
}

function parseYoshiConfig(raw: Record<string, unknown> | undefined): YoshiConfigState {
  const mode = raw?.mode === 'event_ranking' ? 'event_ranking' : 'bets';
  const freeBet = typeof raw?.freeBet === 'number' ? raw.freeBet : 3;
  const maxBet = typeof raw?.maxBet === 'number' ? raw.maxBet : 30;
  const rawRewards = Array.isArray(raw?.rankingRewards) ? raw.rankingRewards : [];
  const rewardAt = (idx: number, defPieces: number) => {
    const entry = rawRewards[idx] as Record<string, unknown> | undefined;
    return {
      pieces: typeof entry?.pieces === 'number' ? entry.pieces : defPieces,
      etoiles: typeof entry?.etoiles === 'number' ? entry.etoiles : 0,
    };
  };
  return {
    mode,
    freeBet,
    maxBet,
    rankingRewards: [rewardAt(0, 15), rewardAt(1, 8), rewardAt(2, 4)],
  };
}

export function SaturdayClient({ initial }: { initial: AdminSaturdayResponse }) {
  const router = useRouter();
  const [yoshiCfg, setYoshiCfg] = useState<YoshiConfigState>(() =>
    parseYoshiConfig(initial.eventConfigs.yoshi_race ?? initial.nextPlan.config),
  );
  const [overrideChoice, setOverrideChoice] = useState<string>(() => {
    if (initial.nextPlan.source !== 'override') return 'rotation';
    return initial.nextPlan.config?.mode === 'event_ranking' ? 'yoshi_ranking' : 'yoshi_bets';
  });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const minBet = yoshiCfg.freeBet > 0 ? yoshiCfg.freeBet : 1;
  const superSamedi = yoshiCfg.rankingRewards[0].etoiles > 0;

  async function handleSave() {
    setBusy(true);
    setFeedback(null);
    const body: Record<string, unknown> = {
      rotation: initial.rotation.length ? initial.rotation : ['yoshi_race'],
      eventConfigs: {
        ...initial.eventConfigs,
        yoshi_race: yoshiCfg,
      },
    };
    if (overrideChoice === 'rotation') {
      body.clearOverride = true;
    } else if (overrideChoice === 'yoshi_bets') {
      body.override = { eventId: 'yoshi_race', config: { ...yoshiCfg, mode: 'bets' } };
    } else if (overrideChoice === 'yoshi_ranking') {
      body.override = { eventId: 'yoshi_race', config: { ...yoshiCfg, mode: 'event_ranking' } };
    }

    try {
      const res = await fetch('/api/admin/saturday', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { message?: string };
      if (!res.ok) throw new Error(data.message || 'Enregistrement impossible.');
      setFeedback({ kind: 'ok', text: 'Paramètres du samedi enregistrés (applicables au prochain samedi).' });
      router.refresh();
    } catch (error) {
      setFeedback({ kind: 'err', text: error instanceof Error ? error.message : 'Erreur inattendue.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="lbl">
            Pas de dé le samedi · de {formatHourFr(initial.planning.bets.openHour)} à {formatHourFr(initial.planning.bets.closeHour)}
          </div>
          <h1 className="font-display m-0 mt-1.5 text-[42px] font-bold leading-none">
            ÉVÉNEMENTS DU SAMEDI
          </h1>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={handleSave}
          className="h-11 rounded-[10px] bg-[#45C8FF] px-5 text-[14px] font-semibold text-[#04121A] hover:opacity-90 disabled:opacity-50"
        >
          Enregistrer
        </button>
      </div>

      {feedback ? (
        <div
          className={`rounded-xl border px-4 py-3 text-[13px] ${
            feedback.kind === 'ok'
              ? 'border-[#3DD68C]/40 bg-[#3DD68C]/10 text-[#3DD68C]'
              : 'border-[#6A3030] bg-[#160E10] text-[#FF8A8A]'
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {/* Next Saturday status cards */}
      <section className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="card-gold flex flex-col gap-2 p-4.5">
          <div className="flex justify-between">
            <span className="lbl text-[#C9A14A]">Prochain samedi</span>
            <span className="text-[11px] font-bold text-[#F4C152]">
              {initial.isOpen ? 'EN COURS' : 'PROCHAIN'}
            </span>
          </div>
          <div className="font-display text-[26px] font-bold uppercase leading-none">
            {initial.nextPlan.eventName}
          </div>
          <div className="text-[12px] text-[#A3ADBF]">
            {initial.nextPlan.config?.mode === 'event_ranking' ? 'Mode classement' : 'Mode paris'} ·{' '}
            {initial.nextPlan.source === 'override' ? 'override MJ' : 'par rotation'}
          </div>
        </div>
        <div className="card-surface flex flex-col gap-2 p-4.5">
          <span className="lbl">État actuel</span>
          <div className="font-display text-[26px] font-bold leading-none">
            {initial.isOpen ? 'OUVERT' : initial.enabled ? 'PROGRAMMÉ' : 'DÉSACTIVÉ'}
          </div>
          <div className="text-[12px] text-[#A3ADBF]">
            {initial.modeSupportsSaturday ? 'Mode compatible avec les samedis' : 'Non actif sur ce mode de jeu'}
          </div>
        </div>
        <div className="card-surface flex flex-col gap-2 p-4.5">
          <span className="lbl">Dernier samedi clôturé</span>
          <div className="font-mono-code text-[20px] font-bold">
            {initial.nextPlan.lastCompletedDate ?? 'Aucun'}
          </div>
          <div className="text-[12px] text-[#A3ADBF]">Index de rotation : {initial.nextPlan.rotationIndex}</div>
        </div>
      </section>

      <section className="flex flex-col items-start gap-4 lg:flex-row">
        {/* Rotation + Override */}
        <div className="flex w-full flex-col gap-4 lg:w-[400px]">
          <div className="card-surface overflow-hidden">
            <div className="flex items-center justify-between border-b border-[#232B3A] px-5 py-4">
              <h2 className="m-0 text-[15px] font-semibold">Rotation automatique</h2>
              <span className="text-[12px] text-[#8A94A8]">jusqu’à 20 étapes</span>
            </div>
            <ol className="m-0 list-none p-3">
              {initial.registeredEvents.map((ev, idx) => (
                <li key={ev.id} className="flex items-center gap-3 border-b border-[#1A202C] px-2 py-2.5">
                  <span className="font-display w-5 text-[20px] font-bold text-[#8A94A8]">{idx + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold">{ev.name}</div>
                    <div className="text-[12px] text-[#8A94A8]">{ev.description}</div>
                  </div>
                  <span className="inline-flex h-6 items-center rounded-full bg-[#3DD68C]/12 px-2.5 text-[12px] font-semibold text-[#3DD68C]">
                    Disponible
                  </span>
                </li>
              ))}
              <li className="flex items-center gap-3 px-2 py-2.5 opacity-60">
                <span className="font-display w-5 text-[20px] font-bold text-[#8A94A8]">
                  {initial.registeredEvents.length + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-semibold">Quiz du samedi</div>
                  <div className="text-[12px] text-[#8A94A8]">Duel 1 contre 1 ou tous contre tous</div>
                </div>
                <span className="inline-flex h-6 items-center rounded-full border border-dashed border-[#4A5468] px-2.5 text-[12px] font-semibold text-[#A3ADBF]">
                  Bientôt
                </span>
              </li>
            </ol>
          </div>

          <div className="card-live flex flex-col gap-3 p-5">
            <h2 className="m-0 text-[15px] font-semibold">Override du prochain samedi</h2>
            <p className="m-0 text-[13px] leading-relaxed text-[#A3ADBF]">
              Remplace la rotation pour le prochain samedi uniquement. La rotation automatique reprend ensuite.
            </p>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="sat-override" className="text-[13px] font-semibold text-[#A3ADBF]">
                Événement
              </label>
              <select
                id="sat-override"
                value={overrideChoice}
                onChange={e => setOverrideChoice(e.target.value)}
                className="h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3 text-[14px] text-[#E8ECF4]"
              >
                <option value="rotation">Suivre la rotation</option>
                <option value="yoshi_bets">Course de Yoshis · paris</option>
                <option value="yoshi_ranking">Course de Yoshis · classement</option>
              </select>
            </div>
          </div>
        </div>

        {/* Yoshi Race Settings */}
        <div className="card-surface w-full min-w-0 flex-1 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#232B3A] px-5 py-4">
            <h2 className="m-0 text-[15px] font-semibold">Réglages · Course de Yoshis</h2>
            <div className="inline-flex rounded-[10px] border border-[#232B3A] bg-[#0A0D14] p-0.5">
              <button
                type="button"
                onClick={() => setYoshiCfg(c => ({ ...c, mode: 'bets' }))}
                className={`h-8.5 rounded-lg px-3.5 text-[13px] font-semibold ${
                  yoshiCfg.mode === 'bets' ? 'bg-[#E8ECF4] text-[#0A0D14]' : 'text-[#A3ADBF]'
                }`}
              >
                Paris
              </button>
              <button
                type="button"
                onClick={() => setYoshiCfg(c => ({ ...c, mode: 'event_ranking' }))}
                className={`h-8.5 rounded-lg px-3.5 text-[13px] font-semibold ${
                  yoshiCfg.mode === 'event_ranking' ? 'bg-[#E8ECF4] text-[#0A0D14]' : 'text-[#A3ADBF]'
                }`}
              >
                Classement
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-5 p-5">
            <div className={yoshiCfg.mode === 'bets' ? '' : 'opacity-50'}>
              <div className="lbl mb-2.5">Mise (mode paris)</div>
              <div className="grid grid-cols-3 gap-2.5">
                <div className="flex flex-col gap-1.5">
                  <label className="text-[12px] font-semibold text-[#A3ADBF]">Minimum</label>
                  <input
                    readOnly
                    value={minBet}
                    className="font-display h-11 rounded-[10px] border border-[#232B3A] bg-[#0D1119] px-3.5 text-[18px] font-bold text-[#8A94A8]"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="yoshi-max" className="text-[12px] font-semibold text-[#A3ADBF]">
                    Maximum
                  </label>
                  <input
                    id="yoshi-max"
                    type="number"
                    min={1}
                    max={1000}
                    value={yoshiCfg.maxBet}
                    onChange={e => setYoshiCfg(c => ({ ...c, maxBet: Math.max(1, Number(e.target.value) || 1) }))}
                    className="font-display h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[18px] font-bold text-[#E8ECF4]"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="yoshi-free" className="text-[12px] font-semibold text-[#A3ADBF]">
                    Offerte
                  </label>
                  <input
                    id="yoshi-free"
                    type="number"
                    min={0}
                    max={100}
                    value={yoshiCfg.freeBet}
                    onChange={e => setYoshiCfg(c => ({ ...c, freeBet: Math.max(0, Number(e.target.value) || 0) }))}
                    className="font-display h-11 rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3.5 text-[18px] font-bold text-[#E8ECF4]"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2.5 rounded-xl border border-[#1A202C] bg-[#0D1119] p-4">
              <div className="lbl">Ce que verront les joueurs</div>
              <div className="flex gap-2" aria-hidden="true">
                {[1, 2, 3, 4, 5].map(n => (
                  <span
                    key={n}
                    className={`font-display grid h-10 flex-1 place-items-center rounded-[10px] text-[20px] font-bold ${
                      n === 3
                        ? 'bg-[#45C8FF]/15 text-[#45C8FF] ring-1 ring-[#45C8FF]'
                        : 'bg-[#1E2533] text-[#E8ECF4]'
                    }`}
                  >
                    {n}
                  </span>
                ))}
              </div>
              <div className="text-[13px] text-[#A3ADBF]">
                {yoshiCfg.mode === 'bets'
                  ? `Mise de ${minBet} à ${yoshiCfg.maxBet} pièces (${yoshiCfg.freeBet} offertes). À ${formatHourFr(initial.planning.bets.closeHour)}, le pot est partagé entre les parieurs du gagnant.`
                  : `Choix gratuit d'un Yoshi. Podium : ${yoshiCfg.rankingRewards[0].pieces} / ${yoshiCfg.rankingRewards[1].pieces} / ${yoshiCfg.rankingRewards[2].pieces} pièces${superSamedi ? ' + 1 Étoile au 1er' : ''}.`}
              </div>
            </div>

            <div className={yoshiCfg.mode === 'event_ranking' ? '' : 'opacity-55'}>
              <div className="lbl mb-2.5">Mode classement · podium</div>
              <div className="grid grid-cols-3 gap-2.5">
                {(['1er', '2e', '3e'] as const).map((place, idx) => (
                  <div key={place} className="rounded-[10px] border border-[#2E3849] bg-[#0A0D14] p-2.5 text-center">
                    <div
                      className="text-[12px] font-semibold"
                      style={{ color: idx === 0 ? '#F4C152' : idx === 1 ? '#D5DBE6' : '#E0A273' }}
                    >
                      {place}
                    </div>
                    <input
                      type="number"
                      min={0}
                      max={500}
                      value={yoshiCfg.rankingRewards[idx]!.pieces}
                      onChange={e => {
                        const val = Math.max(0, Number(e.target.value) || 0);
                        setYoshiCfg(prev => {
                          const next = structuredClone(prev);
                          next.rankingRewards[idx]!.pieces = val;
                          return next;
                        });
                      }}
                      className="font-display mt-1 w-full bg-transparent text-center text-[24px] font-bold text-[#E8ECF4] focus:outline-none"
                    />
                  </div>
                ))}
              </div>
              <label className="mt-3 flex items-center gap-2.5 text-[14px]">
                <input
                  type="checkbox"
                  checked={superSamedi}
                  onChange={e => {
                    const checked = e.target.checked;
                    setYoshiCfg(prev => {
                      const next = structuredClone(prev);
                      next.rankingRewards[0].etoiles = checked ? 1 : 0;
                      return next;
                    });
                  }}
                  className="h-4.5 w-4.5 accent-[#F4C152]"
                />
                Super Samedi : une Étoile pour le 1er
              </label>
              <div className="mt-1.5 text-[12px] text-[#8A94A8]">Actif seulement en mode classement.</div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
