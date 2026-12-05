/**
 * The natural ground under and around the town (R2861①, Dan R2657 -> R2861 "마을 밖·땅속까지 끝없이 파고 짓기").
 *
 * Before: the world was the 240 x 240 m meadow the town builder wrote (y -2 .. surface) over a void: past its edge
 * there was nothing, and under y = -2 nothing to dig. Now every cell of the open world has a block by a pure function
 * of its position, so the client and the server agree on it without storing it:
 *
 *  - the surface: the town's own height (`terrainHeight`) inside the town, rolling hills fading in past 120 m from the
 *    centre, grass on top, two layers of dirt, stone below;
 *  - the deep: stone with pockets of gravel, granite, marble and dirt, and single veins of copper (under -30 m) and gold
 *    trim (under -150 m), down to a rough bedrock floor at `TUNING.world.yMin`;
 *  - trees on the open meadow past the town's edge (never inside the town box, the builder plants those);
 *  - R2904① (Dan R2904 "12살이 기대하는 자유도"): ore veins of coal, iron, gold, ruby and diamond in the depth bands of
 *    `TUNING.mining.ores` (a pickaxe of the ore's tier mines them), and caves — winding tunnels and a few wider rooms
 *    of air between `CAVE_TOP` and `CAVE_BOTTOM`, never reaching the surface (a cave is found by digging into it).
 *
 * A chunk is created filled with this ground (`fillNaturalChunk`), and a cell of a chunk that was never created reads
 * as this ground (`naturalBlock`): untouched ground costs no memory, only an edit makes a chunk. Inside the town box the
 * ground equals what the old `terrain()` wrote (grass / dirt / stone from y -2 to the surface), so the builder's other
 * steps and every saved cell keep their meaning.
 */
import { CHUNK_SIZE, type CubicChunk } from './chunk.js';
import { bandBlockAt, bandFeaturesNear } from './bands.js';
import { TUNING } from './tuning.js';

/** Block ids (town.ts BK, the content palette): repeated here so this file has no import cycle with town.ts. */
const AIR = 0;
const STONE = 1;
const DIRT = 2;
const GRASS = 3;
const BEDROCK = 6;
const GRAVEL = 12;
const GRANITE = 14;
const MARBLE = 15;
const LOG = 21;
const COPPER = 30;
const GOLD_TRIM = 31;
const LEAVES = 45;
/** R2904① ores (town.ts BK.coalOre … BK.diamondOre): mined with a pickaxe of their tier (plot.ts oreTier). */
const COAL_ORE = 71;
const IRON_ORE = 72;
const GOLD_ORE = 73;
const RUBY_ORE = 74;
const DIAMOND_ORE = 75;
/** R2904① open-land blocks: the biomes' ground (snow 13, sandstone 37 were in the palette), the desert's cactus and lake ice. */
const SAND = 11;
const SNOW = 13;
const SANDSTONE = 37;
const WATER = 46;
const CACTUS = 76;
const ICE = 77;
/** Blocks the structures are built from (town.ts BK). */
const GLASS = 9;
const STONE_SLAB = 17;
const OAK_PLANK = 18;
const TORCH = 26;
const THATCH = 36;
const CRATE = 57;
const BARREL = 58;
const COBBLE = 60;
const DARK_PLANK = 62;
const CHEST = 63;

/** The town's centre and its generated meadow box (town.ts TOWN_CENTER, TERRAIN_MIN, TERRAIN_MAX). */
const CENTER = 144;
const BOX_MIN = 24;
const BOX_MAX = 264;
const HILL = { x: 144, z: 102, r: 24, h: 9 } as const;

function hash2(seed: number, x: number, z: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(z, 668265263) + Math.imul(seed, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function hash3(seed: number, x: number, y: number, z: number): number {
  return hash2((seed ^ Math.imul(y, 0x9e3779b1)) | 0, x, z);
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

function noise2(seed: number, x: number, z: number, cell: number): number {
  const gx = Math.floor(x / cell);
  const gz = Math.floor(z / cell);
  const fx = smooth(x / cell - gx);
  const fz = smooth(z / cell - gz);
  const a = hash2(seed, gx, gz);
  const b = hash2(seed, gx + 1, gz);
  const c = hash2(seed, gx, gz + 1);
  const d = hash2(seed, gx + 1, gz + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

function noise3(seed: number, x: number, y: number, z: number, cell: number): number {
  // written out (no closures): it runs a few times for every cell of a deep chunk (fillNaturalChunk budget)
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  const gz = Math.floor(z / cell);
  const fx = smooth(x / cell - gx);
  const fy = smooth(y / cell - gy);
  const fz = smooth(z / cell - gz);
  const s0 = (seed ^ Math.imul(gy, 0x9e3779b1)) | 0;
  const s1 = (seed ^ Math.imul(gy + 1, 0x9e3779b1)) | 0;
  const a0 = hash2(s0, gx, gz);
  const b0 = hash2(s0, gx + 1, gz);
  const c0 = hash2(s0, gx, gz + 1);
  const d0 = hash2(s0, gx + 1, gz + 1);
  const a1 = hash2(s1, gx, gz);
  const b1 = hash2(s1, gx + 1, gz);
  const c1 = hash2(s1, gx, gz + 1);
  const d1 = hash2(s1, gx + 1, gz + 1);
  const ab0 = a0 + (b0 - a0) * fx;
  const cd0 = c0 + (d0 - c0) * fx;
  const p0 = ab0 + (cd0 - ab0) * fz;
  const ab1 = a1 + (b1 - a1) * fx;
  const cd1 = c1 + (d1 - c1) * fx;
  const p1 = ab1 + (cd1 - ab1) * fz;
  return p0 + (p1 - p0) * fy;
}

/** The town's ground height (town.ts `terrainHeight`, the same numbers): flat town, the hill, the meadow. */
function townHeight(x: number, z: number): number {
  const dHill = Math.hypot(x + 0.5 - HILL.x, z + 0.5 - HILL.z);
  let hill = 0;
  if (dHill < HILL.r) {
    const t = 1 - dHill / HILL.r;
    hill = HILL.h * Math.min(1, t * t * (3 - 2 * t) * 1.35);
  }
  const dTown = Math.max(Math.abs(x - CENTER), Math.abs(z - CENTER));
  let meadow = 0;
  if (dTown > 50) {
    const fade = Math.min(1, (dTown - 50) / 26);
    meadow = (noise2(11, x, z, 22) * 5 + noise2(12, x, z, 9) * 1.6) * fade;
  }
  return Math.floor(Math.max(hill, meadow));
}

/** Where the hills of the open land begin (Chebyshev metres from the town centre): the whole town box is inside. */
export const NATURAL_HILLS_FROM = 120;
/** The highest a natural surface gets (m): the hills top out below this. */
export const NATURAL_MAX_SURFACE = 34;
/** The deepest a natural surface gets. */
export const NATURAL_MIN_SURFACE = -6;
/** A tree reaches this far above its ground (trunk up to 6, leaves one more). */
const TREE_REACH = 8;
/** The highest cave cell (m): a cave never opens into the town's foundation or the surface. */
export const CAVE_TOP = TUNING.mining.caves.top;
/** The lowest cave cell (m): the mine band of docs/03 3.2. */
export const CAVE_BOTTOM = TUNING.mining.caves.bottom;

/** Half-width of a tunnel in noise units (measured R2904: ~4% of the mine band is air, one joined tunnel system of ~18k cells per 96 x 48 x 96 m) and the room peak share. */
const TUNNEL_WIDTH = TUNING.mining.caves.tunnelWidth;
const ROOM_SHARE = TUNING.mining.caves.roomShare;

/**
 * A cave cell: tunnels where two smooth 3D noises both sit near their middle (a winding tube), and a few rooms where a
 * coarser noise peaks. Thinner near the top of the band so the roof is solid.
 */
export function isCaveCell(x: number, y: number, z: number): boolean {
  if (y > CAVE_TOP || y < CAVE_BOTTOM) return false;
  const edge = Math.min(1, (CAVE_TOP - y) / 6, (y - CAVE_BOTTOM) / 6);
  const w = TUNNEL_WIDTH * edge;
  if (Math.abs(noise3(71, x, y * 1.5, z, 18) - 0.5) < w && Math.abs(noise3(72, x, y * 1.5, z, 18) - 0.5) < w) return true;
  return noise3(73, x, y * 1.4, z, 26) > 1 - ROOM_SHARE * edge;
}

/** The ore at a cell, or 0: rarest first, each in its TUNING band, in small veins (a 4 x 3 x 4 cell lot, half filled). */
const ORES: ReadonlyArray<{ id: number; key: string; lot: number }> = [
  { id: DIAMOND_ORE, key: 'diamond' },
  { id: RUBY_ORE, key: 'ruby' },
  { id: GOLD_ORE, key: 'gold' },
  { id: IRON_ORE, key: 'iron' },
  { id: COAL_ORE, key: 'coal' }
].map((o) => ({ ...o, lot: TUNING.mining.veinLot[o.key] ?? 0 }));
export function naturalOre(x: number, y: number, z: number): number {
  const lx = Math.floor(x / 4);
  const ly = Math.floor(y / 3);
  const lz = Math.floor(z / 4);
  for (const [i, o] of ORES.entries()) {
    const band = TUNING.mining.ores[o.key];
    if (!band || y < band.minY || y > band.maxY) continue;
    if (hash3(81 + i, lx, ly, lz) >= o.lot) continue;
    if (hash3(91 + i, x, y, z) < 0.5) return o.id;
  }
  return 0;
}

/** Under this the ground is plain stone (the town's foundation look) before the pockets begin. */
const POCKETS_BELOW = -6;

// ---- R2904① biomes of the open land (Dan R2904 "12살이 기대하는 자유도·세계 탐방"): past the town's meadow the land
// turns into a sand desert to the south, a snow land to the north and meadow with lakes east and west; far away
// (beyond ~2 km) the three are mixed by a coarse noise so walking on never ends in one kind of land.
export type Biome = 'meadow' | 'desert' | 'snow';
/** The lakes' water surface (m): a lake column under it holds water up to here. */
export const WATER_LEVEL = 3;
/** Biomes start this far (Chebyshev m) from the town centre and are whole 60 m further out. */
const BIOME_FROM = 140;

function clamp01(t: number): number {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}
function smoothstep(a: number, b: number, t: number): number {
  return smooth(clamp01((t - a) / (b - a)));
}

/** The biome value of a column: > 0.35 desert, < -0.35 snow, else meadow (0 in and near the town). */
function biomeValue(x: number, z: number, dTown: number): number {
  const ramp = clamp01((dTown - BIOME_FROM) / 60);
  if (ramp <= 0) return 0;
  const fade = clamp01(1 - (dTown - 1400) / 1000);
  const bias = Math.max(-1, Math.min(1, (z - CENTER) / 220)) * fade;
  const n = (noise2(21, x, z, 240) - 0.5) * (0.9 + 0.9 * (1 - fade));
  return (bias + n) * ramp;
}

/** The biome of a column of the open world (the town and its meadow are 'meadow'). */
export function naturalBiome(x: number, z: number): Biome {
  const v = biomeValue(x, z, Math.max(Math.abs(x - CENTER), Math.abs(z - CENTER)));
  return v > 0.35 ? 'desert' : v < -0.35 ? 'snow' : 'meadow';
}

/** What a column of the open world is: its surface y, the blocks of its top layers and its water. */
export interface NaturalColumn {
  /** the surface block y */
  h: number;
  biome: Biome;
  /** the surface block */
  top: number;
  /** the block of the next `subDepth` layers under the surface */
  sub: number;
  subDepth: number;
  /** under `sub`, this many layers of `deep` (desert sandstone) before stone */
  deep: number;
  deepDepth: number;
  /** a lake column: water from h + 1 up to WATER_LEVEL (ice on top in the snow land) */
  lake: boolean;
  /** a lake column or its beach (no trees, no structures) */
  shore: boolean;
}

function columnOf(x: number, z: number): NaturalColumn {
  const base = townHeight(x, z);
  const dTown = Math.max(Math.abs(x - CENTER), Math.abs(z - CENTER));
  if (dTown <= NATURAL_HILLS_FROM) return { h: base, biome: 'meadow', top: GRASS, sub: DIRT, subDepth: 2, deep: STONE, deepDepth: 0, lake: false, shore: false };
  const fade = Math.min(1, (dTown - NATURAL_HILLS_FROM) / 60);
  const v = biomeValue(x, z, dTown);
  const dw = smoothstep(0.15, 0.4, v);
  const sw = smoothstep(0.15, 0.4, -v);
  const n = noise2(13, x, z, 64);
  let hills = (n * n * 22 + noise2(14, x, z, 17) * 4) * fade;
  // the desert is low dunes, the snow land a little higher and rounder
  hills = hills * (1 - 0.65 * dw) + (dw * noise2(16, x, z, 11) * 3 + sw * noise2(17, x, z, 30) * 6) * fade;
  let hf = base + hills;
  // lakes (not in the desert): a coarse noise peak pulls the ground down under the water level, a beach around it
  const lakeRamp = clamp01((dTown - 150) / 30) * (1 - dw);
  const L = lakeRamp > 0 ? noise2(15, x, z, 52) * lakeRamp : 0;
  if (L > 0.6) {
    const t = clamp01((L - 0.6) / 0.08);
    hf = hf * (1 - t) + (WATER_LEVEL - 1) * t;
    if (L > 0.68) hf = Math.max(NATURAL_MIN_SURFACE, WATER_LEVEL - 1 - (L - 0.68) * 26);
  }
  const h = Math.min(NATURAL_MAX_SURFACE - 1, Math.floor(hf));
  const biome: Biome = v > 0.35 ? 'desert' : v < -0.35 ? 'snow' : 'meadow';
  const lake = L > 0.6 && h < WATER_LEVEL;
  const shore = L > 0.6 && h <= WATER_LEVEL + 1;
  if (lake) return { h, biome, top: biome === 'snow' ? GRAVEL : SAND, sub: SAND, subDepth: 2, deep: STONE, deepDepth: 0, lake, shore };
  if (shore) return { h, biome, top: SAND, sub: SAND, subDepth: 2, deep: STONE, deepDepth: 0, lake, shore };
  if (biome === 'desert') return { h, biome, top: SAND, sub: SAND, subDepth: 3, deep: SANDSTONE, deepDepth: 3, lake, shore };
  if (biome === 'snow') return { h, biome, top: SNOW, sub: DIRT, subDepth: 2, deep: STONE, deepDepth: 0, lake, shore };
  return { h, biome, top: GRASS, sub: DIRT, subDepth: 2, deep: STONE, deepDepth: 0, lake, shore };
}

/** A column of the open world (its surface, biome, top blocks, water). */
export function naturalColumn(x: number, z: number): NaturalColumn {
  return columnOf(x, z);
}

/** The surface block y of a column of the open world. */
export function naturalHeight(x: number, z: number): number {
  return columnOf(x, z).h;
}

/** The ground block at a cell at or under the surface of its column. */
function groundBlock(x: number, y: number, z: number, col: NaturalColumn): number {
  const yMin = TUNING.world.yMin;
  const h = col.h;
  if (y <= yMin) return BEDROCK;
  if (y <= yMin + 3 && hash3(61, x, y, z) < 0.55 - (y - yMin) * 0.12) return BEDROCK;
  if (y === h) return col.top;
  if (y >= h - col.subDepth) return col.sub;
  if (y >= h - col.subDepth - col.deepDepth) return col.deep;
  if (y >= POCKETS_BELOW) return STONE;
  if (isCaveCell(x, y, z)) return AIR;
  // pockets: blobs of 4 x 3 x 4 cells, their grid shifted per layer so they do not line up in columns
  const by = Math.floor(y / 3);
  const off = Math.floor(hash2(62, by, 0) * 4);
  const b = hash3(63, Math.floor((x + off) / 4), by, Math.floor((z + off) / 4));
  if (b < 0.05) return y > -150 ? GRAVEL : GRANITE;
  if (b < 0.1) return GRANITE;
  if (b < 0.13 && y < -40) return MARBLE;
  if (b < 0.16 && y > -80) return DIRT;
  const ore = naturalOre(x, y, z);
  if (ore) return ore;
  const v = hash3(64, x, y, z);
  if (y < -150 && v < 0.004) return GOLD_TRIM;
  if (y < -30 && v < 0.007) return COPPER;
  return STONE;
}

/** The water a cell above its column's ground holds (water, lake ice) or 0. */
function waterCell(y: number, col: NaturalColumn): number {
  if (!col.lake || y <= col.h || y > WATER_LEVEL) return 0;
  return y === WATER_LEVEL && col.biome === 'snow' ? ICE : WATER;
}


// ---- Trees of the open land: at most one per 9 x 9 m grid cell, never inside the town box (+3 m), never on a beach
// or a structure. The meadow grows oaks, the snow land pines, the desert cacti (fewer).
const TREE_GRID = 9;

type TreeKind = 'oak' | 'pine' | 'cactus';
interface Tree {
  x: number;
  z: number;
  /** first trunk cell */
  y0: number;
  /** trunk height */
  th: number;
  kind: TreeKind;
}

function treeOf(gx: number, gz: number): Tree | null {
  const roll = hash2(51, gx, gz);
  if (roll > 0.42) return null;
  const x = gx * TREE_GRID + 2 + Math.floor(hash2(52, gx, gz) * (TREE_GRID - 4));
  const z = gz * TREE_GRID + 2 + Math.floor(hash2(53, gx, gz) * (TREE_GRID - 4));
  if (x >= BOX_MIN - 3 && x < BOX_MAX + 3 && z >= BOX_MIN - 3 && z < BOX_MAX + 3) return null;
  const col = columnOf(x, z);
  if (col.shore) return null;
  if (structuresNear(x - 2, x + 2, z - 2, z + 2).length > 0) return null;
  const k = hash2(54, gx, gz);
  if (col.biome === 'desert') return roll > 0.14 ? null : { x, z, y0: col.h + 1, th: 1 + Math.floor(k * 3), kind: 'cactus' };
  if (col.biome === 'snow') return { x, z, y0: col.h + 1, th: 5 + Math.floor(k * 3), kind: 'pine' };
  return { x, z, y0: col.h + 1, th: 4 + Math.floor(k * 3), kind: 'oak' };
}

/** The tree block (log, leaves, cactus) a tree puts at a cell, or 0. */
function treeCell(t: Tree, x: number, y: number, z: number): number {
  const top = t.y0 + t.th;
  if (t.kind === 'cactus') return x === t.x && z === t.z && y >= t.y0 && y < top ? CACTUS : 0;
  if (x === t.x && z === t.z && y >= t.y0 && y < top) return LOG;
  const dx = Math.abs(x - t.x);
  const dz = Math.abs(z - t.z);
  if (t.kind === 'pine') {
    // a cone: one leaf on the top, then rings of 1 and 2 by turns down to two cells over the ground
    if (y > top || y < t.y0 + 2) return 0;
    const rel = top - y;
    if (rel === 0) return dx === 0 && dz === 0 ? LEAVES : 0;
    const r = rel % 2 === 1 ? 1 : 2;
    if (dx > r || dz > r) return 0;
    if (r === 2 && dx === 2 && dz === 2) return 0;
    return LEAVES;
  }
  if (y < top - 2 || y > top) return 0;
  const r = y >= top - 0 ? 1 : 2;
  if (dx > r || dz > r) return 0;
  if (r === 2 && dx === 2 && dz === 2) return 0;
  return LEAVES;
}

/** The trees whose cells may reach the box x0..x1, z0..z1 (inclusive). */
function treesNear(x0: number, x1: number, z0: number, z1: number): Tree[] {
  const out: Tree[] = [];
  const gx0 = Math.floor((x0 - 2) / TREE_GRID);
  const gx1 = Math.floor((x1 + 2) / TREE_GRID);
  const gz0 = Math.floor((z0 - 2) / TREE_GRID);
  const gz1 = Math.floor((z1 + 2) / TREE_GRID);
  for (let gz = gz0; gz <= gz1; gz++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      const t = treeOf(gx, gz);
      if (t) out.push(t);
    }
  }
  return out;
}

// ---- R2904① structures found while exploring (Dan R2904 "세계 탐방"): an abandoned cabin and an old mine shaft, each
// with a loot chest (lootChestAt; the server's /v1/world/loot opens it once per child). Two stand just outside the
// town for the first walk (east cabin, north mine); past them about one per 128 x 128 m cell of the open land.
export type StructureKind = 'cabin' | 'mine' | 'dungeon';
export interface Structure {
  id: string;
  kind: StructureKind;
  /** the cabin's corner / the mine's entrance (tunnel centre line z) */
  x: number;
  z: number;
  /** the floor y at the door / the entrance */
  gy: number;
  /** bounding box, inclusive */
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  y0: number;
  y1: number;
}

/** Tunnel steps of a mine (each one metre on, half a metre down): its room is 16 m under the entrance. */
export const MINE_RUN = 32;
const STRUCT_GRID = 128;

/**
 * R3227 the dungeon (docs/03 D9 던전; F10.3.B2): a stair down from a brick gate on the open land to three rooms in the mine
 * band, joined by corridors — enemies of the band's table wait in the second and third room, the third holds a chest with
 * a weapon, ore and a torch. d = metres east of the gate, e = metres across; rooms' floor `yr` = gate ground - 28 (always inside the mine band, y < -9, as the table's enemies need).
 */
export const DUNGEON = { stairs: 28, depth: 28, rooms: [{ d0: 29, d1: 37, hw: 4 }, { d0: 43, d1: 51, hw: 4 }, { d0: 57, d1: 67, hw: 5 }] as const, len: 70, chestD: 65 };
const DUNGEON_GRID = 192;

function makeStructure(id: string, kind: StructureKind, x: number, z: number): Structure {
  if (kind === 'dungeon') {
    const gy = columnOf(x, z).h;
    return { id, kind, x, z, gy, x0: x - 1, x1: x + DUNGEON.len, z0: z - 6, z1: z + 6, y0: gy - DUNGEON.depth - 2, y1: gy + 5 };
  }
  if (kind === 'cabin') {
    const gy = columnOf(x + 3, z + 3).h;
    return { id, kind, x, z, gy, x0: x, x1: x + 6, z0: z, z1: z + 6, y0: gy - 3, y1: gy + 10 };
  }
  const gy = columnOf(x, z).h;
  return { id, kind, x, z, gy, x0: x, x1: x + MINE_RUN + 8, z0: z - 4, z1: z + 4, y0: gy - MINE_RUN / 2, y1: gy + 4 };
}

/** The two by the town (the first walk out of it finds them). */
export const FIXED_STRUCTURES: readonly Structure[] = [makeStructure('cabin-east', 'cabin', 270, 141), makeStructure('mine-north', 'mine', 150, 8)];

const structCache = new Map<number, Structure | null>();
function gridStructure(gx: number, gz: number): Structure | null {
  const key = gx * 65536 + gz;
  const hit = structCache.get(key);
  if (hit !== undefined) return hit;
  if (structCache.size > 4096) structCache.clear();
  let s: Structure | null = null;
  if (hash2(31, gx, gz) < 0.55) {
    const x = gx * STRUCT_GRID + 8 + Math.floor(hash2(32, gx, gz) * 64);
    const z = gz * STRUCT_GRID + 8 + Math.floor(hash2(33, gx, gz) * 104);
    const kind: StructureKind = hash2(34, gx, gz) < 0.5 ? 'cabin' : 'mine';
    const c = makeStructure(`${kind}:${gx}:${gz}`, kind, x, z);
    const near = c.x1 >= BOX_MIN - 40 && c.x0 <= BOX_MAX + 40 && c.z1 >= BOX_MIN - 40 && c.z0 <= BOX_MAX + 40;
    const out = c.x0 < TUNING.world.openMin + 8 || c.x1 >= TUNING.world.openMax - 8 || c.z0 < TUNING.world.openMin + 8 || c.z1 >= TUNING.world.openMax - 8;
    let ok = !near && !out && c.gy <= 28;
    if (ok && kind === 'cabin') {
      const hs = [columnOf(x, z), columnOf(x + 6, z), columnOf(x, z + 6), columnOf(x + 6, z + 6), columnOf(x + 3, z + 3)];
      ok = !hs.some((h) => h.shore) && Math.max(...hs.map((h) => h.h)) - Math.min(...hs.map((h) => h.h)) <= 3;
    }
    if (ok && kind === 'mine') ok = !columnOf(x, z).shore && !columnOf(x + MINE_RUN + 4, z).shore;
    if (ok) s = c;
  }
  structCache.set(key, s);
  return s;
}

const dungeonCache = new Map<number, Structure | null>();
/** The dungeon of a 192 m cell of the open land, if the cell has one (about half do, none near the town). */
function gridDungeon(gx: number, gz: number): Structure | null {
  const key = gx * 65536 + gz;
  const hit = dungeonCache.get(key);
  if (hit !== undefined) return hit;
  if (dungeonCache.size > 4096) dungeonCache.clear();
  let s: Structure | null = null;
  if (hash2(51, gx, gz) < 0.5) {
    const x = gx * DUNGEON_GRID + 16 + Math.floor(hash2(52, gx, gz) * 100);
    const z = gz * DUNGEON_GRID + 16 + Math.floor(hash2(53, gx, gz) * 150);
    const c = makeStructure(`dungeon:${gx}:${gz}`, 'dungeon', x, z);
    const near = c.x1 >= BOX_MIN - 40 && c.x0 <= BOX_MAX + 40 && c.z1 >= BOX_MIN - 40 && c.z0 <= BOX_MAX + 40;
    const out = c.x0 < TUNING.world.openMin + 8 || c.x1 >= TUNING.world.openMax - 8 || c.z0 < TUNING.world.openMin + 8 || c.z1 >= TUNING.world.openMax - 8;
    const col = columnOf(x, z);
    if (!near && !out && c.gy <= 18 && c.gy >= WATER_LEVEL + 1 && !col.shore && !col.lake) s = c;
  }
  dungeonCache.set(key, s);
  return s;
}

/** The structures whose box reaches the columns x0..x1, z0..z1 (inclusive). */
export function structuresNear(x0: number, x1: number, z0: number, z1: number): Structure[] {
  const out: Structure[] = [];
  for (const s of FIXED_STRUCTURES) if (s.x1 >= x0 && s.x0 <= x1 && s.z1 >= z0 && s.z0 <= z1) out.push(s);
  const gx0 = Math.floor(x0 / STRUCT_GRID);
  const gx1 = Math.floor(x1 / STRUCT_GRID);
  const gz0 = Math.floor(z0 / STRUCT_GRID);
  const gz1 = Math.floor(z1 / STRUCT_GRID);
  for (let gz = gz0; gz <= gz1; gz++) {
    for (let gx = gx0; gx <= gx1; gx++) {
      const s = gridStructure(gx, gz);
      if (s && s.x1 >= x0 && s.x0 <= x1 && s.z1 >= z0 && s.z0 <= z1) out.push(s);
    }
  }
  // R3227 dungeons (a coarser grid; their boxes are 62 m long)
  for (let gz = Math.floor((z0 - 8) / DUNGEON_GRID); gz <= Math.floor((z1 + 8) / DUNGEON_GRID); gz++) {
    for (let gx = Math.floor((x0 - DUNGEON.len - 2) / DUNGEON_GRID); gx <= Math.floor((x1 + 2) / DUNGEON_GRID); gx++) {
      const s = gridDungeon(gx, gz);
      if (s && s.x1 >= x0 && s.x0 <= x1 && s.z1 >= z0 && s.z0 <= z1) out.push(s);
    }
  }
  return out;
}

/** The structure standing on a column (its box), or null: the place name the HUD shows ('Old Cabin', 'Old Mine'). */
export function structureAt(x: number, z: number): Structure | null {
  return structuresNear(x, x, z, z)[0] ?? null;
}

/** The cell of a structure's loot chest. */
export function lootChestCell(s: Structure): { x: number; y: number; z: number } {
  if (s.kind === 'dungeon') return { x: s.x + DUNGEON.chestD, y: s.gy - DUNGEON.depth + 1, z: s.z };
  return s.kind === 'cabin' ? { x: s.x + 5, y: s.gy + 1, z: s.z + 5 } : { x: s.x + MINE_RUN + 6, y: s.gy - MINE_RUN / 2 + 1, z: s.z + 2 };
}

/**
 * What a structure puts at a cell (AIR included), or -1 where the ground stays natural. `col` is the cell's column.
 * Cabin: cobble foundation down to the ground, dark plank floor, plank walls with log corners (a door hole, open
 * windows, a few planks gone), a thatch roof (a few holes), inside a chest, crates, a barrel and a torch.
 * Mine: a 3 m wide tunnel going down half a metre a metre (cobble and slab steps, walkable), log frames and torches,
 * to a stone room 16 m down with ore in its walls and a chest.
 */
function structureCell(s: Structure, x: number, y: number, z: number, col: NaturalColumn): number {
  if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1 || y < s.y0 || y > s.y1) return -1;
  if (s.kind === 'dungeon') return dungeonCell(s, x, y, z);
  if (s.kind === 'cabin') {
    const fx = x - s.x;
    const fz = z - s.z;
    const ry = y - s.gy;
    if (ry < 0) return y > col.h ? COBBLE : -1;
    if (ry === 0) return DARK_PLANK;
    if (ry <= 3) {
      const ex = fx === 0 || fx === 6;
      const ez = fz === 0 || fz === 6;
      if (ex && ez) return LOG;
      if (ex || ez) {
        if (fz === 0 && fx === 3 && ry <= 2) return AIR;
        if (ex && fz === 3 && ry === 2) return AIR;
        if (fz === 6 && (fx === 2 || fx === 4) && ry === 2) return GLASS;
        if (ry >= 2 && hash3(41, x, y, z) < 0.12) return AIR;
        return OAK_PLANK;
      }
      if (ry === 1) {
        if (fx === 5 && fz === 5) return CHEST;
        if (fx === 1 && fz === 5) return CRATE;
        if (fx === 5 && fz === 1) return BARREL;
        if (fx === 1 && fz === 1) return TORCH;
      }
      if (ry === 2 && fx === 1 && fz === 5) return CRATE;
      return AIR;
    }
    if (ry <= 7) {
      const k = ry - 4;
      if (fx >= k && fx <= 6 - k && fz >= k && fz <= 6 - k) return k > 0 && k < 3 && hash3(42, x, y, z) < 0.06 ? AIR : THATCH;
      return AIR;
    }
    return AIR;
  }
  // mine
  const d = x - s.x;
  const dz = z - s.z;
  const adz = Math.abs(dz);
  const yr = s.gy - MINE_RUN / 2; // the room's floor cell
  if (d > MINE_RUN) {
    // the room: d 33..39, |dz| <= 3, air yr+1 .. yr+4, a stone shell around it (d 40, |dz| 4, the roof yr+5)
    if (y < yr || y > yr + 5) return -1;
    const inside = d <= MINE_RUN + 7 && adz <= 3 && y > yr && y < yr + 5;
    if (!inside) {
      if (y === yr && adz <= 3 && d <= MINE_RUN + 7) return COBBLE;
      if (d === MINE_RUN + 8) {
        if (y === yr + 2 && adz <= 2) return [COAL_ORE, IRON_ORE, GOLD_ORE, IRON_ORE, COAL_ORE][dz + 2]!;
        return STONE;
      }
      if (dz === -4 && y === yr + 1 && (d === MINE_RUN + 3 || d === MINE_RUN + 5)) return d === MINE_RUN + 3 ? COAL_ORE : IRON_ORE;
      if (dz === -4 && y === yr + 2 && d === MINE_RUN + 5) return RUBY_ORE;
      if (dz === 4 && y === yr + 1 && d === MINE_RUN + 4) return IRON_ORE;
      if (dz === 4 && y === yr + 3 && d === MINE_RUN + 6) return DIAMOND_ORE;
      return STONE;
    }
    if (y === yr + 1) {
      if (d === MINE_RUN + 6 && dz === 2) return CHEST;
      if (d === MINE_RUN + 7 && dz === 3) return CRATE;
      if (d === MINE_RUN + 2 && dz === 3) return BARREL;
      if (adz === 3 && (d === MINE_RUN + 1 || d === MINE_RUN + 7)) return TORCH;
    }
    return AIR;
  }
  // the tunnel: step d's floor cell, a full cobble block on even steps and a slab on odd ones
  const yf = s.gy - Math.floor(d / 2);
  if (y < yf || y > yf + 4) {
    // the room's front wall over and under the tunnel's mouth
    return d === MINE_RUN && y >= yr && y <= yr + 5 ? STONE : -1;
  }
  const frame = d % 4 === 0;
  if (adz <= 1) {
    if (y === yf) return d % 2 === 0 ? COBBLE : STONE_SLAB;
    if (y === yf + 4) return frame ? DARK_PLANK : d === MINE_RUN ? STONE : -1;
    if (y === yf + 1 && dz === 1 && d % 8 === 4) return TORCH;
    return AIR;
  }
  if (adz === 2 && frame) return y === yf ? -1 : y === yf + 4 ? DARK_PLANK : LOG;
  // the room's front wall beside the tunnel's mouth
  if (d === MINE_RUN && y >= yr && y <= yr + 5) return STONE;
  return -1;
}

const STONE_BRICK = 70;
/** The lantern of the gate (town.ts BK.lantern 27). */
const LANTERN = 27;
/** What a dungeon puts at a cell (AIR included), or -1 where the rock stays. */
function dungeonCell(s: Structure, x: number, y: number, z: number): number {
  const d = x - s.x;
  const e = z - s.z;
  const ae = Math.abs(e);
  const yr = s.gy - DUNGEON.depth;
  // the gate over the ground: two brick posts with a lantern on top, a lintel between
  if (d >= -1 && d <= 0 && y > s.gy && y <= s.gy + 5) {
    if (ae === 2 && d === 0) return y === s.gy + 5 ? LANTERN : STONE_BRICK;
    if (ae <= 1 && d === 0) return y === s.gy + 4 ? STONE_BRICK : y > s.gy + 4 ? -1 : AIR;
    return -1;
  }
  // the stair: one step down a metre, floor of brick, three cells of air, brick lining, a torch every fifth step
  if (d >= 0 && d < DUNGEON.stairs) {
    const yf = s.gy - d;
    if (ae > 2 || y < yf || y > yf + 4) return -1;
    if (ae === 2) return STONE_BRICK;
    if (y === yf) return STONE_BRICK;
    if (y === yf + 4) return d > 1 ? STONE_BRICK : -1;
    if (ae === 1 && y === yf + 2 && d % 5 === 2) return TORCH;
    return AIR;
  }
  // rooms and the corridors between them
  const rooms = DUNGEON.rooms;
  let inRoom = -1;
  for (let i = 0; i < rooms.length; i++) if (d >= rooms[i]!.d0 - 1 && d <= rooms[i]!.d1 + 1 && ae <= rooms[i]!.hw + 1) inRoom = i;
  const inCorr = !(inRoom >= 0) && ae <= 2 && d >= DUNGEON.stairs - 1 && d <= rooms[2]!.d0;
  if (inRoom < 0 && !inCorr) return -1;
  if (y < yr || y > yr + 5) return -1;
  const hw = inRoom >= 0 ? rooms[inRoom]!.hw : 1;
  const d0 = inRoom >= 0 ? rooms[inRoom]!.d0 : -1e9;
  const d1 = inRoom >= 0 ? rooms[inRoom]!.d1 : 1e9;
  const inside = inRoom >= 0 ? d >= d0 && d <= d1 && ae <= hw : ae <= 1;
  if (!inside) {
    // the wall may be open where a corridor or the stair arrives
    if (inRoom >= 0 && ae <= 1 && (d === d0 - 1 || d === d1 + 1) && y > yr && y < yr + 4) return AIR;
    return STONE_BRICK;
  }
  if (y === yr) return STONE_BRICK;
  if (y === yr + 5 || (inRoom < 0 && y === yr + 4)) return STONE_BRICK;
  if (inRoom >= 0 && y >= yr + 5) return STONE_BRICK;
  if (inRoom < 0 && y === yr + 1 && ae === 1 && d % 6 === 2) return TORCH;
  if (inRoom >= 0 && y === yr + 1) {
    if (inRoom === 2 && d === DUNGEON.chestD && e === 0) return CHEST;
    if (inRoom === 2 && ((d === d0 + 1 && ae === hw - 1) || (d === d1 - 1 && ae === hw - 1))) return CRATE;
    if ((d === d0 + 1 || d === d1 - 1) && ae === hw) return TORCH;
    if (inRoom === 1 && (d === d0 + 4 || d === d0 + 5) && ae === 2) return STONE_BRICK;
  }
  if (inRoom >= 0 && y === yr + 2 && inRoom === 1 && (d === d0 + 4 || d === d0 + 5) && ae === 2) return STONE_BRICK;
  return y <= yr + 4 ? AIR : STONE_BRICK;
}

/** The structure cell at (x, y, z) if a structure decides it, or -1. */
function structureBlock(x: number, y: number, z: number, col: () => NaturalColumn): number {
  for (const s of structuresNear(x, x, z, z)) {
    if (y < s.y0 || y > s.y1) continue;
    const c = structureCell(s, x, y, z, col());
    if (c >= 0) return c;
  }
  return -1;
}

/** A loot chest of the open land: where it is and what it holds (the server grants it once per child). */
export interface LootChest {
  id: string;
  kind: StructureKind;
  x: number;
  y: number;
  z: number;
  /** blocks (ores included) into the build stock: [block id, count]. No coins: coins are earned by speaking only
   * (COIN_RULES) — a found ore becomes coins when the child sells it in English (/v1/shop/sell-ore). */
  blocks: ReadonlyArray<readonly [number, number]>;
  /** a shop item key (a tool) the child then owns, or null */
  item: string | null;
}

function lootOf(s: Structure): LootChest {
  const at = lootChestCell(s);
  const base = { id: s.id, kind: s.kind, ...at };
  if (s.id === 'cabin-east') return { ...base, item: 'pickaxe', blocks: [[COAL_ORE, 3], [TORCH, 4], [LOG, 4]] };
  if (s.id === 'mine-north') return { ...base, item: null, blocks: [[IRON_ORE, 4], [COAL_ORE, 6], [GOLD_ORE, 1], [TORCH, 6]] };
  const r = (k: number): number => hash2(100 + k, s.x, s.z);
  if (s.kind === 'dungeon') {
    // the dungeon's chest: iron and gold for sure, a ruby or a diamond sometimes, and a weapon the child may not have bought yet
    const blocks: Array<[number, number]> = [[IRON_ORE, 4 + Math.floor(r(1) * 4)], [GOLD_ORE, 2 + Math.floor(r(2) * 3)], [COAL_ORE, 4], [TORCH, 6]];
    if (r(3) < 0.5) blocks.push([RUBY_ORE, 1 + Math.floor(r(4) * 2)]);
    if (r(5) < 0.3) blocks.push([DIAMOND_ORE, 1 + Math.floor(r(6) * 2)]);
    const w = r(7);
    const item = w < 0.3 ? 'iron_sword' : w < 0.55 ? 'bow' : w < 0.7 ? 'wand' : w < 0.78 ? 'diamond_sword' : w < 0.9 ? 'slingshot' : 'wood_sword';
    return { ...base, item, blocks };
  }
  const blocks: Array<[number, number]> = [];
  if (s.kind === 'cabin') {
    blocks.push([LOG, 2 + Math.floor(r(1) * 4)], [TORCH, 2 + Math.floor(r(2) * 4)], [COAL_ORE, 1 + Math.floor(r(3) * 3)]);
    if (r(4) < 0.4) blocks.push([IRON_ORE, 1 + Math.floor(r(5) * 2)]);
    const it = r(6);
    const item = it < 0.12 ? 'axe' : it < 0.24 ? 'shovel' : it < 0.3 ? 'sword' : null;
    return { ...base, item, blocks };
  }
  blocks.push([COAL_ORE, 3 + Math.floor(r(1) * 4)], [IRON_ORE, 2 + Math.floor(r(2) * 3)], [TORCH, 4]);
  if (r(3) < 0.6) blocks.push([GOLD_ORE, 1 + Math.floor(r(4) * 2)]);
  if (r(5) < 0.3) blocks.push([RUBY_ORE, 1]);
  if (r(6) < 0.1) blocks.push([DIAMOND_ORE, 1]);
  return { ...base, item: null, blocks };
}

/** The loot chest at a cell, or null (only a structure's own chest cell is one). */
export function lootChestAt(x: number, y: number, z: number): LootChest | null {
  for (const s of structuresNear(x, x, z, z)) {
    const c = lootChestCell(s);
    if (c.x === x && c.y === y && c.z === z) return lootOf(s);
  }
  return null;
}

/** The loot chests of the structures reaching x0..x1, z0..z1 (a map or a test looks them up). */
export function lootChestsNear(x0: number, x1: number, z0: number, z1: number): LootChest[] {
  return structuresNear(x0, x1, z0, z1).map(lootOf);
}

/** The natural block at any cell of the world (what an untouched cell holds). */
export function naturalBlock(x: number, y: number, z: number): number {
  if (y <= TUNING.world.yMin) return BEDROCK;
  let col: NaturalColumn | null = null;
  const colOf = (): NaturalColumn => (col ??= columnOf(x, z));
  // R3227 the vertical bands (bands.ts): the elevator, sky islands, the station, deep space, the deep halls
  const band = bandBlockAt(x, y, z, () => colOf().h);
  if (band >= 0) return band;
  if (y <= NATURAL_MAX_SURFACE + TREE_REACH || y <= TUNING.world.yMin + 3) {
    const st = structureBlock(x, y, z, colOf);
    if (st >= 0) return st;
    const c = colOf();
    if (y <= c.h) return groundBlock(x, y, z, c);
    const w = waterCell(y, c);
    if (w) return w;
    if (y > c.h + TREE_REACH + 1 && y > NATURAL_MAX_SURFACE) return AIR;
    // logs first, then leaves (two trees' crowns may meet; a trunk always shows)
    const ts = treesNear(x, x, z, z);
    let leaf = 0;
    for (const t of ts) {
      const tc = treeCell(t, x, y, z);
      if (tc === LOG || tc === CACTUS) return tc;
      if (tc) leaf = tc;
    }
    return leaf;
  }
  return AIR;
}

/**
 * Fill a new chunk with the natural ground (a fresh chunk is all air). Writes the palette directly, column by column:
 * one column look-up per column, then the cells, the water, the trees, the structures. Returns false when the chunk
 * stayed all air.
 */
export function fillNaturalChunk(chunk: CubicChunk): boolean {
  const S = CHUNK_SIZE;
  const x0 = chunk.cx * S;
  const y0 = chunk.cy * S;
  const z0 = chunk.cz * S;
  const yMin = TUNING.world.yMin;
  // R3227 band features reaching into this chunk (the elevator, islands, the station, halls)
  const bands = bandFeaturesNear(x0, x0 + S - 1, z0, z0 + S - 1, y0, y0 + S - 1);
  // wholly above any ground, tree and structure: air (unless a band feature stands here)
  if (y0 > NATURAL_MAX_SURFACE + TREE_REACH && y0 + S - 1 > yMin + 3 && bands.length === 0) return false;
  let any = false;
  const put = (lx: number, ly: number, lz: number, id: number): void => chunk.generateVoxel(lx, ly, lz, id);
  const cols: NaturalColumn[] = new Array(S * S);
  let maxH = -Infinity;
  for (let lz = 0; lz < S; lz++) {
    for (let lx = 0; lx < S; lx++) {
      const x = x0 + lx;
      const z = z0 + lz;
      const col = columnOf(x, z);
      cols[lz * S + lx] = col;
      const h = col.h;
      if (h > maxH) maxH = h;
      const top = Math.min(S - 1, h - y0);
      for (let ly = 0; ly <= top; ly++) {
        put(lx, ly, lz, groundBlock(x, y0 + ly, z, col));
        any = true;
      }
      if (col.lake) {
        for (let y = Math.max(y0, h + 1); y <= Math.min(y0 + S - 1, WATER_LEVEL); y++) {
          put(lx, y - y0, lz, waterCell(y, col));
          any = true;
        }
      }
    }
  }
  // trees: only where the ground left air, leaves first then trunks
  if (y0 + S - 1 >= NATURAL_MIN_SURFACE && y0 <= maxH + TREE_REACH + 1) {
    const ts = treesNear(x0, x0 + S - 1, z0, z0 + S - 1);
    for (const leaves of [true, false]) {
      for (const t of ts) {
        const top = t.y0 + t.th;
        for (let y = Math.max(y0, t.y0); y <= Math.min(y0 + S - 1, top); y++) {
          for (let z = Math.max(z0, t.z - 2); z <= Math.min(z0 + S - 1, t.z + 2); z++) {
            for (let x = Math.max(x0, t.x - 2); x <= Math.min(x0 + S - 1, t.x + 2); x++) {
              const c = treeCell(t, x, y, z);
              if (!c || leaves !== (c === LEAVES)) continue;
              const lx = x - x0;
              const ly = y - y0;
              const lz = z - z0;
              const cur = chunk.palette[chunk.voxels[(ly * S + lz) * S + lx]!] ?? 0;
              if (cur !== AIR && !(!leaves && cur === LEAVES)) continue;
              put(lx, ly, lz, c);
              any = true;
            }
          }
        }
      }
    }
  }
  // structures last: they decide their cells over the ground and the trees
  for (const s of structuresNear(x0, x0 + S - 1, z0, z0 + S - 1)) {
    if (s.y1 < y0 || s.y0 > y0 + S - 1) continue;
    for (let z = Math.max(z0, s.z0); z <= Math.min(z0 + S - 1, s.z1); z++) {
      for (let x = Math.max(x0, s.x0); x <= Math.min(x0 + S - 1, s.x1); x++) {
        const col = cols[(z - z0) * S + (x - x0)]!;
        for (let y = Math.max(y0, s.y0); y <= Math.min(y0 + S - 1, s.y1); y++) {
          const c = structureCell(s, x, y, z, col);
          if (c < 0) continue;
          put(x - x0, y - y0, z - z0, c);
          if (c !== AIR) any = true;
        }
      }
    }
  }
  // the bands last: a carved hall or shaft decides its cells over the ground, an island or hull over the air
  for (const f of bands) {
    for (let z = Math.max(z0, f.z0); z <= Math.min(z0 + S - 1, f.z1); z++) {
      for (let x = Math.max(x0, f.x0); x <= Math.min(x0 + S - 1, f.x1); x++) {
        const col = f.aboveGround ? cols[(z - z0) * S + (x - x0)]! : null;
        for (let y = Math.max(y0, f.y0); y <= Math.min(y0 + S - 1, f.y1); y++) {
          // a feature earlier in the order wins where two overlap (same rule as bandBlockAt)
          let v = f.cell(x, y, z);
          if (v < 0 || (col && y <= col.h)) continue;
          for (const g of bands) {
            if (g === f) break;
            if (x < g.x0 || x > g.x1 || y < g.y0 || y > g.y1 || z < g.z0 || z > g.z1) continue;
            const gv = g.cell(x, y, z);
            if (gv >= 0 && !(g.aboveGround && y <= columnOf(x, z).h)) {
              v = gv;
              break;
            }
          }
          put(x - x0, y - y0, z - z0, v);
          if (v !== AIR) any = true;
        }
      }
    }
  }
  chunk.dirty = true;
  return any;
}

/** The chunk-y range (inclusive) whose chunks of a chunk column can show the natural surface (ground faces, water, trees, structures). */
export function naturalSurfaceChunkRange(cx: number, cz: number): [number, number] {
  const S = CHUNK_SIZE;
  let lo = Infinity;
  let hi = -Infinity;
  for (let lz = 0; lz < S; lz++) {
    for (let lx = 0; lx < S; lx++) {
      const h = naturalHeight(cx * S + lx, cz * S + lz);
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
  }
  lo = Math.floor((lo - 1) / S);
  hi = Math.floor((Math.max(hi, WATER_LEVEL) + TREE_REACH + 1) / S);
  // a structure under the ground (the mine's tunnel and room) is seen from inside: its chunks stream with the column
  for (const s of structuresNear(cx * S, cx * S + S - 1, cz * S, cz * S + S - 1)) {
    lo = Math.min(lo, Math.floor(s.y0 / S));
    hi = Math.max(hi, Math.floor(s.y1 / S));
  }
  return [lo, hi];
}


/** The dungeon whose rooms or corridors (not the stair) hold this cell's air, or null: the spawn rules treat it as cave. */
export function dungeonRoomAt(x: number, y: number, z: number): Structure | null {
  for (const s of structuresNear(x, x, z, z)) {
    if (s.kind !== 'dungeon') continue;
    const d = x - s.x;
    const yr = s.gy - DUNGEON.depth;
    if (d >= DUNGEON.stairs && y > yr && y <= yr + 4 && naturalBlock(x, y, z) === 0) return s;
  }
  return null;
}

/** The centres of a dungeon's second and third room at floor height (where its guards stand). */
export function dungeonGuardSpots(s: Structure): Array<{ x: number; y: number; z: number; room: number }> {
  const yr = s.gy - DUNGEON.depth;
  return [1, 2].map((i) => ({ x: s.x + Math.floor((DUNGEON.rooms[i]!.d0 + DUNGEON.rooms[i]!.d1) / 2), y: yr + 1, z: s.z, room: i }));
}
