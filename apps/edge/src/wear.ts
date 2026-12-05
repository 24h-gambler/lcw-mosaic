/**
 * R3227 wear and the coin repair on the server (docs/03 D3 "수리(비복습 내구도) 정가의 10%", D9, docs/19 §10).
 * Durability lives in the child's `items` row (percent left, 100 new) and only the server writes it (AGENTS 4.7).
 *
 * - `POST /v1/items/wear {item_key, uses, request_id}`: the world gathers the uses of the weapon or tool in hand (a swing
 *   that lands, a shot, a broken block) and sends them in one request (TUNING.wear.client: every flushUses uses or
 *   flushMs, and when the window hides) — one request per use would eat the free request budget. The server takes them
 *   off the carried things of that key (bag/hotbar/worn, oldest first, a broken one is skipped), at most usesPerRequest
 *   a request and usesPerMin a minute (429 `too_fast`), once per request id (`item_wear_log`: a resend answers what the
 *   first did; another key under the same id is 409 `request_reused`). Nothing breaks away: at 0 the thing is broken
 *   but stays (sim-core wear.ts).
 * - `POST /v1/items/repair {item_id, request_id, said?}`: coins put the durability back to full. The price is the
 *   server's: the world's list price × repairNonReviewPct × the worn share; the star discount (2★ 20%, 3★ 50%) only when
 *   `said` passes one of the repair lines (`repairLines`, scored here like a trade line and kept as the child's
 *   sentence). A said line that does not pass is 409 `say_it {target, missed}` and costs nothing; short coins are 409
 *   `short_of_coins {need}`; a resend of the same request id pays once (ledger ref `repair:<rid>|<item>`).
 * - The review repair (`/v1/review/repair*`, memory cards, docs/03 D8) is another road: it never changes durability and
 *   this file never touches memory cards.
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import { repairLines, shopItem } from '@lcw/content';
import { scoreUtterance } from '@lcw/converse';
import { TUNING, clampDurability, isBroken, repairCost, repairPrices, usesUntilBroken, wearAfter, wearKeyOf } from '@lcw/sim-core';
import { indexedPrice } from './economy.js';
import { itemKeyOfCard, type ItemView } from './review.js';
import { SaidSchema, scoreTradeLine, type ShopDeps } from './shop.js';
import { runInTransaction, type WorldDO } from './storage.js';

export const WEAR_SCHEMA_SQL = `
create table if not exists item_wear_log (player text not null, rid text not null, item_key text not null, uses integer not null, at integer not null, result text not null, primary key (player, rid));
create index if not exists item_wear_log_at on item_wear_log (player, at);
`;

const Who = { player_id: z.string().min(1).max(64), world_id: z.string().min(1).max(96) };
const RID = z.string().regex(/^[A-Za-z0-9_-]{8,48}$/);
const WearSchema = z.object({ ...Who, item_key: z.string().min(1).max(48), uses: z.number().int().min(1).max(TUNING.wear.serverCaps.usesPerRequest), request_id: RID });
const RepairSchema = z.object({ ...Who, item_id: z.string().min(1).max(200), request_id: RID, said: SaidSchema.optional() });

const CARRIED = "('bag', 'hotbar', 'socket', 'equipped')";
const OWNED = "('bag', 'hotbar', 'socket', 'equipped', 'chest')";

const ready = new WeakSet<WorldDO>();
function ensureSchema(world: WorldDO): void {
  if (ready.has(world)) return;
  world.sql.exec(WEAR_SCHEMA_SQL);
  ready.add(world);
}

export interface WearView {
  /** this thing wears with use (a weapon or tool with a use count) */
  wearable: boolean;
  broken: boolean;
  /** coins to repair it now: [button / 1★, 2★, 3★], or null when it does not wear or nothing is worn */
  repair_prices: [number, number, number] | null;
}

/** GET /v1/items adds what wear shows on the bag: broken or not and the server's repair prices (world index applied). */
export function wearOf(item: Pick<ItemView, 'item_key' | 'durability'>, priceIndex: number): WearView {
  const def = shopItem(item.item_key);
  const wearable = Boolean(def && wearKeyOf(item.item_key));
  if (!wearable || !def) return { wearable: false, broken: false, repair_prices: null };
  const d = clampDurability(Number(item.durability));
  return { wearable: true, broken: isBroken(d), repair_prices: d < TUNING.wear.full ? repairPrices(indexedPrice(def.price, priceIndex), d) : null };
}

/**
 * The best repair grade a said line passes (3★ first), scored exactly as scoreTradeLine scores (same level, full hint),
 * or null when none passes. Pure: no logging.
 */
export function repairGrade(itemKey: string, transcript: string, level: string): { stars: 1 | 2 | 3; target: string } | null {
  const lines = repairLines(itemKey);
  for (const s of [3, 2, 1] as const) {
    const r = scoreUtterance({ targetText: lines[s - 1]!, spokenTranscript: transcript, level: level as 'L1', hintLevel: 'full' });
    if (r.pass) return { stars: s, target: lines[s - 1]! };
  }
  return null;
}

export function mountWearRoutes(app: Hono, deps: ShopDeps): void {
  app.post('/v1/items/wear', async (c) => {
    const p = WearSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!p.success) return c.json({ error: 'invalid_wear_request' }, 400);
    const { player_id: playerId, world_id: worldId, uses, request_id: rid } = p.data;
    const key = wearKeyOf(p.data.item_key);
    const world = deps.worlds.get(worldId);
    if (!world || !key) return c.json({ error: 'item_not_found' }, 404);
    ensureSchema(world);
    const now = deps.nowMs();
    const out = runInTransaction(deps.db.sql, () => {
      const done = world.sql.get<{ item_key: string; result: string }>('select item_key, result from item_wear_log where player = ? and rid = ?', [playerId, rid]);
      if (done) {
        if (done.item_key !== key) return { status: 409 as const, body: { error: 'request_reused' } as Record<string, unknown> };
        return { status: 200 as const, body: { ...(JSON.parse(done.result) as Record<string, unknown>), repeated: true } };
      }
      const recent = Number(
        world.sql.get<{ n: number | null }>('select sum(uses) as n from item_wear_log where player = ? and at >= ?', [playerId, now - 60_000])?.n ?? 0
      );
      if (recent + uses > TUNING.wear.serverCaps.usesPerMin) return { status: 429 as const, body: { error: 'too_fast', retry_ms: 60_000 } as Record<string, unknown> };
      const rows = world.sql
        .all<{ id: string; durability: number }>(`select id, durability from items where owner = ? and location in ${CARRIED} order by rowid asc`, [playerId])
        .filter((r) => itemKeyOfCard(r.id).toLowerCase() === key);
      if (rows.length === 0) return { status: 404 as const, body: { error: 'item_not_found' } as Record<string, unknown> };
      let left = uses;
      const items: Array<{ item_id: string; durability: number; broken: boolean }> = [];
      for (const r of rows) {
        let d = clampDurability(Number(r.durability));
        if (left > 0 && !isBroken(d)) {
          const n = Math.min(left, usesUntilBroken(d, key));
          d = wearAfter(d, key, n);
          left -= n;
          world.sql.run('update items set durability = ? where id = ? and owner = ?', [d, r.id, playerId]);
        }
        items.push({ item_id: r.id, durability: d, broken: isBroken(d) });
      }
      const body = { ok: true, item_key: key, applied: uses - left, items };
      world.sql.run('insert into item_wear_log (player, rid, item_key, uses, at, result) values (?, ?, ?, ?, ?, ?)', [playerId, rid, key, uses, now, JSON.stringify(body)]);
      return { status: 200 as const, body: body as Record<string, unknown> };
    });
    return c.json(out.body, out.status);
  });

  app.post('/v1/items/repair', async (c) => {
    const p = RepairSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!p.success) return c.json({ error: 'invalid_repair_request' }, 400);
    const { player_id: playerId, world_id: worldId, item_id: itemId, request_id: rid, said } = p.data;
    const world = deps.worlds.get(worldId);
    if (!world) return c.json({ error: 'item_not_found' }, 404);
    const now = deps.nowMs();
    const key = itemKeyOfCard(itemId);
    const def = shopItem(key);
    const prefix = `repair:${rid}|`;
    const ref = `${prefix}${itemId}`;
    const earlier = () => world.sql.get<{ ref: string; delta: number }>('select ref, delta from ledger where player = ? and substr(ref, 1, ?) = ?', [playerId, prefix.length, prefix]);
    const first = earlier();
    if (first) {
      if (first.ref !== ref) return c.json({ error: 'request_reused' }, 409);
      return c.json({ ok: true, repeated: true, item_id: itemId, item_key: key, paid: -Number(first.delta), durability: TUNING.wear.full, coins_total: world.getPlayerBalance(playerId) });
    }
    const row = world.sql.get<{ durability: number }>(`select durability from items where id = ? and owner = ? and location in ${OWNED}`, [itemId, playerId]);
    if (!row || !def || !wearKeyOf(key)) return c.json({ error: 'item_not_found' }, 404);
    const d = clampDurability(Number(row.durability));
    if (d >= TUNING.wear.full) return c.json({ error: 'not_worn' }, 409);
    let stars: 1 | 2 | 3 | null = null;
    if (said?.transcript.trim()) {
      const level = deps.db.sql.get<{ level: string }>('select level from players where id = ?', [playerId])?.level ?? 'L1';
      const grade = repairGrade(key, said.transcript, level);
      const target = grade?.target ?? repairLines(key)[1];
      const spoken = scoreTradeLine(deps, { playerId, worldId, room: 'repair', target, said, nowMs: now, ctx: 'repair', kind: 'solo', to: 'npc' });
      if (!grade || !spoken.pass) return c.json({ error: 'say_it', target, missed: spoken.missed }, 409);
      stars = grade.stars;
    }
    const price = repairCost(indexedPrice(def.price, deps.priceIndex?.(worldId) ?? 1), d, stars);
    const out = runInTransaction(deps.db.sql, () => {
      if (earlier()) return { status: 409 as const, body: { error: 'request_reused' } as Record<string, unknown> };
      const balance = world.getPlayerBalance(playerId);
      if (balance < price) return { status: 409 as const, body: { error: 'short_of_coins', need: price - balance } as Record<string, unknown> };
      world.appendLedger(playerId, -price, `repair:${key}`, ref, now);
      world.sql.run('update items set durability = ? where id = ? and owner = ?', [TUNING.wear.full, itemId, playerId]);
      return { status: 201 as const, body: { ok: true, item_id: itemId, item_key: key, paid: price, stars: stars ?? 0, durability: TUNING.wear.full } as Record<string, unknown> };
    });
    return c.json({ ...out.body, coins_total: world.getPlayerBalance(playerId) }, out.status);
  });
}
