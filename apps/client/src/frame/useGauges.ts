/**
 * The G01 gauge loop in the shell (frame/gauges.ts has the rules): one tick a second while the world runs, the icon
 * rows over the hotbar and the walking speed follow, the device keeps the values. Frozen during a lesson, a dialog, the
 * menu and a hidden tab. Using a food or drink from the hotbar (picking the slot in hand again) refills, once per thing
 * per REFILL_EVERY_MS, and goes to the server as a use (the thing stays in the bag). The world says where the child
 * stands each tick (climate: cold, a fire, a roof) and when a fall ended; an empty health bar is a rest at the square.
 */
import { useEffect, useRef } from 'react';
import { TUNING } from '@lcw/sim-core';
import type { WorldHandle } from '../world/api.js';
import { worldSay } from '../world/strings.js';
import {
  NO_CLIMATE,
  afterFall,
  afterHit,
  afterSip,
  gaugeEffects,
  loadGauges,
  refillOf,
  restAtSquare,
  stepHazard,
  type HazardClock,
  saveGauges,
  stepGauges,
  useForGauges,
  type GaugeState
} from './gauges.js';

export type GaugeNotice = 'lowHunger' | 'lowThirst' | 'lowHealth' | 'lowWarmth' | 'rested' | 'ouch' | 'ate' | 'drank' | 'warmedUp' | 'restLater' | 'knockedOut' | 'defeated' | 'drankWater' | 'heatWarn' | 'vacuumWarn' | 'heatRescue' | 'airlockRescue';

/** A one-off line over the bar: English, and the Korean help on a line of its own (a dot join was cut on a phone). */
export function noticeLine(key: GaugeNotice): string {
  const s = worldSay(key);
  return s.help ? `${s.text}
${s.help}` : s.text;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function useGauges(world: WorldHandle | null, frozen: boolean, onUse: (itemKey: string) => void, onDefeat?: () => void): void {
  const frozenRef = useRef(frozen);
  frozenRef.current = frozen;
  const useRef_ = useRef(onUse);
  useRef_.current = onUse;
  const defeatRef = useRef(onDefeat);
  defeatRef.current = onDefeat;

  useEffect(() => {
    if (!world?.setGauges) return;
    const store = storage();
    const rec = loadGauges(store);
    let g: GaugeState = rec.g;
    const used = rec.used;
    /** a warm drink keeps the cold off until then (performance.now ms) */
    let warmUntil = -1;
    let resting = false;
    // R3227: seconds spent in heat or no air without the suit; at the limit the child is carried back (docs/03 D1, no death)
    let clock: HazardClock = { exposure: 0, warned: 0 };
    const was = { h: false, t: false, hp: false, w: false };
    let cold = false;
    const show = (): void => {
      const fx = gaugeEffects(g);
      world.setGauges?.({
        health: g.health,
        hunger: g.hunger,
        thirst: g.thirst,
        warmth: g.warmth,
        lowHealth: fx.lowHealth,
        lowHunger: fx.lowHunger,
        lowThirst: fx.lowThirst,
        lowWarmth: fx.lowWarmth,
        cold: cold || g.warmth < 99.5,
        slow: fx.speedMult < 1
      });
      world.setMove?.(fx.speedMult, fx.canRun);
      // say once why walking got slower, and what helps (the "reason to speak", docs/03 D1)
      if (fx.lowWarmth && !was.w) world.notice?.(noticeLine('lowWarmth'));
      else if (fx.lowThirst && !was.t) world.notice?.(noticeLine('lowThirst'));
      else if (fx.lowHunger && !was.h) world.notice?.(noticeLine('lowHunger'));
      else if (fx.lowHealth && !was.hp) world.notice?.(noticeLine('lowHealth'));
      was.h = fx.lowHunger;
      was.t = fx.lowThirst;
      was.hp = fx.lowHealth;
      was.w = fx.lowWarmth;
    };
    /** health ran out: a rest at the square, never death (docs/03 D1); knocked out in play fighting: the same, shielded */
    const rest = (why: 'rested' | 'knockedOut' | 'defeated' = 'rested'): void => {
      if (resting || g.health > 0) return;
      resting = true;
      g = restAtSquare(g);
      saveGauges(store, g, used, Date.now());
      show();
      if (why === 'knockedOut') world.shieldHits?.(TUNING.gauges.pvpRestShieldMs);
      // R3227 (docs/03 D9 쓰러짐): an enemy won: the hospital's fee and 30 s of dizziness, nothing else is lost
      if (why === 'defeated') {
        world.shieldHits?.(TUNING.gauges.pvpRestShieldMs);
        defeatRef.current?.();
      }
      world.notice?.(noticeLine(why));
      void Promise.resolve(world.goToScene('plaza')).finally(() => {
        resting = false;
      });
    };
    show();
    let last = performance.now();
    let sinceSave = 0;
    const tick = window.setInterval(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      const c = world.climate?.() ?? NO_CLIMATE;
      cold = c.cold > 0 && !c.roof;
      if (!(frozenRef.current || hidden || resting)) {
        const hz = stepHazard(clock, c, dt);
        clock = hz.clock;
        if (hz.warn) world.notice?.(noticeLine(hz.warn === 'heat' ? 'heatWarn' : 'vacuumWarn'));
        if (hz.rescue) {
          resting = true;
          world.notice?.(noticeLine(hz.rescue === 'heat' ? 'heatRescue' : 'airlockRescue'));
          if (hz.rescue === 'heat') void Promise.resolve(world.goToScene('plaza')).finally(() => (resting = false));
          else {
            world.returnToAirlock?.();
            resting = false;
          }
        }
      }
      const next = stepGauges(g, dt, frozenRef.current || hidden || resting, 1, c, now < warmUntil);
      if (next === g) return;
      g = next;
      show();
      if (g.health <= 0) rest();
      sinceSave += dt;
      if (sinceSave >= 10) {
        sinceSave = 0;
        saveGauges(store, g, used, Date.now());
      }
    }, 1000);
    const offFall = world.onFall?.((m) => {
      if (frozenRef.current || resting) return;
      const next = afterFall(g, m);
      if (next === g) return;
      g = next;
      show();
      if (g.health <= 0) rest();
      else world.notice?.(noticeLine('ouch'));
    });
    // R326: a hit takes health in free play; in a lesson (gauges frozen: nothing comes back either) it is only the push
    // and the red edge, so a hit never walks a child out of the lesson; never while resting
    const offHit = world.onHit?.(() => {
      if (resting || frozenRef.current) return;
      g = afterHit(g);
      show();
      if (g.health <= 0) rest('knockedOut');
    });
    // R3227: an enemy hurt the child (hp is already armour- and guard-reduced by the world); a heal skill gives it back
    const offDamage = world.onDamage?.((pct) => {
      if (resting || frozenRef.current) return;
      g = { ...g, health: Math.max(0, g.health - pct) };
      show();
      if (g.health <= 0) rest('defeated');
    });
    const offHeal = world.onHeal?.((pct) => {
      if (resting) return;
      g = { ...g, health: Math.min(100, g.health + pct) };
      show();
    });
    let sipToldAt = -1e9;
    const offSip = world.onDrinkWater?.(() => {
      if (resting || frozenRef.current) return;
      g = afterSip(g);
      show();
      const now = performance.now();
      if (now - sipToldAt > 8000) world.notice?.(noticeLine('drankWater'));
      sipToldAt = now;
    });
    const off = world.onUse?.((key) => {
      const r = refillOf(key);
      if (!r || frozenRef.current) return;
      const now = Date.now();
      const next = useForGauges(g, key, used, now);
      if (!next) {
        world.notice?.(noticeLine('restLater'));
        return;
      }
      g = next;
      if (r.warm) warmUntil = performance.now() + TUNING.gauges.warmDrinkGraceSec * 1000;
      used.set(key, now);
      saveGauges(store, g, used, now);
      show();
      world.notice?.(noticeLine(r.warm && cold ? 'warmedUp' : r.kind === 'food' ? 'ate' : 'drank'));
      useRef_.current(key);
    });
    const save = (): void => saveGauges(store, g, used, Date.now());
    // a phone often never fires pagehide: also save when the tab goes to the background
    const onHidden = (): void => {
      if (document.visibilityState === 'hidden') save();
    };
    window.addEventListener('pagehide', save);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', onHidden);
      off?.();
      offFall?.();
      offHit?.();
      offDamage?.();
      offHeal?.();
      offSip?.();
      save();
      world.setMove?.(1, true);
    };
  }, [world]);
}
