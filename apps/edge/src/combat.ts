/**
 * R3227 combat on the server (docs/03 D9, docs/19): what the world's enemies pay and what the hospital takes. Coins are
 * the server ledger's, never the screen's (AGENTS 4.7): the screen says "an enemy of this kind fell" and the server
 * pays the table's drop, bounded per child by a day cap (TUNING.combat.serverCaps.dailyCoins), a kills-a-minute cap and a
 * request id (a resend pays once). The same drop is also the only coin an enemy gives: a weapon, a chest or a skill
 * never pays.
 *
 * - `POST /v1/combat/kill {enemy, request_id}` -> `{ok, enemy, paid, drop, coins_total, capped?}`
 * - `POST /v1/combat/band {band, y}`          -> `{ok, band, first}`: the child reached a vertical band (an elevator stop, a dug shaft, a
 *   built tower). A kill of a band's enemy pays only after its band was reached (surface enemies: always), one kind pays at
 *   most `perKindDaily` kills a KST day, and never sooner after the last kill than the hits it takes (`minKillGapMs`):
 *   the server cannot see where the child stands, so what it checks is progress and plausibility (R3227 review).
 * - `POST /v1/combat/knockout {request_id}`    -> `{ok, fee, coins_total}`: 5% of the coins carried, at most 100, once per
 *   request id, at most knockoutsPerMin a minute; nothing else is taken (docs/03 D9 쓰러짐).
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import { kstDayStart } from '@lcw/content';
import { bandPrereq, bandTravelMs, enemyBand, enemyDrop, hospitalFee, isEnemyKind, killPay, killsPerGap, minKillGapMs, TUNING, yInBand } from '@lcw/sim-core';
import type { ShopDeps } from './shop.js';

const Who = { player_id: z.string().min(1).max(64), world_id: z.string().min(1).max(96) };
const RID = z.string().regex(/^[A-Za-z0-9_-]{8,48}$/);
const KillSchema = z.object({ ...Who, enemy: z.string().min(1).max(24), request_id: RID });
const BandSchema = z.object({ ...Who, band: z.string().min(1).max(24), y: z.number().min(-4096).max(4096) });
const KnockoutSchema = z.object({ ...Who, request_id: RID });

export function mountCombatRoutes(app: Hono, deps: ShopDeps): void {
  app.post('/v1/combat/kill', async (c) => {
    const p = KillSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!p.success) return c.json({ error: 'invalid_kill_request' }, 400);
    const { player_id: playerId, world_id: worldId, enemy, request_id: rid } = p.data;
    const world = deps.worlds.get(worldId);
    if (!world || !isEnemyKind(enemy)) return c.json({ error: 'unknown_enemy' }, 404);
    const now = deps.nowMs();
    const ref = `kill:${rid}`;
    const done = world.sql.get<{ delta: number; reason: string }>('select delta, reason from ledger where player = ? and ref = ?', [playerId, ref]);
    if (done) {
      if (done.reason !== `combat:${enemy}`) return c.json({ error: 'request_reused' }, 409);
      return c.json({ ok: true, repeated: true, enemy, paid: Number(done.delta), drop: enemyDrop(enemy)?.item ?? null, coins_total: world.getPlayerBalance(playerId) });
    }
    // R3227 review: a band's enemy pays only after the band was reached; one kind pays a few kills a day; a kill cannot
    // follow the last one sooner than its hits take
    const band = enemyBand(enemy);
    if (band && band !== 'surface' && !world.sql.get('select 1 as x from ledger where player = ? and ref = ?', [playerId, `band:${band}`])) {
      return c.json({ error: 'band_not_reached', band }, 409);
    }
    const kindToday = world.sql.get<{ n: number }>('select count(*) as n from ledger where player = ? and reason = ? and at >= ?', [playerId, `combat:${enemy}`, kstDayStart(now)]);
    if (Number(kindToday?.n ?? 0) >= (TUNING.combat.serverCaps.perKindDaily[enemy] ?? 0)) {
      return c.json({ ok: true, enemy, paid: 0, capped: true, cap_kind: TUNING.combat.serverCaps.perKindDaily[enemy] ?? 0, drop: enemyDrop(enemy)?.item ?? null, coins_total: world.getPlayerBalance(playerId) });
    }
    // a kind's kills come no faster than its hits take, a swarm (bats: three) falls together; other kinds do not hold it back
    const inGap = world.sql.get<{ n: number }>('select count(*) as n from ledger where player = ? and reason = ? and at > ?', [playerId, `combat:${enemy}`, now - minKillGapMs(enemy)]);
    if (Number(inGap?.n ?? 0) >= killsPerGap(enemy)) return c.json({ error: 'too_fast', retry_ms: minKillGapMs(enemy) }, 429);
    const recent = world.sql.get<{ n: number }>("select count(*) as n from ledger where player = ? and reason like 'combat:%' and at >= ?", [playerId, now - 60_000]);
    if (Number(recent?.n ?? 0) >= TUNING.combat.serverCaps.killsPerMin) return c.json({ error: 'too_fast' }, 429);
    const paidToday = world.sql.get<{ s: number | null }>("select sum(delta) as s from ledger where player = ? and reason like 'combat:%' and at >= ?", [playerId, kstDayStart(now)]);
    const pay = killPay(enemy, Math.max(0, Number(paidToday?.s ?? 0)));
    const drop = enemyDrop(enemy)?.item ?? null;
    if (pay < 1) return c.json({ ok: true, enemy, paid: 0, capped: true, drop, cap: TUNING.combat.serverCaps.dailyCoins, coins_total: world.getPlayerBalance(playerId) });
    world.appendLedger(playerId, pay, `combat:${enemy}`, ref, now);
    return c.json({ ok: true, enemy, paid: pay, drop, coins_total: world.getPlayerBalance(playerId) }, 201);
  });

  app.post('/v1/combat/band', async (c) => {
    const p = BandSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!p.success) return c.json({ error: 'invalid_band_request' }, 400);
    const { player_id: playerId, world_id: worldId, band, y } = p.data;
    const world = deps.worlds.get(worldId);
    if (!world) return c.json({ error: 'unknown_world' }, 404);
    if (!yInBand(band, y)) return c.json({ error: 'not_in_band', band }, 409);
    const ref = `band:${band}`;
    if (world.sql.get('select 1 as x from ledger where player = ? and ref = ?', [playerId, ref])) return c.json({ ok: true, band, first: false });
    // R3227 review: the child's own height is not believed alone. A band opens after the band before it on the way (the
    // server's own record, band:<id> with the height it was first told at) and no sooner than the climb between the two
    // takes at the fastest speed a child can change height (travelMps): so the void's kills cannot be claimed by name.
    const need = bandPrereq(band);
    if (need === undefined) return c.json({ error: 'not_in_band', band }, 409);
    const now = deps.nowMs();
    if (need) {
      const prev = world.sql.get<{ at: number; reason: string }>('select at, reason from ledger where player = ? and ref = ?', [playerId, `band:${need}`]);
      if (!prev) return c.json({ error: 'band_needs', band, needs: need }, 409);
      const prevY = Number(prev.reason.split(':')[1] ?? 0);
      const wait = Number(prev.at) + bandTravelMs(prevY, y) - now;
      if (wait > 0) return c.json({ error: 'too_soon', band, retry_ms: wait }, 429);
    }
    world.appendLedger(playerId, 0, `band:${Math.round(y)}`, ref, now);
    return c.json({ ok: true, band, first: true }, 201);
  });

  app.post('/v1/combat/knockout', async (c) => {
    const p = KnockoutSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!p.success) return c.json({ error: 'invalid_knockout_request' }, 400);
    const { player_id: playerId, world_id: worldId, request_id: rid } = p.data;
    const world = deps.worlds.get(worldId);
    if (!world) return c.json({ error: 'unknown_world' }, 404);
    const now = deps.nowMs();
    const ref = `ko:${rid}`;
    const done = world.sql.get<{ delta: number }>('select delta from ledger where player = ? and ref = ?', [playerId, ref]);
    if (done) return c.json({ ok: true, repeated: true, fee: -Number(done.delta), coins_total: world.getPlayerBalance(playerId) });
    const recent = world.sql.get<{ n: number }>("select count(*) as n from ledger where player = ? and reason = 'hospital' and at >= ?", [playerId, now - 60_000]);
    if (Number(recent?.n ?? 0) >= TUNING.combat.serverCaps.knockoutsPerMin) return c.json({ error: 'too_fast' }, 429);
    const fee = hospitalFee(world.getPlayerBalance(playerId));
    if (fee > 0) world.appendLedger(playerId, -fee, 'hospital', ref, now);
    return c.json({ ok: true, fee, coins_total: world.getPlayerBalance(playerId) }, fee > 0 ? 201 : 200);
  });
}
