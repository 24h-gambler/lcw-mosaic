/**
 * R3227 the vertical bands of docs/03 3.2 as land (D7, "수직 차원"): what the world had only as numbers (`TUNING.verticalBands`)
 * now has ground a child can reach and stand on. One pure function of the cell, like natural.ts (the client and the server
 * agree on it without storing it, and a cell nobody touched costs no memory):
 *
 *  - the sky elevator: a shaft of ladders from the deep hall (y -168) to the black hole's dock (y 640) just east of the
 *    town, glass around it above the ground, and a dock platform at each stop (deep core, sky island, space station,
 *    deep space) — "한 번 도달한 밴드는 정류장이 열립니다": the stops are the elevator's;
 *  - sky islands (80..299 m): grass-topped floating rock, one in most 80 m lots, plus a garden island by the elevator's stop;
 *  - the space station (300..599 m): a hull hall with windows and lights, joined to the elevator's dock by a tube
 *    (a voxel hull instead of the docs' mesh prefab: the inside takes blocks like any other room);
 *  - deep space (600..1000 m): asteroids in the lots and the black hole — a bedrock core in a ring of gold and lanterns;
 *  - the deep core (-400..-152 m): big halls carved into the stone, a few lit, one joined to the elevator's bottom stop.
 *
 * Every number here is a layout choice (no tuning value of the docs lives in this file); the band limits are TUNING's.
 */
import { CHUNK_SIZE } from './chunk.js';
import { TUNING } from './tuning.js';

const AIR = 0;
const STONE = 1;
const DIRT = 2;
const GRASS = 3;
const BEDROCK = 6;
const GLASS = 9;
const GRANITE = 14;
const MARBLE = 15;
const LOG = 21;
const LADDER = 24;
const LANTERN = 27;
const IRON_PLATE = 29;
const COPPER = 30;
const GOLD_TRIM = 31;
const LEAVES = 45;
const WOOL_WHITE = 51;
const DARK_PLANK = 62;

export const BAND_LADDER = LADDER;

/** The elevator: the shaft cell, the lowest and highest ladder cell, and the stops (the floor's top is `y`). */
export const ELEVATOR = {
  x: 310,
  z: 150,
  bottomY: -168,
  topY: 640,
  stops: [
    { band: 'deep_core', y: -160 },
    { band: 'sky_island', y: 120 },
    { band: 'space_station', y: 400 },
    { band: 'deep_space', y: 620 }
  ] as const,
  /** the platform at a stop: this far east of the shaft, this far to each side */
  dockX: [1, 8] as const,
  dockHalfZ: 4
};

function hash(seed: number, x: number, z: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(seed, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
/** Per-cell scatter (leaf holes, lamps): hash of three coordinates. */
function hash3(seed: number, x: number, y: number, z: number): number {
  return hash(seed + Math.imul(y, 40503), x, z);
}

export interface BandFeature {
  id: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
  /** the block of this feature at a cell inside its box, or -1 (not the feature's cell) */
  cell(x: number, y: number, z: number): number;
  /** true: the feature's cell is placed only above the natural ground (glass around the shaft) */
  aboveGround?: boolean;
}

const inBox = (f: { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }, x: number, y: number, z: number): boolean =>
  x >= f.x0 && x <= f.x1 && y >= f.y0 && y <= f.y1 && z >= f.z0 && z <= f.z1;

// ---- the elevator (fixed)
const EX = ELEVATOR.x;
const EZ = ELEVATOR.z;

const shaft: BandFeature = {
  id: 'elevator-shaft',
  x0: EX,
  x1: EX,
  z0: EZ,
  z1: EZ,
  y0: ELEVATOR.bottomY,
  y1: ELEVATOR.topY,
  cell: () => LADDER
};

/** Glass around the shaft above the ground, with the door gap on the east side at each stop. */
const shaftRing: BandFeature = {
  id: 'elevator-ring',
  x0: EX - 1,
  x1: EX + 1,
  z0: EZ - 1,
  z1: EZ + 1,
  y0: ELEVATOR.bottomY,
  y1: ELEVATOR.topY + 2,
  aboveGround: true,
  cell(x, y, z) {
    if (x === EX && z === EZ) return -1;
    if (y > ELEVATOR.topY) return IRON_PLATE; // a roof
    // the door on the east face: a slit from the ground up (the way in from the meadow) and at each stop
    if (x === EX + 1 && z === EZ) {
      if (y <= 40) return AIR;
      for (const s of ELEVATOR.stops) if (y >= s.y && y <= s.y + 2) return AIR;
    }
    // a lamp every 16 m up the corners
    if (x !== EX && z !== EZ && ((y % 16) + 16) % 16 === 0) return LANTERN;
    return GLASS;
  }
};

function dock(stopY: number, id: string): BandFeature {
  return {
    id,
    x0: EX + ELEVATOR.dockX[0],
    x1: EX + ELEVATOR.dockX[1],
    z0: EZ - ELEVATOR.dockHalfZ,
    z1: EZ + ELEVATOR.dockHalfZ,
    y0: stopY - 1,
    y1: stopY + 3,
    cell(x, y, z) {
      if (y === stopY - 1) return IRON_PLATE;
      const edge = x === EX + ELEVATOR.dockX[1] || z === EZ - ELEVATOR.dockHalfZ || z === EZ + ELEVATOR.dockHalfZ;
      if (y === stopY && edge && (x + z) % 4 === 0) return LANTERN;
      return AIR; // the room over the platform stays open (carved from stone at the deep stop)
    }
  };
}
const docks: BandFeature[] = ELEVATOR.stops.map((s) => dock(s.y, `dock-${s.band}`));

// ---- the sky: islands in 80 m lots (80..299 m), the garden island at the sky stop
const LOT_SKY = 80;
interface Island {
  cx: number;
  cz: number;
  top: number;
  r: number;
  depth: number;
  tree: boolean;
}
function islandOfLot(lx: number, lz: number): Island | null {
  if (hash(11, lx, lz) > 0.6) return null;
  const r = 8 + Math.floor(hash(12, lx, lz) * 11);
  const room = LOT_SKY - 2 * (r + 2);
  const cx = lx * LOT_SKY + r + 2 + Math.floor(hash(13, lx, lz) * room);
  const cz = lz * LOT_SKY + r + 2 + Math.floor(hash(14, lx, lz) * room);
  const top = 96 + Math.floor(hash(15, lx, lz) * 190);
  return { cx, cz, top, r, depth: Math.max(4, Math.floor(r * 0.8)), tree: hash(16, lx, lz) > 0.4 };
}
function islandFeature(isl: Island, id: string): BandFeature {
  return {
    id,
    x0: isl.cx - isl.r - 1,
    x1: isl.cx + isl.r + 1,
    z0: isl.cz - isl.r - 1,
    z1: isl.cz + isl.r + 1,
    y0: isl.top - isl.depth,
    y1: isl.top + 9,
    cell(x, y, z) {
      const dy = isl.top - y;
      if (dy >= 0 && dy <= isl.depth) {
        // the rock narrows to a point under the top
        const rr = isl.r * Math.pow(1 - dy / (isl.depth + 1), 0.7);
        const d = Math.hypot(x - isl.cx, z - isl.cz);
        if (d <= rr + (hash3(17, x, y, z) - 0.5) * 0.8) return dy === 0 ? GRASS : dy <= 2 ? DIRT : STONE;
        return -1;
      }
      if (isl.tree && y > isl.top && y <= isl.top + 9) {
        // one tree in the middle: a trunk of 4 and a round crown
        const tx = x - isl.cx;
        const tz = z - isl.cz;
        if (tx === 0 && tz === 0 && y <= isl.top + 5) return LOG;
        const cy = y - (isl.top + 6);
        if (Math.hypot(tx, cy, tz) <= 2.6 && hash3(18, x, y, z) > 0.12) return LEAVES;
      }
      return -1;
    }
  };
}
/** The garden island beside the sky stop: its top is level with the stop's floor, joined to the dock. */
const GARDEN = { cx: EX + 22, cz: EZ, top: ELEVATOR.stops[1].y - 1, r: 15, depth: 12, tree: true };
const garden = islandFeature(GARDEN, 'island-garden');

// ---- the space station (300..599 m): hull hall + docking tube, level with the dock at y 400
const ST_Y = ELEVATOR.stops[2].y; // standing level; floor cells at ST_Y - 1
const hullBox = { x0: EX + 30, x1: EX + 72, z0: EZ - 16, z1: EZ + 16, y0: ST_Y - 1, y1: ST_Y + 10 };
const hull: BandFeature = {
  id: 'station-hull',
  ...hullBox,
  cell(x, y, z) {
    const wall = x === hullBox.x0 || x === hullBox.x1 || z === hullBox.z0 || z === hullBox.z1;
    if (y === hullBox.y0) return IRON_PLATE;
    if (y === hullBox.y1) return (x + z) % 5 === 0 ? GLASS : IRON_PLATE;
    if (wall) {
      // the docking door in the west wall
      if (x === hullBox.x0 && Math.abs(z - EZ) <= 1 && y >= ST_Y && y <= ST_Y + 2) return AIR;
      // windows in a band along the walls
      if (y >= ST_Y + 2 && y <= ST_Y + 5 && (x + z) % 4 !== 0) return GLASS;
      return IRON_PLATE;
    }
    // lamps hanging on the ceiling, a column of marble in the middle
    if (y === hullBox.y1 - 1 && (x - hullBox.x0) % 7 === 3 && (z - hullBox.z0) % 7 === 3) return LANTERN;
    if (Math.abs(x - (hullBox.x0 + hullBox.x1) / 2) < 1 && Math.abs(z - EZ) < 1 && y < hullBox.y1) return MARBLE;
    return AIR;
  }
};
const tubeBox = { x0: EX + 9, x1: EX + 29, z0: EZ - 2, z1: EZ + 2, y0: ST_Y - 1, y1: ST_Y + 3 };
const tube: BandFeature = {
  id: 'station-tube',
  ...tubeBox,
  cell(x, y, z) {
    const wall = z === tubeBox.z0 || z === tubeBox.z1 || y === tubeBox.y0 || y === tubeBox.y1;
    if (!wall) return AIR;
    if (y >= ST_Y + 1 && y <= ST_Y + 2 && z !== tubeBox.z0 && (x - tubeBox.x0) % 3 === 1) return GLASS;
    if (y === tubeBox.y1 && (x - tubeBox.x0) % 6 === 3 && z === EZ) return LANTERN;
    return IRON_PLATE;
  }
};

// ---- deep space (600..1000 m): asteroids in 72 m lots and the black hole
const LOT_VOID = 72;
interface Rock {
  cx: number;
  cy: number;
  cz: number;
  r: number;
}
function rockOfLot(lx: number, lz: number): Rock | null {
  if (hash(21, lx, lz) > 0.5) return null;
  const r = 3 + Math.floor(hash(22, lx, lz) * 5);
  return {
    cx: lx * LOT_VOID + 8 + Math.floor(hash(23, lx, lz) * (LOT_VOID - 16)),
    cz: lz * LOT_VOID + 8 + Math.floor(hash(24, lx, lz) * (LOT_VOID - 16)),
    cy: 630 + Math.floor(hash(25, lx, lz) * 280),
    r
  };
}
function rockFeature(rock: Rock, id: string): BandFeature {
  return {
    id,
    x0: rock.cx - rock.r - 1,
    x1: rock.cx + rock.r + 1,
    y0: rock.cy - rock.r - 1,
    y1: rock.cy + rock.r + 1,
    z0: rock.cz - rock.r - 1,
    z1: rock.cz + rock.r + 1,
    cell(x, y, z) {
      const d = Math.hypot(x - rock.cx, y - rock.cy, z - rock.cz);
      if (d <= rock.r - 0.6 + hash3(26, x, y, z) * 1.2) return hash3(27, x, y, z) > 0.8 ? GRANITE : STONE;
      return -1;
    }
  };
}
const HOLE = { x: EX + 60, y: 700, z: EZ - 50, core: 9, ringR: 20, ringW: 2.4 };
const blackHole: BandFeature = {
  id: 'black-hole',
  x0: HOLE.x - HOLE.ringR - 4,
  x1: HOLE.x + HOLE.ringR + 4,
  y0: HOLE.y - HOLE.ringR - 4,
  y1: HOLE.y + HOLE.ringR + 4,
  z0: HOLE.z - HOLE.ringR - 4,
  z1: HOLE.z + HOLE.ringR + 4,
  cell(x, y, z) {
    const dx = x - HOLE.x;
    const dy = y - HOLE.y;
    const dz = z - HOLE.z;
    if (Math.hypot(dx, dy, dz) <= HOLE.core) return BEDROCK;
    // the disc tilted a little: a torus around the core, gold with lamps
    const tilt = dy - dx * 0.25;
    const rho = Math.hypot(dx, dz);
    const tube = Math.hypot(rho - HOLE.ringR, tilt);
    if (tube <= HOLE.ringW) return hash3(28, x, y, z) > 0.8 ? LANTERN : hash3(29, x, y, z) > 0.5 ? GOLD_TRIM : COPPER;
    return -1;
  }
};

// ---- the deep core (-400..-152 m): halls carved from the stone
const LOT_DEEP = 64;
interface Hall {
  cx: number;
  cy: number;
  cz: number;
  rx: number;
  ry: number;
  rz: number;
}
function hallOfLot(lx: number, lz: number): Hall | null {
  if (hash(31, lx, lz) > 0.55) return null;
  const rx = 9 + Math.floor(hash(32, lx, lz) * 13);
  const rz = 9 + Math.floor(hash(33, lx, lz) * 13);
  const ry = 5 + Math.floor(hash(34, lx, lz) * 5);
  const room = LOT_DEEP - 2 * (Math.max(rx, rz) + 2);
  return {
    cx: lx * LOT_DEEP + Math.max(rx, rz) + 2 + Math.max(0, Math.floor(hash(35, lx, lz) * room)),
    cz: lz * LOT_DEEP + Math.max(rx, rz) + 2 + Math.max(0, Math.floor(hash(36, lx, lz) * room)),
    cy: -380 + Math.floor(hash(37, lx, lz) * 200),
    rx,
    ry,
    rz
  };
}
function hallFeature(h: Hall, id: string): BandFeature {
  return {
    id,
    x0: h.cx - h.rx - 1,
    x1: h.cx + h.rx + 1,
    y0: h.cy - h.ry - 1,
    y1: h.cy + h.ry + 1,
    z0: h.cz - h.rz - 1,
    z1: h.cz + h.rz + 1,
    cell(x, y, z) {
      const d = Math.hypot((x - h.cx) / h.rx, (y - h.cy) / h.ry, (z - h.cz) / h.rz);
      if (d > 1) return -1;
      // the floor is flat: the lower fifth of the ball stays rock
      if (y < h.cy - h.ry * 0.6) return -1;
      // a lamp set in the ceiling here and there, otherwise open air
      if (d > 0.9 && y > h.cy && hash3(38, x, y, z) > 0.93) return LANTERN;
      return AIR;
    }
  };
}
/** The hall at the elevator's deep stop: big enough to hold the dock and walk about. */
const DEEP_HALL: Hall = { cx: EX + 8, cy: ELEVATOR.stops[0].y + 3, cz: EZ, rx: 15, ry: 8, rz: 14 };
const deepHall = hallFeature(DEEP_HALL, 'hall-elevator');

/** The fixed features (the elevator and everything around its stops). Order is who wins where two overlap. */
const FIXED: readonly BandFeature[] = [shaft, shaftRing, ...docks, tube, hull, deepHall, garden, blackHole];

/** Band features whose box reaches into this column box and height range (inclusive). */
export function bandFeaturesNear(x0: number, x1: number, z0: number, z1: number, y0 = -4096, y1 = 4096): BandFeature[] {
  const out: BandFeature[] = [];
  const hit = (f: BandFeature): boolean => f.x1 >= x0 && f.x0 <= x1 && f.z1 >= z0 && f.z0 <= z1 && f.y1 >= y0 && f.y0 <= y1;
  for (const f of FIXED) if (hit(f)) out.push(f);
  // islands in the lots the box touches
  if (y1 >= 94 && y0 <= 300) {
    for (let lz = Math.floor((z0 - 30) / LOT_SKY); lz <= Math.floor((z1 + 30) / LOT_SKY); lz++) {
      for (let lx = Math.floor((x0 - 30) / LOT_SKY); lx <= Math.floor((x1 + 30) / LOT_SKY); lx++) {
        const isl = islandOfLot(lx, lz);
        if (!isl) continue;
        const f = islandFeature(isl, `island-${lx},${lz}`);
        if (hit(f)) out.push(f);
      }
    }
  }
  if (y1 >= 625 && y0 <= 920) {
    for (let lz = Math.floor((z0 - 12) / LOT_VOID); lz <= Math.floor((z1 + 12) / LOT_VOID); lz++) {
      for (let lx = Math.floor((x0 - 12) / LOT_VOID); lx <= Math.floor((x1 + 12) / LOT_VOID); lx++) {
        const rock = rockOfLot(lx, lz);
        if (!rock) continue;
        const f = rockFeature(rock, `rock-${lx},${lz}`);
        if (hit(f)) out.push(f);
      }
    }
  }
  if (y1 >= -400 && y0 <= -150) {
    for (let lz = Math.floor((z0 - 30) / LOT_DEEP); lz <= Math.floor((z1 + 30) / LOT_DEEP); lz++) {
      for (let lx = Math.floor((x0 - 30) / LOT_DEEP); lx <= Math.floor((x1 + 30) / LOT_DEEP); lx++) {
        const h = hallOfLot(lx, lz);
        if (!h) continue;
        const f = hallFeature(h, `hall-${lx},${lz}`);
        if (hit(f)) out.push(f);
      }
    }
  }
  return out;
}

/** The first feature's block at a cell: -1 (nothing here), else a block id; `aboveGround` features need the ground's top. */
export function bandBlockAt(x: number, y: number, z: number, groundTop: () => number): number {
  // quick reject: nothing of the bands lives in the town's own heights
  if (y > -150 && y < 80 && !(x >= EX - 1 && x <= EX + 1 && z >= EZ - 1 && z <= EZ + 1) && !(x >= EX + 1 && x <= EX + 8 && z >= EZ - 4 && z <= EZ + 4)) return -1;
  for (const f of bandFeaturesNear(x, x, z, z, y, y)) {
    if (!inBox(f, x, y, z)) continue;
    const v = f.cell(x, y, z);
    if (v < 0) continue;
    if (f.aboveGround && y <= groundTop()) continue;
    return v;
  }
  return -1;
}

/** The chunk-y values (ascending) of a chunk column that hold some band cell: the streamer tracks them next to the surface chunks. */
export function bandChunkYs(cx: number, cz: number): number[] {
  const S = CHUNK_SIZE;
  const ys = new Set<number>();
  for (const f of bandFeaturesNear(cx * S, cx * S + S - 1, cz * S, cz * S + S - 1)) {
    for (let cy = Math.floor(f.y0 / S); cy <= Math.floor(f.y1 / S); cy++) ys.add(cy);
  }
  return [...ys].sort((a, b) => a - b);
}

/** The elevator stop of a band, or null. */
export function stopOfBand(band: string): { band: string; y: number } | null {
  return ELEVATOR.stops.find((s) => s.band === band) ?? null;
}

// ---- what the bands ask of the child (docs/03 D1: heat in the deep core, no air above the station's hull)

export type Hazard = 'heat' | 'vacuum';
/** The shop item (a body piece) that keeps each hazard off (docs/03 D2: 방열복, 우주복). */
export const HAZARD_SUIT: Readonly<Record<Hazard, string>> = { heat: 'heat_suit', vacuum: 'space_suit' };

/** Inside the station's hull hall or its docking tube there is air. */
export function bandPressurized(x: number, y: number, z: number): boolean {
  if (x > hullBox.x0 && x < hullBox.x1 && z > hullBox.z0 && z < hullBox.z1 && y >= ST_Y && y < hullBox.y1) return true;
  return x > tubeBox.x0 && x < tubeBox.x1 && z > tubeBox.z0 && z < tubeBox.z1 && y > tubeBox.y0 && y < tubeBox.y1;
}

/** What the place asks of the child without the suit: heat in the deep core (below -150), vacuum from 300 m up outside the hull. */
export function bandHazard(x: number, y: number, z: number): Hazard | null {
  if (y < -150) return 'heat';
  if (y >= 300 && !bandPressurized(x, y, z)) return 'vacuum';
  return null;
}

/** Seconds of exposure without the suit until the rescue: the docs/03 D1 gauge rates (heat 60 s, oxygen 30 s). */
export function hazardLimitSec(h: Hazard): number {
  return 100 / (h === 'heat' ? TUNING.gauges.heatDecayPerSecNoGear : TUNING.gauges.oxygenDecayPerSecNoGear);
}

/** One step of the exposure clock: it fills without the suit and drains (faster) with it or away from the hazard. */
export function exposureStep(sec: number, hazard: Hazard | null, suited: boolean, dt: number): number {
  if (hazard && !suited) return Math.min(hazardLimitSec(hazard) + 1, sec + dt);
  return Math.max(0, sec - dt * 5);
}

/** Where the rescue puts the child: heat -> the hospital square (the caller's scene), vacuum -> the station's airlock (the hull's inside). */
export const AIRLOCK = { x: hullBox.x0 + 6.5, y: ST_Y, z: EZ + 5.5 };

export { DARK_PLANK as BAND_DARK, WOOL_WHITE as BAND_WHITE };
