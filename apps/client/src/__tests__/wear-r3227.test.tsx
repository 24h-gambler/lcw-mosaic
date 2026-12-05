// R3227 wear on the client (docs/03 D3 수리(비복습 내구도), D9): the world's uses are gathered into one server request
// (never one per swing), a request that fails keeps its id, a thing worn to 0 turns into a bare hand at once and the HUD
// says so; the bag shows a durability bar, a worn-out tag and the server's repair prices with the English lines.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FORBIDDEN_PLAYER_UI_PATTERNS } from '@lcw/ui';
import { repairLines } from '@lcw/content';
import { TUNING } from '@lcw/sim-core';
import { WearBatcher, type WearBatch, type WearSendResult } from '../frame/wear.js';
import { parseItems } from '../frame/api.js';
import { repairThing, sendWear } from '../frame/shop-api.js';
import { DurabilityBar, FixBox, Thing, durabilityLevel } from '../frame/menu/BagPanel.js';
import { gearBrokeText } from '../world/strings.js';

const child = { kind: 'child' as const, token: 'd'.repeat(40) };

function rig(over: Partial<ConstructorParameters<typeof WearBatcher>[0]> = {}) {
  const sent: Array<{ b: WearBatch; keepalive: boolean }> = [];
  let answer: (b: WearBatch) => WearSendResult = (b) => ({ kind: 'ok', items: [{ durability: Math.max(0, 100 - b.uses * (100 / (TUNING.wear.uses[b.item_key] ?? 1))) }] });
  const timers: Array<() => void> = [];
  const broke: string[] = [];
  const changes: string[][] = [];
  let n = 0;
  const w = new WearBatcher({
    send: async (b, keepalive) => {
      sent.push({ b, keepalive });
      return answer(b);
    },
    newId: () => `rid-${String(++n).padStart(4, '0')}`,
    onBroke: (k) => broke.push(k),
    onChange: (s) => changes.push([...s]),
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimer: () => {
      timers.length = 0;
    },
    ...over
  });
  return { w, sent, timers, broke, changes, setAnswer: (f: typeof answer) => (answer = f) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('R3227 wear gathering: many uses, one request', () => {
  it('uses below the flush count wait; the 30th use sends one request with all of them', async () => {
    const { w, sent } = rig();
    w.setView([{ item_key: 'iron_sword', location: 'bag', durability: 100 }]);
    for (let i = 0; i < TUNING.wear.client.flushUses - 1; i++) w.use('iron_sword');
    await tick();
    expect(sent).toHaveLength(0);
    w.use('iron_sword');
    await tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.b).toMatchObject({ item_key: 'iron_sword', uses: TUNING.wear.client.flushUses });
  });

  it('a few uses go after flushMs (one request), and when the window hides (keepalive)', async () => {
    const { w, sent, timers } = rig();
    w.setView([{ item_key: 'axe', location: 'bag', durability: 100 }]);
    for (let i = 0; i < 4; i++) w.use('axe');
    expect(timers).toHaveLength(1); // one timer for the batch, not one per use
    timers[0]!();
    await tick();
    expect(sent.map((s) => s.b.uses)).toEqual([4]);
    w.use('axe');
    w.use('axe');
    await w.flush(true);
    expect(sent[1]).toMatchObject({ b: { uses: 2 }, keepalive: true });
  });

  it('things that do not wear, unknown or uncarried things never send', async () => {
    const { w, sent } = rig();
    w.setView([
      { item_key: 'hat_red', location: 'bag', durability: 100 },
      { item_key: 'drill', location: 'chest', durability: 100 }
    ]);
    for (let i = 0; i < 40; i++) {
      w.use('hat_red');
      w.use('drill');
      w.use('bow');
    }
    await w.flush();
    expect(sent).toHaveLength(0);
  });

  it('a failed request goes again with the same request id (the server counts it once)', async () => {
    const { w, sent, timers, setAnswer } = rig();
    w.setView([{ item_key: 'bow', location: 'bag', durability: 100 }]);
    setAnswer(() => ({ kind: 'retry' }));
    for (let i = 0; i < 3; i++) w.use('bow');
    await w.flush();
    expect(sent).toHaveLength(1);
    setAnswer((b) => ({ kind: 'ok', items: [{ durability: 100 - b.uses * 0.5 }] }));
    w.use('bow');
    timers[timers.length - 1]!();
    await tick();
    await tick();
    expect(sent.map((s) => s.b.request_id)).toEqual(['rid-0001', 'rid-0001', 'rid-0002']);
    expect(sent.map((s) => s.b.uses)).toEqual([3, 3, 1]);
  });

  it('a long offline stretch splits into requests of at most usesPerRequest', async () => {
    const { w, sent, setAnswer } = rig({ flushUses: 10_000 });
    setAnswer(() => ({ kind: 'ok', items: [{ durability: 50 }] }));
    w.setView([{ item_key: 'diamond_sword', location: 'bag', durability: 100 }]);
    for (let i = 0; i < 130; i++) w.use('diamond_sword');
    await w.flush();
    expect(sent.map((s) => s.b.uses)).toEqual([60, 60, 10]);
    expect(Math.max(...sent.map((s) => s.b.uses))).toBeLessThanOrEqual(TUNING.wear.serverCaps.usesPerRequest);
  });

  it('worn to 0 it breaks at once (before the server answers): the hand turns bare and the HUD line shows once', async () => {
    const { w, sent, broke, changes, setAnswer } = rig();
    setAnswer(() => ({ kind: 'ok', items: [{ durability: 0 }] }));
    w.setView([{ item_key: 'wood_sword', location: 'bag', durability: 5 }]); // 5% = 3 uses left
    w.use('wood_sword');
    w.use('wood_sword');
    expect(w.broken('wood_sword')).toBe(false);
    w.use('wood_sword');
    expect(w.broken('wood_sword')).toBe(true);
    expect(broke).toEqual(['wood_sword']);
    expect(changes.at(-1)).toEqual(['wood_sword']);
    await tick();
    expect(sent.map((s) => s.b.uses)).toEqual([3]); // it told the server at once
    w.use('wood_sword'); // a broken thing does not wear further
    await w.flush();
    expect(sent).toHaveLength(1);
    // repaired: the server view is full again, the hand is a sword again
    w.setView([{ item_key: 'wood_sword', location: 'bag', durability: 100 }]);
    expect(w.broken('wood_sword')).toBe(false);
    expect(changes.at(-1)).toEqual([]);
    expect(gearBrokeText('wood_sword')).toContain('wooden sword');
  });

  it('sendWear: 429 and no network are retry, a refusal is drop, ok carries the durability', async () => {
    const batch = { item_key: 'axe', uses: 3, request_id: 'rid-00000001' };
    const res = (status: number, body: unknown = {}) => async () => new Response(JSON.stringify(body), { status });
    expect(await sendWear(child, batch, false, res(429))).toEqual({ kind: 'retry' });
    expect(await sendWear(child, batch, false, res(503))).toEqual({ kind: 'retry' });
    expect(await sendWear(child, batch, false, res(404))).toEqual({ kind: 'drop' });
    expect(await sendWear(child, batch, true, async () => Promise.reject(new Error('offline')))).toEqual({ kind: 'retry' });
    expect(await sendWear(child, batch, false, res(200, { items: [{ durability: 97.5 }] }))).toEqual({ kind: 'ok', items: [{ durability: 97.5 }] });
    expect(await sendWear({ kind: 'guest', token: null }, batch, false)).toEqual({ kind: 'drop' });
    const f = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ items: [] }), { status: 200 }));
    await sendWear(child, batch, true, f);
    expect(f.mock.calls[0]![1]).toMatchObject({ method: 'POST', keepalive: true });
    expect(JSON.parse(String(f.mock.calls[0]![1]!.body))).toEqual(batch);
  });

  it('repairThing asks the server with the request id and the said line; say_it and short coins map', async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body));
      if (b.said?.transcript === 'nope') return new Response(JSON.stringify({ error: 'say_it', target: 'x' }), { status: 409 });
      if (b.request_id === 'rid-short-01') return new Response(JSON.stringify({ error: 'short_of_coins', need: 4 }), { status: 409 });
      return new Response(JSON.stringify({ ok: true, item_id: b.item_id, paid: 5, stars: 3, durability: 100, coins_total: 95 }), { status: 201 });
    });
    const ok = await repairThing(child, 'shop-x|wood_sword', 'rid-ok-0001', { transcript: repairLines('wood_sword')[2], stt_source: 'typed', confidence: 1 }, f);
    expect(ok).toMatchObject({ ok: true, data: { paid: 5, stars: 3, coins_total: 95 } });
    expect(f.mock.calls[0]![0]).toBe('/v1/items/repair');
    expect((await repairThing(child, 'shop-x|wood_sword', 'rid-say-0001', { transcript: 'nope', stt_source: 'typed', confidence: 1 }, f)).ok).toBe(false);
    expect(await repairThing(child, 'shop-x|wood_sword', 'rid-short-01', undefined, f)).toMatchObject({ ok: false, error: 'short_of_coins', need: 4 });
  });
});

describe('R3227 the bag: durability bar, worn-out tag, repair prices and lines', () => {
  const v = parseItems({
    bag_slots: 5,
    coins_total: 100,
    items: [
      { item_id: 'shop-a|iron_sword', item_key: 'iron_sword', item_name_ko: '철 검', emoji: '⚔️', location: 'bag', socket: null, durability: 40, card: null, wearable: true, broken: false, repair_prices: [18, 14, 9] },
      { item_id: 'shop-b|wood_sword', item_key: 'wood_sword', item_name_ko: '나무 검', emoji: '🗡️', location: 'bag', socket: null, durability: 0, card: null, wearable: true, broken: true, repair_prices: [9, 7, 5] },
      { item_id: 'shop-c|hat_red', item_key: 'hat_red', item_name_ko: '빨간 모자', emoji: '🎩', location: 'bag', socket: null, durability: 100, card: null, wearable: false, broken: false, repair_prices: null },
      { item_id: 'shop-d|axe', item_key: 'axe', item_name_ko: '도끼', emoji: '🪓', location: 'bag', socket: null, durability: 100, card: null, wearable: true, repair_prices: ['x', 1, 2] }
    ]
  });

  it('reads the server wear fields and never trusts a malformed price list', () => {
    expect(v.items.map((t) => [t.wearable, t.broken, t.repair_prices])).toEqual([
      [true, false, [18, 14, 9]],
      [true, true, [9, 7, 5]],
      [false, false, null],
      [true, false, null]
    ]);
  });

  it('draws the bar from the server percent (fine, low, worn out) and the worn-out tag', () => {
    expect([durabilityLevel(100), durabilityLevel(TUNING.wear.lowAt), durabilityLevel(0)]).toEqual(['ok', 'low', 'out']);
    const bar = renderToStaticMarkup(<DurabilityBar t={{ durability: 39.6 }} />);
    expect(bar).toContain('role="meter"');
    expect(bar).toContain('aria-valuenow="40"');
    expect(bar).toContain('width:40%');
    const worn = renderToStaticMarkup(<Thing t={v.items[1]!} slot={1} />);
    expect(worn).toContain('dur out');
    expect(worn).toContain('Worn out');
    const hat = renderToStaticMarkup(<Thing t={v.items[2]!} slot={2} />);
    expect(hat).not.toContain('role="meter"'); // a hat does not wear
  });

  it('the fix step shows the server prices and the three English lines (more said, less paid), no money words', () => {
    const html = renderToStaticMarkup(
      <FixBox t={v.items[0]!} line={null} rid="rid-fix-0001" busy={false} again={null} onNow={() => undefined} onPick={() => undefined} onCancel={() => undefined} onSaid={() => undefined} />
    );
    expect(html).toContain('🪙 18');
    for (const [i, line] of repairLines('iron_sword').entries()) {
      expect(html).toContain(`“${line.replace(/'/g, '&#x27;')}”`);
      expect(html).toContain(`${'★'.repeat(i + 1)} · 🪙 ${[18, 14, 9][i]}`);
    }
    expect(repairLines('iron_sword')[1]).toBe('I want to repair my iron sword.');
    for (const p of FORBIDDEN_PLAYER_UI_PATTERNS) expect(html).not.toMatch(p);
    expect(renderToStaticMarkup(<FixBox t={v.items[2]!} line={null} rid="r" busy={false} again={null} onNow={() => undefined} onPick={() => undefined} onCancel={() => undefined} onSaid={() => undefined} />)).toBe('');
  });
});
