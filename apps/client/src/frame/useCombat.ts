/**
 * R3227 combat in the shell (docs/03 D9): what the server decides after the world's fights. An enemy that fell asks
 * the server for its drop's coins (the screen never adds coins itself, AGENTS 4.7); a knock-out asks for the hospital
 * fee (5% of the coins, at most 100) and makes the child dizzy for 30 s. Armour worn (the sockets of the bag) goes to
 * the world, where every hit takes its sum off.
 */
import { useCallback, useEffect, useRef } from 'react';
import { TUNING } from '@lcw/sim-core';
import type { WorldHandle } from '../world/api.js';
import { ENEMY_NAMES, WORLD_STRINGS as W } from '../world/strings.js';
import { combatBand, combatKill, combatKnockout, newRequestId } from './shop-api.js';
import { claimKill, ensureBand, type ClaimApi } from './combat-claims.js';
import type { FrameAuth } from './menu/types.js';

export function useCombat(world: WorldHandle | null, auth: FrameAuth): { defeat: () => void } {
  const authRef = useRef(auth);
  authRef.current = auth;
  // what the child's own world told: the height it first stood at in each band (the server wants it with the claim)
  const known = useRef(new Map<string, number>());
  const api = useRef<ClaimApi>({
    kill: (enemy, rid) => combatKill(authRef.current, enemy, rid),
    band: (band, y) => combatBand(authRef.current, band, y)
  });
  const env = useRef({ sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), known: known.current });
  useEffect(() => {
    if (!world?.onEnemyDown) return;
    return world.onEnemyDown((kind) => {
      const e = TUNING.combat.enemies[kind];
      const drop = ENEMY_NAMES[e?.drop ?? ''] ?? '';
      // the request id stays the same through every resend: a kill that did land is never paid twice
      void claimKill(api.current, env.current, kind, newRequestId()).then((r) => {
        if (r) {
          world.setCoins?.(r.coins_total);
          world.notice?.(W.enemyDown(drop, r.paid));
        } else world.notice?.(W.enemyDown(drop, 0));
      });
    });
  }, [world]);
  // the first time the child stands in a band (the elevator's stops, a shaft, a tower) the server learns it, and again
  // when that did not get through
  useEffect(() => {
    if (!world?.onBandEnter) return;
    return world.onBandEnter((band, y) => {
      known.current.set(band, y);
      void ensureBand(api.current, env.current, band);
    });
  }, [world]);
  const defeat = useCallback(() => {
    if (!world) return;
    world.dizzy?.(TUNING.combat.dizzyDurationSec);
    void combatKnockout(authRef.current, newRequestId()).then((r) => {
      if (!r.ok) return;
      world.setCoins?.(r.data.coins_total);
      if (r.data.fee > 0) world.notice?.(W.hospitalFee(r.data.fee));
    });
  }, [world]);
  return { defeat };
}
