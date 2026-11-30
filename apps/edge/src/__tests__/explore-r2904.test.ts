/**
 * R2904① the open land's server steps (explore.ts) through the platform gateway with a linked child's device token:
 * a loot chest in the old cabin / mine opens once and its blocks and tool become the child's own (plot_inv, items),
 * the workbench takes the inputs and gives the result (a tool too), and dug ore sells at the shop for its TUNING price
 * when the child says the sale in English — the line is kept in the child's sentences (the growth record).
 */
import { describe, expect, it } from 'vitest';
import { COIN_RULES } from '@lcw/content';
import { BK, CRAFT_RECIPES, FIXED_STRUCTURES, lootChestsNear, TUNING, type LootChest } from '@lcw/sim-core';
import { PlatformDO, type LcwEnv } from '../platform.js';
import { fakeDurableStorage } from './fake-do.js';

const TOKEN = 'op-token-0123456789abcdef';
const op = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const anon = { 'content-type': 'application/json' };
const bearer = (t: string) => ({ authorization: `Bearer ${t}`, 'content-type': 'application/json' });
const platform = () => new PlatformDO({ storage: fakeDurableStorage() }, { PLATFORM: undefined as never, LCW_OPERATOR_TOKEN: TOKEN } as LcwEnv);
const sqlOf = (p: PlatformDO) => (p as unknown as { sql: { all<T>(q: string, a?: unknown[]): T[] } }).sql;
async function call(p: PlatformDO, method: string, path: string, body?: unknown, headers: Record<string, string> = op) {
  const res = await p.fetch(new Request(`https://x${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  const text = await res.text();
  let b: any = text;
  try {
    b = JSON.parse(text);
  } catch {
    /* plain text */
  }
  return { status: res.status, body: b };
}
async function child(p: PlatformDO, playerId: string, fam: string) {
  await call(p, 'POST', '/v1/admin/players', { family_id: fam, guardian_id: `g-${fam}`, player_id: playerId, nickname: 'Juno', birth_year: 2014, level: 'L2' });
  const inv = await call(p, 'POST', '/v1/admin/family-invites', { player_id: playerId });
  const g = bearer((await call(p, 'POST', '/v1/family/session', { invite: inv.body.invite_path.split('#k=')[1] }, anon)).body.guardian_token);
  await call(p, 'POST', '/v1/family/service-consent', { granted: true }, g);
  await call(p, 'POST', '/v1/admin/seats', { payer_player_id: playerId, plan: 'solo', term: 'month', player_ids: [playerId], paid_at: Date.now() });
  const code = await call(p, 'POST', `/v1/family/children/${playerId}/device-code`, {}, g);
  return bearer((await call(p, 'POST', '/v1/device/link', { code: code.body.code }, anon)).body.device_token);
}
type Inv = { slots: Array<{ ref: string; n: number } | null>; chest: Record<string, number> };
const count = (inv: Inv, id: number) => (inv.chest[`b${id}`] ?? 0) + inv.slots.reduce((a, s) => a + (s?.ref === `b${id}` ? s.n : 0), 0);
const chestOf = (id: string): LootChest => {
  const s = FIXED_STRUCTURES.find((x) => x.id === id)!;
  return lootChestsNear(s.x0, s.x1, s.z0, s.z1).find((c) => c.id === id)!;
};
const said = (t: string) => ({ transcript: t, stt_source: 'device', confidence: 0.95 });

describe('R2904① open land on the server: loot chests, the workbench, selling ore', { timeout: 60_000 }, () => {
  it('the old cabin chest opens once: its blocks land in the build stock and its pickaxe is the child own thing (worth 0 coins)', async () => {
    const p = platform();
    const dev = await child(p, 'kid-loot', 'fam-loot');
    const before = (await call(p, 'GET', '/v1/plot', undefined, dev)).body.inv as Inv;
    const coins0 = (await call(p, 'GET', '/v1/shop', undefined, dev)).body.coins_total as number;
    const c = chestOf('cabin-east');
    // not a chest cell: refused
    expect((await call(p, 'POST', '/v1/world/loot', { x: c.x + 1, y: c.y, z: c.z }, dev)).status).toBe(404);
    const r = await call(p, 'POST', '/v1/world/loot', { x: c.x, y: c.y, z: c.z }, dev);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ ok: true, chest: 'cabin-east', kind: 'cabin', item: 'pickaxe' });
    for (const [id, n] of c.blocks) expect(count(r.body.inv, id)).toBe(count(before, id) + n);
    // the server's saved stock says the same (a fresh read)
    const after = (await call(p, 'GET', '/v1/plot', undefined, dev)).body.inv as Inv;
    expect(count(after, BK.coalOre)).toBe(count(before, BK.coalOre) + 3);
    const s = (await call(p, 'GET', '/v1/shop', undefined, dev)).body;
    expect(s.owned.pickaxe).toBe(1);
    expect(s.coins_total).toBe(coins0); // a chest is never a coin source
    const item = Object.keys(s.sell_prices).find((k) => k.endsWith('|pickaxe'))!;
    expect(s.sell_prices[item]).toBe(0);
    // twice: nothing more
    const again = await call(p, 'POST', '/v1/world/loot', { x: c.x, y: c.y, z: c.z }, dev);
    expect(again.body).toMatchObject({ ok: true, repeated: true });
    expect(count(again.body.inv, BK.coalOre)).toBe(count(after, BK.coalOre));
    // the chest cannot be broken (and so never re-placed somewhere else)
    const br = await call(p, 'POST', '/v1/plot/ops', { ops: [{ op: 'break', x: c.x, y: c.y, z: c.z }] }, dev);
    expect(br.body.results[0]).toMatchObject({ ok: false, reason: 'chest' });
    // another child opens the same chest for themselves
    const dev2 = await child(p, 'kid-loot-2', 'fam-loot-2');
    expect((await call(p, 'POST', '/v1/world/loot', { x: c.x, y: c.y, z: c.z }, dev2)).status).toBe(201);
  });

  it('the workbench takes the inputs and gives the result; a tool once; short of inputs nothing moves', async () => {
    const p = platform();
    const dev = await child(p, 'kid-craft', 'fam-craft');
    const c = chestOf('cabin-east');
    await call(p, 'POST', '/v1/world/loot', { x: c.x, y: c.y, z: c.z }, dev);
    const inv0 = (await call(p, 'GET', '/v1/plot', undefined, dev)).body.inv as Inv;
    const planks = await call(p, 'POST', '/v1/craft', { recipe: 'planks', said: said('I make planks from a log.') }, dev);
    expect(planks.status).toBe(201);
    expect(count(planks.body.inv, BK.log)).toBe(count(inv0, BK.log) - 1);
    expect(count(planks.body.inv, BK.oakPlank)).toBe(count(inv0, BK.oakPlank) + 4);
    expect(planks.body.said).toMatchObject({ pass: true });
    // the workbench sentence is the child's own (the growth record reads utterances)
    const kept = sqlOf(p).all<{ ctx: string; session_kind: string; target_text: string }>("select ctx, session_kind, target_text from utterances where player_id = 'kid-craft' and ctx = 'craft'");
    expect(kept).toEqual([{ ctx: 'craft', session_kind: 'solo', target_text: 'I make planks from a log.' }]);
    // a tool: the axe (3 planks + 1 log), without a sentence
    const axe = await call(p, 'POST', '/v1/craft', { recipe: 'axe' }, dev);
    expect(axe.status).toBe(201);
    expect(axe.body.item_id).toMatch(/\|axe$/);
    expect((await call(p, 'GET', '/v1/shop', undefined, dev)).body.owned.axe).toBe(1);
    expect((await call(p, 'POST', '/v1/craft', { recipe: 'axe' }, dev)).body.error).toBe('owned');
    // the drill needs ruby the child has not dug: refused with what is missing, nothing taken
    const inv1 = (await call(p, 'GET', '/v1/plot', undefined, dev)).body.inv as Inv;
    const drill = await call(p, 'POST', '/v1/craft', { recipe: 'drill' }, dev);
    expect(drill.status).toBe(409);
    expect(drill.body.error).toBe('missing');
    expect(drill.body.missing.some(([id]: [number, number]) => id === BK.rubyOre)).toBe(true);
    expect((await call(p, 'GET', '/v1/plot', undefined, dev)).body.inv).toEqual(inv1);
    expect((await call(p, 'POST', '/v1/craft', { recipe: 'nope' }, dev)).status).toBe(404);
    // every recipe on the list is one the server knows
    for (const r of CRAFT_RECIPES) expect((await call(p, 'POST', '/v1/craft', { recipe: r.key }, dev)).status).not.toBe(404);
  });

  it('dug ore sells at the shop for its price when said in English, once per request, within the day cap', async () => {
    const p = platform();
    const dev = await child(p, 'kid-ore', 'fam-ore');
    const m = chestOf('mine-north');
    expect((await call(p, 'POST', '/v1/world/loot', { x: m.x, y: m.y, z: m.z }, dev)).status).toBe(201);
    const s0 = (await call(p, 'GET', '/v1/shop', undefined, dev)).body;
    expect(s0.ores.iron).toBeGreaterThanOrEqual(4);
    expect(s0.ore_prices.iron).toBe(TUNING.mining.ores.iron!.price);
    expect(s0.ore_cap).toBe(COIN_RULES.oreSellDailyCap);
    // not said: no sale, nothing leaves
    const mute = await call(p, 'POST', '/v1/shop/sell-ore', { ore: 'iron', n: 2, said: said('um'), request_id: 'ore-req-0001' }, dev);
    expect(mute.status).toBe(409);
    expect(mute.body).toMatchObject({ error: 'say_it', target: 'I want to sell my iron.' });
    expect((await call(p, 'GET', '/v1/shop', undefined, dev)).body.ores.iron).toBe(s0.ores.iron);
    const sale = await call(p, 'POST', '/v1/shop/sell-ore', { ore: 'iron', n: 2, said: said('I want to sell my iron.'), request_id: 'ore-req-0002' }, dev);
    expect(sale.status).toBe(201);
    expect(sale.body).toMatchObject({ ok: true, sold: 2, paid: 2 * TUNING.mining.ores.iron!.price });
    expect(sale.body.coins_total).toBe(s0.coins_total + 2 * TUNING.mining.ores.iron!.price);
    expect(count(sale.body.inv, BK.ironOre)).toBe(s0.ores.iron - 2);
    // a resend pays once
    const resend = await call(p, 'POST', '/v1/shop/sell-ore', { ore: 'iron', n: 2, said: said('I want to sell my iron.'), request_id: 'ore-req-0002' }, dev);
    expect(resend.body).toMatchObject({ repeated: true, paid: 2 * TUNING.mining.ores.iron!.price });
    const s1 = (await call(p, 'GET', '/v1/shop', undefined, dev)).body;
    expect(s1.coins_total).toBe(sale.body.coins_total);
    expect(s1.ores.iron).toBe(s0.ores.iron - 2);
    // more than the child has: refused
    expect((await call(p, 'POST', '/v1/shop/sell-ore', { ore: 'gold', n: 5, said: said('I want to sell my gold.'), request_id: 'ore-req-0003' }, dev)).body.error).toBe('not_enough');
    expect((await call(p, 'POST', '/v1/shop/sell-ore', { ore: 'stone', n: 1, said: said('I want to sell my stone.'), request_id: 'ore-req-0004' }, dev)).status).toBe(404);
    // the sale line is the child's sentence to the shopkeeper
    const kept = sqlOf(p).all<{ interlocutor: string; target_text: string; stars: number }>("select interlocutor, target_text, stars from utterances where player_id = 'kid-ore' and ctx = 'trade' order by created_at");
    expect(kept.map((k) => k.target_text)).toEqual(['I want to sell my iron.', 'I want to sell my iron.']);
    expect(kept.map((k) => k.stars)).toEqual([0, 1]);
    expect(kept.every((k) => k.interlocutor === 'npc')).toBe(true);
  });
});
