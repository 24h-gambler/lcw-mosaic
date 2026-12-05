/**
 * R3227 wear and the coin repair on the server (wear.ts, docs/03 D3 "수리(비복습 내구도) 정가의 10%", D9) through the
 * platform gateway with a linked child's device token: gathered uses wear the carried thing once per request id within
 * the request and minute caps, a broken thing stays owned, the repair takes 10% of the list price × the worn share
 * from the ledger (star discount only when the English line passes), short coins and a failed line cost nothing, and
 * the review repair (memory cards) is a separate road that neither changes nor is changed by it.
 */
import { describe, expect, it } from 'vitest';
import { repairLines, shopItem } from '@lcw/content';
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
const items = async (p: PlatformDO, dev: Record<string, string>) => (await call(p, 'GET', '/v1/items', undefined, dev)).body.items as Array<Record<string, any>>;
/** A child with `key` bought into the bag and plenty of coins. */
async function armed(p: PlatformDO, id: string, key: string) {
  const dev = await child(p, id, `fam-${id}`);
  p.creditCoins(id, 2000, 'test', `test-fund-${id}`, Date.now());
  const b = await call(p, 'POST', '/v1/shop/buy', { item_key: key, request_id: `req-buy-${id}` }, dev);
  expect(b.status).toBe(201);
  return { dev, itemId: b.body.item_id as string };
}
const wear = (p: PlatformDO, dev: Record<string, string>, item_key: string, uses: number, request_id: string) => call(p, 'POST', '/v1/items/wear', { item_key, uses, request_id }, dev);
const said = (transcript: string) => ({ transcript, stt_source: 'typed', confidence: 1 });

describe('R3227 wear: gathered uses wear the carried thing (server truth)', { timeout: 60_000 }, () => {
  it('one request of many uses wears once per request id; another key under the same id is refused', async () => {
    const p = platform();
    const { dev, itemId } = await armed(p, 'kid-wear', 'iron_sword');
    const per = TUNING.wear.full / TUNING.wear.uses.iron_sword!;
    const a = await wear(p, dev, 'iron_sword', 30, 'req-wear-0001');
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ ok: true, item_key: 'iron_sword', applied: 30 });
    expect(a.body.items[0]).toMatchObject({ item_id: itemId, broken: false });
    expect(a.body.items[0].durability).toBeCloseTo(100 - 30 * per, 6);
    const again = await wear(p, dev, 'iron_sword', 30, 'req-wear-0001');
    expect(again.body).toMatchObject({ repeated: true, applied: 30 });
    const t = (await items(p, dev)).find((x) => x.item_id === itemId)!;
    expect(t.durability).toBeCloseTo(100 - 30 * per, 6); // the resend did not wear twice
    expect(t).toMatchObject({ wearable: true, broken: false });
    expect(t.repair_prices).toHaveLength(3);
    expect((await wear(p, dev, 'bow', 5, 'req-wear-0001')).status).toBe(409);
  });

  it('the request and minute caps hold; bad bodies, unknown or uncarried things and no token wear nothing', async () => {
    const p = platform();
    const { dev, itemId } = await armed(p, 'kid-cap', 'diamond_sword');
    const max = TUNING.wear.serverCaps.usesPerRequest;
    expect((await wear(p, dev, 'diamond_sword', max + 1, 'req-cap-big01')).status).toBe(400);
    expect((await wear(p, dev, 'diamond_sword', 0, 'req-cap-zero1')).status).toBe(400);
    expect((await wear(p, dev, 'diamond_sword', 5, 'x')).status).toBe(400);
    expect((await wear(p, dev, 'hat_red', 5, 'req-cap-hat01')).status).toBe(404);
    expect((await wear(p, dev, 'bow', 5, 'req-cap-bow01')).status).toBe(404); // not owned
    expect((await call(p, 'POST', '/v1/items/wear', { item_key: 'diamond_sword', uses: 5, request_id: 'req-cap-anon1' }, anon)).status).toBeGreaterThanOrEqual(400);
    // in the chest it is not in hand: no wear
    await call(p, 'POST', '/v1/items/equip', { item_id: itemId, to: 'chest' }, dev);
    expect((await wear(p, dev, 'diamond_sword', 1, 'req-cap-chest')).status).toBe(404);
    await call(p, 'POST', '/v1/items/equip', { item_id: itemId, to: 'bag' }, dev);
    const codes: number[] = [];
    const rounds = Math.ceil(TUNING.wear.serverCaps.usesPerMin / max) + 2;
    for (let i = 0; i < rounds; i++) codes.push((await wear(p, dev, 'diamond_sword', max, `req-cap-${String(i).padStart(4, '0')}`)).status);
    const okUses = codes.filter((c) => c === 200).length * max;
    expect(okUses).toBeLessThanOrEqual(TUNING.wear.serverCaps.usesPerMin);
    expect(codes).toContain(429);
    const d = (await items(p, dev)).find((x) => x.item_id === itemId)!.durability as number;
    expect(d).toBeCloseTo(100 - okUses * (100 / TUNING.wear.uses.diamond_sword!), 3);
  });

  it('worn to 0 it is broken but stays in the bag; more uses change nothing', async () => {
    const p = platform();
    const { dev, itemId } = await armed(p, 'kid-break', 'wood_sword');
    const n = TUNING.wear.uses.wood_sword!;
    let i = 0;
    for (let left = n; left > 0; left -= 30) await wear(p, dev, 'wood_sword', Math.min(30, left), `req-brk-${String(i++).padStart(4, '0')}`);
    const t = (await items(p, dev)).find((x) => x.item_id === itemId)!;
    expect(t).toMatchObject({ location: 'bag', durability: 0, broken: true, wearable: true });
    expect(t.repair_prices).toEqual([9, 7, 5]); // 90 coins list: 10% = 9, 2★ 20% off, 3★ half (rounded)
    const more = await wear(p, dev, 'wood_sword', 3, 'req-brk-more');
    expect(more.body).toMatchObject({ applied: 0 });
    expect(more.body.items[0]).toMatchObject({ durability: 0, broken: true });
  });
});

describe('R3227 coin repair: 10% of the list price × worn, star discount only said in English', { timeout: 60_000 }, () => {
  it('the button repairs at the list share, once per request id; a fixed thing is not worn any more', async () => {
    const p = platform();
    const { dev, itemId } = await armed(p, 'kid-fix', 'iron_sword');
    await wear(p, dev, 'iron_sword', 60, 'req-fix-wear1');
    await wear(p, dev, 'iron_sword', 60, 'req-fix-wear2'); // 120 of 250 uses: 48% worn
    const c0 = await coins(p, dev);
    const price = Math.round(shopItem('iron_sword')!.price * 0.1 * 0.48);
    expect((await items(p, dev)).find((x) => x.item_id === itemId)!.repair_prices[0]).toBe(price);
    const r = await call(p, 'POST', '/v1/items/repair', { item_id: itemId, request_id: 'req-fix-0001' }, dev);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ ok: true, item_id: itemId, paid: price, stars: 0, durability: 100, coins_total: c0 - price });
    const again = await call(p, 'POST', '/v1/items/repair', { item_id: itemId, request_id: 'req-fix-0001' }, dev);
    expect(again.body).toMatchObject({ repeated: true, paid: price, coins_total: c0 - price });
    expect(await coins(p, dev)).toBe(c0 - price);
    const t = (await items(p, dev)).find((x) => x.item_id === itemId)!;
    expect(t).toMatchObject({ durability: 100, broken: false, repair_prices: null });
    expect((await call(p, 'POST', '/v1/items/repair', { item_id: itemId, request_id: 'req-fix-0002' }, dev)).body.error).toBe('not_worn');
  });

  it('said in English: the best passing line sets the star discount; a line that does not pass costs nothing', async () => {
    const p = platform();
    const { dev, itemId } = await armed(p, 'kid-say', 'wood_sword');
    await wear(p, dev, 'wood_sword', 60, 'req-say-wear1');
    const c0 = await coins(p, dev);
    const bad = await call(p, 'POST', '/v1/items/repair', { item_id: itemId, request_id: 'req-say-0001', said: said('banana pizza today') }, dev);
    expect(bad.status).toBe(409);
    expect(bad.body).toMatchObject({ error: 'say_it', target: repairLines('wood_sword')[1] });
    expect(await coins(p, dev)).toBe(c0);
    const two = await call(p, 'POST', '/v1/items/repair', { item_id: itemId, request_id: 'req-say-0002', said: said('I want to repair my wooden sword.') }, dev);
    expect(two.body).toMatchObject({ ok: true, stars: 2, paid: 7 });
    expect(await coins(p, dev)).toBe(c0 - 7);
    await wear(p, dev, 'wood_sword', 60, 'req-say-wear2');
    const three = await call(p, 'POST', '/v1/items/repair', { item_id: itemId, request_id: 'req-say-0003', said: said(repairLines('wood_sword')[2]) }, dev);
    expect(three.body).toMatchObject({ ok: true, stars: 3, paid: 5, durability: 100 });
    // the sentence is the child's own record (the parent's numbers), to the repair NPC
    const rows = (p as unknown as { db: { sql: { all: (q: string, a: unknown[]) => Array<{ ctx: string; stars: number }> } } }).db.sql.all(
      'select ctx, stars from utterances where player_id = ? order by created_at asc',
      ['kid-say']
    );
    expect(rows.filter((r) => r.ctx === 'repair').map((r) => r.stars)).toEqual([0, 1, 1]);
  });

  it('short coins: 409 short_of_coins and nothing moves; a thing not mine or not wearing is 404', async () => {
    const p = platform();
    const { dev, itemId } = await armed(p, 'kid-short', 'drill');
    await wear(p, dev, 'drill', 60, 'req-sh-wear01');
    const bal = await coins(p, dev);
    p.creditCoins('kid-short', -bal, 'test', 'test-drain', Date.now());
    const r = await call(p, 'POST', '/v1/items/repair', { item_id: itemId, request_id: 'req-short-001' }, dev);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: 'short_of_coins', need: expect.any(Number), coins_total: 0 });
    expect((await items(p, dev)).find((x) => x.item_id === itemId)!.durability).toBeLessThan(100);
    const other = await armed(p, 'kid-other', 'drill');
    expect((await call(p, 'POST', '/v1/items/repair', { item_id: other.itemId, request_id: 'req-short-002' }, dev)).status).toBe(404);
    p.creditCoins('kid-short', 100, 'test', 'test-refund', Date.now());
    const hat = await call(p, 'POST', '/v1/shop/buy', { item_key: 'hat_red', request_id: 'req-short-hat' }, dev);
    expect((await call(p, 'POST', '/v1/items/repair', { item_id: hat.body.item_id, request_id: 'req-short-003' }, dev)).status).toBe(404);
  });

  it('the review repair is another road: a coin repair leaves the memory card alone and a review never changes durability', async () => {
    const p = platform();
    const { dev, itemId } = await armed(p, 'kid-mix', 'axe');
    const db = (p as unknown as { db: { logUtterance: (r: Record<string, unknown>) => void; sql: { run: (q: string, a: unknown[]) => void; get: (q: string, a: unknown[]) => Record<string, unknown> | undefined } } }).db;
    const now = Date.now();
    db.logUtterance({
      id: 'utt-mix', player_id: 'kid-mix', world_id: 'w', session_id: 's', session_kind: 'solo', ctx: 'trade_shop', mode: 'read', interlocutor: 'npc',
      first_text: 'I want a sharp axe.', target_text: 'I want a sharp axe.', final_text: 'I want a sharp axe.', words: 5, l1_words: 0, dur_ms: 2000, latency_ms: 800,
      stars: 2, hint_level: 'full', attempts: 1, score: 0.9, confidence: 0.9, source: 'typed', audio_first: null, audio_final: null, created_at: now - 5000
    });
    db.sql.run(
      `insert into memory_cards (id, player_id, utterance_id, item_id, origin, box, next_review_at, lapses, mastered_at) values (?, ?, ?, ?, 'solo', 2, ?, 0, null)`,
      ['mc-mix', 'kid-mix', 'utt-mix', itemId, now - 1000]
    );
    p.homeWorld('kid-mix')!.sql.run('update items set card_id = ? where id = ?', ['mc-mix', itemId]);
    await call(p, 'POST', '/v1/items/equip', { item_id: itemId, to: 'chest' }, dev);
    const before = (await call(p, 'GET', '/v1/review/repair', undefined, dev)).body;
    expect(before.items.map((x: { item_id: string }) => x.item_id)).toContain(itemId);
    // wear only touches carried things; carry it, wear it, store it again
    await call(p, 'POST', '/v1/items/equip', { item_id: itemId, to: 'bag' }, dev);
    await wear(p, dev, 'axe', 60, 'req-mix-wear1');
    await call(p, 'POST', '/v1/items/equip', { item_id: itemId, to: 'chest' }, dev);
    const worn = (await items(p, dev)).find((x) => x.item_id === itemId)!.durability as number;
    // the review road: picking the card hands its sign and leaves durability as it is
    const pick = await call(p, 'POST', '/v1/review/repair/pick', { item_id: itemId }, dev);
    expect(pick.status).toBe(200);
    expect((await items(p, dev)).find((x) => x.item_id === itemId)!.durability).toBe(worn);
    // the coin road: durability back to full (from the chest too), the card exactly as it was
    const card0 = db.sql.get('select box, next_review_at, lapses, mastered_at from memory_cards where id = ?', ['mc-mix']);
    const r = await call(p, 'POST', '/v1/items/repair', { item_id: itemId, request_id: 'req-mix-fix01' }, dev);
    expect(r.status).toBe(201);
    expect(db.sql.get('select box, next_review_at, lapses, mastered_at from memory_cards where id = ?', ['mc-mix'])).toEqual(card0);
    expect((await call(p, 'GET', '/v1/review/repair', undefined, dev)).body).toEqual(before);
    const t = (await items(p, dev)).find((x) => x.item_id === itemId)!;
    expect(t.durability).toBe(100);
    expect(t.card).toMatchObject({ box: 2 });
  });
});
