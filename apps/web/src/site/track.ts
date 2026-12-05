/**
 * Cookie-free visit counters (docs/14 §11). Only the event name, the page path and — when the visit came from a
 * campaign link — the campaign key are sent; no identifiers, no cookies, no third-party script. The edge keeps daily
 * counts per (event, path) and per (event, campaign) (R2886: reel → visit → checkout start → paid, by real payment).
 */

export const SITE_EVENTS = [
  'entrance_parents',
  'entrance_players',
  'try_start',
  'mic_allowed',
  'order_done',
  'save_yes',
  'save_no',
  'send_to_parent',
  'pricing_view',
  'consult_submit',
  // R326: the world entrance and the paid step
  'entrance_play',
  'checkout_start',
  'checkout_done',
  // R329: the explanation page's account doors, the try side line and the play clips
  'entrance_signup',
  'entrance_signin',
  'entrance_try',
  'play_clip',
  'play_clip_try'
] as const;

export type SiteEvent = (typeof SITE_EVENTS)[number];

export const SITE_EVENT_ENDPOINT = '/v1/site/event';

const SRC_PART = /[^a-z0-9._-]+/g;
const SRC_KEY = 'lcw.src';
/** Same shape as the edge's EVENT_SRC / ORDER_SRC. */
export const SRC_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

/**
 * The campaign key of a landing link: `utm_source[:utm_campaign]` (or `src=`), lower case, `._-` kept, 64 chars.
 * `?utm_source=reel&utm_campaign=lcw-parent-price-1` → `reel:lcw-parent-price-1`. None → null.
 */
export function srcOf(search: string): string | null {
  const q = new URLSearchParams(search);
  const part = (v: string | null) => (v ?? '').toLowerCase().replace(SRC_PART, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const direct = part(q.get('src'));
  const source = part(q.get('utm_source'));
  const campaign = part(q.get('utm_campaign'));
  const key = (direct || (source ? (campaign ? `${source}:${campaign}` : source) : '')).slice(0, 64);
  return SRC_RE.test(key) ? key : null;
}

/** The campaign this tab arrived with: a link's utm wins and is kept for the rest of the visit (sessionStorage). */
export function currentSrc(): string | null {
  if (typeof window === 'undefined') return null;
  const fromLink = srcOf(window.location.search);
  try {
    if (fromLink) window.sessionStorage.setItem(SRC_KEY, fromLink);
    const kept = window.sessionStorage.getItem(SRC_KEY);
    return kept && SRC_RE.test(kept) ? kept : null;
  } catch {
    return fromLink;
  }
}

/**
 * R3227: keep the landing link's campaign for the whole visit. The key used to be stored only when an event fired or
 * the order went in, so a visitor who came from a campaign link and walked to /pricing through the header (no event)
 * ordered with no campaign (measured 12-06 on production: src=null). SiteRoot calls this once on load.
 */
export function rememberSrc(): void {
  currentSrc();
}

export function eventPayload(event: SiteEvent, path: string, src?: string | null): string {
  const cleanPath = (path.split(/[?#]/)[0] ?? '/').slice(0, 64);
  return JSON.stringify(src && SRC_RE.test(src) ? { event, path: cleanPath, src } : { event, path: cleanPath });
}

export function track(event: SiteEvent): void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  const body = eventPayload(event, window.location.pathname, currentSrc());
  try {
    if (typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(SITE_EVENT_ENDPOINT, new Blob([body], { type: 'application/json' }));
      return;
    }
    void fetch(SITE_EVENT_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      keepalive: true,
      credentials: 'omit'
    }).catch(() => undefined);
  } catch {
    // Counting must never break the page.
  }
}
