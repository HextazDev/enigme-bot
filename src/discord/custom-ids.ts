import { GameRuleError, PushYourLuckStage, at } from '../domain/types';

/** Keep existing message ids readable across deploys; decode untrusted values exactly once. */
function codec<T>(pattern: RegExp, decode: (parts: string[]) => T, encode: (value: T) => string) {
  return {
    decode(id: string): T {
      const match = pattern.exec(id);
      if (!match) throw new GameRuleError('ACTION', 'Action invalide ou périmée.');
      return decode(match.slice(1));
    },
    encode(value: T): string {
      const id = encode(value);
      if (id.length > 100 || !pattern.test(id)) throw new TypeError('customId invalide');
      return id;
    },
  };
}
export function selectedValue(values: readonly string[]): string {
  if (values.length !== 1 || !values[0]) throw new GameRuleError('SELECTION', 'La sélection est invalide.');
  return values[0];
}
export function numericChoice(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new GameRuleError('ACTION', 'Action invalide.');
  return Number(value);
}
const START_FORCE_SUFFIX = '::force';
export function withStartForce(customId: string, force: boolean): string {
  const id = force ? `${customId}${START_FORCE_SUFFIX}` : customId;
  if (id.length > 100) throw new TypeError('customId invalide');
  return id;
}
export function parseStartForce(rawId: string): { id: string; wantsForce: boolean } {
  if (!rawId.endsWith(START_FORCE_SUFFIX)) return { id: rawId, wantsForce: false };
  return { id: rawId.slice(0, -START_FORCE_SUFFIX.length), wantsForce: true };
}
const first = (p: string[]) => at(p, 0);
const numeric = (prefix: string) => codec(new RegExp(`^${prefix}(\\d+)$`), p => numericChoice(first(p)), (n: number) => `${prefix}${n}`);
export const ids = {
  use: codec(/^use_(\w+)_(\d+)$/, p => ({ key: first(p), index: numericChoice(at(p, 1)) }), (v: { key: string; index: number }) => `use_${v.key}_${v.index}`),
  buy: codec(/^buy_([\w-]+)(?:#\d+)?$/, first, (item: string) => `buy_${item}`),
  replaceBuy: codec(/^replace_buy_([\w-]+)$/, first, (item: string) => `replace_buy_${item}`),
  direction: numeric('choix_direction_'), pipe: numeric('de_pipe_choix_'), islandDirection: numeric('ile_direction_'),
  chest: codec<0 | 1 | 2>(
    /^chest_([1-3])$/,
    p => {
      const n = numericChoice(first(p)) - 1;
      if (n !== 0 && n !== 1 && n !== 2) throw new GameRuleError('ACTION', 'Action invalide.');
      return n;
    },
    (index: 0 | 1 | 2) => `chest_${index + 1}`,
  ),
  pushStop: codec<PushYourLuckStage>(
    /^minigame_stop_([12])$/,
    p => {
      const stage = numericChoice(first(p));
      if (stage !== 1 && stage !== 2) throw new GameRuleError('ACTION', 'Action invalide.');
      return stage;
    },
    (stage: PushYourLuckStage) => `minigame_stop_${stage}`,
  ),
  pushContinue: codec<PushYourLuckStage>(
    /^minigame_continue_([12])$/,
    p => {
      const stage = numericChoice(first(p));
      if (stage !== 1 && stage !== 2) throw new GameRuleError('ACTION', 'Action invalide.');
      return stage;
    },
    (stage: PushYourLuckStage) => `minigame_continue_${stage}`,
  ),
  dropItem: codec<string>(
    /^drop_item_choice_([\w-]+)$/,
    first,
    (token: string) => `drop_item_choice_${token}`,
  ),
  duelTarget: codec(/^duel_target_([a-z0-9]{1,40})$/, first, (token: string) => `duel_target_${token}`),
  duelGame: codec(/^duel_game_([a-z0-9]{1,40})_([a-z0-9_]{1,40})$/, p => ({ token: first(p), gameId: at(p, 1) }), (v: { token: string; gameId: string }) => `duel_game_${v.token}_${v.gameId}`),
  duelStakeDefault: codec(/^duel_stake_default_([a-z0-9]{1,40})$/, first, (token: string) => `duel_stake_default_${token}`),
  duelStakeModal: codec(/^duel_stake_modal_([a-z0-9]{1,40})$/, first, (token: string) => `duel_stake_modal_${token}`),
  duelStakeSubmit: codec(/^modal_duel_stake_([a-z0-9]{1,40})$/, first, (token: string) => `modal_duel_stake_${token}`),
  duelPlay: codec(/^duel_play$/, () => null, () => 'duel_play'),
  bet: numeric('pari_'), betModal: numeric('modal_pari_'),
  saturdayYoshiPick: numeric('sat_yoshi_pick_'),
  saturdayQuizPlay: codec(/^sat_quiz_play$/, () => null, () => 'sat_quiz_play'),
  islandChallenge: codec(/^ile_tenter_(portail|cascade|liane|dragon)$/, p => {
    const kind = first(p);
    if (kind !== 'portail' && kind !== 'cascade' && kind !== 'liane' && kind !== 'dragon') throw new GameRuleError('ACTION', 'Action invalide.');
    return kind;
  }, (kind: 'portail' | 'cascade' | 'liane' | 'dragon') => `ile_tenter_${kind}`),
  judge: codec<{ action: 'good' | 'bad' | 'spam'; userId: string }>(/^reponse_(good|bad|spam)_([^_]+)(?:_.*)?$/, p => { const action = first(p); if (action !== 'good' && action !== 'bad' && action !== 'spam') throw new GameRuleError('ACTION', 'Action invalide.'); return { action, userId: at(p, 1) }; }, (v: { action: 'good' | 'bad' | 'spam'; userId: string }) => `reponse_${v.action}_${v.userId}`),
  adminMap: codec(/^admin_start_map::([\w-]+)::([\w-]+)$/, p => ({ modeId: first(p), variantId: at(p, 1) }), (v: { modeId: string; variantId: string }) => `admin_start_map::${v.modeId}::${v.variantId}`),
  adminPreset: codec(/^admin_start_preset::([\w-]+)::([\w-]+)::([\w-]+)$/, p => ({ modeId: first(p), variantId: at(p, 1), mapId: at(p, 2) }), (v: { modeId: string; variantId: string; mapId: string }) => `admin_start_preset::${v.modeId}::${v.variantId}::${v.mapId}`),
  adminConfirm: codec(
    /^admin_start_confirm::([\w-]+)::([\w-]+)::([\w-]+)(?:::([\w-]+))?$/,
    p => ({ modeId: first(p), variantId: at(p, 1), mapId: at(p, 2), presetId: p[3] ?? 'standard' }),
    (v: { modeId: string; variantId: string; mapId: string; presetId?: string }) => `admin_start_confirm::${v.modeId}::${v.variantId}::${v.mapId}::${v.presetId ?? 'standard'}`,
  ),
  settingsToggle: codec<'guess' | 'turn' | 'plateau'>(
    /^toggle_remind_(guess|turn|plateau)$/,
    p => {
      const kind = first(p);
      if (kind !== 'guess' && kind !== 'turn' && kind !== 'plateau') throw new GameRuleError('ACTION', 'Action invalide.');
      return kind;
    },
    (kind: 'guess' | 'turn' | 'plateau') => `toggle_remind_${kind}`,
  ),
};
