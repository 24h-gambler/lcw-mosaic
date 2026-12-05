/**
 * R2904① the workbench (Dan R2904 "12살이 기대하는 자유도 — 만들기"): what a child gathers in the open land (logs, stone,
 * sand, ore) turns into building blocks and tools. One rule set: the client shows have / need and the server's
 * POST /v1/craft takes the inputs out of the build stock (plot inventory) and gives the result, in one transaction.
 *
 * Recipes give either blocks (into the build stock) or a tool (a shop item key the child then owns: a pickaxe of a
 * higher tier opens deeper ore). A tool the child already owns is not made twice. Every recipe has a short English
 * sentence the child may say while making it (scored and kept like any other sentence; making never waits for it).
 */
import { blockRef, stowInInventory, type ItemRef, type PlotInventory } from './plot.js';
import { BK } from './town.js';

export interface CraftRecipe {
  key: string;
  /** inputs from the build stock: [block id, count] */
  takes: ReadonlyArray<readonly [number, number]>;
  gives: { kind: 'block'; id: number; n: number } | { kind: 'item'; item: string };
  /** the sentence to say while making it */
  say: string;
  ko: string;
}

export const CRAFT_RECIPES: readonly CraftRecipe[] = [
  { key: 'planks', takes: [[BK.log, 1]], gives: { kind: 'block', id: BK.oakPlank, n: 4 }, say: 'I make planks from a log.', ko: '통나무 1 → 나무 판자 4' },
  { key: 'torches', takes: [[BK.coalOre, 1], [BK.log, 1]], gives: { kind: 'block', id: BK.torch, n: 4 }, say: 'I make torches with coal.', ko: '석탄 1 + 통나무 1 → 횃불 4' },
  { key: 'stone_bricks', takes: [[BK.stone, 4]], gives: { kind: 'block', id: BK.stoneBrick, n: 4 }, say: 'I cut stone into bricks.', ko: '돌 4 → 돌벽돌 4' },
  { key: 'glass', takes: [[BK.sand, 4], [BK.coalOre, 1]], gives: { kind: 'block', id: BK.glass, n: 4 }, say: 'I melt sand into glass.', ko: '모래 4 + 석탄 1 → 유리 4' },
  { key: 'sandstone', takes: [[BK.sand, 4]], gives: { kind: 'block', id: BK.sandstone, n: 2 }, say: 'I press sand into sandstone.', ko: '모래 4 → 사암 2' },
  { key: 'lantern', takes: [[BK.ironOre, 1], [BK.torch, 1]], gives: { kind: 'block', id: BK.lantern, n: 1 }, say: 'I make a lantern with iron.', ko: '철 1 + 횃불 1 → 랜턴 1' },
  { key: 'slabs', takes: [[BK.stone, 2]], gives: { kind: 'block', id: BK.stoneSlab, n: 4 }, say: 'I cut stone into slabs.', ko: '돌 2 → 돌 반블록 4' },
  { key: 'stained_glass', takes: [[BK.glass, 2], [BK.goldOre, 1]], gives: { kind: 'block', id: BK.stainedGlass, n: 4 }, say: 'I color glass with gold.', ko: '유리 2 + 금 1 → 색유리 4' },
  { key: 'pickaxe', takes: [[BK.oakPlank, 3], [BK.log, 2]], gives: { kind: 'item', item: 'pickaxe' }, say: 'I make a wooden pickaxe.', ko: '판자 3 + 통나무 2 → 나무 곡괭이' },
  { key: 'axe', takes: [[BK.oakPlank, 3], [BK.log, 1]], gives: { kind: 'item', item: 'axe' }, say: 'I make an axe.', ko: '판자 3 + 통나무 1 → 도끼' },
  { key: 'shovel', takes: [[BK.oakPlank, 1], [BK.log, 2]], gives: { kind: 'item', item: 'shovel' }, say: 'I make a shovel.', ko: '판자 1 + 통나무 2 → 삽' },
  { key: 'sword', takes: [[BK.ironOre, 2], [BK.log, 1]], gives: { kind: 'item', item: 'sword' }, say: 'I make a sword with iron.', ko: '철 2 + 통나무 1 → 칼' },
  // R3227 the swords and the bow of docs/03 D9 ("제작소에서 주문"), from what the open land gives
  { key: 'wood_sword', takes: [[BK.oakPlank, 2], [BK.log, 1]], gives: { kind: 'item', item: 'wood_sword' }, say: 'I make a wooden sword.', ko: '판자 2 + 통나무 1 → 나무 검' },
  { key: 'iron_sword', takes: [[BK.ironOre, 3], [BK.log, 1]], gives: { kind: 'item', item: 'iron_sword' }, say: 'I make an iron sword.', ko: '철 3 + 통나무 1 → 철 검' },
  { key: 'diamond_sword', takes: [[BK.diamondOre, 2], [BK.ironOre, 1], [BK.log, 1]], gives: { kind: 'item', item: 'diamond_sword' }, say: 'I make a diamond sword.', ko: '다이아몬드 2 + 철 1 + 통나무 1 → 다이아 검' },
  { key: 'bow', takes: [[BK.oakPlank, 3], [BK.woolWhite, 1]], gives: { kind: 'item', item: 'bow' }, say: 'I make a bow with wool string.', ko: '판자 3 + 흰 양털 1 → 활' },
  { key: 'iron_pickaxe', takes: [[BK.ironOre, 3], [BK.log, 2]], gives: { kind: 'item', item: 'iron_pickaxe' }, say: 'I make an iron pickaxe.', ko: '철 3 + 통나무 2 → 철 곡괭이 (금·루비)' },
  { key: 'drill', takes: [[BK.ironOre, 4], [BK.goldOre, 2], [BK.rubyOre, 1]], gives: { kind: 'item', item: 'drill' }, say: 'I make a drill with gold and ruby.', ko: '철 4 + 금 2 + 루비 1 → 드릴 (다이아몬드)' }
];

const BY_KEY = new Map(CRAFT_RECIPES.map((r) => [r.key, r] as const));
export function craftRecipe(key: string): CraftRecipe | undefined {
  return BY_KEY.get(key);
}

/** How many of `ref` the build stock holds (chest and hand together). */
export function stockCount(inv: PlotInventory, ref: ItemRef): number {
  let n = inv.chest[ref] ?? 0;
  for (const s of inv.slots) if (s && s.ref === ref) n += s.n;
  return n;
}

/** Take `n` of `ref` out of the build stock: the chest first, then the hand (last slot first). False (nothing taken) when short. */
export function takeFromStock(inv: PlotInventory, ref: ItemRef, n: number): boolean {
  if (stockCount(inv, ref) < n) return false;
  let left = n;
  const inChest = inv.chest[ref] ?? 0;
  const c = Math.min(inChest, left);
  if (c > 0) {
    inv.chest[ref] = inChest - c;
    if (inv.chest[ref] === 0) delete inv.chest[ref];
    left -= c;
  }
  for (let i = inv.slots.length - 1; i >= 0 && left > 0; i--) {
    const s = inv.slots[i];
    if (!s || s.ref !== ref) continue;
    const k = Math.min(s.n, left);
    s.n -= k;
    left -= k;
    if (s.n <= 0) inv.slots[i] = null;
  }
  return true;
}

/**
 * Make `r` from `inv` in place: inputs out (chest first), the block result stowed in the hand. Returns the item key to
 * grant for a tool recipe (the caller owns that write), or null for blocks. Call craftCheck first; false-y inputs throw.
 */
export function applyCraft(inv: PlotInventory, r: CraftRecipe): string | null {
  for (const [id, n] of r.takes) {
    if (!takeFromStock(inv, blockRef(id), n)) throw new Error(`craft ${r.key}: short of b${id}`);
  }
  if (r.gives.kind === 'block') {
    stowInInventory(inv, blockRef(r.gives.id), r.gives.n);
    return null;
  }
  return r.gives.item;
}

export type CraftRefusal = 'unknown_recipe' | 'missing' | 'owned';

/** Can this recipe be made from this stock (and is its tool not owned yet)? */
export function craftCheck(inv: PlotInventory, r: CraftRecipe | undefined, owned: ReadonlySet<string>): { ok: true } | { ok: false; reason: CraftRefusal; missing?: Array<[number, number]> } {
  if (!r) return { ok: false, reason: 'unknown_recipe' };
  if (r.gives.kind === 'item' && owned.has(r.gives.item)) return { ok: false, reason: 'owned' };
  const missing: Array<[number, number]> = [];
  for (const [id, n] of r.takes) {
    const have = stockCount(inv, blockRef(id));
    if (have < n) missing.push([id, n - have]);
  }
  return missing.length ? { ok: false, reason: 'missing', missing } : { ok: true };
}

/** The sentence a child says to the shopkeeper to sell a dug ore (POST /v1/shop/sell-ore scores it; the shop shows it). */
export function sellOreLine(ore: string): string {
  return `I want to sell my ${ore}.`;
}
