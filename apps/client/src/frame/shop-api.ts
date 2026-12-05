/**
 * Town shop, daily quests and child-to-child trades → server (apps/edge/src/shop.ts, Dan R326 ⑤⑪⑫). The server owns
 * prices, coins and things; this file reads them and asks for moves. One GET when a window opens, one POST per press
 * (Cloudflare request budget, coordinator 11-19): nothing here polls.
 */
import { shopItem } from '@lcw/content';
import { noteSeatResponse } from '../world/seat.js';
import { PLOT_REFRESH_EVENT } from '../world/plot-sync.js';
import { reportServerUnreachable } from './connection.js';
import type { FrameAuth, Fetch } from './menu/types.js';
import type { WearBatch, WearSendResult } from './wear.js';

export interface QuestView {
  key: 'talk5' | 'buy_english' | 'build_today' | 'show_build';
  progress: number;
  goal: number;
  reward: number;
  claimed: boolean;
}
export interface ShopView {
  coins_total: number;
  prices: Record<string, number>;
  owned: Record<string, number>;
  earned_today: number;
  earn_cap: number;
  sell_back_pct: number;
  /** What each owned shop thing sells back for, by item id (half of what was paid). */
  sell_prices?: Record<string, number>;
  day: string;
  challenge: { key: string; placed: number; goal: number };
  quests: QuestView[];
  /** R2904① dug ore in the build stock by ore key, its shop price, what was sold today and the day cap. */
  ores?: Record<string, number>;
  ore_prices?: Record<string, number>;
  ore_sold_today?: number;
  ore_cap?: number;
}
export interface OfferView {
  id: string;
  mine: boolean;
  seller_name: string;
  item_key: string;
  name_ko: string;
  emoji: string;
  label: string;
  price: number;
  state: 'open' | 'sold' | 'cancelled' | 'lapsed';
}
export interface OffersView {
  offers: OfferView[];
  my_recent: OfferView[];
  paid_out: number;
  coins_total: number;
}

export type ShopError =
  | 'guest'
  | 'network'
  | 'auth'
  | 'seat'
  | 'short_of_coins'
  | 'not_found'
  | 'closed'
  | 'not_done'
  | 'too_many'
  | 'say_again'
  | 'server'
  /** R2904①: the sale line did not pass / inputs short / tool owned / ore short / today's ore cap */
  | 'say_it'
  | 'missing'
  | 'owned'
  | 'not_enough'
  | 'ore_cap'
  /** R3227 repair: nothing to fix */
  | 'not_worn';
export type ShopResult<T> = { ok: true; data: T } | { ok: false; error: ShopError; need?: number; missing?: Array<[number, number]>; /** the server's own error code and HTTP status, and how long it asks to wait (R3227 combat claims retry on them) */ code?: string; status?: number; retryMs?: number };
const REFUSALS: Record<string, ShopError> = {
  short_of_coins: 'short_of_coins',
  not_done: 'not_done',
  too_many_offers: 'too_many',
  say_it: 'say_it',
  missing: 'missing',
  owned: 'owned',
  not_enough: 'not_enough',
  ore_cap: 'ore_cap',
  not_worn: 'not_worn'
};

async function call<T>(auth: FrameAuth, path: string, body: unknown | undefined, f: Fetch | undefined): Promise<ShopResult<T>> {
  if (!auth.token) return { ok: false, error: 'guest' };
  const fx = f ?? ((i: string, x?: RequestInit) => globalThis.fetch(i, x));
  let res: Response;
  try {
    res = await fx(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), authorization: `Bearer ${auth.token}` },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
  } catch {
    reportServerUnreachable();
    return { ok: false, error: 'network' };
  }
  if (res.status === 403 && auth.kind === 'child' && (await noteSeatResponse(res))) return { ok: false, error: 'seat' };
  if (res.status === 401 || res.status === 403) return { ok: false, error: 'auth' };
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 404) return { ok: false, error: 'not_found', code: typeof j.error === 'string' ? j.error : undefined, status: 404 };
  if (res.status === 422 && j.error === 'say_it_again') return { ok: false, error: 'say_again' };
  if (res.status === 409) {
    const error: ShopError = REFUSALS[String(j.error)] ?? 'closed';
    return { ok: false, error, status: 409, ...(typeof j.error === 'string' ? { code: j.error } : {}), ...(typeof j.need === 'number' ? { need: j.need } : {}), ...(Array.isArray(j.missing) ? { missing: j.missing as Array<[number, number]> } : {}) };
  }
  if (!res.ok) return { ok: false, error: 'server', status: res.status, ...(typeof j.error === 'string' ? { code: j.error } : {}), ...(typeof j.retry_ms === 'number' ? { retryMs: j.retry_ms } : {}) };
  return { ok: true, data: j as T };
}

/** A fresh id per press: a resend of the same press is the same purchase on the server (no double charge). */
export function newRequestId(): string {
  const b = new Uint8Array(12);
  globalThis.crypto.getRandomValues(b);
  return `r${Array.from(b, (x) => (x % 36).toString(36)).join('')}`;
}

export const fetchShop = (auth: FrameAuth, f?: Fetch) => call<ShopView>(auth, '/v1/shop', undefined, f);
/**
 * R326: a block bundle bought opens into the build stock on the server at the next plot read (edge plot.ts
 * unpackShopBlocks); this event asks the world to read it now (world/plot-sync.ts PLOT_REFRESH_EVENT).
 */
export const buyThing = async (auth: FrameAuth, itemKey: string, requestId: string, f?: Fetch) => {
  const r = await call<{ ok: true; item_id: string; paid: number; coins_total: number; location?: 'bag' | 'chest' }>(auth, '/v1/shop/buy', { item_key: itemKey, request_id: requestId }, f);
  if (r.ok && shopItem(itemKey)?.block && typeof window !== 'undefined') window.dispatchEvent(new Event(PLOT_REFRESH_EVENT));
  return r;
};
export const sellThing = (auth: FrameAuth, itemId: string, f?: Fetch) =>
  call<{ ok: true; paid: number; coins_total: number }>(auth, '/v1/shop/sell', { item_id: itemId }, f);
export const claimQuest = (auth: FrameAuth, quest: QuestView['key'], f?: Fetch) =>
  call<{ ok: true; reward: number; repeated: boolean; coins_total: number }>(auth, '/v1/quests/claim', { quest }, f);
/** The room is the server's call from the token (the lesson's or the family's room, same as the multi room). */
export const fetchOffers = (auth: FrameAuth, f?: Fetch) => call<OffersView>(auth, '/v1/p2p/offers', undefined, f);
export interface SaidLine {
  transcript: string;
  stt_source: string;
  confidence: number;
}
/** WP-509: the seller's English line goes with the offer, the buyer's with the accept (scored by the server). */
export const makeOffer = (auth: FrameAuth, itemId: string, price: number, said: SaidLine, f?: Fetch) =>
  call<{ ok: true; offer_id: string }>(auth, '/v1/p2p/offer', { item_id: itemId, price, said }, f);
export const acceptOffer = (auth: FrameAuth, offerId: string, said: SaidLine, f?: Fetch) =>
  call<{ ok: true; item_id: string; paid: number; coins_total: number }>(auth, '/v1/p2p/accept', { offer_id: offerId, said }, f);
export const cancelOffer = (auth: FrameAuth, offerId: string, f?: Fetch) => call<{ ok: true; coins_total: number }>(auth, '/v1/p2p/cancel', { offer_id: offerId }, f);

/** R2904① the build stock (plot inventory: hand slots + chest, refs `b<id>`) — what the workbench and ore sale count. */
export interface StockView {
  slots: Array<{ ref: string; n: number } | null>;
  chest: Record<string, number>;
}
export const fetchStock = async (auth: FrameAuth, f?: Fetch): Promise<ShopResult<StockView>> => {
  const r = await call<{ inv?: StockView }>(auth, '/v1/plot', undefined, f);
  return r.ok ? { ok: true, data: r.data.inv ?? { slots: [], chest: {} } } : r;
};
/** How many of block `id` the stock holds. */
export function stockOf(inv: StockView | null, id: number): number {
  if (!inv) return 0;
  const ref = `b${id}`;
  return (inv.chest[ref] ?? 0) + inv.slots.reduce((a, s) => a + (s?.ref === ref ? s.n : 0), 0);
}
const refreshPlot = (): void => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(PLOT_REFRESH_EVENT));
};
/** R2904① the workbench: the server takes the inputs and gives the result (blocks → build stock, a tool → bag). */
export const craftThing = async (auth: FrameAuth, recipe: string, said: SaidLine | undefined, f?: Fetch) => {
  const r = await call<{ ok: true; recipe: string; item_id: string | null; said: { pass: boolean } | null }>(auth, '/v1/craft', { recipe, ...(said ? { said } : {}) }, f);
  if (r.ok) refreshPlot();
  return r;
};
/** R2904① sell dug ore to the shopkeeper: the English sale line must pass; a resend of the same request pays once. */
export const sellOre = async (auth: FrameAuth, ore: string, n: number, said: SaidLine, requestId: string, f?: Fetch) => {
  const r = await call<{ ok: true; ore: string; sold: number; paid: number; coins_total: number }>(auth, '/v1/shop/sell-ore', { ore, n, said, request_id: requestId }, f);
  if (r.ok) refreshPlot();
  return r;
};

/**
 * R3227 combat (docs/03 D9, edge combat.ts): an enemy of this kind fell — the server pays the table's drop (day and
 * per-minute caps, a resend of the same request pays once) — and the hospital takes 5% of the coins (at most 100).
 */
export const combatKill = (auth: FrameAuth, enemy: string, requestId: string, f?: Fetch) =>
  call<{ ok: true; enemy: string; paid: number; drop: string | null; capped?: boolean; coins_total: number }>(auth, '/v1/combat/kill', { enemy, request_id: requestId }, f);
/** R3227: the child stands in a vertical band for the first time (an elevator stop, a dug shaft, a tower): its enemies pay from now. */
export const combatBand = (auth: FrameAuth, band: string, y: number, f?: Fetch) =>
  call<{ ok: true; band: string; first: boolean }>(auth, '/v1/combat/band', { band, y: Math.round(y) }, f);
export const combatKnockout = (auth: FrameAuth, requestId: string, f?: Fetch) =>
  call<{ ok: true; fee: number; coins_total: number }>(auth, '/v1/combat/knockout', { request_id: requestId }, f);

/**
 * R3227 coin repair (docs/03 D3 수리(비복습 내구도) 정가의 10%, edge wear.ts): the server prices it (list × 10% × worn,
 * the star discount only when `said` passes a repair line) and takes it from the ledger; a resend of the same request id
 * pays once. `say_it` = the line did not pass (nothing paid), `short_of_coins` with `need`.
 */
export const repairThing = (auth: FrameAuth, itemId: string, requestId: string, said?: SaidLine, f?: Fetch) =>
  call<{ ok: true; item_id: string; paid: number; stars: number; durability: number; coins_total: number }>(
    auth,
    '/v1/items/repair',
    { item_id: itemId, request_id: requestId, ...(said ? { said } : {}) },
    f
  );

/**
 * R3227 wear: one gathered batch of uses of a thing in hand (frame/wear.ts). No network, 429 or 5xx: `retry` (the same
 * request id later, the server counts it once); another refusal: `drop`. `keepalive` lets it leave while the window closes.
 */
export async function sendWear(auth: FrameAuth, batch: WearBatch, keepalive: boolean, f?: Fetch): Promise<WearSendResult> {
  if (!auth.token) return { kind: 'drop' };
  const fx = f ?? ((i: string, x?: RequestInit) => globalThis.fetch(i, x));
  let res: Response;
  try {
    res = await fx('/v1/items/wear', {
      method: 'POST',
      keepalive,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${auth.token}` },
      body: JSON.stringify(batch)
    });
  } catch {
    if (!keepalive) reportServerUnreachable();
    return { kind: 'retry' };
  }
  if (res.status === 403 && auth.kind === 'child' && (await noteSeatResponse(res))) return { kind: 'drop' };
  if (res.status === 429 || res.status >= 500) return { kind: 'retry' };
  if (!res.ok) return { kind: 'drop' };
  const j = (await res.json().catch(() => ({}))) as { items?: Array<{ durability?: unknown }> };
  return { kind: 'ok', items: (j.items ?? []).map((t) => ({ durability: typeof t.durability === 'number' ? t.durability : 0 })) };
}

/**
 * "Say it in English" from the shop window: the App opens the shopkeeper's dialog with this thing's order lines (the
 * server's star price, up to 50% off). The world lane may send the same event from a shop counter.
 */
export const SHOP_SAY_EVENT = 'lcw:shop-say';
export function askShopkeeper(itemKey: string): void {
  window.dispatchEvent(new CustomEvent(SHOP_SAY_EVENT, { detail: { itemKey } }));
}

/**
 * Open the trade window (another player tapped in the world, or the shop's Trade button). The world lane dispatches
 * it on a peer tap with that peer's name; the frame opens the shop's trade view.
 */
export const OPEN_TRADE_EVENT = 'lcw:open-trade';
/** Open the shop window on a category (the HUD coin help, a first-coin tip). */
export const OPEN_SHOP_EVENT = 'lcw:open-shop';
