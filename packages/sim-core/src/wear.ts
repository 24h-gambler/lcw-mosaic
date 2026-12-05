/**
 * R3227 wear and the coin repair (docs/03 D3 "수리(비복습 내구도) 정가의 10%", D9 무기): the pure rules the world, the
 * bag and the server all read. Durability is the percent left on the child's own thing (`items.durability`, 100 new);
 * a use takes `full / uses[key]` off; at `brokenAt` the thing is broken — kept, never lost, but it hits and breaks
 * like a bare hand. Repairing with coins costs the list price × repairNonReviewPct × the worn share, with the star
 * discount when the child says it in English. The review repair (docs/03 D8, memory cards) is a different thing and
 * never touches durability. Every number is TUNING.wear / TUNING.economy (one place, AGENTS 4.10).
 */
import { TUNING } from './tuning.js';

/** The wear key of a shop item key (it has a use count), or null: food, clothes, blocks and arrows do not wear. */
export function wearKeyOf(itemKey: string | null | undefined): string | null {
  const k = (itemKey ?? '').toLowerCase();
  return k && Object.prototype.hasOwnProperty.call(TUNING.wear.uses, k) ? k : null;
}

/** Percent one use takes off this thing (0 when it does not wear). */
export function wearPerUse(itemKey: string): number {
  const k = wearKeyOf(itemKey);
  const n = k ? TUNING.wear.uses[k] : undefined;
  return n && n > 0 ? TUNING.wear.full / n : 0;
}

/** Durability after `uses` uses (never under 0; TUNING.wear.decimals places, under snapUse of one use left = broken). */
export function wearAfter(durability: number, itemKey: string, uses: number): number {
  const d = clampDurability(durability);
  const n = Math.max(0, Math.floor(uses));
  const per = wearPerUse(itemKey);
  const left = d - n * per;
  if (n > 0 && per > 0 && left - TUNING.wear.brokenAt < per * TUNING.wear.snapUse) return Math.max(0, Math.min(d, TUNING.wear.brokenAt));
  const q = 10 ** TUNING.wear.decimals;
  return Math.max(0, Math.round(left * q) / q);
}

/**
 * How many uses take this thing from `durability` down to broken (Infinity when it does not wear) — the same count
 * `wearAfter` reaches, its rounding included: a wooden sword (60 uses) worn 30 + 20 breaks after 10 more, not 11.
 */
export function usesUntilBroken(durability: number, itemKey: string): number {
  const per = wearPerUse(itemKey);
  if (per <= 0) return Infinity;
  const d = clampDurability(durability);
  let n = Math.max(0, Math.ceil((d - TUNING.wear.brokenAt) / per) - 1);
  while (n > 0 && wearAfter(d, itemKey, n - 1) <= TUNING.wear.brokenAt) n--;
  while (wearAfter(d, itemKey, n) > TUNING.wear.brokenAt) n++;
  return n;
}

export function isBroken(durability: number): boolean {
  return clampDurability(durability) <= TUNING.wear.brokenAt;
}

export function clampDurability(d: number): number {
  return Number.isFinite(d) ? Math.max(0, Math.min(TUNING.wear.full, d)) : TUNING.wear.full;
}

/** What the hand counts as: a broken thing hits and breaks like an empty hand (null). */
export function effectiveHeld(itemKey: string | null, broken: (key: string) => boolean): string | null {
  return itemKey && wearKeyOf(itemKey) && broken(itemKey) ? null : itemKey;
}

/**
 * Coins to repair a thing of `listPrice` (the world's indexed list price) at `durability`: list × 10% × worn share,
 * the star discount when said in English (1★ none, 2★ 20%, 3★ 50%; null = the button, no discount). 0 when nothing is
 * worn, otherwise at least 1.
 */
export function repairCost(listPrice: number, durability: number, stars: 1 | 2 | 3 | null = null): number {
  const worn = (TUNING.wear.full - clampDurability(durability)) / TUNING.wear.full;
  if (worn <= 0 || listPrice <= 0) return 0;
  const off = stars ? TUNING.economy.starDiscount[stars] : 0;
  return Math.max(1, Math.round(listPrice * TUNING.economy.repairNonReviewPct * worn * (1 - off)));
}

/** The repair price by grade: [button / 1★, 2★, 3★]. */
export function repairPrices(listPrice: number, durability: number): [number, number, number] {
  return [repairCost(listPrice, durability, 1), repairCost(listPrice, durability, 2), repairCost(listPrice, durability, 3)];
}
