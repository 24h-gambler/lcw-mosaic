// R2904① (Dan R2904 "12살이 기대하는 자유도 — 세계 탐방"): past the town the open land is more than one meadow — a sand
// desert to the south, a snow land to the north, lakes east and west — and on the way there are an abandoned cabin
// and an old mine shaft with loot chests. All of it is the same pure function of position the client draws and the
// server checks (natural.ts), so a filled chunk and a read-through cell agree, and the chest cell is protected.
import { describe, expect, it } from 'vitest';
import {
  BK,
  CHUNK_SIZE,
  CubicChunk,
  FIXED_STRUCTURES,
  MINE_RUN,
  ORE_BLOCKS,
  VoxelWorld,
  WATER_LEVEL,
  applyPlotOp,
  buildCellRule,
  fillNaturalChunk,
  lootChestAt,
  lootChestCell,
  lootChestsNear,
  naturalBiome,
  naturalBlock,
  naturalColumn,
  naturalHeight,
  naturalSurfaceChunkRange,
  starterInventory,
  structureAt,
  structuresNear,
  terrainHeight
} from '../index.js';

function chunkDiff(cx: number, cy: number, cz: number): string[] {
  const c = new CubicChunk(cx, cy, cz);
  fillNaturalChunk(c);
  const bad: string[] = [];
  for (let ly = 0; ly < CHUNK_SIZE; ly++) {
    for (let lz = 0; lz < CHUNK_SIZE; lz++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const x = cx * CHUNK_SIZE + lx;
        const y = cy * CHUNK_SIZE + ly;
        const z = cz * CHUNK_SIZE + lz;
        const a = c.getVoxel(lx, ly, lz);
        const b = naturalBlock(x, y, z);
        if (a !== b && bad.length < 5) bad.push(`${x},${y},${z}: chunk ${a} cell ${b}`);
      }
    }
  }
  return bad;
}

const cc = (v: number): number => Math.floor(v / CHUNK_SIZE);

describe('biomes of the open land (R2904①)', () => {
  it('south is a sand desert, north a snow land, the town and its meadow stay as they were', () => {
    const count = (x0: number, z0: number): Record<string, number> => {
      const out: Record<string, number> = { meadow: 0, desert: 0, snow: 0 };
      for (let i = 0; i < 400; i++) out[naturalBiome(x0 + (i % 20) * 7, z0 + Math.floor(i / 20) * 7)]!++;
      return out;
    };
    const south = count(80, 420);
    const north = count(80, -260);
    expect(south.desert).toBeGreaterThan(350);
    expect(north.snow).toBeGreaterThan(350);
    // the town box and the ring of meadow around it: no biome, the town ground of before
    for (let i = 0; i < 500; i++) {
      const x = 24 + ((i * 37) % 290);
      const z = 24 + ((i * 91) % 290);
      if (Math.max(Math.abs(x - 144), Math.abs(z - 144)) <= 140) expect(naturalBiome(x, z)).toBe('meadow');
      if (x < 264 && z < 264) expect(naturalHeight(x, z)).toBe(terrainHeight(x, z));
    }
    // far away the three are mixed (walking on never ends in one land)
    const far: Record<string, number> = { meadow: 0, desert: 0, snow: 0 };
    for (let i = 0; i < 3000; i++) far[naturalBiome(6000 + (i % 60) * 97, -9000 + Math.floor(i / 60) * 97)]!++;
    for (const k of ['meadow', 'desert', 'snow']) expect(far[k]!).toBeGreaterThan(300);
  });

  it('each biome has its ground: desert sand over sandstone with cacti, snow over dirt with pines', () => {
    let cactus = 0;
    for (let x = 60; x < 260; x++) {
      for (let z = 430; z < 470; z++) {
        const c = naturalColumn(x, z);
        if (c.shore) continue;
        expect(c.biome).toBe('desert');
        expect(naturalBlock(x, c.h, z)).toBe(BK.sand);
        expect(naturalBlock(x, c.h - 3, z)).toBe(BK.sand);
        expect(naturalBlock(x, c.h - 5, z)).toBe(BK.sandstone);
        if (structureAt(x, z)) continue;
        const up = naturalBlock(x, c.h + 1, z);
        expect(up === BK.log || up === BK.leaves).toBe(false);
        if (up === BK.cactus) cactus++;
      }
    }
    expect(cactus).toBeGreaterThan(5);
    let pines = 0;
    for (let x = 60; x < 260; x++) {
      for (let z = -300; z < -260; z++) {
        const c = naturalColumn(x, z);
        if (c.shore || structureAt(x, z)) continue;
        expect(naturalBlock(x, c.h, z)).toBe(BK.snow);
        expect(naturalBlock(x, c.h - 1, z)).toBe(BK.dirt);
        if (naturalBlock(x, c.h + 1, z) === BK.log) pines++;
      }
    }
    expect(pines).toBeGreaterThan(5);
  });

  it('lakes hold water up to the water level over a sand bed, with beaches; ice on the snow land lakes', () => {
    let lakes = 0;
    let ice = 0;
    let deep = 0;
    for (let x = -1500; x < 1800; x += 3) {
      for (let z = -1500; z < 1800; z += 9) {
        const c = naturalColumn(x, z);
        if (!c.lake || structureAt(x, z)) continue;
        lakes++;
        expect(c.h).toBeLessThan(WATER_LEVEL);
        expect(naturalBlock(x, c.h, z)).toBe(c.biome === 'snow' ? BK.gravel : BK.sand);
        for (let y = c.h + 1; y < WATER_LEVEL; y++) expect(naturalBlock(x, y, z)).toBe(BK.water);
        const top = naturalBlock(x, WATER_LEVEL, z);
        expect(top).toBe(c.biome === 'snow' ? BK.ice : BK.water);
        if (top === BK.ice) ice++;
        expect(naturalBlock(x, WATER_LEVEL + 1, z)).toBe(0);
        if (WATER_LEVEL - c.h >= 4) deep++;
      }
    }
    expect(lakes).toBeGreaterThan(200);
    expect(ice).toBeGreaterThan(10);
    expect(deep).toBeGreaterThan(10);
    // no lake in the town or in the desert
    for (let i = 0; i < 2000; i++) {
      const x = -2000 + ((i * 7919) % 4000);
      const z = 300 + ((i * 104729) % 700);
      const c = naturalColumn(x, z);
      if (c.biome === 'desert') expect(c.lake).toBe(false);
    }
  });

  it('a filled chunk equals the cell function in the desert, the snow land, a lake and over the structures', () => {
    const cases: Array<[number, number, number]> = [[8, 0, 28], [8, 0, -18], [8, -1, -18]];
    // a lake chunk
    let lake: [number, number] | null = null;
    for (let x = 300; x < 1500 && !lake; x += 5) for (let z = -300; z < 600 && !lake; z += 5) if (naturalColumn(x, z).lake && naturalColumn(x, z).h <= -2) lake = [x, z];
    expect(lake).not.toBeNull();
    cases.push([cc(lake![0]), 0, cc(lake![1])], [cc(lake![0]), -1, cc(lake![1])]);
    for (const s of [...FIXED_STRUCTURES, ...structuresNear(-1500, 1500, -1500, 1500).slice(0, 6)]) {
      for (let cy = cc(s.y0); cy <= cc(s.y1); cy++) for (let cx = cc(s.x0); cx <= cc(s.x1); cx++) cases.push([cx, cy, cc(s.z0)], [cx, cy, cc(s.z1)]);
    }
    for (const [cx, cy, cz] of cases) expect(chunkDiff(cx, cy, cz)).toEqual([]);
  });
});

describe('structures and loot chests (R2904①)', () => {
  it('the east cabin and the north mine stand just outside the town; more across the open land', () => {
    const [cabin, mine] = FIXED_STRUCTURES;
    expect(cabin!.kind).toBe('cabin');
    expect(mine!.kind).toBe('mine');
    for (const s of FIXED_STRUCTURES) {
      expect(s.x0 >= 264 || s.z1 < 24 || s.z0 >= 264 || s.x1 < 24).toBe(true);
      expect(Math.max(Math.abs(s.x - 144), Math.abs(s.z - 144))).toBeLessThan(140);
    }
    const all = structuresNear(-3000, 3000, -3000, 3000);
    const kinds = { cabin: all.filter((s) => s.kind === 'cabin').length, mine: all.filter((s) => s.kind === 'mine').length };
    expect(kinds.cabin).toBeGreaterThan(100);
    expect(kinds.mine).toBeGreaterThan(100);
    // structures never overlap each other or the town box (+40 m)
    for (const s of all) {
      if (FIXED_STRUCTURES.includes(s)) continue;
      expect(s.x1 < -16 || s.x0 > 304 || s.z1 < -16 || s.z0 > 304).toBe(true);
    }
  });

  it('a cabin: plank walls, a door hole, a thatch roof, a chest inside; standing on its floor', () => {
    const s = FIXED_STRUCTURES[0]!;
    expect(naturalBlock(s.x, s.gy, s.z)).toBe(BK.darkPlank);
    expect(naturalBlock(s.x, s.gy + 1, s.z)).toBe(BK.log);
    expect(naturalBlock(s.x + 3, s.gy + 1, s.z)).toBe(0); // the door
    expect(naturalBlock(s.x + 3, s.gy + 2, s.z)).toBe(0);
    expect(naturalBlock(s.x + 3, s.gy + 3, s.z)).toBe(BK.oakPlank);
    expect(naturalBlock(s.x + 3, s.gy + 7, s.z + 3)).toBe(BK.thatch);
    const c = lootChestCell(s);
    expect(naturalBlock(c.x, c.y, c.z)).toBe(BK.chest);
    for (let y = s.gy + 1; y <= s.gy + 3; y++) expect(naturalBlock(s.x + 3, y, s.z + 3)).toBe(0); // room to stand
    expect(structureAt(s.x + 3, s.z + 3)?.id).toBe('cabin-east');
  });

  it('a mine: walkable steps (half a metre per metre), headroom, a room 16 m down with ores in its walls and a chest', () => {
    const s = FIXED_STRUCTURES[1]!;
    let last = s.gy + 1;
    for (let d = 0; d <= MINE_RUN; d++) {
      const yf = s.gy - Math.floor(d / 2);
      const floor = naturalBlock(s.x + d, yf, s.z);
      expect(floor).toBe(d % 2 === 0 ? BK.cobble : BK.stoneSlab);
      const top = yf + (floor === BK.stoneSlab ? 0.5 : 1);
      expect(last - top).toBeLessThanOrEqual(0.5); // a step down of at most half a block (and so up again)
      last = top;
      for (let y = yf + 1; y <= yf + 3; y++) for (const dz of [-1, 0, 1]) expect([0, BK.torch]).toContain(naturalBlock(s.x + d, y, s.z + dz));
    }
    const yr = s.gy - MINE_RUN / 2;
    let ores = 0;
    for (let d = MINE_RUN; d <= MINE_RUN + 8; d++) for (let dz = -4; dz <= 4; dz++) for (let y = yr; y <= yr + 5; y++) if (ORE_BLOCKS.includes(naturalBlock(s.x + d, y, s.z + dz))) ores++;
    expect(ores).toBeGreaterThanOrEqual(9);
    const c = lootChestCell(s);
    expect(c.y).toBe(yr + 1);
    expect(naturalBlock(c.x, c.y, c.z)).toBe(BK.chest);
    // the client streams the mine's chunks with its column (they are under the surface)
    const [lo] = naturalSurfaceChunkRange(cc(c.x), cc(c.z));
    expect(lo).toBeLessThanOrEqual(cc(yr));
  });

  it('loot: the east cabin gives the first pickaxe, the mine ores; every chest is deterministic and protected', () => {
    const cab = lootChestCell(FIXED_STRUCTURES[0]!);
    const a = lootChestAt(cab.x, cab.y, cab.z)!;
    expect(a.item).toBe('pickaxe');
    expect(a.blocks.length).toBeGreaterThan(0);
    expect('coins' in a).toBe(false); // coins are earned by speaking only (selling the ore in English)
    const mine = lootChestCell(FIXED_STRUCTURES[1]!);
    const b = lootChestAt(mine.x, mine.y, mine.z)!;
    expect(b.blocks.some(([id]) => id === BK.ironOre)).toBe(true);
    expect(lootChestAt(cab.x, cab.y + 1, cab.z)).toBeNull();
    const chests = lootChestsNear(-2000, 2000, -2000, 2000);
    expect(chests.length).toBeGreaterThan(100);
    for (const c of chests) {
      expect(lootChestAt(c.x, c.y, c.z)).toEqual(c);
      expect(naturalBlock(c.x, c.y, c.z)).toBe(BK.chest);
      expect(c.blocks.length).toBeGreaterThan(0);
    }
    // a loot chest is not broken for a block (it is opened); the cell next to it is ground as any
    const w = new VoxelWorld();
    expect(buildCellRule(w, cab.x, cab.y, cab.z, 'world')).toBe('chest');
    expect(buildCellRule(w, cab.x - 1, cab.y, cab.z, 'world')).toBeNull();
    const r = applyPlotOp({ world: w, furniture: new Map(), inv: starterInventory(), scope: 'world' }, 'k', { op: 'break', x: cab.x, y: cab.y, z: cab.z });
    expect(r).toEqual({ ok: false, reason: 'chest' });
  });

  it('dug-up open-land blocks (sand stone, snow, cactus, ice) come back and can be built with', () => {
    const w = new VoxelWorld();
    let snow: [number, number, number] | null = null;
    for (let x = 60; x < 200 && !snow; x++) {
      const h = naturalHeight(x, -280);
      if (naturalBlock(x, h, -280) === BK.snow && !structureAt(x, -280)) snow = [x, h, -280];
    }
    const inv = starterInventory();
    const r = applyPlotOp({ world: w, furniture: new Map(), inv, scope: 'world' }, 'k', { op: 'break', x: snow![0], y: snow![1], z: snow![2] });
    expect(r.ok).toBe(true);
    const all = [...inv.slots.filter(Boolean).map((s) => s!.ref), ...Object.keys(inv.chest)];
    expect(all).toContain(`b${BK.snow}`);
  });
});
