/**
 * R3227 the enemies of docs/03 D9 on the screen side (world/combat.ts): they walk to the child, swing when close and
 * ready, stop when frozen, lose it when it hides, fall to damage, are hit by a ray and by a shot, and go when far.
 * The numbers are TUNING.combat (sim-core); the rules (damage, armour, spawn) are tested in sim-core.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TUNING, enemyKindsAt, naturalBiome, naturalBlock, naturalHeight, planSpawns } from '@lcw/sim-core';
import { recognizeVoiceSkill } from '@lcw/converse';
import { VOICE_SKILL_DATA } from '@lcw/content';
import { EnemyField, floorFrom, probeColumn, inTownMap, type EnemyHooks } from '../world/combat.js';
import { JUMP_BUFFER_MS, jumpWanted } from '../world/physics.js';

function field(over: Partial<EnemyHooks> = {}) {
  const hurts: Array<{ kind: string; hp: number }> = [];
  const bursts: number[] = [];
  const sounds: string[] = [];
  const hooks: EnemyHooks = {
    hurt: (e, hp) => hurts.push({ kind: e.kind, hp }),
    floorAt: () => 0,
    solidAt: (_x, y) => y < 0,
    burst: (_x, _y, _z, c) => bursts.push(c),
    sound: (n) => sounds.push(n),
    ...over
  };
  return { f: new EnemyField(hooks), hurts, bursts, sounds };
}
const child = { x: 0, y: 0, z: 0 };
const noop = { shotHit: () => undefined, burnFell: () => undefined };
const run = (f: EnemyField, sec: number, canHurt = true, cbs = noop) => {
  for (let t = 0; t < sec; t += 0.05) f.update(0.05, child, canHurt, cbs);
};

describe('R3227 enemies on the screen', () => {
  it('a slime walks to the child, swings at the table damage, and swings again after its cooldown', () => {
    const { f, hurts } = field();
    f.add({ kind: 'slime', x: 6, y: 0, z: 0, id: 'a' }, '');
    run(f, 6);
    expect(hurts.length).toBeGreaterThanOrEqual(2);
    expect(hurts[0]).toEqual({ kind: 'slime', hp: TUNING.combat.enemies.slime!.damage });
    const e = [...f.enemies.values()][0]!;
    expect(Math.hypot(e.x, e.z)).toBeLessThan(2);
    // 6 s at a 1.2 s swing: no more than 5 swings
    expect(hurts.length).toBeLessThanOrEqual(5);
  });

  it('nothing hurts while the child cannot be hurt (a lesson, a dialog, the shield)', () => {
    const { f, hurts } = field();
    f.add({ kind: 'slime', x: 1, y: 0, z: 0, id: 'a' }, '');
    run(f, 4, false);
    expect(hurts).toEqual([]);
  });

  it('a frozen enemy stands and does not swing; a hidden child is not found', () => {
    const a = field();
    const e = a.f.add({ kind: 'slime', x: 5, y: 0, z: 0, id: 'a' }, '')!;
    e.frozen = 3;
    run(a.f, 2);
    expect(e.x).toBeCloseTo(5, 1);
    expect(a.hurts).toEqual([]);
    const b = field();
    const h = b.f.add({ kind: 'slime', x: 5, y: 0, z: 0, id: 'a' }, '')!;
    b.f.hiddenUntil = performance.now() / 1000 + 10;
    run(b.f, 2);
    expect(h.x).toBeCloseTo(5, 1);
    expect(b.hurts).toEqual([]);
  });

  it('a slowed enemy covers less ground than a free one', () => {
    const a = field();
    const free = a.f.add({ kind: 'slime', x: 10, y: 0, z: 0, id: 'a' }, '')!;
    const slow = a.f.add({ kind: 'slime', x: 10, y: 0, z: 5, id: 'b' }, '')!;
    slow.slowed = 5;
    run(a.f, 1.5);
    expect(10 - free.x).toBeGreaterThan(10 - slow.x + 0.5);
  });

  it('an enemy outside its aggro range stays; one in range comes', () => {
    const { f } = field();
    const far = f.add({ kind: 'slime', x: TUNING.combat.enemies.slime!.aggroM + 6, y: 0, z: 0, id: 'a' }, '')!;
    const x0 = far.x;
    run(f, 1);
    expect(far.x).toBe(x0);
  });

  it('damage lowers hp, shows stars and smoke, kills at zero; the bar follows', () => {
    const { f, bursts, sounds } = field();
    const e = f.add({ kind: 'bat', x: 3, y: 0, z: 0, id: 'a' }, '')!;
    expect(f.damage(e, 3)).toBe(false);
    expect(e.hp).toBe(TUNING.combat.enemies.bat!.hp - 3);
    expect(bursts.length).toBe(2); // stars + smoke, no blood colour
    expect(bursts).not.toContain(0xff0000);
    expect(f.damage(e, 3)).toBe(true);
    f.poof(e);
    f.remove(e);
    expect(f.alive).toBe(0);
    expect(sounds).toContain('down');
  });

  it('a ray through an enemy picks it, the nearest first; a ray past it does not', () => {
    const { f } = field();
    const near = f.add({ kind: 'slime', x: 0, y: 0, z: 3, id: 'a' }, '')!;
    f.add({ kind: 'slime', x: 0, y: 0, z: 8, id: 'b' }, '');
    const hit = f.pick(new THREE.Ray(new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(0, 0, 1)), 20);
    expect(hit?.enemy).toBe(near);
    expect(f.pick(new THREE.Ray(new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(1, 0, 0)), 20)).toBeNull();
    expect(f.pick(new THREE.Ray(new THREE.Vector3(0, 0.5, 0), new THREE.Vector3(0, 0, -1)), 20)).toBeNull();
  });

  it('an arrow flies and hits the enemy in its way once; a wall stops it', () => {
    const { f } = field({ solidAt: (x) => x === 7 });
    const e = f.add({ kind: 'slime', x: 0, y: 0, z: 6, id: 'a' }, '')!;
    const hits: number[] = [];
    f.shoot(new THREE.Vector3(0, 0.6, 0), new THREE.Vector3(0, 0, 1), 4, 'arrow');
    for (let t = 0; t < 1; t += 0.02) f.update(0.02, { x: 50, y: 0, z: 50 }, false, { shotHit: (_e, d) => hits.push(d), burnFell: () => undefined });
    expect(hits).toEqual([4]);
    expect(f.shots.length).toBe(0);
    void e;
    f.shoot(new THREE.Vector3(7.5, 0.6, -3), new THREE.Vector3(0, 0, 1), 4, 'pebble');
    f.update(0.2, { x: 50, y: 0, z: 50 }, false, noop);
    expect(f.shots.length).toBe(0);
  });

  it('burning hurts once in a while and can finish an enemy', () => {
    const { f } = field();
    const e = f.add({ kind: 'bat', x: 30, y: 3, z: 30, id: 'a' }, '')!;
    e.hp = 1;
    e.burning = 3;
    let fell = 0;
    for (let t = 0; t < 1; t += 0.05) f.update(0.05, child, false, { shotHit: () => undefined, burnFell: (x) => (fell++, f.remove(x)) });
    expect(fell).toBe(1);
  });

  it('enemies far from the child go away', () => {
    const { f } = field();
    f.add({ kind: 'slime', x: TUNING.combat.spawn.despawnM + 5, y: 0, z: 0, id: 'a' }, '');
    f.add({ kind: 'slime', x: 10, y: 0, z: 0, id: 'b' }, '');
    f.despawnFar(0, 0);
    expect(f.alive).toBe(1);
  });

  it('flyers keep to the air: a bat does not drop to the floor', () => {
    const { f } = field();
    const e = f.add({ kind: 'bat', x: 8, y: 5, z: 0, id: 'a' }, '')!;
    run(f, 1);
    expect(e.y).toBeGreaterThan(0.5);
  });

  it('floorFrom finds the top of the first block under the start', () => {
    const solid = (x: number, y: number) => (y <= 2 && x >= 0 ? 1 : 0);
    // block id 1 is a solid cube in blocks.ts collideHeight
    expect(floorFrom((x, y) => solid(x, y), 3, 3, 9, -5)).toBeGreaterThanOrEqual(3);
  });
});

describe('R3227 voice skills use the one matcher of the app (converse recognizeVoiceSkill)', () => {
  it('the three grades of the docs/03 D9 examples', () => {
    expect(recognizeVoiceSkill('Freeze!')).toMatchObject({ matched: true, verb: 'freeze', grade: 'word' });
    expect(recognizeVoiceSkill('Freeze the big slime!')).toMatchObject({ verb: 'freeze', grade: 'phrase' });
    expect(recognizeVoiceSkill('Freeze the big slime so that I can escape!')).toMatchObject({ verb: 'freeze', grade: 'sentence' });
    expect(recognizeVoiceSkill('hello there').matched).toBe(false);
  });
  it('the verbs the world acts on are the 12 of the matcher', () => {
    expect([...TUNING.combat.voiceSkillVerbs].sort()).toEqual([...VOICE_SKILL_DATA.verbs].sort());
  });
});

describe('R3227 the spawn plan on the real natural ground (probeColumn + planSpawns + naturalBlock)', () => {
  const natural = (x: number, y: number, z: number): number => naturalBlock(x, y, z);
  const find = (biome: 'meadow' | 'desert' | 'snow'): { x: number; z: number } => {
    for (let r = 160; r < 4000; r += 24) for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]] as const) if (naturalBiome(144 + dx, 144 + dz) === biome) return { x: 144 + dx, z: 144 + dz };
    throw new Error(`no ${biome}`);
  };
  const kindsSeen = (at: { x: number; z: number }, y: number, night: boolean, buckets = 400): Set<string> => {
    const seen = new Set<string>();
    for (let b = 0; b < buckets; b++) for (const s of planSpawns({ seed: 99, bucket: b, player: { x: at.x, y, z: at.z }, night, alive: 0, probe: (x, z, ay) => probeColumn(natural, x, z, ay), safe: inTownMap })) seen.add(s.kind);
    return seen;
  };
  it('slimes come on the meadow surface at night only', () => {
    const at = find('meadow');
    const y = naturalHeight(at.x, at.z) + 1;
    expect(kindsSeen(at, y, true).has('slime')).toBe(true);
    expect(kindsSeen(at, y, false).has('slime')).toBe(false);
  });
  it('no enemy comes inside the town', () => {
    expect(kindsSeen({ x: 144, z: 144 }, 4, true).size).toBe(0);
  });
  it('the mine band has bats in meadow caves, scorpions under the desert, golems under the snow', () => {
    for (const [biome, kind] of [['meadow', 'bat'], ['desert', 'scorpion'], ['snow', 'ice_golem']] as const) {
      let found = false;
      // natural caves are noise: walk the mine band of a few hundred columns of that biome until one holds the kind
      for (let dx = -3000; dx <= 3000 && !found; dx += 60) for (let dz = -3000; dz <= 3000 && !found; dz += 60) {
        if (naturalBiome(144 + dx, 144 + dz) !== biome) continue;
        for (let y = -20; y > -140 && !found; y -= 5) {
          const spot = probeColumn(natural, 144 + dx, 144 + dz, y);
          if (spot && enemyKindsAt(spot, false).includes(kind)) found = true;
        }
      }
      expect(found, `${kind} under ${biome}`).toBe(true);
    }
  });
  it('the plan itself puts a bat swarm in a meadow cave and nothing on the cave floor of the town map', () => {
    let at: { x: number; z: number; y: number } | null = null;
    for (let dx = 160; dx <= 3000 && !at; dx += 20) for (let y = -20; y > -120 && !at; y -= 5) {
      const spot = probeColumn(natural, 144 + dx, 144, y);
      if (spot && spot.cave && spot.biome === 'meadow') at = { x: 144 + dx, z: 144, y };
    }
    expect(at).not.toBeNull();
    const seen = new Set<string>();
    for (let b = 0; b < 600; b++) for (const s of planSpawns({ seed: 5, bucket: b, player: { x: at!.x, y: at!.y, z: at!.z }, night: false, alive: 0, probe: (x, z, ay) => probeColumn(natural, x, z, ay), safe: inTownMap })) seen.add(s.kind);
    expect(seen.has('bat')).toBe(true);
    expect(kindsSeen({ x: 100, z: 100 }, -40, false).size).toBe(0);
  });
});

describe('R3227 the jump press is kept for a time window, not a frame count', () => {
  it('a tap that began and ended between two slow frames still jumps; a late frame does not', () => {
    // pressed at t=1000 and released at t=1090; the next frame comes at 1100 (10 fps) or 1200 (5 fps)
    expect(jumpWanted(false, 1000, 1100)).toBe(true);
    expect(jumpWanted(false, 1000, 1000 + JUMP_BUFFER_MS - 1)).toBe(true);
    expect(jumpWanted(false, 1000, 1000 + JUMP_BUFFER_MS)).toBe(false);
    expect(jumpWanted(false, 1000, 1400)).toBe(false);
  });
  it('a held control jumps whenever it is held, and no press at all never jumps', () => {
    expect(jumpWanted(true, -1e9, 5000)).toBe(true);
    expect(jumpWanted(false, -1e9, 5000)).toBe(false);
  });
  it('the body jumps off the ground on a buffered press and not in the air', async () => {
    const { makeBody, stepBody } = await import('../world/physics.js');
    const floor = (_x: number, y: number) => (y < 0 ? 1 : 0);
    const b = makeBody(0.5, 0, 0.5);
    b.onGround = true;
    stepBody(b, { dx: 0, dz: 0, run: false, jump: jumpWanted(false, 1000, 1100) }, 0.05, floor);
    expect(b.vy).toBeGreaterThan(5);
    b.vy = 0;
    b.onGround = false;
    stepBody(b, { dx: 0, dz: 0, run: false, jump: jumpWanted(false, 1000, 1100) }, 0.01, floor);
    expect(b.vy).toBeLessThanOrEqual(0);
  });
});

describe('R3227 the sky elevator can be climbed with the real body physics, from the meadow to every stop and back down', () => {
  it('walks in at the ground, climbs by jump, steps out onto each dock, and climbs down by moving', async () => {
    const { makeBody, stepBody, inLadder } = await import('../world/physics.js');
    const { ELEVATOR, naturalBlock, naturalHeight } = await import('@lcw/sim-core');
    const at = (x: number, y: number, z: number): number => naturalBlock(x, y, z);
    const EX = ELEVATOR.x;
    const EZ = ELEVATOR.z;
    const b = makeBody(EX + 2.5, naturalHeight(EX + 2, EZ) + 1, EZ + 0.5);
    const run = (secs: number, intent: { dx: number; dz: number; jump: boolean }, until?: () => boolean): void => {
      for (let t = 0; t < secs; t += 1 / 60) {
        stepBody(b, { ...intent, run: false }, 1 / 60, at);
        if (until?.()) return;
      }
    };
    run(1.5, { dx: 0, dz: 0, jump: false }); // settle on the ground
    expect(b.onGround).toBe(true);
    // in through the slit, onto the ladder
    run(2, { dx: -1, dz: 0, jump: false }, () => inLadder(at, b.x, b.y, b.z));
    expect(inLadder(at, b.x, b.y, b.z)).toBe(true);
    expect(Math.abs(b.x - (EX + 0.5))).toBeLessThan(0.6);
    // hold on: no fall without a press
    const y0 = b.y;
    run(1, { dx: 0, dz: 0, jump: false });
    expect(Math.abs(b.y - y0)).toBeLessThan(0.05);
    for (const s of ELEVATOR.stops.filter((x) => x.y > 0)) {
      run(200, { dx: 0, dz: 0, jump: true }, () => b.y >= s.y + 1.2);
      expect(b.y, `climbed to ${s.band}`).toBeGreaterThanOrEqual(s.y + 1.2);
      // out through the door onto the dock
      run(3, { dx: 1, dz: 0, jump: false }, () => b.x > EX + 4 && b.onGround);
      expect(b.onGround, `${s.band} dock`).toBe(true);
      expect(b.x).toBeGreaterThan(EX + 3);
      expect(Math.abs(b.y - s.y)).toBeLessThan(0.1);
      // and back to the ladder for the next stop
      run(3, { dx: -1, dz: 0, jump: false }, () => inLadder(at, b.x, b.y, b.z));
      expect(inLadder(at, b.x, b.y, b.z), `${s.band} back on the ladder`).toBe(true);
    }
    // down by moving (a child holds a key against the wall; here the push flips each frame so the body stays in the
    // shaft where a natural cave happens to open a side wall): all the way to the deep stop, 780 m at 4.2 m/s
    let flip = 1;
    for (let t = 0; t < 260 && b.y > ELEVATOR.stops[0].y + 1.2; t += 1 / 60) {
      flip = -flip;
      stepBody(b, { dx: 0.3 * flip, dz: 0, run: false, jump: false }, 1 / 60, at);
    }
    expect(b.y).toBeLessThanOrEqual(ELEVATOR.stops[0].y + 1.3);
    run(3, { dx: 1, dz: 0, jump: false }, () => b.x > EX + 4 && b.onGround);
    expect(b.onGround && b.x > EX + 3 && Math.abs(b.y - ELEVATOR.stops[0].y) < 0.1).toBe(true);
  });

  it('a body off the ladder falls as before and a ladder is no floor to land on', async () => {
    const { makeBody, stepBody } = await import('../world/physics.js');
    const b = makeBody(0.5, 5, 0.5);
    for (let i = 0; i < 30; i++) stepBody(b, { dx: 0, dz: 0, run: false, jump: false }, 1 / 60, () => 0);
    expect(b.vy).toBeLessThan(-5);
    expect(b.onLadder).toBe(false);
  });
});

describe('R3227 the exposure clock of the bands in the gauges', () => {
  const heat = { cold: 0, fire: false, roof: false, hazard: 'heat', suited: false } as const;
  it('warns at half and four fifths, carries the child back at the limit, and a suit or leaving keeps it off', async () => {
    const { stepHazard } = await import('../frame/gauges.js');
    let clock = { exposure: 0, warned: 0 } as { exposure: number; warned: 0 | 1 | 2 };
    const told: string[] = [];
    let rescued: string | null = null;
    for (let t = 0; t < 90 && !rescued; t++) {
      const r = stepHazard(clock, heat, 1);
      clock = r.clock;
      if (r.warn) told.push(`${r.warn}@${t + 1}`);
      if (r.rescue) rescued = `${r.rescue}@${t + 1}`;
    }
    expect(told).toEqual(['heat@30', 'heat@48']);
    expect(rescued).toBe('heat@60');
    // the vacuum has half the time
    let v = { exposure: 0, warned: 0 } as { exposure: number; warned: 0 | 1 | 2 };
    let at = 0;
    for (; at < 90; at++) {
      const r = stepHazard(v, { ...heat, hazard: 'vacuum' }, 1);
      v = r.clock;
      if (r.rescue) break;
    }
    expect(at + 1).toBe(30);
    // with the suit nothing builds, and what had built drains
    const s = stepHazard({ exposure: 20, warned: 1 }, { ...heat, suited: true }, 2);
    expect(s.clock.exposure).toBe(10);
    expect(s.rescue).toBeNull();
    // away from the hazard it drains too, and the warnings start over at zero
    expect(stepHazard({ exposure: 2, warned: 2 }, { cold: 0, fire: false, roof: false }, 1).clock).toEqual({ exposure: 0, warned: 0 });
  });
});

describe('R3227 the height of a jump is the physics steps, not the frames the device drew', () => {
  it('a body that jumps on 5 fps frames and one on 60 fps frames rise the same, as high as the table says', async () => {
    const { makeBody, stepBody } = await import('../world/physics.js');
    const floor = (_x: number, y: number) => (y < 0 ? 1 : 0);
    const rise = (dt: number): number => {
      const b = makeBody(0.5, 0, 0.5);
      b.onGround = true;
      for (let t = 0; t < 2; t += dt) stepBody(b, { dx: 0, dz: 0, run: false, jump: t < 0.05 }, dt, floor);
      return b.lastRise ?? 0;
    };
    const fast = rise(1 / 60);
    const slow = rise(0.1);
    expect(fast).toBeGreaterThan(1.3);
    expect(Math.abs(fast - slow)).toBeLessThan(0.04);
  });
});

describe('R3227 a child can walk into a dungeon: down the stair, through the rooms to the chest, with the real body physics', () => {
  it('walks from the gate to the chest and meets the guards of its biome', async () => {
    const { makeBody, stepBody } = await import('../world/physics.js');
    const { structuresNear, naturalBlock: nb, DUNGEON, lootChestCell, enemyKindsAt: ek, naturalBiome: biomeAt } = await import('@lcw/sim-core');
    let dg: ReturnType<typeof structuresNear>[number] | null = null;
    for (let gx = -6; gx < 14 && !dg; gx++) for (let gz = -6; gz < 14 && !dg; gz++) dg = structuresNear(gx * 192, gx * 192 + 191, gz * 192, gz * 192 + 191).find((s) => s.kind === 'dungeon') ?? null;
    expect(dg).not.toBeNull();
    const s = dg!;
    const at = (x: number, y: number, z: number): number => nb(x, y, z);
    // stand on the ground two metres west of the gate, walk east
    const b = makeBody(s.x - 1.5, s.gy + 1, s.z + 0.5);
    for (let t = 0; t < 1; t += 1 / 60) stepBody(b, { dx: 0, dz: 0, run: false, jump: false }, 1 / 60, at);
    const chest = lootChestCell(s);
    let t = 0;
    for (; t < 60 && b.x < chest.x - 1.2; t += 1 / 60) stepBody(b, { dx: 1, dz: 0, run: false, jump: false }, 1 / 60, at);
    expect(b.x, 'walked to the chest room').toBeGreaterThanOrEqual(chest.x - 1.3);
    expect(Math.abs(b.y - (s.gy - DUNGEON.depth + 1)), 'at the rooms\' floor').toBeLessThan(0.1);
    expect(Math.abs(b.z - (s.z + 0.5))).toBeLessThan(0.8);
    expect(t).toBeLessThan(40);
    // the guards of this biome find the room's floor
    const biome = biomeAt(s.x + 30, s.z);
    const kinds = ek({ x: Math.floor(b.x), y: Math.floor(b.y), z: Math.floor(b.z), biome, cave: true, openSky: false }, false);
    expect(kinds.length).toBeGreaterThan(0);
  });
});

describe('R3227 review: the shell answers "not yet" from the server (band not reached, too fast, the net)', () => {
  type R = { ok: true; data: any } | { ok: false; error: string; code?: string; status?: number; retryMs?: number };
  const mk = (killScript: R[], bandScript: Record<string, R[]> = {}) => {
    const calls: string[] = [];
    const slept: number[] = [];
    const api = {
      kill: async (enemy: string, rid: string) => {
        calls.push(`kill:${enemy}:${rid}`);
        return (killScript.shift() ?? { ok: false, error: 'server' }) as any;
      },
      band: async (band: string, y: number) => {
        calls.push(`band:${band}:${y}`);
        return ((bandScript[band] ?? []).shift() ?? { ok: true, data: { ok: true, band, first: true } }) as any;
      }
    };
    const env = { sleep: async (ms: number) => void slept.push(ms), known: new Map([['sky_island', 130], ['space_station', 420], ['deep_space', 650]]) };
    return { api, env, calls, slept };
  };
  const paid = (n: number): R => ({ ok: true, data: { ok: true, enemy: 'x', paid: n, drop: 'shard_piece', coins_total: 500 } });

  it('band_not_reached on a kill: report the band (and the one before it when asked), then send the same kill again', async () => {
    const { claimKill } = await import('../frame/combat-claims.js');
    const t = mk(
      [{ ok: false, error: 'closed', code: 'band_not_reached', status: 409 }, paid(150)],
      { deep_space: [{ ok: false, error: 'closed', code: 'band_needs', status: 409 }], space_station: [{ ok: false, error: 'closed', code: 'band_needs', status: 409 }] }
    );
    const r = await claimKill(t.api, t.env, 'void_fragment', 'req-1');
    expect(r?.paid).toBe(150);
    // the void asks for the station, the station for the sky island: all three told, in order, then the kill again with the same id
    expect(t.calls).toEqual(['kill:void_fragment:req-1', 'band:deep_space:650', 'band:space_station:420', 'band:sky_island:130', 'band:space_station:420', 'band:deep_space:650', 'kill:void_fragment:req-1']);
  });

  it('too fast (429): waits as long as the server asks, sends the same request id again, and is paid once', async () => {
    const { claimKill } = await import('../frame/combat-claims.js');
    const t = mk([{ ok: false, error: 'server', code: 'too_fast', status: 429, retryMs: 500 }, { ok: false, error: 'server', code: 'too_fast', status: 429, retryMs: 500 }, paid(8)]);
    const r = await claimKill(t.api, t.env, 'bat', 'req-bat');
    expect(r?.paid).toBe(8);
    expect(t.slept).toEqual([550, 550]);
    expect(t.calls.filter((c) => c.startsWith('kill:'))).toEqual(['kill:bat:req-bat', 'kill:bat:req-bat', 'kill:bat:req-bat']);
  });

  it('a band that is not in the book yet because the net failed is told again; one that can never open gives up', async () => {
    const { claimKill, ensureBand } = await import('../frame/combat-claims.js');
    const t = mk([], { sky_island: [{ ok: false, error: 'network' }, { ok: false, error: 'server', status: 500 }, { ok: true, data: { ok: true, band: 'sky_island', first: true } }] });
    expect(await ensureBand(t.api, t.env, 'sky_island')).toBe(true);
    expect(t.calls).toEqual(['band:sky_island:130', 'band:sky_island:130', 'band:sky_island:130']);
    expect(t.slept.length).toBe(2);
    // a band the child never stood in cannot be claimed by name; the kill is dropped, not looped
    const t2 = mk([{ ok: false, error: 'closed', code: 'band_not_reached', status: 409 }]);
    t2.env.known.delete('deep_space');
    expect(await claimKill(t2.api, t2.env, 'void_fragment', 'req-2')).toBeNull();
    expect(t2.calls).toEqual(['kill:void_fragment:req-2']);
    // too_soon on a band is waited out
    const t3 = mk([], { space_station: [{ ok: false, error: 'server', code: 'too_soon', status: 429, retryMs: 20000 }] });
    expect(await ensureBand(t3.api, t3.env, 'space_station')).toBe(true);
    expect(t3.slept).toEqual([20050]);
  });

  it('a refused kill that waiting cannot fix (no seat, unknown enemy) is not sent again', async () => {
    const { claimKill } = await import('../frame/combat-claims.js');
    const t = mk([{ ok: false, error: 'not_found', code: 'unknown_enemy', status: 404 }]);
    expect(await claimKill(t.api, t.env, 'slime', 'req-3')).toBeNull();
    expect(t.calls).toHaveLength(1);
  });
});
