/**
 * R3227 combat on the server (combat.ts) through the platform gateway with a linked child's device token: a fallen
 * enemy pays the table's drop once per request id, bounded by the day cap and the per-minute cap; the hospital takes
 * 5% of the coins (at most 100) once per request id; a made-up enemy pays nothing; the coins are the ledger's.
 */
import { describe, expect, it } from 'vitest';
import { TUNING } from '@lcw/sim-core';
import { PlatformDO, type LcwEnv } from '../platform.js';
import { fakeDurableStorage } from './fake-do.js';

const TOKEN = 'op-token-0123456789abcdef';
const op = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const anon = { 'content-type': 'application/json' };
const bearer = (t: string) => ({ authorization: `Bearer ${t}`, 'content-type': 'application/json' });
const platform = () => new PlatformDO({ storage: fakeDurableStorage() }, { PLATFORM: undefined as never, LCW_OPERATOR_TOKEN: TOKEN } as LcwEnv);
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
const coins = async (p: PlatformDO, dev: Record<string, string>) => (await call(p, 'GET', '/v1/shop', undefined, dev)).body.coins_total as number;

describe('R3227 combat: kills pay the table, the hospital takes 5%', { timeout: 60_000 }, () => {
  it('a kill pays the drop once per request id; a resend and a changed enemy do not pay twice', async () => {
    const p = platform();
    const dev = await child(p, 'kid-kill', 'fam-kill');
    const c0 = await coins(p, dev);
    const a = await call(p, 'POST', '/v1/combat/kill', { enemy: 'slime', request_id: 'req-slime-001' }, dev);
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ ok: true, enemy: 'slime', paid: 5, drop: 'jelly', coins_total: c0 + 5 });
    const b = await call(p, 'POST', '/v1/combat/kill', { enemy: 'slime', request_id: 'req-slime-001' }, dev);
    expect(b.body).toMatchObject({ ok: true, repeated: true, paid: 5 });
    expect(await coins(p, dev)).toBe(c0 + 5);
    const re = await call(p, 'POST', '/v1/combat/kill', { enemy: 'void_fragment', request_id: 'req-slime-001' }, dev);
    expect(re.status).toBe(409);
    expect(await coins(p, dev)).toBe(c0 + 5);
  });

  it('a made-up enemy, a bad body and a missing token pay nothing', async () => {
    const p = platform();
    const dev = await child(p, 'kid-fake', 'fam-fake');
    const c0 = await coins(p, dev);
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'dragon', request_id: 'req-dragon-01' }, dev)).status).toBe(404);
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'slime', request_id: 'x' }, dev)).status).toBe(400);
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'slime', coins: 9999, request_id: 'req-extra-01' }, dev)).body.paid).toBe(5);
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'slime', request_id: 'req-anon-001' }, anon)).status).toBeGreaterThanOrEqual(400);
    expect(await coins(p, dev)).toBe(c0 + 5);
  });

  it('kills a minute are capped (slimes: 20 pay, the rest wait)', async () => {
    const p = platform();
    const dev = await child(p, 'kid-rate', 'fam-rate');
    const c0 = await coins(p, dev);
    let tooFast = 0;
    const n = TUNING.combat.serverCaps.killsPerMin + 5;
    for (let i = 0; i < n; i++) {
      const r = await call(p, 'POST', '/v1/combat/kill', { enemy: 'slime', request_id: `req-rate-${String(i).padStart(3, '0')}` }, dev);
      if (r.status === 429) tooFast++;
    }
    expect(tooFast).toBe(5);
    expect(await coins(p, dev)).toBe(c0 + 5 * TUNING.combat.serverCaps.killsPerMin);
  });

  it('the day cap stops the coins (150 + 150 + 100, then nothing)', async () => {
    const p = platform();
    const dev = await child(p, 'kid-cap', 'fam-cap');
    const c0 = await coins(p, dev);
    const paid: number[] = [];
    for (let i = 0; i < 5; i++) paid.push((await call(p, 'POST', '/v1/combat/kill', { enemy: 'void_fragment', request_id: `req-cap-${String(i).padStart(3, '0')}` }, dev)).body.paid);
    expect(paid).toEqual([150, 150, 100, 0, 0]);
    expect(await coins(p, dev)).toBe(c0 + TUNING.combat.serverCaps.dailyCoins);
  });

  it('the hospital takes 5% of the coins (at most 100) once per request id and nothing else', async () => {
    const p = platform();
    const dev = await child(p, 'kid-ko', 'fam-ko');
    const c0 = await coins(p, dev);
    const fee0 = Math.min(100, Math.floor(c0 * 0.05));
    const a = await call(p, 'POST', '/v1/combat/knockout', { request_id: 'req-ko-0001' }, dev);
    expect(a.body).toMatchObject({ ok: true, fee: fee0, coins_total: c0 - fee0 });
    const b = await call(p, 'POST', '/v1/combat/knockout', { request_id: 'req-ko-0001' }, dev);
    expect(b.body).toMatchObject({ ok: true, repeated: true, fee: fee0, coins_total: c0 - fee0 });
    const c = await call(p, 'POST', '/v1/combat/knockout', { request_id: 'req-ko-0002' }, dev);
    expect(c.body.fee).toBe(Math.floor((c0 - fee0) * 0.05));
  });

  it('knock-outs a minute are capped', async () => {
    const p = platform();
    const dev = await child(p, 'kid-ko2', 'fam-ko2');
    const codes: number[] = [];
    for (let i = 0; i < TUNING.combat.serverCaps.knockoutsPerMin + 2; i++) codes.push((await call(p, 'POST', '/v1/combat/knockout', { request_id: `req-kos-${String(i).padStart(3, '0')}` }, dev)).status);
    expect(codes.filter((s) => s === 429).length).toBe(2);
  });

  it('the new weapons and armour are sold, and a bought weapon is owned', async () => {
    const p = platform();
    const dev = await child(p, 'kid-buy', 'fam-buy');
    const shop = (await call(p, 'GET', '/v1/shop', undefined, dev)).body;
    for (const k of ['wood_sword', 'iron_sword', 'diamond_sword', 'bow', 'slingshot', 'wand', 'arrows', 'pebbles', 'cap_leather', 'armor_diamond', 'boots_iron']) expect(shop.prices[k], k).toBeGreaterThan(0);
    const r = await call(p, 'POST', '/v1/shop/buy', { item_key: 'wood_sword', request_id: 'req-buy-001' }, dev);
    expect(r.status).toBe(201);
    expect((await call(p, 'GET', '/v1/shop', undefined, dev)).body.owned.wood_sword).toBe(1);
  });
});
