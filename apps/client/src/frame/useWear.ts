/**
 * R3227 wear in the shell (docs/03 D3 수리(비복습 내구도), D9): the world's uses of the weapon or tool in hand go into
 * one gathered request (frame/wear.ts → POST /v1/items/wear), the carried things that wore out go back to the world
 * (`setBroken`: in hand they hit and break like an empty hand) and the HUD says so in one line. The server's bag view
 * (GET /v1/items, `setView`) is the starting point; the bag flushes before it reads so its bars are current.
 */
import { useEffect, useMemo, useRef } from 'react';
import { TUNING } from '@lcw/sim-core';
import type { WorldHandle } from '../world/api.js';
import { gearBrokeText } from '../world/strings.js';
import type { ItemsView } from './api.js';
import { newRequestId, sendWear } from './shop-api.js';
import type { FrameAuth } from './menu/types.js';
import { WearBatcher } from './wear.js';

export interface WearControl {
  setView(v: ItemsView): void;
  /** send the gathered uses now (the bag opens) */
  flush(): Promise<void>;
}

export function useWear(world: WorldHandle | null, auth: FrameAuth): WearControl {
  const authRef = useRef(auth);
  authRef.current = auth;
  const batcher = useMemo(
    () =>
      new WearBatcher({
        send: (b, keepalive) => sendWear(authRef.current, b, keepalive),
        newId: newRequestId,
        onBroke: (k) => {
          // the swing that wears it out often fells the enemy too, and its drop line lands a moment later in the same
          // place: say it now and once more after that line, so the child reads it
          world?.notice?.(gearBrokeText(k), TUNING.wear.client.noticeMs);
          setTimeout(() => world?.notice?.(gearBrokeText(k), TUNING.wear.client.noticeMs), TUNING.wear.client.noticeRepeatMs);
        },
        onChange: (set) => world?.setBroken?.([...set])
      }),
    [world]
  );

  useEffect(() => {
    if (!world?.onWear || auth.kind === 'guest') return;
    return world.onWear((k) => batcher.use(k));
  }, [world, auth.kind, batcher]);

  // picking up a thing that is already worn out says so once per pick
  useEffect(() => {
    if (!world?.onHold) return;
    return world.onHold((k) => {
      if (batcher.broken(k)) world.notice?.(gearBrokeText(k, true));
    });
  }, [world, batcher]);

  // the window hides or closes: what is gathered leaves now (keepalive), so no use is lost
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hide = (): void => {
      if (document.visibilityState === 'hidden') void batcher.flush(true);
    };
    const gone = (): void => void batcher.flush(true);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', gone);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', gone);
      void batcher.flush(true);
      batcher.dispose();
    };
  }, [batcher]);

  return useMemo(() => ({ setView: (v: ItemsView) => batcher.setView(v.items), flush: () => batcher.flush() }), [batcher]);
}
