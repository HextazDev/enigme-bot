import { GameRuleError, JsonObject } from '../domain/types';
import {
  registerSaturdayConfigValidator,
  unregisterSaturdayConfigValidator,
} from './config-registry';
import { isSaturdayUiMode, SaturdayEventDefinition } from './event-interface';
import { quizDuelEvent } from './events/quiz-duel';
import { yoshiRaceEvent } from './events/yoshi-race';

function assertValidSaturdayEvent(
  event: unknown,
): asserts event is SaturdayEventDefinition<JsonObject, JsonObject, unknown> {
  if (!event || typeof event !== 'object') {
    throw new TypeError("L'événement du samedi doit être un objet.");
  }
  const candidate = event as Record<string, unknown>;
  if (typeof candidate.id !== 'string' || !candidate.id.trim()) {
    throw new TypeError("L'événement du samedi doit déclarer un identifiant non vide.");
  }
  if (typeof candidate.name !== 'string' || !candidate.name.trim()) {
    throw new TypeError(`L'événement "${candidate.id}" doit déclarer un nom non vide.`);
  }
  if (typeof candidate.emoji !== 'string' || !candidate.emoji.trim()) {
    throw new TypeError(`L'événement "${candidate.id}" doit déclarer un emoji non vide.`);
  }
  if (!isSaturdayUiMode(candidate.uiMode)) {
    throw new TypeError(`L'événement "${candidate.id}" doit déclarer un uiMode canonique ('discord' ou 'web').`);
  }
  if (!candidate.defaultConfig || typeof candidate.defaultConfig !== 'object' || Array.isArray(candidate.defaultConfig)) {
    throw new TypeError(`L'événement "${candidate.id}" doit déclarer defaultConfig comme objet JSON.`);
  }
  for (const method of ['validateConfig', 'open', 'close', 'announceOpen', 'announceClose'] as const) {
    if (typeof candidate[method] !== 'function') {
      throw new TypeError(`L'événement "${candidate.id}" doit implémenter ${method}().`);
    }
  }
  if (candidate.jouerNotice !== undefined && typeof candidate.jouerNotice !== 'function') {
    throw new TypeError(`L'événement "${candidate.id}" : jouerNotice doit être une fonction.`);
  }
  if (candidate.formatConfigSummary !== undefined && typeof candidate.formatConfigSummary !== 'function') {
    throw new TypeError(`L'événement "${candidate.id}" : formatConfigSummary doit être une fonction.`);
  }
}

export class SaturdayEventRegistry {
  private readonly events = new Map<string, SaturdayEventDefinition<JsonObject, JsonObject, unknown>>();

  register<TConfig extends JsonObject, TState extends JsonObject, TSummary>(
    event: SaturdayEventDefinition<TConfig, TState, TSummary>,
  ): void {
    assertValidSaturdayEvent(event);
    if (this.events.has(event.id)) {
      throw new Error(`Événement du samedi déjà enregistré : ${event.id}`);
    }
    this.events.set(event.id, event as unknown as SaturdayEventDefinition<JsonObject, JsonObject, unknown>);
  }

  unregister(eventId: string): boolean {
    return this.events.delete(eventId);
  }

  get(eventId: string): SaturdayEventDefinition<JsonObject, JsonObject, unknown> | null {
    return this.events.get(eventId) ?? null;
  }

  require(eventId: string): SaturdayEventDefinition<JsonObject, JsonObject, unknown> {
    const event = this.events.get(eventId);
    if (!event) {
      throw new GameRuleError('SATURDAY_EVENT', `Événement du samedi inconnu : ${eventId}`);
    }
    return event;
  }

  list(): SaturdayEventDefinition<JsonObject, JsonObject, unknown>[] {
    return [...this.events.values()];
  }
}

const defaultRegistry = new SaturdayEventRegistry();
defaultRegistry.register(yoshiRaceEvent);
registerSaturdayConfigValidator(yoshiRaceEvent.id, raw => yoshiRaceEvent.validateConfig(raw));
defaultRegistry.register(quizDuelEvent);
registerSaturdayConfigValidator(quizDuelEvent.id, raw => quizDuelEvent.validateConfig(raw));
console.log(
  `[REGISTRY] ${defaultRegistry.list().length} événement(s) du samedi enregistré(s) : ${defaultRegistry.list().map(e => e.id).join(', ')}`,
);

export function registerSaturdayEvent<TConfig extends JsonObject, TState extends JsonObject, TSummary>(
  event: SaturdayEventDefinition<TConfig, TState, TSummary>,
): void {
  defaultRegistry.register(event);
  registerSaturdayConfigValidator(event.id, raw => event.validateConfig(raw));
}

export function unregisterSaturdayEvent(eventId: string): boolean {
  unregisterSaturdayConfigValidator(eventId);
  return defaultRegistry.unregister(eventId);
}

export function getSaturdayEvent(eventId: string): SaturdayEventDefinition<JsonObject, JsonObject, unknown> | null {
  return defaultRegistry.get(eventId);
}

export function requireSaturdayEvent(eventId: string): SaturdayEventDefinition<JsonObject, JsonObject, unknown> {
  return defaultRegistry.require(eventId);
}

export function listSaturdayEvents(): SaturdayEventDefinition<JsonObject, JsonObject, unknown>[] {
  return defaultRegistry.list();
}
