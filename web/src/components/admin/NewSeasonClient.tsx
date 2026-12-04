'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import type {
  AdminSeasonOptionsResponse,
  AdminSeasonSchedule,
  AdminSeasonSchedulePreview,
  AdminSeasonScheduleResponse,
  AdminSeasonStartResponse,
  BuiltinSeasonPresetId,
  SeasonConfig,
} from '@/lib/types';
import { callAdminRoute } from '@/lib/admin-fetch';
import { formatParisDateTime } from '@/lib/format';
import { isPresetModified, isWallTime, parisWallTime, restoreCustomConfig } from '@/lib/season-schedule';
import { CalendarIcon, LockIcon, PencilIcon, PlayIcon, SlidersIcon } from '@/components/Icons';
import { ScheduleFailureBanner, ScheduledSeasonCard } from '@/components/admin/SeasonScheduleCards';
import { SeasonRulesEditor, type SeasonConfigCatalog } from '@/components/admin/season-config/SeasonConfigSections';

type Mode = AdminSeasonOptionsResponse['modes'][number];
type Preset = AdminSeasonOptionsResponse['presets'][number];
type LaunchMode = 'now' | 'schedule';

interface Draft {
  step: number;
  modeId: string;
  variantId: string;
  mapId: string;
  presetId: BuiltinSeasonPresetId | '';
  /** Customised rules (#85), `null` while the preset is used as is. */
  customConfig: SeasonConfig | null;
  launchMode: LaunchMode;
  /** Paris wall time `YYYY-MM-DDTHH:mm` of a scheduled launch. */
  startsAt: string;
  /** Pending schedule being edited, with its optimistic-concurrency token. */
  editing: { id: number; updatedAt: string } | null;
}

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; data: AdminSeasonSchedulePreview }
  | { status: 'error'; message: string };

const STORAGE_KEY = 'enigme-bo:new-season-draft';
const STEP_LABELS = ['Mode', 'Map', 'Règles', 'Lancement'] as const;
const LAST_STEP = STEP_LABELS.length - 1;

function isEditingToken(value: unknown): value is { id: number; updatedAt: string } {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return Number.isSafeInteger(v.id) && (v.id as number) > 0 && typeof v.updatedAt === 'string';
}

/** A complete draft from partial (restored or edited) values, dropping any id that no longer exists in the registry. */
function defaultsFor(mode: Mode | undefined, presets: Preset[], base: Partial<Record<keyof Draft, unknown>> = {}): Draft {
  const variantId = mode?.variants.find(v => v.id === base.variantId)?.id ?? mode?.variants[0]?.id ?? '';
  const mapId = mode?.maps.find(m => m.id === base.mapId)?.id ?? mode?.maps[0]?.id ?? '';
  const preset = presets.find(p => p.id === base.presetId) ?? presets[0];
  const step = typeof base.step === 'number' && Number.isInteger(base.step) && base.step >= 0 && base.step <= LAST_STEP ? base.step : 0;
  return {
    step,
    modeId: mode?.id ?? '',
    variantId,
    mapId,
    presetId: preset?.id ?? '',
    customConfig: preset ? restoreCustomConfig(base.customConfig, preset.config) : null,
    launchMode: base.launchMode === 'schedule' ? 'schedule' : 'now',
    startsAt: isWallTime(base.startsAt) ? base.startsAt : '',
    editing: isEditingToken(base.editing) ? { id: base.editing.id, updatedAt: base.editing.updatedAt } : null,
  };
}

/** Restore a draft saved client-side; anything unknown or malformed is dropped. */
function restoreDraft(options: AdminSeasonOptionsResponse): Draft | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Record<keyof Draft, unknown>>;
    const mode = options.modes.find(m => m.id === parsed.modeId);
    if (!mode) return null;
    return defaultsFor(mode, options.presets, parsed);
  } catch {
    return null;
  }
}

function clearStoredDraft() {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage disabled: nothing to clear.
  }
}

/** Draft that edits a pending schedule: base preset = the stored one, else the closest by length, else the first. */
function draftFromSchedule(schedule: AdminSeasonSchedule, options: AdminSeasonOptionsResponse): Draft {
  const mode = options.modes.find(m => m.id === schedule.modeId) ?? options.modes[0];
  const config = schedule.seasonConfig;
  const preset =
    options.presets.find(p => p.id === config?.preset) ??
    options.presets.find(p => config && p.config.season.maxTours === config.season.maxTours) ??
    options.presets[0];
  const draft = defaultsFor(mode, options.presets, {
    step: LAST_STEP,
    variantId: schedule.variantId,
    mapId: schedule.mapId,
    presetId: preset?.id,
    launchMode: 'schedule',
    startsAt: parisWallTime(schedule.startsAt),
    editing: { id: schedule.id, updatedAt: schedule.updatedAt },
  });
  draft.customConfig = config && preset && isPresetModified(config, preset.config) ? structuredClone(config) : null;
  return draft;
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

function Warning({ children }: { children: ReactNode }) {
  return <li className="rounded-[10px] border border-[#5A4318] bg-[#17130B] px-3 py-2 text-[13px] leading-relaxed text-[#FFB547]">{children}</li>;
}

export function NewSeasonClient({ initial, catalog }: { initial: AdminSeasonOptionsResponse; catalog: SeasonConfigCatalog | null }) {
  const router = useRouter();
  const { modes, presets } = initial;
  const [draft, setDraft] = useState<Draft>(() => defaultsFor(modes[0], presets));
  const [restored, setRestored] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lockedByServer, setLockedByServer] = useState(false);
  const [launched, setLaunched] = useState<AdminSeasonStartResponse | null>(null);
  const [preview, setPreview] = useState<PreviewState>({ status: 'idle' });

  const pending = initial.schedule?.status === 'programmee' ? initial.schedule : null;
  const failure = initial.schedule?.status === 'echouee' ? initial.schedule : null;
  const editing = draft.editing !== null && pending !== null && pending.id === draft.editing.id ? draft.editing : null;
  const showWizard = pending === null || editing !== null;
  const canLaunchNow = !initial.season.active && !lockedByServer && pending === null;
  const launchMode: LaunchMode = canLaunchNow ? draft.launchMode : 'schedule';

  // sessionStorage is only available after hydration.
  useEffect(() => {
    const saved = restoreDraft(initial);
    if (saved) setDraft(saved);
    setRestored(true);
    // Restore once: later refreshes of `initial` (router.refresh) must not overwrite the draft being edited.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!restored || launched) return;
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    } catch {
      // Storage disabled (private mode): the draft simply isn't kept across reloads.
    }
  }, [draft, restored, launched]);

  // The schedule being edited was launched, cancelled or failed meanwhile (other tab, minute timer): stop editing it.
  useEffect(() => {
    if (!restored || draft.editing === null || editing !== null) return;
    setDraft(d => ({ ...d, editing: null }));
    setNotice('La programmation que tu modifiais n’est plus en attente (lancée, annulée ou échouée entre-temps).');
  }, [restored, draft.editing, editing]);

  const mode = useMemo(() => modes.find(m => m.id === draft.modeId) ?? modes[0], [modes, draft.modeId]);
  const map = mode?.maps.find(m => m.id === draft.mapId);
  const variant = mode?.variants.find(v => v.id === draft.variantId);
  const preset = presets.find(p => p.id === draft.presetId);
  const modified = Boolean(draft.customConfig && preset && isPresetModified(draft.customConfig, preset.config));
  const rulesConfig = draft.customConfig ?? preset?.config;
  const maxTours = rulesConfig?.season.maxTours ?? null;
  const seasonProgress = initial.season.maxTours === null
    ? `tour ${initial.season.tour}`
    : `tour ${initial.season.tour}/${initial.season.maxTours}`;
  const lastStep = draft.step === LAST_STEP;
  const scheduleReady = launchMode === 'now' || isWallTime(draft.startsAt);
  const canSubmit = !busy && Boolean(mode && map && variant && preset) && scheduleReady;

  // Recap of the chosen date (first enigma, overlap, stock): debounced, read-only, warnings only.
  useEffect(() => {
    if (!showWizard || !lastStep || launchMode !== 'schedule' || !isWallTime(draft.startsAt)) {
      setPreview({ status: 'idle' });
      return;
    }
    const controller = new AbortController();
    setPreview({ status: 'loading' });
    const timer = setTimeout(async () => {
      const query = new URLSearchParams({ startsAt: draft.startsAt });
      if (maxTours !== null) query.set('maxTours', String(maxTours));
      const result = await callAdminRoute<AdminSeasonSchedulePreview>(`/api/admin/season/schedule/preview?${query}`, 'GET', undefined, controller.signal);
      if (controller.signal.aborted) return;
      setPreview(result.ok ? { status: 'ok', data: result.data } : { status: 'error', message: result.failure.message });
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [showWizard, lastStep, launchMode, draft.startsAt, maxTours]);

  function goTo(step: number) {
    setConfirming(false);
    setError(null);
    setDraft(d => ({ ...d, step }));
  }

  function pickMode(next: Mode) {
    setConfirming(false);
    setDraft(d => ({ ...defaultsFor(next, presets, { ...d, modeId: next.id }), customConfig: d.customConfig }));
  }

  /** A preset replaces any customisation (the editor restarts from it). */
  function pickPreset(next: Preset) {
    setDraft(d => ({ ...d, presetId: next.id, customConfig: d.customConfig ? structuredClone(next.config) : null }));
  }

  function startEditing() {
    if (!pending) return;
    setError(null);
    setNotice(null);
    setConfirming(false);
    setDraft(draftFromSchedule(pending, initial));
  }

  function stopEditing() {
    clearStoredDraft();
    setError(null);
    setDraft(defaultsFor(modes[0], presets));
  }

  async function handleSubmit() {
    if (!canSubmit || !mode || !map || !variant || !preset) return;
    // Only an immediate launch wipes the players: it alone needs a second click.
    if (launchMode === 'now' && !confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const target = { modeId: mode.id, variantId: variant.id, mapId: map.id };
    // An untouched customisation is sent as the preset id: the season keeps the preset's name.
    const seasonConfig = modified && draft.customConfig ? draft.customConfig : preset.id;

    if (launchMode === 'now') {
      const result = await callAdminRoute<AdminSeasonStartResponse>('/api/admin/season/start', 'POST', { ...target, seasonConfig });
      setBusy(false);
      setConfirming(false);
      if (!result.ok) {
        setError(result.failure.message);
        if (result.failure.code === 'SEASON_ACTIVE') setLockedByServer(true);
        if (result.failure.code === 'SCHEDULE_PENDING') router.refresh();
        return;
      }
      clearStoredDraft();
      setLaunched(result.data);
      router.refresh();
      return;
    }

    const body = { ...target, seasonConfig, startsAt: draft.startsAt };
    const result = editing
      ? await callAdminRoute<AdminSeasonScheduleResponse>(`/api/admin/season/schedule/${editing.id}`, 'PUT', { ...body, updatedAt: editing.updatedAt })
      : await callAdminRoute<AdminSeasonScheduleResponse>('/api/admin/season/schedule', 'POST', body);
    setBusy(false);
    if (!result.ok) {
      const { code, message } = result.failure;
      if (code === 'SCHEDULE_STALE') {
        // Never resend: the schedule changed (other tab) or is no longer pending. Reload it, the MJ edits again.
        setDraft(d => ({ ...d, editing: null }));
        setError('La programmation a changé entre-temps (autre onglet, lancement ou annulation) : la page est rechargée, vérifie la carte puis recommence.');
        router.refresh();
      } else {
        setError(message);
        if (code === 'SCHEDULE_EXISTS') router.refresh();
      }
      return;
    }
    clearStoredDraft();
    setDraft(defaultsFor(modes[0], presets));
    setNotice(
      `${editing ? 'Programmation modifiée' : 'Saison programmée'} pour le ${formatParisDateTime(result.data.schedule.startsAt)}.` +
        (result.data.schedule.announcedAt ? ' Le bot l’annonce sur Discord.' : ''),
    );
    router.refresh();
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
            {mode.emoji} {mode.name} · {map?.name ?? launched.mapId} ·{' '}
            {launched.preset === 'custom' ? 'règles personnalisées' : `preset ${launched.preset}`} ({launched.maxTours} tours).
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

  const rulesLabel = !preset
    ? '—'
    : modified
      ? `Personnalisées (base ${preset.name}) · ${maxTours} tours`
      : `${preset.emoji} ${preset.name} · ${preset.config.season.maxTours} tours`;
  const recap = [
    { k: 'Mode', v: `${mode.emoji} ${mode.name}`, step: 0 },
    { k: 'Map', v: map ? `${map.name} · ${map.cases} cases` : '—', step: 1 },
    { k: 'Variante', v: variant?.name ?? '—', step: 1 },
    { k: 'Règles', v: rulesLabel, step: 2 },
  ];

  const submitLabel = busy
    ? launchMode === 'now' ? 'Lancement…' : 'Enregistrement…'
    : launchMode === 'now'
      ? confirming ? 'Confirmer le lancement' : 'Lancer la saison'
      : editing ? 'Enregistrer la modification' : 'Programmer la saison';

  return (
    <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-5 pb-24 lg:pb-0">
      <div className="flex flex-col gap-1">
        <div className="lbl">Back-office</div>
        <h1 className="font-display m-0 text-[36px] font-bold leading-none sm:text-[44px]">NOUVELLE SAISON</h1>
      </div>

      {failure ? <ScheduleFailureBanner schedule={failure} /> : null}

      {notice ? (
        <div role="status" className="rounded-xl border border-[#3DD68C]/40 bg-[#3DD68C]/10 px-4 py-3 text-[13px] text-[#3DD68C]">{notice}</div>
      ) : null}

      {pending ? (
        <ScheduledSeasonCard schedule={pending} registry={initial} serverTime={initial.serverTime} onEdit={startEditing} editing={editing !== null} />
      ) : null}

      {pending && !editing ? (
        <p className="m-0 text-[13px] text-[#8A94A8]">
          Une seule saison peut être programmée à la fois, et le lancement immédiat est bloqué tant qu’elle est en attente : modifie-la ou annule-la.
        </p>
      ) : null}

      {!showWizard ? (
        error ? <div role="alert" className="rounded-[10px] border border-[#6A3030] bg-[#160E10] px-3 py-2 text-[13px] text-[#FF8A8A]">{error}</div> : null
      ) : (
        <>
          {editing ? (
            <div className="card-live flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[14px]">
              <span className="flex items-center gap-2 font-semibold text-[#45C8FF]"><PencilIcon size={15} /> Modification de la saison programmée</span>
              <button type="button" onClick={stopEditing} disabled={busy} className="text-[13px] font-semibold text-[#A3ADBF] disabled:opacity-50">
                Abandonner la modification
              </button>
            </div>
          ) : null}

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

          {initial.season.active && !editing ? (
            <div className="card-warn flex items-start gap-3 p-4 text-[14px] text-[#F4C152]">
              <CalendarIcon size={18} className="mt-0.5 flex-none" />
              <span>
                Saison en cours ({seasonProgress}) : le lancement immédiat se débloque à sa fin, mais tu peux déjà programmer la suivante.{' '}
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
            <section className="flex flex-col gap-4">
              <div className="flex flex-col gap-3">
                <h2 className="m-0 text-[18px] font-semibold">{mode.hasStars ? 'Quel preset de règles ?' : 'Quel rythme de saison ?'}</h2>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                  {presets.map(p => (
                    <button key={p.id} type="button" onClick={() => pickPreset(p)} className={cardClass(p.id === draft.presetId)} aria-pressed={p.id === draft.presetId}>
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
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {draft.customConfig === null ? (
                  <button
                    type="button"
                    onClick={() => preset && setDraft(d => ({ ...d, customConfig: structuredClone(preset.config) }))}
                    disabled={!catalog || !preset}
                    className="inline-flex h-11 items-center gap-2 rounded-[10px] border border-[#2E3849] bg-[#171D29] px-4 text-[14px] font-semibold text-[#E8ECF4] disabled:opacity-45"
                  >
                    <SlidersIcon size={16} /> Personnaliser les règles
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setDraft(d => ({ ...d, customConfig: null }))}
                    className="h-11 rounded-[10px] border border-[#2E3849] bg-[#171D29] px-4 text-[14px] font-semibold text-[#E8ECF4]"
                  >
                    Revenir au preset {preset?.name}
                  </button>
                )}
                {modified ? (
                  <span className="inline-flex h-7 items-center rounded-full bg-[#FFB547]/12 px-3 text-[12px] font-semibold text-[#FFB547]">Preset modifié</span>
                ) : null}
                <span className="text-[12px] text-[#8A94A8]">
                  {!catalog
                    ? 'Personnalisation indisponible (catalogue d’objets illisible) : le preset reste utilisable.'
                    : draft.customConfig
                      ? 'Choisir un autre preset repart de ses valeurs. Le planning reste dans Configuration de saison.'
                      : 'Ajuste chaque règle avant le lancement, sans attendre le premier tour.'}
                </span>
              </div>

              {draft.customConfig && catalog ? (
                <SeasonRulesEditor config={draft.customConfig} onChange={next => setDraft(d => ({ ...d, customConfig: next }))} catalog={catalog} />
              ) : null}
            </section>
          ) : null}

          {lastStep ? (
            <section className="flex flex-col gap-4">
              <div className="flex flex-col gap-3">
                <h2 className="m-0 text-[18px] font-semibold">Quand lancer la saison ?</h2>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => { setConfirming(false); setDraft(d => ({ ...d, launchMode: 'now' })); }}
                    disabled={!canLaunchNow}
                    className={`${cardClass(launchMode === 'now')} disabled:cursor-not-allowed disabled:opacity-50`}
                    aria-pressed={launchMode === 'now'}
                  >
                    <div className="flex w-full items-center justify-between gap-3">
                      <span className="flex items-center gap-2 text-[16px] font-semibold">
                        {canLaunchNow ? <PlayIcon size={16} /> : <LockIcon size={16} />} Lancer maintenant
                      </span>
                      <Radio on={launchMode === 'now'} />
                    </div>
                    <span className="text-[13px] leading-relaxed text-[#A3ADBF]">
                      {canLaunchNow
                        ? 'Les joueurs repartent de zéro tout de suite.'
                        : pending
                          ? 'Bloqué tant qu’une saison est programmée.'
                          : initial.season.active
                            ? `Bloqué : saison en cours (${seasonProgress}).`
                            : 'Bloqué : une saison vient d’être lancée ailleurs.'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => { setConfirming(false); setDraft(d => ({ ...d, launchMode: 'schedule' })); }}
                    className={cardClass(launchMode === 'schedule')}
                    aria-pressed={launchMode === 'schedule'}
                  >
                    <div className="flex w-full items-center justify-between gap-3">
                      <span className="flex items-center gap-2 text-[16px] font-semibold"><CalendarIcon size={16} /> Programmer</span>
                      <Radio on={launchMode === 'schedule'} />
                    </div>
                    <span className="text-[13px] leading-relaxed text-[#A3ADBF]">
                      Le bot lance la saison seul à l’heure dite, l’annonce dès maintenant et rappelle la veille.
                    </span>
                  </button>
                </div>
              </div>

              {launchMode === 'schedule' ? (
                <label className="flex flex-col gap-1.5">
                  <span className="text-[13px] font-semibold text-[#A3ADBF]">Date et heure de lancement (heure de Paris)</span>
                  <input
                    type="datetime-local"
                    step={60}
                    value={draft.startsAt}
                    onChange={e => setDraft(d => ({ ...d, startsAt: e.target.value }))}
                    className="font-mono-code h-12 w-full max-w-[320px] rounded-[10px] border border-[#2E3849] bg-[#0A0D14] px-3 text-[16px] text-[#E8ECF4] [color-scheme:dark]"
                  />
                  <span className="text-[12px] text-[#8A94A8]">Au moins 5 minutes à l’avance, au plus 90 jours.</span>
                </label>
              ) : null}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.3fr_1fr]">
                <div className="card-surface flex flex-col p-5">
                  <h2 className="m-0 mb-2 text-[15px] font-semibold">Récapitulatif</h2>
                  {recap.map(r => (
                    <div key={r.k} className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2.5 last:border-b-0">
                      <span className="text-[12px] text-[#8A94A8]">{r.k}</span>
                      <span className="flex items-center gap-3">
                        <span className="text-right text-[14px] font-semibold">{r.v}</span>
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

                {launchMode === 'now' ? (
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
                ) : (
                  <div className="card-surface flex flex-col gap-3 p-5" aria-live="polite">
                    <h2 className="m-0 text-[15px] font-semibold">Lancement programmé</h2>
                    {!isWallTime(draft.startsAt) ? (
                      <p className="m-0 text-[13px] text-[#8A94A8]">Choisis une date et une heure pour voir quand tombera la première énigme.</p>
                    ) : preview.status === 'loading' || preview.status === 'idle' ? (
                      <p className="m-0 text-[13px] text-[#8A94A8]">Calcul du calendrier…</p>
                    ) : preview.status === 'error' ? (
                      <p className="m-0 text-[13px] text-[#FF8A8A]">{preview.message}</p>
                    ) : (
                      <>
                        <dl className="m-0 flex flex-col">
                          <div className="flex items-center justify-between gap-3 border-b border-[#1A202C] py-2">
                            <dt className="text-[12px] text-[#8A94A8]">Lancement</dt>
                            <dd className="m-0 text-right text-[14px] font-semibold">{formatParisDateTime(preview.data.startsAt)}</dd>
                          </div>
                          <div className="flex items-center justify-between gap-3 py-2">
                            <dt className="text-[12px] text-[#8A94A8]">1re énigme</dt>
                            <dd className="m-0 text-right text-[14px] font-semibold">{formatParisDateTime(preview.data.firstEnigmaAt)}</dd>
                          </div>
                        </dl>
                        <ul className="m-0 flex list-none flex-col gap-2 p-0">
                          {!preview.data.firstEnigmaSameDay ? (
                            <Warning>Pas d’énigme le jour même à cette heure (publication passée ou jour sans énigme) : la saison attend au tour 0 jusqu’à la première énigme.</Warning>
                          ) : null}
                          {preview.data.overlapsCurrentSeason ? (
                            <Warning>
                              {preview.data.currentSeasonEnd
                                ? `La saison en cours devrait finir le ${formatParisDateTime(preview.data.currentSeasonEnd)}, après cette date : si elle n’est pas terminée, le lancement échouera (aucune fin forcée).`
                                : 'La fin de la saison en cours n’est pas calculable : si elle n’est pas terminée à cette date, le lancement échouera.'}
                            </Warning>
                          ) : null}
                          {preview.data.stockShort ? (
                            <Warning>
                              Stock d’énigmes insuffisant : {preview.data.enigmaStockForSeason} disponible{preview.data.enigmaStockForSeason > 1 ? 's' : ''} pour {maxTours} tours.{' '}
                              <Link href="/admin/enigmes">Compléter la banque</Link>
                            </Warning>
                          ) : null}
                        </ul>
                      </>
                    )}
                  </div>
                )}
              </div>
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
                onClick={handleSubmit}
                disabled={!canSubmit}
                className="inline-flex items-center gap-2 rounded-[10px] bg-[#45C8FF] px-4 py-2.5 text-[14px] font-semibold text-[#0A0D14] disabled:opacity-60"
              >
                {submitLabel}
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
        </>
      )}
    </div>
  );
}
