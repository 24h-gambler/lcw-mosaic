import { describe, expect, it } from 'vitest';
import { applyCraft, craftCheck, craftRecipe, CRAFT_RECIPES, stockCount, takeFromStock } from '../craft.js';
import { blockRef, parseRef, type PlotInventory } from '../plot.js';
import { BK } from '../town.js';

const TOOL_KEYS = new Set(['pickaxe', 'iron_pickaxe', 'drill', 'axe', 'shovel', 'sword', 'wood_sword', 'iron_sword', 'diamond_sword', 'bow']);

function inv(chest: Record<string, number>, slots: PlotInventory['slots'] = [null, null, null, null, null]): PlotInventory {
  return { slots, chest: { ...chest } };
}

describe('R2904① workbench recipes', () => {
  it('every input and block result is a build-stock block, every tool is a shop tool key, keys unique', () => {
    const keys = new Set<string>();
    for (const r of CRAFT_RECIPES) {
      expect(keys.has(r.key)).toBe(false);
      keys.add(r.key);
      for (const [id, n] of r.takes) {
        expect(parseRef(blockRef(id)), `${r.key} input ${id}`).not.toBeNull();
        expect(n).toBeGreaterThan(0);
      }
      if (r.gives.kind === 'block') expect(parseRef(blockRef(r.gives.id)), r.key).not.toBeNull();
      else expect(TOOL_KEYS.has(r.gives.item), r.key).toBe(true);
      expect(r.say).toMatch(/^I [a-z]/);
      expect(r.ko.length).toBeGreaterThan(3);
    }
    // the pickaxe tier ladder can be climbed by making, not only by buying
    for (const k of ['pickaxe', 'iron_pickaxe', 'drill', 'axe', 'shovel', 'sword']) expect(CRAFT_RECIPES.some((r) => r.gives.kind === 'item' && r.gives.item === k)).toBe(true);
  });

  it('log → planks takes the log and gives four planks into the hand', () => {
    const v = inv({ [blockRef(BK.log)]: 2 });
    const r = craftRecipe('planks')!;
    expect(craftCheck(v, r, new Set())).toEqual({ ok: true });
    expect(applyCraft(v, r)).toBeNull();
    expect(stockCount(v, blockRef(BK.log))).toBe(1);
    expect(stockCount(v, blockRef(BK.oakPlank))).toBe(4);
    expect(v.slots.some((s) => s?.ref === blockRef(BK.oakPlank) && s.n === 4)).toBe(true);
  });

  it('short of an input: refused with what is missing, nothing taken', () => {
    const v = inv({ [blockRef(BK.ironOre)]: 1 });
    const r = craftRecipe('iron_pickaxe')!;
    const c = craftCheck(v, r, new Set());
    expect(c.ok).toBe(false);
    if (!c.ok) {
      expect(c.reason).toBe('missing');
      expect(c.missing).toEqual([[BK.ironOre, 2], [BK.log, 2]]);
    }
    expect(stockCount(v, blockRef(BK.ironOre))).toBe(1);
    expect(() => applyCraft(v, r)).toThrow();
  });

  it('a tool recipe returns the item key and is refused once owned', () => {
    const v = inv({ [blockRef(BK.ironOre)]: 3 }, [{ ref: blockRef(BK.log), n: 2 }, null, null, null, null]);
    const r = craftRecipe('iron_pickaxe')!;
    expect(craftCheck(v, r, new Set(['pickaxe']))).toEqual({ ok: true });
    expect(applyCraft(v, r)).toBe('iron_pickaxe');
    expect(stockCount(v, blockRef(BK.ironOre))).toBe(0);
    expect(v.slots[0]).toBeNull();
    expect(craftCheck(inv({ [blockRef(BK.ironOre)]: 9, [blockRef(BK.log)]: 9 }), r, new Set(['iron_pickaxe']))).toEqual({ ok: false, reason: 'owned' });
    expect(craftCheck(v, craftRecipe('nope'), new Set())).toEqual({ ok: false, reason: 'unknown_recipe' });
  });

  it('takeFromStock drains the chest first, then the hand, and clears emptied slots', () => {
    const v = inv({ [blockRef(BK.stone)]: 2 }, [{ ref: blockRef(BK.stone), n: 3 }, null, null, null, null]);
    expect(takeFromStock(v, blockRef(BK.stone), 4)).toBe(true);
    expect(v.chest[blockRef(BK.stone)]).toBeUndefined();
    expect(v.slots[0]).toEqual({ ref: blockRef(BK.stone), n: 1 });
    expect(takeFromStock(v, blockRef(BK.stone), 2)).toBe(false);
    expect(v.slots[0]).toEqual({ ref: blockRef(BK.stone), n: 1 });
  });
});
