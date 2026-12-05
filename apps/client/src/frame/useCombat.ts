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
import type { FrameAuth } from './menu/types.js';

export function useCombat(world: WorldHandle | null, auth: FrameAuth): { defeat: () => void } {
  const authRef = useRef(auth);
  authRef.current = auth;
  useEffect(() => {
    if (!world?.onEnemyDown) return;
    return world.onEnemyDown((kind) => {
      const e = TUNING.combat.enemies[kind];
      const drop = ENEMY_NAMES[e?.drop ?? ''] ?? '';
      void combatKill(authRef.current, kind, newRequestId()).then((r) => {
        if (r.ok) {
          world.setCoins?.(r.data.coins_total);
          world.notice?.(W.enemyDown(drop, r.data.paid));
        } else world.notice?.(W.enemyDown(drop, 0));
      });
    });
  }, [world]);
  // R3227: the first time the child stands in a band (the elevator's stops, a shaft, a tower) the server learns it:
  // that band's enemies pay from then on (edge combat.ts band_not_reached)
  useEffect(() => {
    if (!world?.onBandEnter) return;
    return world.onBandEnter((band, y) => {
      void combatBand(authRef.current, band, y);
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
