/**
 * R2886 price check by real payment: the checkout sells the three decided prices (Dan d_49eb832fb69b B안 — Solo
 * 14,900/119,000, Duo 19,900/159,000, extra seat 7,900/59,000), and every order and site event keeps the campaign
 * it came from, so "reel → visit → checkout start → paid" is a count per campaign, not a guess.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXTRA_SEAT_PRICES_KRW, PLAN_PRICES_KRW } from '@lcw/quota';
import { PlatformDO, type LcwEnv } from '../platform.js';
import { ORDER_SRC, orderAmountKrw } from '../billing.js';
import { EVENT_SRC } from '../site.js';
import { fakeDurableStorage } from './fake-do.js';

const TOKEN = 'op-token-0123456789abcdef';
const op = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const anon = { 'content-type': 'application/json' };
const platform = (toss = false) =>
  new PlatformDO(
    { storage: fakeDurableStorage() },
    { PLATFORM: undefined as never, LCW_OPERATOR_TOKEN: TOKEN, ...(toss ? { TOSS_CLIENT_KEY: 'live_ck_unit', TOSS_SECRET_KEY: 'live_sk_unit' } : {}) } as LcwEnv
  );
async function call(p: PlatformDO, method: string, path: string, body?: unknown, headers: Record<string, string> = anon) {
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
const base = { term: 'month', payer_name: '보호자', contact: 'parent@example.com', from: 'pricing' };

afterEach(() => vi.unstubAllGlobals());

describe('R2886 decided prices are the checkout prices', () => {
  it('the server price table is exactly Dan B안 (a change here is a Dan decision, not a refactor)', () => {
    expect(PLAN_PRICES_KRW).toEqual({ solo: { month: 14_900, year: 119_000 }, duo: { month: 19_900, year: 159_000 } });
    expect(EXTRA_SEAT_PRICES_KRW).toEqual({ month: 7_900, year: 59_000 });
    expect(orderAmountKrw('extra', 'month', 3)).toBe(23_700);
    expect(orderAmountKrw('duo', 'year')).toBe(159_000);
  });

  it('config shows the extra seat price, and an extra-seat order is the seat price × seats', async () => {
    const p = platform();
    const cfg = (await call(p, 'GET', '/v1/billing/config')).body;
    expect(cfg).toMatchObject({ plans: PLAN_PRICES_KRW, extra_seat: { month: 7_900, year: 59_000 }, extra_seats_max: 6 });
    const a = await call(p, 'POST', '/v1/billing/checkout', { ...base, plan: 'extra', seats: 2 });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ plan: 'extra', seats: 2, amount_krw: 15_800, order_name: 'LCW 좌석 추가 2석 1개월', status: 'transfer_wait' });
    const y = await call(p, 'POST', '/v1/billing/checkout', { ...base, term: 'year', plan: 'extra', seats: 1 });
    expect(y.body).toMatchObject({ amount_krw: 59_000, order_name: 'LCW 좌석 추가 1석 1년' });
    // seats only with extra, extra only with seats, at most 6
    expect((await call(p, 'POST', '/v1/billing/checkout', { ...base, plan: 'solo', seats: 1 })).status).toBe(400);
    expect((await call(p, 'POST', '/v1/billing/checkout', { ...base, plan: 'extra' })).status).toBe(400);
    expect((await call(p, 'POST', '/v1/billing/checkout', { ...base, plan: 'extra', seats: 7 })).status).toBe(400);
  });

  it('live: a paid extra-seat order waits for the operator (it is never opened as a Solo seat)', async () => {
    const p = platform(true);
    const o = (await call(p, 'POST', '/v1/billing/checkout', { ...base, plan: 'extra', seats: 1 })).body;
    expect(o).toMatchObject({ mode: 'live', status: 'pending_payment', amount_krw: 7_900 });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ status: 'DONE', totalAmount: 7_900, orderId: o.order_id }), { status: 200 }));
    const r = await call(p, 'POST', '/v1/billing/confirm', { order_id: o.order_id, payment_key: 'pk_live_extra1', amount: 7_900 });
    expect(r.body).toEqual({ ok: true, status: 'paid', seat_order_id: null });
    const inbox = await call(p, 'GET', '/v1/admin/billing/orders', undefined, op);
    expect(inbox.body.orders[0]).toMatchObject({ id: o.order_id, plan: 'extra', seats: 1, status: 'paid' });
  });
});

describe('R2886 counts per campaign: visit → checkout start → order → paid', () => {
  it('orders and site events accept the same campaign key shape (web track.ts SRC_RE is tested against this literal)', () => {
    expect(ORDER_SRC.source).toBe('^[a-z0-9][a-z0-9._:-]{0,63}$');
    expect(EVENT_SRC.source).toBe(ORDER_SRC.source);
  });

  it('orders keep their campaign; the operator sees checkouts, transfer waits and paid won per campaign', async () => {
    const p = platform();
    const src = 'reel:lcw-parent-price-1';
    const a = (await call(p, 'POST', '/v1/billing/checkout', { ...base, plan: 'solo', src })).body;
    await call(p, 'POST', '/v1/billing/checkout', { ...base, plan: 'duo', term: 'year', src });
    await call(p, 'POST', '/v1/billing/checkout', { ...base, plan: 'solo' });
    expect((await call(p, 'POST', '/v1/billing/checkout', { ...base, plan: 'solo', src: 'Bad Src!' })).status).toBe(400);
    // the transfer for the first order arrived: the operator issued the seat and closed it
    expect((await call(p, 'POST', `/v1/admin/billing/orders/${a.order_id}/close`, { outcome: 'seat_issued' }, op)).status).toBe(200);
    const s = await call(p, 'GET', '/v1/admin/billing/sources?days=30', undefined, op);
    expect(s.status).toBe(200);
    const row = (sr: string, plan: string) => s.body.rows.find((r: any) => r.src === sr && r.plan === plan);
    expect(row(src, 'solo')).toMatchObject({ term: 'month', checkouts: 1, transfer_wait: 0, paid: 1, paid_krw: 14_900 });
    expect(row(src, 'duo')).toMatchObject({ term: 'year', checkouts: 1, transfer_wait: 1, paid: 0, paid_krw: 0 });
    expect(row('-', 'solo')).toMatchObject({ checkouts: 1, transfer_wait: 1 });
    // numbers only — no names or contacts — and operator only
    expect(JSON.stringify(s.body)).not.toContain('parent@example.com');
    expect((await call(p, 'GET', '/v1/admin/billing/sources')).status).toBe(401);
  });

  it('site events with a campaign are counted per campaign too; a bad campaign still counts the page', async () => {
    const p = platform();
    const src = 'reel:lcw-parent-price-1';
    for (const event of ['pricing_view', 'pricing_view', 'checkout_start']) {
      expect((await call(p, 'POST', '/v1/site/event', { event, path: '/pricing', src })).status).toBe(204);
    }
    expect((await call(p, 'POST', '/v1/site/event', { event: 'pricing_view', path: '/pricing', src: 'NOT OK' })).status).toBe(204);
    const pages = (await call(p, 'GET', '/v1/admin/site/events', undefined, op)).body as Array<{ event: string; path: string; n: number }>;
    expect(pages.find((r) => r.event === 'pricing_view')).toMatchObject({ path: '/pricing', n: 3 });
    const s = await call(p, 'GET', '/v1/admin/site/sources', undefined, op);
    expect(s.body.rows).toEqual([
      { src, event: 'checkout_start', n: 1 },
      { src, event: 'pricing_view', n: 2 }
    ]);
    expect((await call(p, 'GET', '/v1/admin/site/sources')).status).toBe(401);
  });
});
