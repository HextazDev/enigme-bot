// Pure helpers of the season schedule UI (#85, lot C). No runtime import: also loaded by the bot test suite
// (test/web_season_schedule.test.js) through Node's TypeScript type stripping.
import type {
  AdminSeasonOptionsResponse,
  AdminSeasonSchedule,
  BuiltinSeasonPresetId,
  SeasonConfig,
  SeasonPresetId,
  SeasonScheduleFailure,
} from './types';

/** Reload delay once a launch countdown hits 0: the bot's schedule timer runs every minute (plus margin). */
export const SCHEDULE_ELAPSED_REFRESH_MS = 70_000;

const WALL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(k => Object.hasOwn(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** `true` as soon as the rules differ from the preset they were based on (the `preset` tag itself is ignored). */
export function isPresetModified(config: SeasonConfig, presetConfig: SeasonConfig): boolean {
  return !deepEqual({ ...config, preset: null }, { ...presetConfig, preset: null });
}

/** Value of a `datetime-local` field: Paris wall time `YYYY-MM-DDTHH:mm`, as the bot API accepts it. */
export function isWallTime(value: unknown): value is string {
  return typeof value === 'string' && WALL_TIME.test(value);
}

/** Paris wall time of an ISO instant (to prefill the field when editing a schedule); `''` if unreadable. */
export function parisWallTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Europe/Paris',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map(p => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Long countdown: « 2 j 14 h », then « 3 h 05 min », then « 12 min 30 s ». */
export function formatCountdownDays(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days} j ${hours} h`;
  if (hours > 0) return `${hours} h ${String(minutes).padStart(2, '0')} min`;
  return `${minutes} min ${String(seconds).padStart(2, '0')} s`;
}

const FAILURE_LABELS: Record<SeasonScheduleFailure, string> = {
  SEASON_ACTIVE: 'Une saison était encore en cours à l’heure dite : rien n’a été lancé ni arrêté.',
  OVERDUE: 'Le bot était hors ligne plus de 6 h après l’heure dite : le lancement a été abandonné.',
  INVALID_CONFIG: 'Le mode, la map, la variante ou les règles ne sont plus valides au moment du lancement.',
  ERROR: 'Erreur inattendue pendant le lancement : rien n’a été modifié (voir les logs du bot).',
};

export function scheduleFailureLabel(reason: SeasonScheduleFailure): string {
  return FAILURE_LABELS[reason];
}

const PRESET_NAMES: Record<Exclude<SeasonPresetId, 'custom'>, string> = { standard: 'Standard', turbo: 'Turbo', chaos: 'Chaos' };

/** Public label of the rules: the portal only receives the preset id (anti-spoil). */
export function publicRulesLabel(rules: SeasonPresetId): string {
  return rules === 'custom' ? 'Règles personnalisées' : `Preset ${PRESET_NAMES[rules]}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Config paths whose keys are free (one entry per item / Saturday event): any key, but every value a plain object. */
const FREE_KEY_MAPS = new Set(['items', 'saturday.eventConfigs']);

/** `true` when `got` has the same shape as `want`: same keys and kinds at every level, arrays of the same kind. */
function sameShape(got: unknown, want: unknown, path: string): boolean {
  if (Array.isArray(want)) {
    if (!Array.isArray(got)) return false;
    if (want.length === 0) return true;
    return got.every(value => sameShape(value, want[0], `${path}[]`));
  }
  if (isPlainObject(want)) {
    if (!isPlainObject(got)) return false;
    if (FREE_KEY_MAPS.has(path)) return Object.values(got).every(isPlainObject);
    const expected = Object.keys(want);
    if (Object.keys(got).length !== expected.length) return false;
    return expected.every(key => Object.hasOwn(got, key) && sameShape(got[key], want[key], path ? `${path}.${key}` : key));
  }
  return typeof got === typeof want;
}

/**
 * Customised rules restored from a client draft: kept only if they have the template's shape at every level (an
 * older draft or a tampered one is dropped, so the editor never reads a missing field). The bot still validates
 * every value on submit.
 */
export function restoreCustomConfig(raw: unknown, template: SeasonConfig): SeasonConfig | null {
  return sameShape(raw, template, '') ? (raw as SeasonConfig) : null;
}

export type ScheduleRegistry = Pick<AdminSeasonOptionsResponse, 'modes' | 'presets'>;

/** Registry names of a schedule target; raw ids when a deployment removed them (the launch then fails INVALID_CONFIG). */
export function scheduleSummary(schedule: AdminSeasonSchedule, registry: ScheduleRegistry) {
  const mode = registry.modes.find(m => m.id === schedule.modeId);
  const map = mode?.maps.find(m => m.id === schedule.mapId);
  const variant = mode?.variants.find(v => v.id === schedule.variantId);
  const config = schedule.seasonConfig;
  const preset = config ? registry.presets.find(p => p.id === config.preset) : undefined;
  const rules = !config
    ? 'Règles illisibles'
    : preset
      ? `${preset.emoji} ${preset.name} · ${config.season.maxTours} tours`
      : `Règles personnalisées · ${config.season.maxTours} tours`;
  return {
    mode: mode ? `${mode.emoji} ${mode.name}` : schedule.modeId,
    map: map ? `${map.name} · ${map.cases} cases` : schedule.mapId,
    variant: variant?.name ?? schedule.variantId,
    rules,
  };
}

/* ---------- Wizard draft (#85) ---------- */

export type LaunchMode = 'now' | 'schedule';

export interface SeasonDraft {
  step: number;
  modeId: string;
  variantId: string;
  mapId: string;
  presetId: BuiltinSeasonPresetId | '';
  /** Customised rules, `null` while the preset is used as is. */
  customConfig: SeasonConfig | null;
  launchMode: LaunchMode;
  /** Paris wall time `YYYY-MM-DDTHH:mm` of a scheduled launch. */
  startsAt: string;
  /** Pending schedule being edited, with its optimistic-concurrency token. */
  editing: { id: number; updatedAt: string } | null;
}

export const DRAFT_LAST_STEP = 3;

type DraftInput = Partial<Record<keyof SeasonDraft, unknown>>;

function isEditingToken(value: unknown): value is { id: number; updatedAt: string } {
  if (!isPlainObject(value)) return false;
  return typeof value.id === 'number' && Number.isSafeInteger(value.id) && value.id > 0 && typeof value.updatedAt === 'string';
}

/**
 * A complete draft from partial (restored or edited) values: the mode comes from `base.modeId` (else the first one),
 * and any id that no longer exists in the registry falls back to the first entry.
 */
export function draftDefaults(registry: ScheduleRegistry, base: DraftInput = {}): SeasonDraft {
  const mode = registry.modes.find(m => m.id === base.modeId) ?? registry.modes[0];
  const preset = registry.presets.find(p => p.id === base.presetId) ?? registry.presets[0];
  const step = typeof base.step === 'number' && Number.isInteger(base.step) && base.step >= 0 && base.step <= DRAFT_LAST_STEP ? base.step : 0;
  return {
    step,
    modeId: mode?.id ?? '',
    variantId: mode?.variants.find(v => v.id === base.variantId)?.id ?? mode?.variants[0]?.id ?? '',
    mapId: mode?.maps.find(m => m.id === base.mapId)?.id ?? mode?.maps[0]?.id ?? '',
    presetId: preset?.id ?? '',
    customConfig: preset ? restoreCustomConfig(base.customConfig, preset.config) : null,
    launchMode: base.launchMode === 'schedule' ? 'schedule' : 'now',
    startsAt: isWallTime(base.startsAt) ? base.startsAt : '',
    editing: isEditingToken(base.editing) ? { id: base.editing.id, updatedAt: base.editing.updatedAt } : null,
  };
}

/** Draft saved client-side (`sessionStorage`): `null` if absent, unreadable or for a mode no longer registered. */
export function parseStoredDraft(raw: string | null, registry: ScheduleRegistry): SeasonDraft | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed) || !registry.modes.some(m => m.id === parsed.modeId)) return null;
  return draftDefaults(registry, parsed);
}

/**
 * Draft that edits a pending schedule. Base preset: the stored one, else the closest by length, else the first; the
 * rules stay customised only if they differ from it. `replaced` lists the targets a deployment removed, swapped for
 * the first available one, so the MJ sees it before saving.
 */
export function draftFromSchedule(
  schedule: Pick<AdminSeasonSchedule, 'id' | 'modeId' | 'mapId' | 'variantId' | 'startsAt' | 'updatedAt' | 'seasonConfig'>,
  registry: ScheduleRegistry,
): { draft: SeasonDraft; replaced: string[] } {
  const config = schedule.seasonConfig;
  const preset =
    registry.presets.find(p => p.id === config?.preset) ??
    registry.presets.find(p => config !== null && p.config.season.maxTours === config.season.maxTours) ??
    registry.presets[0];
  const draft = draftDefaults(registry, {
    step: DRAFT_LAST_STEP,
    modeId: schedule.modeId,
    variantId: schedule.variantId,
    mapId: schedule.mapId,
    presetId: preset?.id,
    launchMode: 'schedule',
    startsAt: parisWallTime(schedule.startsAt),
    editing: { id: schedule.id, updatedAt: schedule.updatedAt },
  });
  draft.customConfig = config && preset && isPresetModified(config, preset.config) ? structuredClone(config) : null;

  const mode = registry.modes.find(m => m.id === draft.modeId);
  const replaced: string[] = [];
  if (mode && draft.modeId !== schedule.modeId) replaced.push(`Mode « ${schedule.modeId} » retiré : remplacé par ${mode.name}`);
  if (mode && draft.mapId !== schedule.mapId) {
    replaced.push(`Map « ${schedule.mapId} » retirée : remplacée par ${mode.maps.find(m => m.id === draft.mapId)?.name ?? draft.mapId}`);
  }
  if (mode && draft.variantId !== schedule.variantId) {
    replaced.push(`Variante « ${schedule.variantId} » retirée : remplacée par ${mode.variants.find(v => v.id === draft.variantId)?.name ?? draft.variantId}`);
  }
  return { draft, replaced };
}
