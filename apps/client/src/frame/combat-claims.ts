/**
 * R3227 review: how the shell tells the server what the world's fights did, and what it does when the server says "not yet".
 * The server keeps the book (edge combat.ts): a band's enemy pays only after the band is on the child's record, bands open
 * in order and no sooner than the climb between them, and a kind's kills come at the pace of its hits (a swarm together).
 * So the shell (1) reports a band the first time the child stands in it and tries again when that did not get through,
 * (2) answers `band_not_reached` on a kill by reporting the band (and the band before it) and sending the kill again,
 * (3) answers a 429 by waiting as long as the server asks and sending it again, same request id, so a kill that did land
 * is never paid twice. Pure of the page: the calls and the wait are passed in (tested in combat-world-r3227.test.ts).
 */
import { TUNING } from '@lcw/sim-core';
import type { ShopResult } from './shop-api.js';

export interface KillAnswer {
  paid: number;
  drop: string | null;
  coins_total: number;
  capped?: boolean;
}
export interface ClaimApi {
  kill(enemy: string, requestId: string): Promise<ShopResult<KillAnswer & { ok: true; enemy: string }>>;
  band(band: string, y: number): Promise<ShopResult<{ ok: true; band: string; first: boolean }>>;
}
export interface ClaimEnv {
  sleep(ms: number): Promise<void>;
  /** the heights the child first stood at, by band (the world tells them: onBandEnter) */
  known: ReadonlyMap<string, number>;
  /** at most this many tries for one claim */
  tries?: number;
}

const WAIT_DEFAULT_MS = 1500;
const NET_WAIT_MS = 2000;

/** Put a band (and the bands before it on the way) on the server's record. True when it is there. */
export async function ensureBand(api: ClaimApi, env: ClaimEnv, band: string, depth = 0): Promise<boolean> {
  const y = env.known.get(band);
  if (y === undefined || depth > 4) return false;
  for (let i = 0; i < (env.tries ?? 4); i++) {
    const r = await api.band(band, y);
    if (r.ok) return true;
    if (r.code === 'band_needs') {
      const need = TUNING.combat.serverCaps.bandPrereq[band];
      if (!need || !(await ensureBand(api, env, need, depth + 1))) return false;
      continue;
    }
    if (r.status === 429) {
      await env.sleep((r.retryMs ?? WAIT_DEFAULT_MS) + 50);
      continue;
    }
    if (r.error === 'network' || r.error === 'server') {
      await env.sleep(NET_WAIT_MS * (i + 1));
      continue;
    }
    return false; // not_in_band / unknown / auth / seat: waiting does not help
  }
  return false;
}

/** One kill, sent until the server has taken it or says it never will. Null: not taken. */
export async function claimKill(api: ClaimApi, env: ClaimEnv, enemy: string, requestId: string): Promise<(KillAnswer & { enemy: string }) | null> {
  for (let i = 0; i < (env.tries ?? 4); i++) {
    const r = await api.kill(enemy, requestId);
    if (r.ok) return r.data;
    if (r.code === 'band_not_reached') {
      const band = TUNING.combat.enemies[enemy]?.band;
      if (!band || !(await ensureBand(api, env, band))) return null;
      continue;
    }
    if (r.status === 429) {
      await env.sleep((r.retryMs ?? WAIT_DEFAULT_MS) + 50);
      continue;
    }
    if (r.error === 'network' || r.error === 'server') {
      await env.sleep(NET_WAIT_MS * (i + 1));
      continue;
    }
    return null;
  }
  return null;
}
