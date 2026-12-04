import { gameNow } from './clock';
import { DEFAULT_ENIGMA_SCHEDULE } from '../domain/schedule';
import {
  ParisClock,
  PublicationSchedule,
  buildCronExpression,
  formatEnigmaPublication,
  formatParisDateTime,
  nextScheduledOccurrence,
  parisClock,
  parisDateKey,
  parisDayAt,
  parisLocalToUtc,
  parisTodayAt,
} from './paris';

export {
  DEFAULT_ENIGMA_SCHEDULE,
  ParisClock,
  PublicationSchedule,
  formatEnigmaPublication,
  formatParisDateTime,
  parisClock,
  parisDateKey,
  parisDayAt,
  parisLocalToUtc,
  parisTodayAt,
};

/** Standard 5-field cron expression (`m h * * d,...`) derived from a validated publication schedule. */
export function publicationCronExpression(schedule: PublicationSchedule = DEFAULT_ENIGMA_SCHEDULE): string {
  return buildCronExpression(schedule);
}

/** Next scheduled enigma publication strictly after `now` in Paris time. */
export function nextEnigmaPublication(now: Date = gameNow(), schedule: PublicationSchedule = DEFAULT_ENIGMA_SCHEDULE): Date {
  return nextScheduledOccurrence(now, schedule);
}
