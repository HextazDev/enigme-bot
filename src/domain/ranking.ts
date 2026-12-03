/** Mario Party score fields used by the ranking (Étoiles first, then pièces). */
export interface StarScore {
  etoiles: number;
  pieces: number;
}

/** Ranking order of the star modes: best score first. 0 means tied (callers add their own tie-breaker). */
export function compareStarScore(a: StarScore, b: StarScore): number {
  return b.etoiles - a.etoiles || b.pieces - a.pieces;
}
