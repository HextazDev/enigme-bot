import { IslandBoardData } from '../../domain/persisted';
import { BoardCase } from '../../domain/types';

export type IslandZoneLabel = 'Plage' | 'Volcan' | 'Sommet';

const ZONE_LABELS: Record<string, IslandZoneLabel> = {
  plage: 'Plage',
  volcan: 'Volcan',
  sommet: 'Sommet',
};

/** Derive the display zone label for a cell position directly from the map's BoardCase definitions. */
export function islandZoneLabelForCell(cases: readonly BoardCase[], position: number): IslandZoneLabel {
  const found = cases.find(c => c.id === position);
  if (found?.zone && ZONE_LABELS[found.zone]) {
    return ZONE_LABELS[found.zone]!;
  }
  const lastZone = cases[cases.length - 1]?.zone;
  if (lastZone && ZONE_LABELS[lastZone]) return ZONE_LABELS[lastZone]!;
  return 'Plage';
}

export interface IslandPublicSummary {
  totalCells: number;
  portailPlageOuvert: boolean;
  portailVolcanOuvert: boolean;
  cascadeDesactivee: boolean;
  dragonWinnersCount: number;
}

/** Derive public obstacle progress for L'île aux défis from the active map cases and persisted island state. */
export function summarizeIslandBoard(
  cases: readonly BoardCase[],
  islandData: IslandBoardData,
): IslandPublicSummary {
  const totalCells = cases.reduce((max, c) => (c.id > max ? c.id : max), 0);
  const plagePortal = cases.find(c => c.type === 'Portail' && c.zone === 'plage');
  const volcanPortal = cases.find(c => c.type === 'Portail' && c.zone === 'volcan');
  return {
    totalCells,
    portailPlageOuvert: plagePortal ? islandData.portails_ouverts.includes(plagePortal.id) : false,
    portailVolcanOuvert: volcanPortal ? islandData.portails_ouverts.includes(volcanPortal.id) : false,
    cascadeDesactivee: islandData.cascade_desactivee,
    dragonWinnersCount: islandData.gagnants_dragon.length,
  };
}
