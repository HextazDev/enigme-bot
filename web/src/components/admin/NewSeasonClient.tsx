'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import type { AdminSeasonOptionsResponse, AdminSeasonStartResponse } from '@/lib/types';
import { LockIcon, PencilIcon } from '@/components/Icons';

type Mode = AdminSeasonOptionsResponse['modes'][number];
type Preset = AdminSeasonOptionsResponse['presets'][number];

interface Draft {
  step: number;
  modeId: string;
  variantId: string;
  mapId: string;
  presetId: string;
}

const STORAGE_KEY = 'enigme-bo:new-season-draft';
const STEP_LABELS = ['Mode', 'Map', 'Règles', 'Lancement'] as const;

function defaultsFor(mode: Mode | undefined, presets: Preset[], base: Partial<Draft> = {}): Draft {
  const variantId = mode?.variants.some(v => v.id === base.variantId) ? base.variantId! : (mode?.variants[0]?.id ?? '');
  const mapId = mode?.maps.some(m => m.id === base.mapId) ? base.mapId! : (mode?.maps[0]?.id ?? '');
  const presetId = presets.some(p => p.id === base.presetId) ? base.presetId! : (presets[0]?.id ?? '');
  const step = typeof base.step === 'number' && base.step >= 0 && base.step < STEP_LABELS.length ? base.step : 0;
  return { step, modeId: mode?.id ?? '', variantId, mapId, presetId };
}

/** Restore a draft saved client-side, dropping any id that no longer exists in the bot registry. */
function restoreDraft(options: AdminSeasonOptionsResponse): Draft | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Draft>;
    const mode = options.modes.find(m => m.id === parsed.modeId);
    if (!mode) return null;
    return defaultsFor(mode, options.presets, parsed);
  } catch {
    return null;
  }
}

function mapPreviewSrc(modeId: string, mapId: string): string {
  return `/api/admin/season/maps/${encodeURIComponent(modeId)}/${encodeURIComponent(mapId)}`;
}

function presetFacts(preset: Preset, hasStars: boolean): Array<{ k: string; v: string }> {
  const { season, economy } = preset.config;
  if (hasStars) {
    return [
      { k: 'Durée', v: `${season.maxTours} tours` },
      { k: 'Étoile', v: `${economy.starPrice} pièces` },
      { k: 'Inventaire', v: `${economy.inventoryLimit} objet${economy.inventoryLimit > 1 ? 's' : ''}` },
    ];
  }
  return [
    { k: 'Limite', v: `${season.maxTours} tours` },
    { k: 'Fantôme après', v: `${season.ghostAfterDays} tour${season.ghostAfterDays > 1 ? 's' : ''}` },
    { k: 'Fin', v: 'Dragon vaincu' },
  ];
}

function modeFacts(mode: Mode): string[] {
  const cases = [...new Set(mode.maps.map(m => m.cases))].sort((a, b) => a - b);
  return [
    `${mode.maps.length} map${mode.maps.length > 1 ? 's' : ''}`,
    `${cases.join(' / ')} cases`,
    mode.hasStars ? 'Étoiles et pièces' : 'Course au Dragon',
  ];
}

function Radio({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`h-[22px] w-[22px] flex-none rounded-full ${on ? 'border-[6px] border-[#45C8FF] bg-[#0A0D14]' : 'border-2 border-[#4A5468]'}`}
    />
  );
}

function cardClass(on: boolean): string {
  return `flex flex-col items-start gap-3 rounded-2xl p-5 text-left transition-colors ${
    on ? 'border border-[#45C8FF] bg-[#45C8FF]/[0.06]' : 'border border-[#232B3A] bg-[#11161F] hover:border-[#3A4558]'
  }`;
}

export function NewSeasonClient({ initial }: { initial: AdminSeasonOptionsResponse }) {
  const router = useRouter();
  const { modes, presets } = initial;
  const [draft, setDraft] = useState<Draft>(() => defaultsFor(modes[0], presets));
  const [restored, setRestored] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lockedByServer, setLockedByServer] = useState(false);
  const [launched, setLaunched] = useState<AdminSeasonStartResponse | null>(null);

  // sessionStorage is only available after hydration.
  useEffect(() => {
    const saved = restoreDraft(initial);
    if (saved) setDraft(saved);
    setRestored(true);
  }, [initial]);

  useEffect(() => {
    if (!restored || launched) return;
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    } catch {
      // Storage disabled (private mode): the draft simply isn't kept across reloads.
    }
  }, [draft, restored, launched]);

  const mode = useMemo(() => modes.find(m => m.id === draft.modeId) ?? modes[0], [modes, draft.modeId]);
  const map = mode?.maps.find(m => m.id === draft.mapId);
  const variant = mode?.variants.find(v => v.id === draft.variantId);
  const preset = presets.find(p => p.id === draft.presetId);
  const locked = initial.season.active || lockedByServer;
  const seasonProgress = initial.season.maxTours === null
    ? `tour ${initial.season.tour}`
    : `tour ${initial.season.tour}/${initial.season.maxTours}`;
  const lastStep = draft.step === STEP_LABELS.length - 1;
  const canLaunch = !locked && !busy && Boolean(mode && map && variant && preset);

  function goTo(step: number) {
    setConfirming(false);
    setError(null);
    setDraft(d => ({ ...d, step }));
  }

  function pickMode(next: Mode) {
    setConfirming(false);
    setDraft(d => defaultsFor(next, presets, { ...d, modeId: next.id }));
  }

  async function handleLaunch() {
    if (!canLaunch || !mode || !map || !variant || !preset) return;
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/season/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modeId: mode.id, variantId: variant.id, mapId: map.id, presetId: preset.id }),
      });
      // A proxy error page (502/504) is not JSON: keep a readable message instead of a SyntaxError.
      const data = (await res.json().catch(() => ({}))) as AdminSeasonStartResponse & { error?: string; message?: string };
      if (!res.ok) {
        if (data.error === 'SEASON_ACTIVE') setLockedByServer(true);
        throw new Error(data.message || `Impossible de lancer la saison (HTTP ${res.status}).`);
      }
      try {
        window.sessionStorage.removeItem(STORAGE_KEY);
      } catch {
        // Storage disabled: nothing to clear.
      }
      setLaunched(data);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur inattendue.');
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (!mode) {
    return (
      <div className="card-danger p-6 text-[14px] text-[#FF8A8A]">Aucun mode de jeu n&apos;est enregistré sur le bot.</div>
    );
  }

  if (launched) {
    return (
      <div className="mx-auto flex w-full max-w-[880px] flex-col gap-5">
        <div className="lbl">Nouvelle saison</div>
        <div className="card-live flex flex-col gap-3 p-7">
          <h1 className="font-display m-0 text-[40px] font-bold leading-none">SAISON LANCÉE.</h1>
          <p className="m-0 text-[15px] leading-relaxed text-[#A3ADBF]">
            {mode.emoji} {mode.name} · {map?.name ?? launched.mapId} · preset {launched.preset} ({launched.maxTours} tours).
            {launched.star !== null ? ` L'Étoile a atterri sur la case ${launched.star}.` : ''} Le bot annonce la saison sur Discord.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Link href="/admin" className="rounded-[10px] bg-[#45C8FF] px-4 py-2.5 text-[14px] font-semibold text-[#0A0D14] no-underline">
              Aller à la Supervision
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const recap = [
    { k: 'Mode', v: `${mode.emoji} ${mode.name}`, step: 0 },
    { k: 'Map', v: map ? `${map.name} · ${map.cases} cases` : '—', step: 1 },
    { k: 'Variante', v: variant?.name ?? '—', step: 1 },
    { k: mode.hasStars ? 'Preset' : 'Rythme', v: preset ? `${preset.emoji} ${preset.name} · ${preset.config.season.maxTours} tours` : '—', step: 2 },
  ];

  return (
    <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-5 pb-24 lg:pb-0">
      <div className="flex flex-col gap-1">
        <div className="lbl">Back-office</div>
        <h1 className="font-display m-0 text-[36px] font-bold leading-none sm:text-[44px]">NOUVELLE SAISON</h1>
      </div>

      <nav aria-label="Étapes" className="grid grid-cols-4 gap-2">
        {STEP_LABELS.map((label, i) => {
          const current = i === draft.step;
          return (
            <button
              key={label}
              type="button"
              onClick={() => goTo(i)}
              aria-current={current ? 'step' : undefined}
              className={`flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2.5 text-left ${
                current ? 'border-[#45C8FF] bg-[#45C8FF]/[0.06]' : 'border-[#232B3A] bg-[#11161F]'
              }`}
            >
              <span className={`font-mono-code text-[11px] ${current ? 'text-[#45C8FF]' : 'text-[#8A94A8]'}`}>0{i + 1}</span>
              <span className="text-[13px] font-semibold sm:text-[14px]">{label}</span>
            </button>
          );
        })}
      </nav>

      {locked ? (
        <div className="card-warn flex items-start gap-3 p-4 text-[14px] text-[#F4C152]">
          <LockIcon size={18} className="mt-0.5 flex-none" />
          <span>
            {initial.season.active
              ? `Saison en cours (${seasonProgress}) : tu peux préparer la suivante, le lancement se débloque à sa fin.`
              : 'Une saison vient d’être lancée ailleurs : le lancement est verrouillé.'}{' '}
            <Link href="/admin">Aller à la Supervision</Link>
          </span>
        </div>
      ) : null}

      {draft.step === 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-[18px] font-semibold">Quel mode de jeu ?</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {modes.map(m => (
              <button key={m.id} type="button" onClick={() => pickMode(m)} className={cardClass(m.id === mode.id)} aria-pressed={m.id === mode.id}>
                <div className="flex w-full items-center justify-between gap-3">
                  <span className="text-[17px] font-semibold">{m.emoji} {m.name}</span>
                  <Radio on={m.id === mode.id} />
                </div>
                <p className="m-0 text-[13px] leading-relaxed text-[#A3ADBF]">{m.description}</p>
                <div className="flex flex-wrap gap-2">
                  {modeFacts(m).map(f => (
                    <span key={f} className="rounded-full border border-[#232B3A] px-2.5 py-1 text-[12px] text-[#A3ADBF]">{f}</span>
                  ))}
                </div>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {draft.step === 1 ? (
        <section className="flex flex-col gap-5">
          <div className="flex flex-col gap-3">
            <h2 className="m-0 text-[18px] font-semibold">Sur quelle map ? <span className="text-[#8A94A8]">· {mode.name}</span></h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {mode.maps.map(m => (
                <button key={m.id} type="button" onClick={() => setDraft(d => ({ ...d, mapId: m.id }))} className={cardClass(m.id === draft.mapId)} aria-pressed={m.id === draft.mapId}>
                  <img src={mapPreviewSrc(mode.id, m.id)} alt={`Aperçu de la map ${m.name}`} className="aspect-video w-full rounded-xl border border-[#232B3A] bg-[#0D1119] object-cover" loading="lazy" />
                  <div className="flex w-full items-center justify-between gap-3">
                    <span className="text-[16px] font-semibold">{m.name}</span>
                    <Radio on={m.id === draft.mapId} />
                  </div>
                  <span className="text-[13px] text-[#A3ADBF]">{m.cases} cases</span>
                </button>
              ))}
              <div className="flex flex-col justify-center gap-1 rounded-2xl border border-dashed border-[#232B3A] p-5">
                <span className="text-[14px] font-semibold text-[#A3ADBF]">Autres maps</span>
                <span className="text-[13px] text-[#8A94A8]">Une nouvelle map apparaît ici dès qu&apos;elle est ajoutée au code du mode.</span>
              </div>
            </div>
          </div>
          <div className="flex flex-col gap-3">
            <h2 className="m-0 text-[16px] font-semibold">Variante</h2>
            <div className="flex flex-wrap gap-3">
              {mode.variants.map(v => (
                <button key={v.id} type="button" onClick={() => setDraft(d => ({ ...d, variantId: v.id }))} className={`${cardClass(v.id === draft.variantId)} min-w-[200px] flex-row items-center`} aria-pressed={v.id === draft.variantId}>
                  <Radio on={v.id === draft.variantId} />
                  <span className="text-[14px] font-semibold">{v.name}</span>
                </button>
              ))}
            </div>
            {mode.variants.length === 1 ? <p className="m-0 text-[12px] text-[#8A94A8]">Seule variante disponible pour ce mode.</p> : null}
          </div>
        </section>
      ) : null}

      {draft.step === 2 ? (
        <section className="flex flex-col gap-3">
          <h2 className="m-0 text-[18px] font-semibold">{mode.hasStars ? 'Quel preset de règles ?' : 'Quel rythme de saison ?'}</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {presets.map(p => (
              <button key={p.id} type="button" onClick={() => setDraft(d => ({ ...d, presetId: p.id }))} className={cardClass(p.id === draft.presetId)} aria-pressed={p.id === draft.presetId}>
                <div className="flex w-full items-center justify-between gap-3">
                  <span className="text-[16px] font-semibold">{p.emoji} {p.name}</span>
                  <Radio on={p.id === draft.presetId} />
                </div>
                {mode.hasStars ? <p className="m-0 text-[13px] leading-relaxed text-[#A3ADBF]">{p.description}</p> : null}
                <dl className="m-0 flex w-full flex-col">
                  {presetFacts(p, mode.hasStars).map(f => (
                    <div key={f.k} className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2 last:border-b-0">
                      <dt className="text-[12px] text-[#8A94A8]">{f.k}</dt>
                      <dd className="m-0 text-[13px] font-semibold">{f.v}</dd>
                    </div>
                  ))}
                </dl>
              </button>
            ))}
          </div>
          <p className="m-0 text-[12px] text-[#8A94A8]">Tu pourras tout ajuster ensuite dans Configuration de saison.</p>
        </section>
      ) : null}

      {lastStep ? (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-[1.3fr_1fr]">
          <div className="card-surface flex flex-col p-5">
            <h2 className="m-0 mb-2 text-[15px] font-semibold">Récapitulatif</h2>
            {recap.map(r => (
              <div key={r.k} className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2.5 last:border-b-0">
                <span className="text-[12px] text-[#8A94A8]">{r.k}</span>
                <span className="flex items-center gap-3">
                  <span className="text-[14px] font-semibold">{r.v}</span>
                  <button type="button" onClick={() => goTo(r.step)} className="inline-flex items-center gap-1 text-[12px] text-[#45C8FF]">
                    <PencilIcon size={13} /> Modifier
                  </button>
                </span>
              </div>
            ))}
            {mode.hasStars ? (
              <p className="m-0 pt-3 text-[12px] text-[#8A94A8]">L&apos;Étoile et les 4 blocs cachés sont tirés au hasard au lancement.</p>
            ) : null}
          </div>
          {locked ? (
            <div className="card-warn flex flex-col gap-2 p-5">
              <h2 className="m-0 flex items-center gap-2 text-[15px] font-semibold text-[#F4C152]"><LockIcon size={16} /> Lancement verrouillé</h2>
              <p className="m-0 text-[13px] leading-relaxed text-[#A3ADBF]">
                {initial.season.active
                  ? `Une saison est en cours (${seasonProgress}). On ne change ni de mode ni de map pendant une saison.`
                  : 'Une saison a été lancée entre-temps. On ne change ni de mode ni de map pendant une saison.'}
              </p>
              <p className="m-0 text-[13px] leading-relaxed text-[#A3ADBF]">
                Ta préparation est gardée. Le bouton se débloque dès que la saison se termine, au dernier tour ou depuis la Supervision, et son podium part au Hall of Fame.
              </p>
              <Link href="/admin" className="text-[13px] font-semibold">Aller à la Supervision</Link>
            </div>
          ) : (
            <div className="card-live flex flex-col gap-2 p-5">
              <h2 className="m-0 text-[15px] font-semibold text-[#45C8FF]">Prêt à lancer</h2>
              <p className="m-0 text-[13px] leading-relaxed text-[#A3ADBF]">
                Aucune saison en cours. Les joueurs repartent de zéro et le bot annonce la nouvelle saison sur Discord.
              </p>
              {confirming ? (
                <p className="m-0 text-[13px] font-semibold text-[#F4C152]">
                  Confirme : tous les joueurs inscrits seront supprimés et les scores remis à zéro.
                </p>
              ) : null}
            </div>
          )}
        </section>
      ) : null}

      {error ? (
        <div role="alert" className="rounded-[10px] border border-[#6A3030] bg-[#160E10] px-3 py-2 text-[13px] text-[#FF8A8A]">{error}</div>
      ) : null}

      <div className="fixed inset-x-0 bottom-0 z-10 flex items-center justify-between gap-3 border-t border-[#1A202C] bg-[#0A0D14]/95 px-5 py-3 lg:static lg:border-0 lg:bg-transparent lg:px-0 lg:py-0">
        <button
          type="button"
          onClick={() => goTo(Math.max(0, draft.step - 1))}
          disabled={draft.step === 0 || busy}
          className="rounded-[10px] border border-[#232B3A] px-4 py-2.5 text-[14px] font-semibold text-[#A3ADBF] disabled:opacity-40"
        >
          Retour
        </button>
        {lastStep ? (
          <button
            type="button"
            onClick={handleLaunch}
            disabled={!canLaunch}
            className={`inline-flex items-center gap-2 rounded-[10px] px-4 py-2.5 text-[14px] font-semibold ${
              locked ? 'cursor-not-allowed border border-[#232B3A] text-[#8A94A8]' : 'bg-[#45C8FF] text-[#0A0D14] disabled:opacity-60'
            }`}
          >
            {locked ? (
              <><LockIcon size={14} /> Verrouillé · saison en cours</>
            ) : busy ? 'Lancement…' : confirming ? 'Confirmer le lancement' : 'Lancer la saison'}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => goTo(draft.step + 1)}
            className="rounded-[10px] bg-[#45C8FF] px-4 py-2.5 text-[14px] font-semibold text-[#0A0D14]"
          >
            Suivant · {STEP_LABELS[draft.step + 1]}
          </button>
        )}
      </div>
    </div>
  );
}
