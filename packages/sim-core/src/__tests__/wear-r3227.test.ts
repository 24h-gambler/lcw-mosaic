/**
 * R3227 wear and the coin repair (docs/03 D3 "수리(비복습 내구도) 정가의 10%", D9): the pure rules the world, the bag and
 * the server share. Numbers from TUNING only.
 */
import { describe, expect, it } from 'vitest';
import { TUNING, effectiveHeld, isBroken, repairCost, repairPrices, toolBreakSeconds, usesUntilBroken, wearAfter, wearKeyOf, wearPerUse, weaponInHand, BK } from '../index.js';

describe('R3227 wear: what wears and how fast', () => {
  it('weapons and tools wear; food, clothes, blocks and arrows do not', () => {
    for (const k of ['sword', 'wood_sword', 'iron_sword', 'diamond_sword', 'bow', 'slingshot', 'wand', 'pickaxe', 'iron_pickaxe', 'drill', 'axe', 'shovel']) {
      expect(wearKeyOf(k)).toBe(k);
      expect(wearPerUse(k)).toBeGreaterThan(0);
    }
    for (const k of ['hat_red', 'arrows', 'pebbles', 'apple', 'mat_plank', '', null]) expect(wearKeyOf(k)).toBeNull();
    expect(wearPerUse('hat_red')).toBe(0);
    expect(wearAfter(100, 'hat_red', 50)).toBe(100);
  });

  it('a wooden sword breaks after its use count, a diamond one lasts much longer', () => {
    const n = TUNING.wear.uses.wood_sword!;
    expect(wearAfter(100, 'wood_sword', n - 1)).toBeGreaterThan(0);
    expect(wearAfter(100, 'wood_sword', n)).toBe(0);
    expect(isBroken(wearAfter(100, 'wood_sword', n))).toBe(true);
    expect(wearAfter(0, 'wood_sword', 5)).toBe(0); // never under 0
    expect(TUNING.wear.uses.diamond_sword!).toBeGreaterThan(TUNING.wear.uses.iron_sword!);
    expect(TUNING.wear.uses.iron_sword!).toBeGreaterThan(TUNING.wear.uses.wood_sword!);
    // a diamond's tiny steps add up: 1500 single uses = 0, in any batching
    let d = 100;
    for (let i = 0; i < TUNING.wear.uses.diamond_sword!; i += 30) d = wearAfter(d, 'diamond_sword', 30);
    expect(d).toBe(0);
    expect(usesUntilBroken(100, 'wood_sword')).toBe(n);
    expect(usesUntilBroken(50, 'wood_sword')).toBe(n / 2);
    expect(usesUntilBroken(100, 'hat_red')).toBe(Infinity);
  });

  it('the uses left match the stored rounding: 30 + 20 + 10 uses of a wooden sword break it on the 60th (local run 12-06: 16.667 counted 11)', () => {
    let d = 100;
    for (const n of [30, 20]) d = wearAfter(d, 'wood_sword', n);
    expect(d).toBeCloseTo(16.667, 3);
    expect(usesUntilBroken(d, 'wood_sword')).toBe(10);
    expect(isBroken(wearAfter(d, 'wood_sword', 9))).toBe(false);
    expect(isBroken(wearAfter(d, 'wood_sword', 10))).toBe(true);
    // any split of 60 uses into requests breaks it exactly at 60, never at 59 or 61
    for (const split of [[60], [1, 59], [7, 13, 40], [29, 29, 2], [3, 3, 3, 3, 48]]) {
      let x = 100;
      let used = 0;
      for (const n of split) {
        expect(usesUntilBroken(x, 'wood_sword')).toBe(60 - used);
        x = wearAfter(x, 'wood_sword', n);
        used += n;
      }
      expect(isBroken(x)).toBe(true);
    }
  });

  it('a broken thing in hand hits and breaks like a bare hand (kept, not lost)', () => {
    const broken = (k: string) => k === 'iron_sword' || k === 'axe';
    expect(effectiveHeld('iron_sword', broken)).toBeNull();
    expect(weaponInHand(effectiveHeld('iron_sword', broken))).toBe('hand');
    expect(weaponInHand(effectiveHeld('diamond_sword', broken))).toBe('diamond_sword');
    expect(toolBreakSeconds(BK.log, effectiveHeld('axe', broken))).toBe(toolBreakSeconds(BK.log, null));
    expect(toolBreakSeconds(BK.log, 'axe')).toBeLessThan(toolBreakSeconds(BK.log, null));
    expect(effectiveHeld('hat_red', () => true)).toBe('hat_red'); // not a wearing thing: unchanged
    expect(effectiveHeld(null, broken)).toBeNull();
  });
});

describe('R3227 coin repair: 10% of the list price, by the worn share, star discount when said', () => {
  it('a fully broken thing costs 10% of its list price; half worn half that; nothing worn nothing', () => {
    expect(TUNING.economy.repairNonReviewPct).toBe(0.1);
    expect(repairCost(300, 0)).toBe(30);
    expect(repairCost(300, 50)).toBe(15);
    expect(repairCost(300, 100)).toBe(0);
    expect(repairCost(900, 0)).toBe(90);
    expect(repairCost(90, 99.9)).toBe(1); // a little worn still costs one coin
  });

  it('the star discount of docs/03 D3 (1★ 0%, 2★ 20%, 3★ 50%) only with a grade', () => {
    expect(repairCost(300, 0, null)).toBe(30);
    expect(repairCost(300, 0, 1)).toBe(30);
    expect(repairCost(300, 0, 2)).toBe(24);
    expect(repairCost(300, 0, 3)).toBe(15);
    expect(repairPrices(300, 0)).toEqual([30, 24, 15]);
    expect(repairPrices(300, 100)).toEqual([0, 0, 0]);
  });
});
