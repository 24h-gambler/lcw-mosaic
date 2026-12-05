/**
 * R3227 the vertical bands as land (bands.ts, docs/03 3.2 + D7): the elevator from the deep hall to the black hole's dock,
 * sky islands, the station, asteroids and the black hole, the halls of the deep core. A cell of a chunk the world made
 * (`fillNaturalChunk`) equals the cell nobody made (`naturalBlock`), a child can walk from each ladder stop onto its dock,
 * and the enemy table of each band finds ground to stand in (probe of the spawn rules).
 */
import { describe, expect, it } from 'vitest';
import {
  BAND_LADDER,
  CHUNK_SIZE,
  CubicChunk,
  ELEVATOR,
  bandChunkYs,
  bandFeaturesNear,
  enemyKindsAt,
  fillNaturalChunk,
  getVerticalBandAtY,
  naturalBiome,
  naturalHeight,
  WATER_LEVEL,
  naturalBlock,
  stopOfBand,
  type SpawnSpot
} from '../index.js';

const EX = ELEVATOR.x;
const EZ = ELEVATOR.z;
const AIR = 0;
const solid = (x: number, y: number, z: number): boolean => {
  const b = naturalBlock(x, y, z);
  return b !== AIR && b !== BAND_LADDER && b !== 46; // water is not a floor either
};
const openCell = (x: number, y: number, z: number): boolean => naturalBlock(x, y, z) === AIR || naturalBlock(x, y, z) === BAND_LADDER;

describe('the sky elevator', () => {
  it('stands on dry meadow ground east of the town, in walking reach of the plaza (about 170 m)', () => {
    expect(naturalHeight(EX, EZ)).toBeGreaterThan(WATER_LEVEL + 1);
    expect(naturalBiome(EX, EZ)).toBe('meadow');
    expect(EX).toBeGreaterThan(288);
    expect(Math.hypot(EX - 144, EZ - 144)).toBeLessThan(200);
  });

  it('is one unbroken ladder from the deep hall to the black hole dock', () => {
    for (let y = ELEVATOR.bottomY; y <= ELEVATOR.topY; y++) expect(naturalBlock(EX, y, EZ), `y ${y}`).toBe(BAND_LADDER);
    expect(naturalBlock(EX, ELEVATOR.topY + 1, EZ)).not.toBe(BAND_LADDER);
  });

  it('has a stop in each of the four bands, inside that band, with a lit dock to step onto', () => {
    expect(ELEVATOR.stops.map((s) => s.band)).toEqual(['deep_core', 'sky_island', 'space_station', 'deep_space']);
    for (const s of ELEVATOR.stops) {
      expect(getVerticalBandAtY(s.y).id, s.band).toBe(s.band);
      expect(stopOfBand(s.band)?.y).toBe(s.y);
      // the door: three cells over the stop's floor, then the platform, then room to stand (two cells of air)
      for (let dy = 0; dy <= 2; dy++) expect(openCell(EX + 1, s.y + dy, EZ), `${s.band} door y+${dy}`).toBe(true);
      for (let x = EX + 2; x <= EX + 8; x++) {
        for (let z = EZ - 4; z <= EZ + 4; z++) {
          expect(solid(x, s.y - 1, z), `${s.band} floor ${x},${z}`).toBe(true);
          expect(openCell(x, s.y, z) || naturalBlock(x, s.y, z) === 27, `${s.band} standing ${x},${z}`).toBe(true);
          expect(openCell(x, s.y + 1, z), `${s.band} head ${x},${z}`).toBe(true);
        }
      }
    }
  });

  it('walls the shaft in glass above the ground and leaves the rock alone below it', () => {
    // at y 60 (above any hill) the ring is glass except the door cell, which is rock-free but only at stops
    expect(naturalBlock(EX - 1, 60, EZ)).toBe(9);
    expect(naturalBlock(EX + 1, 60, EZ)).toBe(9);
    // deep in the mine band the ring is the stone it was (only the shaft cell is cut)
    expect(naturalBlock(EX - 1, -80, EZ)).not.toBe(9);
    expect(naturalBlock(EX, -80, EZ)).toBe(BAND_LADDER);
  });
});

describe('every band feature is the same cell whether the chunk was made or not', () => {
  const sameChunk = (cx: number, cy: number, cz: number): number => {
    const ch = new CubicChunk(cx, cy, cz);
    fillNaturalChunk(ch);
    let bad = 0;
    for (let ly = 0; ly < CHUNK_SIZE; ly++)
      for (let lz = 0; lz < CHUNK_SIZE; lz++)
        for (let lx = 0; lx < CHUNK_SIZE; lx++) {
          const x = cx * CHUNK_SIZE + lx;
          const y = cy * CHUNK_SIZE + ly;
          const z = cz * CHUNK_SIZE + lz;
          if (ch.getVoxel(lx, ly, lz) !== naturalBlock(x, y, z)) bad++;
        }
    return bad;
  };
  it('on the elevator column, all the way up and down', () => {
    const cx = Math.floor(EX / CHUNK_SIZE);
    const cz = Math.floor(EZ / CHUNK_SIZE);
    const ys = bandChunkYs(cx, cz);
    expect(ys.length).toBeGreaterThan(40);
    for (const cy of ys) expect(sameChunk(cx, cy, cz), `chunk y ${cy}`).toBe(0);
    // and the neighbours that hold the dock, the tube and the hull
    for (const [dx, dz] of [[1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [0, -1], [0, 1]] as const) for (const cy of bandChunkYs(cx + dx, cz + dz)) expect(sameChunk(cx + dx, cy, cz + dz), `chunk ${dx},${cy},${dz}`).toBe(0);
  });
  it('on islands, asteroids and halls found by scanning the world', () => {
    let islands = 0;
    let rocks = 0;
    let halls = 0;
    for (let lx = -4; lx < 14 && (islands < 3 || rocks < 3 || halls < 3); lx++) {
      for (let lz = -4; lz < 14; lz++) {
        for (const f of bandFeaturesNear(lx * 80, lx * 80 + 79, lz * 80, lz * 80 + 79)) {
          const kind = f.id.split('-')[0];
          if (kind === 'island' && islands < 3 && f.id !== 'island-garden') {
            islands++;
            for (let cy = Math.floor(f.y0 / 16); cy <= Math.floor(f.y1 / 16); cy++) for (let cx = Math.floor(f.x0 / 16); cx <= Math.floor(f.x1 / 16); cx++) for (let cz = Math.floor(f.z0 / 16); cz <= Math.floor(f.z1 / 16); cz++) expect(sameChunk(cx, cy, cz), f.id).toBe(0);
          } else if (kind === 'rock' && rocks < 3) {
            rocks++;
            expect(sameChunk(Math.floor((f.x0 + 2) / 16), Math.floor((f.y0 + 2) / 16), Math.floor((f.z0 + 2) / 16)), f.id).toBe(0);
          } else if (kind === 'hall' && halls < 3) {
            halls++;
            expect(sameChunk(Math.floor((f.x0 + f.x1) / 32), Math.floor((f.y0 + f.y1) / 32), Math.floor((f.z0 + f.z1) / 32)), f.id).toBe(0);
          }
        }
      }
    }
    expect([islands, rocks, halls]).toEqual([3, 3, 3]);
  });
});

describe('what each band holds', () => {
  const spot = (x: number, y: number, z: number): SpawnSpot => ({ x, y, z, biome: naturalBiome(x, z), cave: false, openSky: true });

  it('sky islands float in 96..285 m with grass on top and open air over it', () => {
    let seen = 0;
    for (let lx = 0; lx < 12 && seen < 4; lx++) {
      for (let lz = 0; lz < 12 && seen < 4; lz++) {
        for (const f of bandFeaturesNear(lx * 80, lx * 80 + 79, lz * 80, lz * 80 + 79, 90, 300)) {
          if (!f.id.startsWith('island-') || f.id === 'island-garden') continue;
          // the island's centre column: grass on top, rock under, air over
          const cx = Math.round((f.x0 + f.x1) / 2);
          const cz = Math.round((f.z0 + f.z1) / 2);
          let top = -1;
          for (let y = f.y1; y >= f.y0; y--) if (naturalBlock(cx, y, cz) === 3) {
            top = y;
            break;
          }
          expect(top, f.id).toBeGreaterThanOrEqual(96);
          expect(top).toBeLessThanOrEqual(286);
          expect(naturalBlock(cx, top + 1 + 9, cz)).toBe(AIR);
          expect(solid(cx, top - 1, cz)).toBe(true);
          expect(getVerticalBandAtY(top).id).toBe('sky_island');
          expect(enemyKindsAt(spot(cx + 0, top + 1, cz + 0), false), `jellyfish over ${f.id}`).toContain('cloud_jellyfish');
          seen++;
        }
      }
    }
    expect(seen).toBeGreaterThanOrEqual(4);
  });

  it('the garden island by the sky stop is level with the dock and joins it', () => {
    const y = ELEVATOR.stops[1].y;
    expect(naturalBlock(EX + 22, y - 1, EZ)).toBe(3);
    // a cell of walking room between the dock's east edge and the island: the island starts within a few cells
    expect(solid(EX + 8, y - 1, EZ)).toBe(true);
  });

  it('the station is a hull with a way in: the tube from the dock reaches the hull door, and the hall inside is clear', () => {
    const y = ELEVATOR.stops[2].y;
    // along the tube's middle at standing height, from the dock to the hull door
    for (let x = EX + 9; x <= EX + 30; x++) {
      expect(openCell(x, y, EZ), `tube ${x}`).toBe(true);
      expect(openCell(x, y + 1, EZ), `tube head ${x}`).toBe(true);
      expect(solid(x, y - 1, EZ), `tube floor ${x}`).toBe(true);
    }
    // inside: a floor to walk on and air to move in, and drones find room to fly
    expect(solid(EX + 45, y - 1, EZ + 6)).toBe(true);
    expect(openCell(EX + 45, y, EZ + 6) && openCell(EX + 45, y + 1, EZ + 6)).toBe(true);
    expect(enemyKindsAt(spot(EX + 45, y, EZ + 6), false)).toContain('broken_drone');
    // the hull is closed to the outside (iron or glass) somewhere along the north wall
    expect(naturalBlock(EX + 45, y + 3, EZ - 16)).not.toBe(AIR);
  });

  it('deep space has the black hole core of bedrock, a ring of gold and asteroids', () => {
    expect(naturalBlock(EX + 60, 700, EZ - 50)).toBe(6);
    let ring = 0;
    // the disc is tilted a little: count it over a few layers
    for (let a = 0; a < 360; a += 10) {
      const x = Math.round(EX + 60 + Math.cos((a * Math.PI) / 180) * 20);
      const z = Math.round(EZ - 50 + Math.sin((a * Math.PI) / 180) * 20);
      for (let y = 690; y <= 710; y++) {
        const b = naturalBlock(x, y, z);
        if (b === 27 || b === 30 || b === 31) {
          ring++;
          break;
        }
      }
    }
    expect(ring).toBeGreaterThan(20);
    expect(getVerticalBandAtY(700).id).toBe('deep_space');
    expect(enemyKindsAt(spot(EX + 60, 710, EZ - 50), false)).toContain('void_fragment');
    let rocks = 0;
    for (let lx = 0; lx < 10; lx++) for (let lz = 0; lz < 10; lz++) for (const f of bandFeaturesNear(lx * 72, lx * 72 + 71, lz * 72, lz * 72 + 71, 600, 1000)) if (f.id.startsWith('rock-')) rocks++;
    expect(rocks).toBeGreaterThan(10);
  });

  it('the deep core has halls: air to stand in, rock around, lava spirits find the floor', () => {
    const y = ELEVATOR.stops[0].y;
    expect(getVerticalBandAtY(y).id).toBe('deep_core');
    // the elevator's own hall: standing room all over the dock and past it
    for (const [dx, dz] of [[4, 0], [10, 3], [14, -6], [-3, 0]] as const) expect(openCell(EX + dx, y, EZ + dz), `hall ${dx},${dz}`).toBe(true);
    expect(solid(EX + 4, y - 2, EZ)).toBe(true);
    // halls scattered over the deep core: found within a short scan, each with rock under it
    let halls = 0;
    for (let lx = 0; lx < 8; lx++) for (let lz = 0; lz < 8; lz++) for (const f of bandFeaturesNear(lx * 64, lx * 64 + 63, lz * 64, lz * 64 + 63, -400, -150)) if (f.id.startsWith('hall-') && f.id !== 'hall-elevator') halls++;
    expect(halls).toBeGreaterThan(8);
    expect(enemyKindsAt(spot(EX + 4, y, EZ), false)).toContain('lava_spirit');
  });

  it('is deterministic: the same cell reads the same, twice', () => {
    for (let i = 0; i < 200; i++) {
      const x = EX - 40 + ((i * 37) % 120);
      const y = -300 + ((i * 131) % 1100);
      const z = EZ - 40 + ((i * 53) % 120);
      expect(naturalBlock(x, y, z)).toBe(naturalBlock(x, y, z));
    }
  });
});

describe('what the bands ask of the child (docs/03 D1)', () => {
  it('heat below -150, no air from 300 m up outside the hull, air inside the hull and the docking tube, nothing on the ground', async () => {
    const { bandHazard, bandPressurized, hazardLimitSec, exposureStep, HAZARD_SUIT, AIRLOCK } = await import('../index.js');
    expect(bandHazard(144, 4, 144)).toBeNull();
    expect(bandHazard(144, -60, 144)).toBeNull(); // the mine is cool
    expect(bandHazard(EX, ELEVATOR.stops[0].y, EZ)).toBe('heat');
    expect(bandHazard(EX, 120, EZ)).toBeNull(); // the sky island has air
    expect(bandHazard(EX + 5, 400, EZ)).toBe('vacuum'); // the dock outside the hull
    expect(bandHazard(EX + 45, 401, EZ + 6)).toBeNull(); // the hull's inside
    expect(bandHazard(EX + 20, 400, EZ)).toBeNull(); // the tube
    expect(bandHazard(EX + 60, 700, EZ - 50)).toBe('vacuum');
    expect(bandPressurized(AIRLOCK.x, AIRLOCK.y + 1, AIRLOCK.z)).toBe(true);
    expect(solid(Math.floor(AIRLOCK.x), AIRLOCK.y - 1, Math.floor(AIRLOCK.z))).toBe(true);
    expect(HAZARD_SUIT).toEqual({ heat: 'heat_suit', vacuum: 'space_suit' });
    // the docs rates: 60 s of heat, 30 s without air
    expect(hazardLimitSec('heat')).toBeCloseTo(60);
    expect(hazardLimitSec('vacuum')).toBeCloseTo(30);
    // the clock fills without the suit, empties with it or away from the hazard
    expect(exposureStep(10, 'heat', false, 5)).toBe(15);
    expect(exposureStep(10, 'heat', true, 1)).toBe(5);
    expect(exposureStep(3, null, false, 1)).toBe(0);
  });
});

describe('the dungeon (docs/03 D9, R3227)', () => {
  const dungeons = async () => {
    const { structuresNear, DUNGEON } = await import('../index.js');
    const found: ReturnType<typeof structuresNear> = [];
    for (let gx = -6; gx < 14 && found.length < 6; gx++) for (let gz = -6; gz < 14 && found.length < 6; gz++) for (const s of structuresNear(gx * 192, gx * 192 + 191, gz * 192, gz * 192 + 191)) if (s.kind === 'dungeon' && !found.some((f) => f.id === s.id)) found.push(s);
    return { found, DUNGEON };
  };

  it('about half the open land has one, none by the town, each with dry ground at its gate', async () => {
    const { found } = await dungeons();
    expect(found.length).toBeGreaterThanOrEqual(6);
    for (const s of found) {
      expect(s.gy).toBeGreaterThan(WATER_LEVEL);
      expect(Math.max(Math.abs(s.x - 144), Math.abs(s.z - 144))).toBeGreaterThan(100);
    }
  });

  it('is a stair down, three rooms and the corridors between them, all of it standing room, rock around, a chest at the end', async () => {
    const { found, DUNGEON } = await dungeons();
    const { lootChestAt, lootChestCell } = await import('../index.js');
    for (const s of found.slice(0, 4)) {
      const yr = s.gy - DUNGEON.depth;
      expect(yr, 'the rooms are in the mine band').toBeLessThan(-9);
      // the stair: floor of brick and 3 cells of air, one step down a metre
      for (let d = 0; d < DUNGEON.stairs; d++) {
        expect(naturalBlock(s.x + d, s.gy - d, s.z), `${s.id} stair floor ${d}`).toBe(70);
        for (let h = 1; h <= 3; h++) expect(naturalBlock(s.x + d, s.gy - d + h, s.z), `${s.id} stair air ${d}+${h}`).toBe(AIR === 0 ? 0 : 0);
      }
      // the way along the middle of the rooms and corridors: floor under, two cells of air over
      for (let d = DUNGEON.stairs; d <= DUNGEON.rooms[2].d1; d++) {
        expect(solid(s.x + d, yr, s.z), `${s.id} floor ${d}`).toBe(true);
        expect(openCell(s.x + d, yr + 1, s.z) || naturalBlock(s.x + d, yr + 1, s.z) === 63 || naturalBlock(s.x + d, yr + 1, s.z) === 70, `${s.id} air1 ${d}`).toBe(true);
        expect(openCell(s.x + d, yr + 2, s.z), `${s.id} air2 ${d}`).toBe(true);
      }
      // the chest, whose server-side loot holds a weapon the shop sells (or ore only), once per child
      const c = lootChestCell(s);
      expect(naturalBlock(c.x, c.y, c.z)).toBe(63);
      const loot = lootChestAt(c.x, c.y, c.z)!;
      expect(loot.kind).toBe('dungeon');
      expect(loot.blocks.length).toBeGreaterThanOrEqual(4);
      expect(['iron_sword', 'bow', 'wand', 'diamond_sword', 'slingshot', 'wood_sword']).toContain(loot.item);
    }
  });

  it('chunks made by the world equal the cells nobody made, over the whole dungeon', async () => {
    const { found, DUNGEON } = await dungeons();
    const s = found[0]!;
    const same = (cx: number, cy: number, cz: number): number => {
      const ch = new CubicChunk(cx, cy, cz);
      fillNaturalChunk(ch);
      let bad = 0;
      for (let ly = 0; ly < 16; ly++) for (let lz = 0; lz < 16; lz++) for (let lx = 0; lx < 16; lx++) if (ch.getVoxel(lx, ly, lz) !== naturalBlock(cx * 16 + lx, cy * 16 + ly, cz * 16 + lz)) bad++;
      return bad;
    };
    for (let cx = Math.floor((s.x - 1) / 16); cx <= Math.floor((s.x + DUNGEON.len) / 16); cx++) for (let cy = Math.floor((s.gy - 22) / 16); cy <= Math.floor((s.gy + 5) / 16); cy++) for (let cz = Math.floor((s.z - 6) / 16); cz <= Math.floor((s.z + 6) / 16); cz++) expect(same(cx, cy, cz), `chunk ${cx},${cy},${cz}`).toBe(0);
  });

  it('the rooms count as cave for the spawn rules and have guards by biome; the stair does not', async () => {
    const { found, DUNGEON } = await dungeons();
    const { dungeonRoomAt, dungeonGuards, dungeonGuardSpots } = await import('../index.js');
    const s = found[0]!;
    const yr = s.gy - DUNGEON.depth;
    expect(dungeonRoomAt(s.x + 47, yr + 1, s.z)?.id).toBe(s.id);
    expect(dungeonRoomAt(s.x + 5, s.gy - 5 + 1, s.z)).toBeNull();
    expect(dungeonRoomAt(s.x + 47, yr + 1, s.z + 20)).toBeNull();
    expect(dungeonGuardSpots(s)).toHaveLength(2);
    const g = dungeonGuards(s, 7, () => 0);
    expect(g.length).toBeGreaterThanOrEqual(2);
    expect(new Set(g.map((x) => x.kind)).size).toBe(1);
    expect(['bat', 'scorpion', 'ice_golem']).toContain(g[0]!.kind);
    expect(new Set(g.map((x) => x.id)).size).toBe(g.length);
    // no more once the room holds its guards
    expect(dungeonGuards(s, 7, () => 3)).toEqual([]);
    for (const sp of g) {
      expect(openCell(Math.floor(sp.x), sp.y, Math.floor(sp.z)), `${sp.id} stands in air`).toBe(true);
      expect(solid(Math.floor(sp.x), sp.y - 1, Math.floor(sp.z))).toBe(true);
    }
  });
});
