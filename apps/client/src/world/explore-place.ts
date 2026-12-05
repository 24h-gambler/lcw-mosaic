/**
 * R2904① the place name while exploring past the town (Dan R2904 "세계 탐방"; verifier r6: at the ranger, out on the
 * open land, the HUD still said 'Honey Cafe · Ground' because the scene title only changed with a scene move).
 *
 * The town's streets reach 50 m from its centre (sim-core natural.ts: the meadow starts at Chebyshev 50); past that the
 * HUD names where the child stands from the same deterministic ground the world is drawn from: an old cabin or mine
 * when standing in one, a lakeside on a lake or its beach, the sand desert, the snowfield, or the open land.
 */
import { ELEVATOR, naturalColumn, structureAt, TOWN_CENTER } from '@lcw/sim-core';
import type { OpenPlace } from './strings.js';

/** Past this (Chebyshev metres from the town centre) the child is out of the town's streets. */
export const TOWN_STREETS_M = 50;

export const PLACE_EVENT = 'lcw:open-place';

/** Where on the open land (x, z) is, or null inside the town. */
export function openPlaceAt(x: number, z: number): OpenPlace | null {
  const d = Math.max(Math.abs(x - TOWN_CENTER.x), Math.abs(z - TOWN_CENTER.z));
  if (d <= TOWN_STREETS_M) return null;
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  // R3227 the sky elevator's foot (the glass shaft east of the town) and the dungeons of the open land
  if (Math.abs(xi - ELEVATOR.x) <= 9 && Math.abs(zi - ELEVATOR.z) <= 9) return 'sky_elevator';
  const s = structureAt(xi, zi);
  if (s) return s.kind === 'cabin' ? 'old_cabin' : s.kind === 'dungeon' ? 'dungeon' : 'old_mine';
  const col = naturalColumn(xi, zi);
  if (col.lake || col.shore) return 'lakeside';
  if (col.biome === 'desert') return 'desert';
  if (col.biome === 'snow') return 'snowfield';
  return 'open_land';
}
