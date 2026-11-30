/**
 * R2904① the open land's three server steps (Dan R2904 "자유도와 도구 및 세계 탐방"): a loot chest found in an old cabin or
 * mine, the workbench, and selling dug ore to the shopkeeper. All three change the child's build stock (plot inventory)
 * through PlotStore.exchange, so the inventory, the journal and the rest of the step (items, ledger, loot record) are
 * written in one transaction and a failed step writes nothing.
 *
 * - `POST /v1/world/loot {x,y,z}`: the chest must be one the world places (sim-core lootChestAt, deterministic) and still
 *   stand there; each child opens each chest once (`loot_opened`). Its blocks go into the hand / chest of the build
 *   stock, its tool (if any) becomes the child's own thing in `items` (paid 0: it sells back for nothing, so a chest is
 *   never a coin source — coins are earned by speaking only, COIN_RULES).
 * - `POST /v1/craft {recipe, said?}`: sim-core craft.ts takes the inputs out and gives the result (blocks to the hand, a
 *   tool to `items`, paid 0). The recipe's English sentence may be said with it: scored and kept like any sentence
 *   (the parent's numbers, the growth record); making does not wait for it.
 * - `POST /v1/shop/sell-ore {ore, n, said, request_id}`: the child says the sale in English ("I want to sell my iron."),
 *   the line must pass, then n of that ore leave the build stock and the ore's TUNING price × n is paid, up to
 *   oreSellDailyCap a KST day. A `request_id` makes a resend pay once.
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import { COIN_RULES, kstDayStart, shopItem } from '@lcw/content';
import {
  applyCraft,
  BK,
  blockRef,
  craftCheck,
  craftRecipe,
  lootChestAt,
  sellOreLine,
  stockCount,
  stowInInventory,
  takeFromStock,
  TUNING
} from '@lcw/sim-core';
import { plotStoreFor } from './plot.js';
import { landingPlace } from './review.js';
import { ORE_BY_KEY, oreSoldToday, ownedCounts, SaidSchema, scoreTradeLine, type ShopDeps } from './shop.js';

const Who = { player_id: z.string().min(1).max(64), world_id: z.string().min(1).max(96) };
const LootSchema = z.object({ ...Who, x: z.number().int(), y: z.number().int(), z: z.number().int() });
const CraftSchema = z.object({ ...Who, recipe: z.string().min(1).max(40), said: SaidSchema.optional() });
const SellOreSchema = z.object({
  ...Who,
  ore: z.string().min(1).max(20),
  n: z.number().int().min(1).max(64),
  said: SaidSchema,
  request_id: z.string().regex(/^[A-Za-z0-9_-]{8,48}$/)
});

const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40);

function toolSpec(key: string, from: 'loot' | 'craft'): string | null {
  const item = shopItem(key);
  return item ? JSON.stringify({ kind: 'shop', item: key, cat: item.cat, paid: 0, from }) : null;
}

export function mountExploreRoutes(app: Hono, deps: ShopDeps): void {
  app.post('/v1/world/loot', async (c) => {
    const p = LootSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!p.success) return c.json({ error: 'invalid_loot_request' }, 400);
    const { player_id: playerId, world_id: worldId, x, y, z: zz } = p.data;
    const world = deps.worlds.get(worldId);
    const chest = lootChestAt(x, y, zz);
    if (!world || !chest) return c.json({ error: 'no_chest' }, 404);
    const now = deps.nowMs();
    const store = plotStoreFor(world, world.sql, playerId, now);
    if (store.plotState.world.getBlock(x, y, zz) !== BK.chest) return c.json({ error: 'no_chest' }, 404);
    if (world.sql.get('select 1 as x from loot_opened where player = ? and chest = ?', [playerId, chest.id])) {
      return c.json({ ok: true, repeated: true, chest: chest.id, kind: chest.kind, blocks: [], item: null, inv: store.inventory, rev: store.snapshot().rev });
    }
    const spec = chest.item ? toolSpec(chest.item, 'loot') : null;
    const itemId = spec ? `loot-${safe(playerId)}-${safe(chest.id)}|${chest.item}` : null;
    const r = store.exchange(
      now,
      { op: 'loot', chest: chest.id, blocks: chest.blocks, item: spec ? chest.item : null },
      (inv) => {
        for (const [id, n] of chest.blocks) stowInInventory(inv, blockRef(id), n);
      },
      () => {
        world.sql.run('insert into loot_opened (player, chest, at) values (?, ?, ?)', [playerId, chest.id, now]);
        if (spec && itemId) world.grantOrSetItem(playerId, itemId, spec, landingPlace(world, playerId, itemId));
      }
    );
    return c.json({ ok: true, chest: chest.id, kind: chest.kind, blocks: chest.blocks, item: spec ? chest.item : null, item_id: itemId, inv: r.inv, rev: r.rev }, 201);
  });

  app.post('/v1/craft', async (c) => {
    const p = CraftSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!p.success) return c.json({ error: 'invalid_craft_request' }, 400);
    const { player_id: playerId, world_id: worldId, recipe: key, said } = p.data;
    const world = deps.worlds.get(worldId);
    if (!world) return c.json({ error: 'invalid_craft_request' }, 400);
    const r = craftRecipe(key);
    const now = deps.nowMs();
    const store = plotStoreFor(world, world.sql, playerId, now);
    const chk = craftCheck(store.inventory, r, new Set(Object.keys(ownedCounts(world, playerId))));
    if (!chk.ok) return c.json({ error: chk.reason, missing: chk.missing ?? [] }, chk.reason === 'unknown_recipe' ? 404 : 409);
    const spoken = said?.transcript.trim()
      ? scoreTradeLine(deps, { playerId, worldId, room: 'workbench', target: r!.say, said, nowMs: now, ctx: 'craft', kind: 'solo', to: 'self' })
      : null;
    let itemId: string | null = null;
    const out = store.exchange(
      now,
      { op: 'craft', recipe: r!.key },
      (inv) => applyCraft(inv, r!),
      (item) => {
        if (!item) return;
        const spec = toolSpec(item, 'craft');
        if (!spec) throw new Error(`craft ${r!.key}: ${item} is not a shop thing`);
        itemId = `craft-${safe(playerId)}-${now}|${item}`;
        world.grantOrSetItem(playerId, itemId, spec, landingPlace(world, playerId, itemId));
      }
    );
    return c.json({ ok: true, recipe: r!.key, gives: r!.gives, item_id: itemId, said: spoken, inv: out.inv, rev: out.rev }, 201);
  });

  app.post('/v1/shop/sell-ore', async (c) => {
    const p = SellOreSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!p.success) return c.json({ error: 'invalid_sell_request' }, 400);
    const { player_id: playerId, world_id: worldId, ore, n, said, request_id: rid } = p.data;
    const world = deps.worlds.get(worldId);
    const blockId = ORE_BY_KEY.get(ore);
    if (!world || blockId === undefined) return c.json({ error: 'unknown_ore' }, 404);
    const now = deps.nowMs();
    const ledgerRef = `ore:${rid}`;
    const done = world.sql.get<{ delta: number }>('select delta from ledger where player = ? and ref = ?', [playerId, ledgerRef]);
    if (done) return c.json({ ok: true, repeated: true, paid: Number(done.delta), coins_total: world.getPlayerBalance(playerId) });
    const store = plotStoreFor(world, world.sql, playerId, now);
    const ref = blockRef(blockId);
    if (stockCount(store.inventory, ref) < n) return c.json({ error: 'not_enough', have: stockCount(store.inventory, ref) }, 409);
    const price = TUNING.mining.ores[ore]?.price ?? 0;
    const room = COIN_RULES.oreSellDailyCap - oreSoldToday(world.sql, playerId, now);
    const sold = Math.min(n, Math.floor(Math.max(0, room) / Math.max(1, price)));
    if (sold < 1) return c.json({ error: 'ore_cap', cap: COIN_RULES.oreSellDailyCap }, 409);
    const target = sellOreLine(ore);
    const spoken = scoreTradeLine(deps, { playerId, worldId, room: 'shop', target, said, nowMs: now, ctx: 'trade', kind: 'solo', to: 'npc' });
    if (!spoken.pass) return c.json({ error: 'say_it', target, missed: spoken.missed }, 409);
    const pay = sold * price;
    const out = store.exchange(
      now,
      { op: 'sell_ore', ore, n: sold, pay },
      (inv) => {
        if (!takeFromStock(inv, ref, sold)) throw new Error('short');
      },
      () => {
        world.appendLedger(playerId, pay, `ore:${ore}`, ledgerRef, now);
      }
    );
    return c.json({ ok: true, ore, sold, paid: pay, inv: out.inv, rev: out.rev, coins_total: world.getPlayerBalance(playerId) }, 201);
  });
}
