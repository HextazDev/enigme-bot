'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { AdminConfigResponse, BuiltinSeasonPresetId, GamePlanning, SeasonConfig } from '@/lib/types';
import {
  DuelSection,
  EventSpaceSection,
  EventsSection,
  HomestretchSection,
  ItemsSection,
  SeasonEconomySection,
} from '@/components/admin/season-config/SeasonConfigSections';

export function SeasonConfigClient({ initial }: { initial: AdminConfigResponse }) {
  const router = useRouter();
  const [cfg, setCfg] = useState<SeasonConfig>(() => structuredClone(initial.seasonConfig));
  const [planning, setPlanning] = useState<GamePlanning>(() => structuredClone(initial.planning));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const planningLocked = initial.enigmeStatus === 'active' || initial.saturdayOpen;

  function selectPreset(presetId: BuiltinSeasonPresetId) {
    const preset = initial.presets.find(p => p.id === presetId);
    if (!preset) return;
    setCfg(structuredClone(preset.config));
    setDirty(true);
    setFeedback(null);
  }

  function editConfig(next: SeasonConfig) {
    setCfg(next);
    setDirty(true);
  }

  function handleReset() {
    setCfg(structuredClone(initial.seasonConfig));
    setPlanning(structuredClone(initial.planning));
    setDirty(false);
    setFeedback(null);
  }

  async function handleSave() {
    setBusy(true);
    setFeedback(null);
    try {
      const body: Record<string, unknown> = { seasonConfig: cfg };
      if (!planningLocked) body.planning = planning;
      const res = await fetch('/api/admin/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as { seasonConfig?: SeasonConfig; planning?: GamePlanning; message?: string };
      if (!res.ok) throw new Error(data.message || 'Enregistrement impossible.');
      if (data.seasonConfig) setCfg(data.seasonConfig);
      if (data.planning) setPlanning(data.planning);
      setDirty(false);
      setFeedback({ kind: 'ok', text: 'Configuration enregistrée et appliquée au bot.' });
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
            {initial.seasonActive ? `Tour ${initial.tour} · ${initial.gameMode}` : 'Hors saison'}
          </div>
          <h1 className="font-display m-0 mt-1.5 text-[42px] font-bold leading-none">
            CONFIGURATION DE SAISON
          </h1>
        </div>
        <div className="flex items-center gap-2.5">
          <span className="text-[12px] text-[#8A94A8]">
            {dirty ? 'Modifications non enregistrées' : 'Aucune modification'}
          </span>
          <button
            type="button"
            disabled={!dirty || busy}
            onClick={handleReset}
            className="h-11 rounded-[10px] border border-[#2E3849] bg-[#171D29] px-4 text-[14px] font-semibold text-[#E8ECF4] disabled:opacity-40"
          >
            Annuler
          </button>
          <button
            type="button"
            disabled={!dirty || busy || !initial.seasonActive}
            onClick={handleSave}
            className="h-11 rounded-[10px] bg-[#45C8FF] px-5 text-[14px] font-semibold text-[#04121A] disabled:bg-[#232B3A] disabled:text-[#8A94A8]"
          >
            Enregistrer
          </button>
        </div>
      </div>

      {!initial.seasonActive ? (
        <div className="card-warn px-4 py-3 text-[13px] text-[#FFB547]">
          Aucune saison en cours : les règles de la prochaine saison se choisissent (et se personnalisent) dans{' '}
          <Link href="/admin/saison">Nouvelle saison</Link>, pour un lancement immédiat ou programmé.
        </div>
      ) : null}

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

      {/* Presets */}
      <section className="flex flex-col gap-2.5">
        <div className="text-[13px] font-semibold text-[#A3ADBF]">Preset</div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {initial.presets.map(preset => {
            const selected = cfg.preset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => selectPreset(preset.id)}
                className={`flex flex-col gap-2 rounded-[14px] border p-4 text-left transition-colors ${
                  selected
                    ? 'border-[#45C8FF] bg-[#0E1B25]'
                    : 'border-[#232B3A] bg-[#11161F] hover:border-[#2E3849]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-[18px] font-bold text-[#E8ECF4]">{preset.name}</span>
                  <span
                    className={`grid h-4.5 w-4.5 place-items-center rounded-full border-2 ${
                      selected ? 'border-[#45C8FF]' : 'border-[#4A5468]'
                    }`}
                  >
                    {selected ? <span className="h-2 w-2 rounded-full bg-[#45C8FF]" /> : null}
                  </span>
                </div>
                <p className="m-0 text-[12px] leading-relaxed text-[#A3ADBF]">{preset.description}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Main 2-column config grid */}
      <section className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
        <div className="flex flex-col gap-5">
          <SeasonEconomySection config={cfg} onChange={editConfig} />
          <EventsSection config={cfg} onChange={editConfig} />
          <HomestretchSection config={cfg} onChange={editConfig} />
          <EventSpaceSection config={cfg} onChange={editConfig} effects={initial.eventSpaceEffects} />
          <DuelSection config={cfg} onChange={editConfig} />
        </div>

        {/* Right column: Items + Planning */}
        <div className="flex flex-col gap-5">
          <ItemsSection config={cfg} onChange={editConfig} items={initial.items} />

          {/* Planning */}
          <div className="card-surface flex flex-col gap-3 p-5">
            <h2 className="m-0 text-[15px] font-semibold">Planning (heure de Paris)</h2>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {[
                { label: 'Rappel MP', val: planning.enigma.reminderHour, set: (h: number) => setPlanning(p => ({ ...p, enigma: { ...p.enigma, reminderHour: h } })) },
                { label: 'Publication', val: planning.enigma.publishHour, set: (h: number) => setPlanning(p => ({ ...p, enigma: { ...p.enigma, publishHour: h } })) },
                { label: 'Clôture', val: planning.enigma.closeHour, set: (h: number) => setPlanning(p => ({ ...p, enigma: { ...p.enigma, closeHour: h } })) },
                { label: 'Dimanche MN', val: planning.blackMarket.openHour, set: (h: number) => setPlanning(p => ({ ...p, blackMarket: { ...p.blackMarket, openHour: h } })) },
              ].map(slot => (
                <div key={slot.label} className="rounded-xl border border-[#232B3A] bg-[#0D1119] p-3">
                  <div className="text-[11px] text-[#8A94A8]">{slot.label}</div>
                  <div className="mt-1 flex items-baseline gap-1">
                    <input
                      type="number"
                      min={0}
                      max={23}
                      disabled={planningLocked}
                      value={slot.val}
                      onChange={e => {
                        const h = Number(e.target.value);
                        if (Number.isInteger(h) && h >= 0 && h <= 23) {
                          slot.set(h);
                          setDirty(true);
                        }
                      }}
                      className="font-mono-code w-12 rounded border border-[#2E3849] bg-[#0A0D14] px-1.5 py-0.5 text-[16px] font-bold text-[#E8ECF4] disabled:opacity-45"
                    />
                    <span className="font-mono-code text-[12px] text-[#8A94A8]">:00</span>
                  </div>
                </div>
              ))}
            </div>
            <div className="text-[12px] text-[#8A94A8]">
              {planningLocked
                ? 'Modification du planning verrouillée pendant une énigme active ou un événement du samedi ouvert.'
                : 'Modifiable hors énigme active et hors samedi ouvert. Les tâches planifiées sont réarmées à l’enregistrement.'}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
