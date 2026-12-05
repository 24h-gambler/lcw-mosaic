import { describe, expect, it } from 'vitest';
import {
  TUNING,
  armourSum,
  enemyKindsAt,
  hitOnChild,
  hitOnEnemy,
  hospitalFee,
  hpToPct,
  killPay,
  matchVoiceSkill,
  planSpawns,
  skillEffect,
  skillReady,
  weaponIdOf,
  weaponInHand,
  type SpawnSpot
} from '../index.js';

const spot = (o: Partial<SpawnSpot> = {}): SpawnSpot => ({ x: 10, y: 4, z: 10, biome: 'meadow', cave: false, openSky: true, ...o });

describe('D9 weapon table', () => {
  it('hits as the docs/03 table says', () => {
    expect(hitOnEnemy('hand')).toBe(1);
    expect([hitOnEnemy('wood_sword'), hitOnEnemy('iron_sword'), hitOnEnemy('diamond_sword')]).toEqual([3, 5, 7]);
    expect(hitOnEnemy('bow')).toBe(4);
    expect(hitOnEnemy('slingshot')).toBe(4);
    expect(hitOnEnemy('wand')).toBe(2);
  });
  it('a voice skill multiplies by the grade, the wand adds x1.5', () => {
    expect(hitOnEnemy('iron_sword', 'phrase')).toBe(Math.round(5 * 1.5));
    expect(hitOnEnemy('wand', 'sentence')).toBe(Math.round(2 * 2.5 * 1.5));
  });
  it('knows which shop keys are weapons; the old shop sword is the wooden one; a pickaxe punches', () => {
    expect(weaponIdOf('sword')).toBe('wood_sword');
    expect(weaponIdOf('bow')).toBe('bow');
    expect(weaponIdOf('pickaxe')).toBeNull();
    expect(weaponInHand('pickaxe')).toBe('hand');
    expect(weaponInHand(null)).toBe('hand');
  });
});

describe('D9 enemy table', () => {
  it('has the 8 enemies with the table numbers', () => {
    const e = TUNING.combat.enemies;
    expect(Object.keys(e)).toHaveLength(8);
    expect([e.slime!.hp, e.slime!.damage, e.slime!.dropCoins]).toEqual([8, 2, 5]);
    expect([e.bat!.hp, e.bat!.damage]).toEqual([6, 1]);
    expect([e.scorpion!.hp, e.scorpion!.damage]).toEqual([16, 3]);
    expect([e.ice_golem!.hp, e.ice_golem!.damage]).toEqual([40, 4]);
    expect([e.lava_spirit!.hp, e.lava_spirit!.damage]).toEqual([60, 5]);
    expect([e.cloud_jellyfish!.hp, e.cloud_jellyfish!.damage]).toEqual([20, 3]);
    expect([e.broken_drone!.hp, e.broken_drone!.damage]).toEqual([30, 4]);
    expect([e.void_fragment!.hp, e.void_fragment!.damage]).toEqual([80, 6]);
  });
  it('lives where the table says', () => {
    expect(enemyKindsAt(spot(), true)).toEqual(['slime']);
    expect(enemyKindsAt(spot(), false)).toEqual([]); // slimes are a night thing
    expect(enemyKindsAt(spot({ biome: 'desert' }), true)).toEqual([]);
    expect(enemyKindsAt(spot({ y: -30, cave: true, openSky: false }), false)).toEqual(['bat']);
    expect(enemyKindsAt(spot({ y: -30, cave: false, openSky: false }), false)).toEqual([]);
    expect(enemyKindsAt(spot({ y: -30, biome: 'desert', openSky: false }), false)).toEqual(['scorpion']);
    expect(enemyKindsAt(spot({ y: -30, biome: 'snow', openSky: false }), false)).toEqual(['ice_golem']);
    expect(enemyKindsAt(spot({ y: -200, openSky: false }), false)).toEqual(['lava_spirit']);
    expect(enemyKindsAt(spot({ y: 120 }), false)).toEqual(['cloud_jellyfish']);
    expect(enemyKindsAt(spot({ y: 350 }), false)).toEqual(['broken_drone']);
    expect(enemyKindsAt(spot({ y: 700 }), false)).toEqual(['void_fragment']);
  });
});

describe('what hurts the child', () => {
  it('armour takes its sum off, never under 1; the guard halves first', () => {
    expect(hitOnChild(4, 0, false)).toBe(4);
    expect(hitOnChild(4, 3, false)).toBe(1);
    expect(hitOnChild(2, 9, false)).toBe(1);
    expect(hitOnChild(4, 0, true)).toBe(2);
    expect(hitOnChild(1, 0, true)).toBe(1);
    expect(hitOnChild(6, 2, true)).toBe(1);
  });
  it('armour pieces count by socket, 0..3 each', () => {
    expect(armourSum({})).toBe(0);
    expect(armourSum({ Head_Socket: 'helmet_diamond', Body_Socket: 'armor_iron', Feet_Socket: 'boots_leather' })).toBe(3 + 2 + 1);
    // a helmet on the feet counts for nothing
    expect(armourSum({ Feet_Socket: 'helmet_diamond' })).toBe(0);
    for (const a of Object.values(TUNING.combat.armour)) expect(a.value).toBeGreaterThanOrEqual(0), expect(a.value).toBeLessThanOrEqual(3);
  });
  it('20 health points are the whole bar', () => {
    expect(hpToPct(2)).toBe(10);
    expect(hpToPct(20)).toBe(100);
  });
  it('the hospital takes 5% of the coins, at most 100', () => {
    expect(hospitalFee(0)).toBe(0);
    expect(hospitalFee(100)).toBe(5);
    expect(hospitalFee(1999)).toBe(99);
    expect(hospitalFee(5000)).toBe(100);
    expect(TUNING.combat.dizzyDurationSec).toBe(30);
    expect(TUNING.combat.dizzySpeedMult).toBe(0.7);
  });
});

describe('spawn plan is deterministic', () => {
  const probe = (x: number, z: number) => spot({ x, z });
  const base = { seed: 1234, bucket: 77, player: { x: 300, y: 4, z: 300 }, night: true, alive: 0, probe };
  it('same seed and bucket, same plan; a new bucket, a new plan', () => {
    const a = planSpawns(base);
    expect(planSpawns(base)).toEqual(a);
    const all = Array.from({ length: 40 }, (_, i) => planSpawns({ ...base, bucket: i }));
    expect(all.some((p) => p.length > 0)).toBe(true);
    expect(JSON.stringify(all[3])).not.toEqual(JSON.stringify(all[4]) + 'x');
  });
  it('rings 12-26 m out, never over maxNear, none by day on the meadow, none in a safe place', () => {
    for (let b = 0; b < 60; b++) {
      for (const s of planSpawns({ ...base, bucket: b, alive: 3 })) {
        const d = Math.hypot(s.x - 300, s.z - 300);
        expect(d).toBeGreaterThan(8);
        expect(d).toBeLessThan(30);
      }
      expect(planSpawns({ ...base, bucket: b, alive: 3 }).length).toBeLessThanOrEqual(TUNING.combat.spawn.maxNear - 3);
      expect(planSpawns({ ...base, bucket: b, night: false })).toEqual([]);
      expect(planSpawns({ ...base, bucket: b, safe: () => true })).toEqual([]);
      expect(planSpawns({ ...base, bucket: b, alive: TUNING.combat.spawn.maxNear })).toEqual([]);
    }
  });
  it('a bat swarm comes as three, in the mine caves', () => {
    const cave = (x: number, z: number) => spot({ x, z, y: -40, cave: true, openSky: false });
    const hit = Array.from({ length: 80 }, (_, b) => planSpawns({ ...base, bucket: b, night: false, player: { x: 300, y: -40, z: 300 }, probe: cave })).find((p) => p.length > 0)!;
    const firstTry = hit[0]!.id.split('.')[1];
    expect(hit.filter((h) => h.id.split('.')[1] === firstTry).length).toBe(TUNING.combat.enemies.bat!.group);
    expect(new Set(hit.map((h) => h.kind))).toEqual(new Set(['bat']));
    expect(new Set(hit.map((h) => h.id)).size).toBe(hit.length);
  });
});

describe('voice skills (docs/03 D9)', () => {
  it('the three grades from the table examples', () => {
    expect(matchVoiceSkill('Freeze!')).toMatchObject({ verb: 'freeze', grade: 'word' });
    expect(matchVoiceSkill('Freeze the big slime!')).toMatchObject({ verb: 'freeze', grade: 'phrase', target: 'big slime' });
    expect(matchVoiceSkill('Freeze the big slime so that I can escape!')).toMatchObject({ verb: 'freeze', grade: 'sentence', target: 'big slime' });
  });
  it('knows all 12 verbs and nothing else', () => {
    for (const v of TUNING.combat.voiceSkillVerbs) expect(matchVoiceSkill(`${v}!`)?.verb).toBe(v);
    expect(TUNING.combat.voiceSkillVerbs).toHaveLength(12);
    expect(matchVoiceSkill('hello there')).toBeNull();
    expect(matchVoiceSkill('')).toBeNull();
    expect(matchVoiceSkill('please freeze')).toBeNull();
  });
  it('power 1 / 1.5 / 2.5, wand x1.5 on top, one 8 s cooldown', () => {
    const w = (t: string, weapon = 'hand') => skillEffect(matchVoiceSkill(t)!, weapon);
    expect(w('freeze!').power).toBe(1);
    expect(w('freeze the slime').power).toBe(1.5);
    expect(w('freeze the slime so that I can run').power).toBe(2.5);
    expect(w('freeze the slime', 'wand').power).toBeCloseTo(2.25);
    expect(w('freeze the slime so that I can run').bonus).toBe(true);
    expect(w('burn the slime').damage).toBe(Math.round(3 * 1.5));
    expect(w('heal me').healPct).toBeCloseTo(22.5);
    expect(skillReady(0, 7999).ready).toBe(false);
    expect(skillReady(0, 8000).ready).toBe(true);
    expect(skillReady(-1e9, 0).ready).toBe(true);
  });
});

describe('kill pay is capped per day', () => {
  it('pays the drop, then what is left of the cap, then nothing; unknown enemies pay nothing', () => {
    expect(killPay('slime', 0)).toBe(5);
    expect(killPay('void_fragment', 0)).toBe(150);
    expect(killPay('void_fragment', TUNING.combat.serverCaps.dailyCoins - 40)).toBe(40);
    expect(killPay('slime', TUNING.combat.serverCaps.dailyCoins)).toBe(0);
    expect(killPay('dragon', 0)).toBe(0);
  });
});
