/**
 * R3227 combat on the server (combat.ts) through the platform gateway with a linked child's device token: a fallen
 * enemy pays the table's drop once per request id, bounded by the day cap and the per-minute cap; the hospital takes
 * 5% of the coins (at most 100) once per request id; a made-up enemy pays nothing; the coins are the ledger's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bandTravelMs, minKillGapMs, TUNING } from '@lcw/sim-core';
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
/** the platform reads Date.now(): a fake clock moves it between calls */
let clock = Date.now();
const tick = (ms: number) => vi.setSystemTime((clock += ms));
vi.useFakeTimers({ toFake: ['Date'], now: clock });
afterEach(() => tick(120_000));
/** The way up the elevator, band by band, each told after the climb between them could have taken (the server's own record). */
const UP = [['sky_island', 130], ['space_station', 420], ['deep_space', 650]] as const;
async function climb(p: PlatformDO, dev: Record<string, string>, upTo: string): Promise<void> {
  let prevY = 0;
  for (const [band, y] of UP) {
    tick(bandTravelMs(prevY, y) + 100);
    const r = await call(p, 'POST', '/v1/combat/band', { band, y }, dev);
    expect(r.status, `${band} ${JSON.stringify(r.body)}`).toBe(201);
    prevY = y;
    if (band === upTo) return;
  }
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

  it('kills a minute are capped (slimes one second apart: 20 pay, the rest wait)', async () => {
    const p = platform();
    const dev = await child(p, 'kid-rate', 'fam-rate');
    const c0 = await coins(p, dev);
    // 30 slimes a day is the kind cap: spread the minute's 20 kills over two KST days is not needed, 20 < 30
    let tooFast = 0;
    let paid = 0;
    for (let i = 0; i < 22; i++) {
      const r = await call(p, 'POST', '/v1/combat/kill', { enemy: 'slime', request_id: `req-rate-${String(i).padStart(3, '0')}` }, dev);
      if (r.status === 429) tooFast++;
      else paid += r.body.paid;
      tick(1_100);
    }
    // one kill each 1.1 s is 54 a minute: the 20-a-minute cap is hit after 20 kills (22 s), later ones inside the minute are refused
    expect(tooFast).toBe(2);
    expect(paid).toBe(5 * TUNING.combat.serverCaps.killsPerMin);
    expect(await coins(p, dev)).toBe(c0 + paid);
  });

  it('a kill sooner after the last than its hits take is refused (a void fragment needs 12 swings of the best sword)', async () => {
    const p = platform();
    const dev = await child(p, 'kid-gap', 'fam-gap');
    await climb(p, dev, 'deep_space');
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'void_fragment', request_id: 'req-gap-0001' }, dev)).body.paid).toBe(150);
    tick(1_000);
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'void_fragment', request_id: 'req-gap-0002' }, dev)).status).toBe(429);
    tick(minKillGapMs('void_fragment'));
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'void_fragment', request_id: 'req-gap-0003' }, dev)).body.paid).toBe(150);
  });

  it('a band enemy pays only after its band was reached; the claim must fit the band; the surface needs none', async () => {
    const p = platform();
    const dev = await child(p, 'kid-band', 'fam-band');
    const c0 = await coins(p, dev);
    // by name alone: nothing
    const r = await call(p, 'POST', '/v1/combat/kill', { enemy: 'void_fragment', request_id: 'req-band-001' }, dev);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: 'band_not_reached', band: 'deep_space' });
    expect(await coins(p, dev)).toBe(c0);
    // a claim at the wrong height is refused, an unknown band too
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'deep_space', y: 5 }, dev)).status).toBe(409);
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'moon', y: 5 }, dev)).status).toBe(409);
    // the height alone does not open the void: the bands before it have to be on the server's record
    const jump = await call(p, 'POST', '/v1/combat/band', { band: 'deep_space', y: 650 }, dev);
    expect(jump.status).toBe(409);
    expect(jump.body).toMatchObject({ error: 'band_needs', needs: 'space_station' });
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'space_station', y: 420 }, dev)).body).toMatchObject({ error: 'band_needs', needs: 'sky_island' });
    // the way up: each band after the climb between them could have taken, and not sooner
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'sky_island', y: 130 }, dev)).body).toMatchObject({ ok: true, first: true });
    const early = await call(p, 'POST', '/v1/combat/band', { band: 'space_station', y: 420 }, dev);
    expect(early.status).toBe(429);
    expect(early.body).toMatchObject({ error: 'too_soon' });
    expect(early.body.retry_ms).toBeGreaterThan(30_000); // 290 m at 8 m/s
    tick(bandTravelMs(130, 420) + 50);
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'space_station', y: 420 }, dev)).body).toMatchObject({ ok: true, first: true });
    tick(bandTravelMs(420, 650) + 50);
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'deep_space', y: 650 }, dev)).body).toMatchObject({ ok: true, first: true });
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'deep_space', y: 650 }, dev)).body).toMatchObject({ ok: true, first: false });
    // a lower band stays closed: the mine and the surface are other bands
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'bat', request_id: 'req-band-002' }, dev)).status).toBe(409);
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'slime', request_id: 'req-band-003' }, dev)).status).toBe(201);
  });

  it('one kind pays only perKindDaily kills a day, then nothing, and a new day starts again', async () => {
    const p = platform();
    const dev = await child(p, 'kid-kind', 'fam-kind');
    await climb(p, dev, 'deep_space');
    const gap = minKillGapMs('void_fragment') + 100;
    const paid: number[] = [];
    for (let i = 0; i < 5; i++) {
      paid.push((await call(p, 'POST', '/v1/combat/kill', { enemy: 'void_fragment', request_id: `req-kind-${String(i).padStart(3, '0')}` }, dev)).body.paid);
      tick(gap);
    }
    // 3 a day by kind: 150 + 150 + 100 (the 400 day cap trims the third), then nothing
    expect(paid).toEqual([150, 150, 100, 0, 0]);
    tick(24 * 3_600_000);
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'void_fragment', request_id: 'req-kind-new1' }, dev)).body.paid).toBe(150);
  });

  it('the day cap stops the coins across kinds (what each kind may pay adds to more than the cap)', async () => {
    const p = platform();
    const dev = await child(p, 'kid-cap', 'fam-cap');
    await call(p, 'POST', '/v1/combat/band', { band: 'mine', y: -60 }, dev);
    tick(bandTravelMs(-60, -200) + 100);
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'deep_core', y: -200 }, dev)).status).toBe(201);
    await climb(p, dev, 'space_station');
    let total = 0;
    let i = 0;
    for (const kind of ['lava_spirit', 'lava_spirit', 'lava_spirit', 'lava_spirit', 'broken_drone', 'broken_drone', 'broken_drone']) {
      const r = await call(p, 'POST', '/v1/combat/kill', { enemy: kind, request_id: `req-cap-${String(i++).padStart(3, '0')}` }, dev);
      total += r.body.paid ?? 0;
      tick(minKillGapMs(kind) + 100);
    }
    expect(total).toBe(TUNING.combat.serverCaps.dailyCoins);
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

describe('R3227 review: a swarm falls together, other kinds are not held back, the deep core follows the mine', () => {
  it('three bats may fall inside one gap, the fourth waits; a slime right after a bat is not held back', async () => {
    const p = platform();
    const dev = await child(p, 'kid-swarm', 'fam-swarm');
    await call(p, 'POST', '/v1/combat/band', { band: 'mine', y: -60 }, dev);
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await call(p, 'POST', '/v1/combat/kill', { enemy: 'bat', request_id: `req-bat-${String(i).padStart(4, '0')}` }, dev)).status);
    expect(codes).toEqual([201, 201, 201, 429]);
    // another kind is judged on its own kills
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'slime', request_id: 'req-slime-s01' }, dev)).status).toBe(201);
    // after the gap the fourth bat lands
    tick(minKillGapMs('bat') + 50);
    expect((await call(p, 'POST', '/v1/combat/kill', { enemy: 'bat', request_id: 'req-bat-0003' }, dev)).status).toBe(201);
  });

  it('the deep core opens after the mine, and not sooner than the way down takes', async () => {
    const p = platform();
    const dev = await child(p, 'kid-deep', 'fam-deep');
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'deep_core', y: -200 }, dev)).body).toMatchObject({ error: 'band_needs', needs: 'mine' });
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'mine', y: -40 }, dev)).status).toBe(201);
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'deep_core', y: -200 }, dev)).status).toBe(429);
    tick(bandTravelMs(-40, -200) + 50);
    expect((await call(p, 'POST', '/v1/combat/band', { band: 'deep_core', y: -200 }, dev)).status).toBe(201);
  });
});
