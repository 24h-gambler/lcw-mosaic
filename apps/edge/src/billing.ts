/**
 * Paid step after the free trial (R326, Dan 11-19 "무료 3분 뒤엔 유료 결제로"). The guardian picks a plan on /pricing,
 * leaves a name and a contact, and pays. Prices are the server's (`PLAN_PRICES_KRW`, packages/quota); the client never
 * sends an amount that is trusted.
 *
 * Two modes, decided by the deployment, never by the request:
 * - `live`: both `TOSS_CLIENT_KEY` and `TOSS_SECRET_KEY` are set. The page opens the Toss Payments widget with the
 *   order id and the server amount; Toss sends the payer back to /pricing/done with `paymentKey`, `orderId`, `amount`;
 *   `POST /v1/billing/confirm` checks that amount against the order, asks Toss to confirm (Basic auth with the secret
 *   key), and on success records the payment. A Solo order bound to a child whose family has a guardian issues the
 *   seat at once through the same rows as the operator's issue button (`issueSeats`, by 'billing'); anything else
 *   (Duo needs the second child, no guardian yet) waits in the operator inbox, already paid.
 * - `test` (no live keys — today: the company has no approved Toss shop (MID) for this domain): a real order paid by
 *   bank transfer; it waits in the operator inbox as "입금 확인 대기" (docs/09 P6) and a hub card tells the operator at
 *   once (R3227: an order nobody sees is a payer who cannot go on), who issues the seat after the transfer arrives. A
 *   transfer order never opens a seat by itself (that would be a free seat for anyone).
 * - card test (R3227, Dan 12-05 "유저 결제 화면이나 진행이 불가"): with the company's Toss TEST keys
 *   (`TOSS_TEST_CLIENT_KEY`/`TOSS_TEST_SECRET_KEY`, test_ck_/test_sk_, Toss sandbox — no money moves) the same card window
 *   and the same confirm run end to end on production, so turning live on is only the two live keys. A card-test order
 *   ends as `test_paid`: never a seat, never in the operator inbox, never in the price numbers.
 *
 * Live needs keys that start with live_ (R3227): a Toss test key put in the live slot would confirm sandbox payments as
 * paid and open free seats, so it stays test mode.
 *
 * Writes are few on purpose (Cloudflare free limits): one row per checkout, one update per confirm; config is static
 * and cached by the browser; nothing polls.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { EXTRA_SEATS_MAX_PER_ORDER, EXTRA_SEAT_PRICES_KRW, PLAN_PRICES_KRW, TERM_DAYS } from '@lcw/quota';
import { extendSeatPaid, issueSeats } from './seats.js';
import type { SqliteExecutor } from './storage.js';

export const BILLING_SCHEMA = `
create table if not exists billing_orders (id text primary key, plan text not null, term text not null, amount_krw integer not null, player_id text, payer_name text not null, contact text not null, origin text not null, mode text not null, status text not null, payment_key text, created_at integer not null, paid_at integer, seat_order_id text, fail_reason text);
create index if not exists billing_orders_status on billing_orders (status, created_at)
`;

/**
 * Where an order came from (R2886): a short campaign key the page carried from the landing link's utm (e.g.
 * `reel:lcw-parent-price-1`, `wws:order-lcw`). Not a person: no id, no address. Lower case, digits and `._:-` only.
 */
export const ORDER_SRC = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

/** What a done order did to the seat, so a reload of the done page says the same as the first answer. */
function seatKind(o: { status: string; fail_reason: string | null }): { seat?: 'seat_extended' | 'seat_issued' } {
  if (o.status !== 'seat_issued') return {};
  return { seat: o.fail_reason === 'extended' ? 'seat_extended' : 'seat_issued' };
}

/** A closed or abandoned order keeps the guardian's name and contact this long, then they are cleared (same as consult requests). */
export const BILLING_CONTACT_RETENTION_MS = 180 * 86_400_000;

/** Clears the name and contact of orders closed (seat issued / failed) more than the retention ago. Hourly sweep. */
export function sweepBillingContacts(sql: SqliteExecutor, nowMs: number): void {
  sql.exec(BILLING_SCHEMA);
  sql.run(
    "update billing_orders set payer_name = '', contact = '' where status in ('seat_issued', 'failed', 'pending_payment') and created_at < ? and contact <> ''",
    [nowMs - BILLING_CONTACT_RETENTION_MS]
  );
}

/** Checkouts one network address may start per hour (a typo loop, not a business rule). */
export const CHECKOUTS_PER_HOUR_PER_CLIENT = 6;
/** Toss confirm endpoint (docs: https://docs.tosspayments.com/reference#결제-승인). */
export const TOSS_CONFIRM_URL = 'https://api.tosspayments.com/v1/payments/confirm';

export const BILLING_PUBLIC_ROUTES: ReadonlyArray<readonly [string, RegExp]> = [
  ['GET', /^\/v1\/billing\/config$/],
  ['POST', /^\/v1\/billing\/checkout$/],
  ['POST', /^\/v1\/billing\/confirm$/]
];

export type BillingPlan = 'solo' | 'duo' | 'extra';

export type BillingMode = 'test' | 'live';
/** What an order row says it is: a live card payment, a bank transfer (`test`), or a sandbox card run (`card_test`). */
export type OrderMode = BillingMode | 'card_test';
export type BillingStatus = 'transfer_wait' | 'pending_payment' | 'paid' | 'seat_issued' | 'failed' | 'test_paid';
/** One new order the operator must act on (a transfer to watch for, a paid order with no seat yet): a hub card. */
export interface BillingNotice {
  order_id: string;
  plan: BillingPlan;
  term: 'month' | 'year';
  seats: number | null;
  amount_krw: number;
  status: 'transfer_wait' | 'paid';
  src: string | null;
  child_bound: boolean;
}

export interface BillingDeps {
  sql: SqliteExecutor;
  nowMs: () => number;
  randomBytes: (n: number) => Uint8Array;
  sha256Hex: (s: string) => Promise<string>;
  /** Toss keys from the deployment (secrets). Both set and live_ → live. */
  toss: { clientKey?: string; secretKey?: string };
  /** Toss TEST keys (secrets, test_ck_/test_sk_): the sandbox card run (R3227). Absent → no card test. */
  tossTest?: { clientKey?: string; secretKey?: string };
  /** An order the operator must act on (hub card, ops-cards.ts). Optional: unit setups leave it out. */
  notify?: (n: BillingNotice) => void;
  /** The linked child behind a device token on the request, if any (binds the order to that child). */
  deviceChild: (req: Request) => Promise<string | null>;
  fetchImpl?: typeof fetch;
}

const PHONE = /^[0-9+\-\s()]{9,20}$/;
const MAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CheckoutBody = z
  .object({
    plan: z.enum(['solo', 'duo', 'extra']),
    term: z.enum(['month', 'year']),
    /** Extra seats only: how many (1..EXTRA_SEATS_MAX_PER_ORDER). */
    seats: z.number().int().min(1).max(EXTRA_SEATS_MAX_PER_ORDER).optional(),
    payer_name: z.string().trim().min(1).max(40),
    contact: z.string().trim().min(5).max(80),
    from: z.enum(['world', 'try', 'pricing']).default('pricing'),
    src: z.string().regex(ORDER_SRC).optional(),
    /** R3227: the sandbox card run (only when the deployment has Toss test keys and is not live). */
    pay: z.enum(['transfer', 'card_test']).optional()
  })
  .strict()
  .refine((b) => (b.plan === 'extra') === (b.seats !== undefined), { message: 'seats is for extra seats only', path: ['seats'] })
  .refine((b) => (PHONE.test(b.contact) && b.contact.replace(/\D/g, '').length >= 9) || MAIL.test(b.contact), {
    message: 'contact must be a phone number or an e-mail address',
    path: ['contact']
  });
const ConfirmBody = z
  .object({
    order_id: z.string().min(8).max(64),
    payment_key: z.string().min(8).max(200),
    amount: z.number().int().positive()
  })
  .strict();

export function billingMode(toss: BillingDeps['toss']): BillingMode {
  return toss.clientKey?.startsWith('live_') && toss.secretKey?.startsWith('live_') ? 'live' : 'test';
}

/** The sandbox card run is open: test keys of the test kind, and the deployment is not live (live keys win). */
export function cardTestOpen(d: Pick<BillingDeps, 'toss' | 'tossTest'>): boolean {
  const t = d.tossTest;
  return billingMode(d.toss) !== 'live' && !!t?.clientKey?.startsWith('test_ck_') && !!t?.secretKey?.startsWith('test_sk_');
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const b64 = (s: string) => btoa(s);

type OrderRow = {
  id: string;
  plan: BillingPlan;
  term: 'month' | 'year';
  amount_krw: number;
  seats: number | null;
  src: string | null;
  player_id: string | null;
  payer_name: string;
  contact: string;
  origin: string;
  mode: OrderMode;
  status: BillingStatus;
  payment_key: string | null;
  created_at: number;
  paid_at: number | null;
  seat_order_id: string | null;
  fail_reason: string | null;
};

/** The server amount of an order: plan prices, extra seats × the seat price. Never a number from the request. */
export function orderAmountKrw(plan: BillingPlan, term: 'month' | 'year', seats?: number): number {
  return plan === 'extra' ? EXTRA_SEAT_PRICES_KRW[term] * (seats ?? 1) : PLAN_PRICES_KRW[plan][term];
}

export function orderName(plan: BillingPlan, term: 'month' | 'year', seats?: number | null): string {
  const t = term === 'year' ? '1년' : '1개월';
  return plan === 'extra' ? `LCW 좌석 추가 ${seats ?? 1}석 ${t}` : `LCW ${plan === 'duo' ? 'Duo' : 'Solo'} ${t}`;
}

/** billing_orders predates seats/src (R2886): add the columns once on an existing database. */
function migrateBilling(sql: SqliteExecutor): void {
  const cols = sql.all<{ name: string }>('pragma table_info(billing_orders)').map((c) => c.name);
  if (!cols.includes('seats')) sql.exec('alter table billing_orders add column seats integer');
  if (!cols.includes('src')) sql.exec('alter table billing_orders add column src text');
}

export function buildBillingApp(d: BillingDeps): Hono {
  d.sql.exec(BILLING_SCHEMA);
  migrateBilling(d.sql);
  const app = new Hono();
  const mode = billingMode(d.toss);
  const cardTest = cardTestOpen(d);
  const notice = (order_id: string, plan: BillingPlan, term: 'month' | 'year', seats: number | null, amount_krw: number, status: 'transfer_wait' | 'paid', src: string | null, child_bound: boolean): void => {
    // a smoke check's order (src smoke…) never reaches the operator's hub
    if (!d.notify || (src ?? '').startsWith('smoke')) return;
    try {
      d.notify({ order_id, plan, term, seats, amount_krw, status, src, child_bound });
    } catch {
      /* the order is stored; the inbox still lists it */
    }
  };
  const f = d.fetchImpl ?? ((i: string, x?: RequestInit) => globalThis.fetch(i, x));

  app.get('/v1/billing/config', (c) => {
    // Static per deployment: the browser keeps it a few minutes (a return visit costs no request; a key put in shows
    // the card step within minutes, not an hour).
    c.header('cache-control', 'public, max-age=300');
    return c.json({
      mode,
      ...(mode === 'live' ? { client_key: d.toss.clientKey } : {}),
      // R3227: the sandbox card run (Toss test client key, public by design like the live one)
      ...(cardTest ? { card_test: true, test_client_key: d.tossTest!.clientKey } : {}),
      plans: PLAN_PRICES_KRW,
      extra_seat: EXTRA_SEAT_PRICES_KRW,
      extra_seats_max: EXTRA_SEATS_MAX_PER_ORDER,
      term_days: TERM_DAYS
    });
  });

  app.post('/v1/billing/checkout', async (c) => {
    const p = CheckoutBody.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: 'invalid', fields: p.error.issues.slice(0, 5).map((i) => i.path.join('.')) }, 400);
    const now = d.nowMs();
    const hour = Math.floor(now / 3_600_000);
    const key = `checkout|${await d.sha256Hex(c.req.header('cf-connecting-ip') ?? 'local')}`;
    // the same small counter table the consult form uses (site.ts); created there, created here too for a lone test
    d.sql.exec('create table if not exists site_limits (k text not null, hour integer not null, n integer not null, primary key (k, hour))');
    const used = Number(d.sql.get<{ n: number }>('select n from site_limits where k = ? and hour = ?', [key, hour])?.n ?? 0);
    if (used >= CHECKOUTS_PER_HOUR_PER_CLIENT) return c.json({ error: 'too_many' }, 429);
    d.sql.run('insert into site_limits (k, hour, n) values (?, ?, 1) on conflict(k, hour) do update set n = n + 1', [key, hour]);
    const q = p.data;
    const amount = orderAmountKrw(q.plan, q.term, q.seats);
    const playerId = await d.deviceChild(c.req.raw);
    // Toss order ids: 6–64 chars of [A-Za-z0-9_-].
    const id = `lcw-${hex(d.randomBytes(12))}`;
    const sandbox = mode !== 'live' && q.pay === 'card_test';
    if (sandbox && !cardTest) return c.json({ error: 'card_test_off' }, 409);
    const rowMode: OrderMode = sandbox ? 'card_test' : mode;
    const status: BillingStatus = mode === 'live' || sandbox ? 'pending_payment' : 'transfer_wait';
    d.sql.run(
      'insert into billing_orders (id, plan, term, amount_krw, seats, src, player_id, payer_name, contact, origin, mode, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, q.plan, q.term, amount, q.seats ?? null, q.src ?? null, playerId, q.payer_name, q.contact, q.from, rowMode, status, now]
    );
    if (status === 'transfer_wait') notice(id, q.plan, q.term, q.seats ?? null, amount, 'transfer_wait', q.src ?? null, playerId !== null);
    return c.json(
      {
        order_id: id,
        mode: rowMode,
        status,
        amount_krw: amount,
        plan: q.plan,
        term: q.term,
        ...(q.plan === 'extra' ? { seats: q.seats } : {}),
        order_name: orderName(q.plan, q.term, q.seats),
        child_bound: playerId !== null
      },
      201
    );
  });

  app.post('/v1/billing/confirm', async (c) => {
    const p = ConfirmBody.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: 'invalid' }, 400);
    const o = d.sql.get<OrderRow>('select * from billing_orders where id = ?', [p.data.order_id]);
    // the sandbox card run confirms with the test secret; everything else needs live keys
    const sandbox = o?.mode === 'card_test';
    if (sandbox ? !cardTest : mode !== 'live') return c.json({ error: 'test_mode' }, 409);
    if (!o) return c.json({ error: 'order_not_found' }, 404);
    const secret = sandbox ? d.tossTest!.secretKey! : d.toss.secretKey!;
    // The same payment confirmed twice (a reload of the done page): the first answer again, no second charge.
    if (o.status === 'paid' || o.status === 'seat_issued' || o.status === 'test_paid') {
      if (o.payment_key !== p.data.payment_key) return c.json({ error: 'already_paid' }, 409);
      return c.json({ ok: true, status: o.status, ...seatKind(o), seat_order_id: o.seat_order_id });
    }
    if (o.status !== 'pending_payment') return c.json({ error: 'not_payable', status: o.status }, 409);
    // The amount Toss shows the payer came from our order; one that differs was changed in the browser.
    if (p.data.amount !== o.amount_krw) {
      d.sql.run("update billing_orders set status = 'failed', fail_reason = 'amount_mismatch' where id = ?", [o.id]);
      return c.json({ error: 'amount_mismatch' }, 400);
    }
    let res: Response;
    try {
      res = await f(TOSS_CONFIRM_URL, {
        method: 'POST',
        headers: { authorization: `Basic ${b64(`${secret}:`)}`, 'content-type': 'application/json', 'idempotency-key': o.id },
        body: JSON.stringify({ paymentKey: p.data.payment_key, orderId: o.id, amount: o.amount_krw })
      });
    } catch {
      // Not known whether Toss took it: the order stays payable, the same confirm can be sent again (idempotency key).
      return c.json({ error: 'toss_unreachable' }, 502);
    }
    const body = (await res.json().catch(() => ({}))) as { status?: string; totalAmount?: number; orderId?: string; code?: string };
    if (res.status >= 500 || body.code === 'PROVIDER_ERROR' || body.code === 'FAILED_INTERNAL_SYSTEM_PROCESSING') {
      // Toss had a passing failure: the order stays payable and the same confirm can be sent again (idempotency key).
      return c.json({ error: 'toss_unavailable' }, 502);
    }
    if (!res.ok || body.status !== 'DONE' || body.totalAmount !== o.amount_krw || body.orderId !== o.id) {
      const reason = String(body.code ?? `status_${res.status}`).slice(0, 60);
      d.sql.run("update billing_orders set status = 'failed', fail_reason = ? where id = ? and status = 'pending_payment'", [reason, o.id]);
      return c.json({ error: 'payment_failed', reason }, 402);
    }
    const now = d.nowMs();
    if (sandbox) {
      // R3227 sandbox card run: Toss confirmed a test payment — the whole path ran, nothing opens, nobody is billed
      d.sql.run("update billing_orders set status = 'test_paid', payment_key = ?, paid_at = ? where id = ? and status = 'pending_payment'", [
        p.data.payment_key,
        now,
        o.id
      ]);
      return c.json({ ok: true, status: 'test_paid', seat_order_id: null });
    }
    // Two confirms of the same payment at once (two tabs): only the one that moves the order on opens the seat; the
    // other answers what the first did (review of the R326 paid step).
    const fresh = d.sql.get<OrderRow>('select * from billing_orders where id = ?', [o.id]);
    if (!fresh || fresh.status !== 'pending_payment') {
      return c.json({ ok: true, status: fresh?.status ?? 'paid', ...(fresh ? seatKind(fresh) : {}), seat_order_id: fresh?.seat_order_id ?? null });
    }
    d.sql.run("update billing_orders set status = 'paid', payment_key = ?, paid_at = ? where id = ? and status = 'pending_payment'", [
      p.data.payment_key,
      now,
      o.id
    ]);
    // Solo for a known child with a guardian: the seat opens now — or, when the child already has a live seat, the same
    // payment extends it by the term (never money taken and nothing done). Otherwise the operator finishes it.
    if (o.plan === 'solo' && o.player_id) {
      const seatDeps = { sql: d.sql, nowMs: d.nowMs, randomBytes: d.randomBytes };
      const issued = issueSeats(
        seatDeps,
        { plan: 'solo', term: o.term, player_ids: [o.player_id], payer_player_id: o.player_id, paid_at: now, amount_krw: o.amount_krw, note: `online ${o.id}` },
        'billing'
      );
      const live = issued.status === 409 && issued.body.error === 'seat_exists' ? String(issued.body.seat_id) : null;
      // Only a live Solo seat is extended by a Solo payment: a tutoring (0 won) or Duo seat has its own first-use, refund
      // and sibling end-date rules, so that payment waits in the operator inbox as paid (review of the R326 paid step).
      const livePlan = live ? d.sql.get<{ plan: string }>('select plan from seats where id = ?', [live])?.plan : null;
      if (live && livePlan !== 'solo') {
        d.sql.run('update billing_orders set fail_reason = ? where id = ?', [`seat_live_${String(livePlan)}`.slice(0, 60), o.id]);
        notice(o.id, o.plan, o.term, o.seats, o.amount_krw, 'paid', o.src, true);
        return c.json({ ok: true, status: 'paid', seat_order_id: null });
      }
      const done = live ? extendSeatPaid(seatDeps, live, { days: TERM_DAYS[o.term], amount_krw: o.amount_krw, paid_at: now, note: `online ${o.id}` }, 'billing') : issued;
      if (done.status === 201 || done.status === 200) {
        const kind = live ? 'seat_extended' : 'seat_issued';
        d.sql.run("update billing_orders set status = 'seat_issued', seat_order_id = ?, fail_reason = ? where id = ?", [String(done.body.order_id), live ? 'extended' : null, o.id]);
        return c.json({ ok: true, status: 'seat_issued', seat: kind, seat_order_id: done.body.order_id, ...(live ? { ends_at: done.body.ends_at } : {}) });
      }
      d.sql.run('update billing_orders set fail_reason = ? where id = ?', [`seat_${String(done.body.error ?? done.status)}`.slice(0, 60), o.id]);
    }
    notice(o.id, o.plan, o.term, o.seats, o.amount_krw, 'paid', o.src, o.player_id !== null);
    return c.json({ ok: true, status: 'paid', seat_order_id: null });
  });

  /** Operator inbox (docs/09 P6 "입금 확인 대기"): open online orders, newest first. */
  app.get('/v1/admin/billing/orders', (c) => {
    const rows = d.sql.all<OrderRow & { nickname: string | null }>(
      `select o.*, p.nickname from billing_orders o left join players p on p.id = o.player_id
       where o.status in ('transfer_wait', 'paid') or o.created_at > ? order by o.created_at desc limit 100`,
      [d.nowMs() - 30 * 86_400_000]
    );
    return c.json({ mode, orders: rows.map(({ payment_key: _k, ...r }) => r) });
  });

  /**
   * R2886 price check by real payment: per source (the landing link's utm, `-` when none) how many orders were started
   * (checkout), are waiting for the transfer, were paid (card confirmed or the operator issued the seat after the
   * transfer), and the paid won. Numbers only — no names or contacts.
   */
  app.get('/v1/admin/billing/sources', (c) => {
    const days = Math.min(365, Math.max(1, Number(c.req.query('days') ?? 30) || 30));
    const rows = d.sql.all<{ src: string; plan: string; term: string; checkouts: number; transfer_wait: number; paid: number; failed: number; paid_krw: number }>(
      `select coalesce(src, '-') as src, plan, term, count(*) as checkouts,
              sum(case when status = 'transfer_wait' then 1 else 0 end) as transfer_wait,
              sum(case when status in ('paid', 'seat_issued') then 1 else 0 end) as paid,
              sum(case when status = 'failed' then 1 else 0 end) as failed,
              sum(case when status in ('paid', 'seat_issued') then amount_krw else 0 end) as paid_krw
       from billing_orders where created_at > ? and mode <> 'card_test' group by coalesce(src, '-'), plan, term order by checkouts desc limit 200`,
      [d.nowMs() - days * 86_400_000]
    );
    return c.json({ mode, days, rows });
  });

  /** The operator closed a transfer order (issued the seat with the issue button, or the money never came). */
  app.post('/v1/admin/billing/orders/:id/close', async (c) => {
    const b = z
      .object({ outcome: z.enum(['seat_issued', 'failed']), seat_order_id: z.string().max(64).optional() })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!b.success) return c.json({ error: 'invalid' }, 400);
    const o = d.sql.get<OrderRow>('select * from billing_orders where id = ?', [c.req.param('id')]);
    if (!o) return c.json({ error: 'order_not_found' }, 404);
    if (o.status !== 'transfer_wait' && o.status !== 'paid') return c.json({ error: 'not_open', status: o.status }, 409);
    d.sql.run('update billing_orders set status = ?, seat_order_id = ?, fail_reason = ? where id = ?', [
      b.data.outcome,
      b.data.seat_order_id ?? null,
      b.data.outcome === 'failed' ? 'operator' : null,
      o.id
    ]);
    return c.json({ ok: true });
  });

  return app;
}
