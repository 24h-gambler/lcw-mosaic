/**
 * R2886 price check by real payment (web side): the company order page links to /pricing?plan=&term=&seats= with the
 * reel's utm; the plans step opens on that pick at the server price (extra seat 7,900/59,000 × seats) and the campaign
 * rides along on every event and on the order, so the operator counts visit → checkout start → paid per campaign.
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EXTRA_SEAT_PRICES_KRW, PLAN_PRICES_KRW } from '@lcw/quota';
import { CheckoutSection, amountOf, pickOf } from '../site/Checkout.js';
import { SRC_RE, currentSrc, eventPayload, rememberSrc, srcOf } from '../site/track.js';

const cfg = { mode: 'test' as const, plans: PLAN_PRICES_KRW, extra_seat: EXTRA_SEAT_PRICES_KRW, extra_seats_max: 6 };

describe('R2886 campaign key from the landing link', () => {
  it('utm_source[:utm_campaign] (or src=) becomes one lowercase key; anything else is no key', () => {
    expect(srcOf('?utm_source=reel&utm_medium=shortform&utm_campaign=lcw-parent-price-1')).toBe('reel:lcw-parent-price-1');
    expect(srcOf('?utm_source=WWS&utm_campaign=order-lcw-order')).toBe('wws:order-lcw-order');
    expect(srcOf('?src=wws:order-lcw')).toBe('wws-order-lcw');
    expect(srcOf('?from=try')).toBeNull();
    expect(srcOf('?utm_source=%20')).toBeNull();
    // same shape the edge accepts (apps/edge billing ORDER_SRC / site EVENT_SRC)
    expect(SRC_RE.source).toBe('^[a-z0-9][a-z0-9._:-]{0,63}$');
  });

  it('events carry the campaign only when it is a valid key', () => {
    expect(JSON.parse(eventPayload('pricing_view', '/pricing?utm_source=reel', 'reel:lcw-parent-price-1'))).toEqual({
      event: 'pricing_view',
      path: '/pricing',
      src: 'reel:lcw-parent-price-1'
    });
    expect(JSON.parse(eventPayload('pricing_view', '/pricing', 'Bad Key!'))).toEqual({ event: 'pricing_view', path: '/pricing' });
  });
});

describe('R3227 the campaign key stays for the whole visit', () => {
  it('rememberSrc on the landing page keeps the key after the visitor walks to /pricing (no event fired on the way)', () => {
    const store = new Map<string, string>();
    const w = {
      location: { search: '?utm_source=reel&utm_campaign=lcw-parent-price-1' },
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
    };
    const g = globalThis as unknown as { window?: unknown };
    const before = g.window;
    g.window = w;
    try {
      rememberSrc();
      w.location.search = '';
      expect(currentSrc()).toBe('reel:lcw-parent-price-1');
    } finally {
      g.window = before;
    }
  });
});

describe('R2886 the order link opens the plans step on its pick at the decided price', () => {
  it('pickOf reads plan/term/seats, falling back to Solo · month · 1 seat', () => {
    expect(pickOf('?plan=duo&term=year')).toEqual({ plan: 'duo', term: 'year', seats: 1 });
    expect(pickOf('?plan=extra&term=month&seats=3')).toEqual({ plan: 'extra', term: 'month', seats: 3 });
    expect(pickOf('?plan=gold&term=week&seats=99')).toEqual({ plan: 'solo', term: 'month', seats: 1 });
  });

  it('amountOf is the config price: Solo 14,900/119,000 · Duo 19,900/159,000 · extra seat 7,900/59,000 per seat', () => {
    expect(amountOf(cfg, 'solo', 'month', 1)).toBe(14_900);
    expect(amountOf(cfg, 'solo', 'year', 1)).toBe(119_000);
    expect(amountOf(cfg, 'duo', 'month', 1)).toBe(19_900);
    expect(amountOf(cfg, 'duo', 'year', 1)).toBe(159_000);
    expect(amountOf(cfg, 'extra', 'month', 2)).toBe(15_800);
    expect(amountOf(cfg, 'extra', 'year', 1)).toBe(59_000);
    expect(amountOf({ mode: 'test', plans: PLAN_PRICES_KRW }, 'extra', 'month', 1)).toBeNull();
    expect(amountOf(null, 'solo', 'month', 1)).toBeNull();
  });

  it('the plans step shows the extra-seat tab and seat picker, and the total for the linked pick', () => {
    const html = renderToStaticMarkup(<CheckoutSection config={cfg} initialSearch="?plan=extra&term=year&seats=2&utm_source=wws" />);
    expect(html).toContain('좌석 추가 · 3번째부터');
    expect(html).toContain('data-testid="extra-seats"');
    expect(html).toMatch(/data-testid="checkout-total"[^>]*>[^<]*118,000원/);
    const duo = renderToStaticMarkup(<CheckoutSection config={cfg} initialSearch="?plan=duo&term=year" />);
    expect(duo).not.toContain('data-testid="extra-seats"');
    expect(duo).toMatch(/data-testid="checkout-total"[^>]*>[^<]*159,000원/);
    // a server without the extra seat price (older build) shows no extra tab
    const old = renderToStaticMarkup(<CheckoutSection config={{ mode: 'test', plans: PLAN_PRICES_KRW }} />);
    expect(old).not.toContain('좌석 추가 · 3번째부터');
  });
});
