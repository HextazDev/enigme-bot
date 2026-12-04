// Pure helpers of the season schedule UI (#85, lot C). No runtime import: also loaded by the bot test suite
// (test/web_season_schedule.test.js) through Node's TypeScript type stripping.
import type { AdminSeasonOptionsResponse, AdminSeasonSchedule, SeasonConfig, SeasonPresetId, SeasonScheduleFailure } from './types';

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

/**
 * Customised rules restored from a client draft: kept only if they have exactly the template's sections with the
 * same kinds (an older draft or a tampered one is dropped). The bot still validates every value on submit.
 */
export function restoreCustomConfig(raw: unknown, template: SeasonConfig): SeasonConfig | null {
  if (!isPlainObject(raw)) return null;
  const expected = Object.keys(template);
  if (Object.keys(raw).length !== expected.length) return null;
  for (const key of expected) {
    if (!Object.hasOwn(raw, key)) return null;
    const want = (template as unknown as Record<string, unknown>)[key];
    const got = raw[key];
    if (isPlainObject(want) ? !isPlainObject(got) : typeof got !== typeof want) return null;
  }
  return raw as unknown as SeasonConfig;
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
