import { JsonObject } from '../domain/types';
import { validateQuizDuelConfig } from './events/quiz-duel-config';
import { validateYoshiRaceConfig } from './events/yoshi-race-config';

export type SaturdayConfigValidator = (raw: unknown) => JsonObject;

const validators = new Map<string, SaturdayConfigValidator>([
  ['yoshi_race', validateYoshiRaceConfig],
  ['quiz_duel', validateQuizDuelConfig],
]);

export function registerSaturdayConfigValidator(eventId: string, validator: SaturdayConfigValidator): void {
  validators.set(eventId, validator);
}

export function unregisterSaturdayConfigValidator(eventId: string): boolean {
  return validators.delete(eventId);
}

export function getSaturdayConfigValidator(eventId: string): SaturdayConfigValidator | null {
  return validators.get(eventId) ?? null;
}
