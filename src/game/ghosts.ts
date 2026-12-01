export interface GhostEligiblePlayer {
  discord_id: string;
  a_joue_ce_tour: boolean;
  jours_inactifs: number;
  est_fantome: boolean;
}

/** Players who did not play this turn get one inactive day; reaching ghostAfterDays makes them a ghost. Returns the new ghosts. */
export function applyGhostRules<T extends GhostEligiblePlayer>(players: T[], ghostAfterDays = 3): string[] {
  const ghosts: string[] = [];
  for (const j of players) {
    if (!j.a_joue_ce_tour) {
      j.jours_inactifs += 1;
      if (j.jours_inactifs >= ghostAfterDays && !j.est_fantome) {
        j.est_fantome = true;
        ghosts.push(j.discord_id);
      }
    } else {
      j.jours_inactifs = 0;
    }
    j.a_joue_ce_tour = false;
  }
  return ghosts;
}
