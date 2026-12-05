/**
 * R3227 G13 아레나 대기실 (docs/08 8.6 "팀, 규칙, 준비"; docs/03 D9 아레나) and the round strip.
 *
 * - The gate (TUNING.arena.gate, world/arena-props.ts) at the arena field east of the plaza: standing there shows an
 *   "Open the arena" button; E or the talk button there opens the lobby too (engine tryTalk → onArenaGate open).
 * - The lobby: the three rules (team battle, capture the flag, talk battle), who waits and who is ready, then the two
 *   teams during the countdown and the round, my ready switch, the room's play-fighting setting (off · arena only ·
 *   everywhere: a seated child in a family room, docs/03 D9 PvP) and my trophies (the server's count).
 * - The strip over the field during a round: the rule, the round clock, the score of the Sun and Sky teams, my arena
 *   hearts; after the round the result (and the trophies the winners get).
 *
 * Everything shown is the room's (sim-core arena.ts through the room socket) and the server's (GET /v1/arena/trophies).
 * This screen only asks; it never decides a team, a score or a trophy (AGENTS 4.7). Colours, sizes and type are tokens,
 * words are arena-strings.ts, and no price or deadline appears (AGENTS 4.9).
 */
import React, { useEffect, useRef, useState } from 'react';
import { COLOR_TOKENS as C, SHAPE_TOKENS as S, SPACING_TOKENS as SP, TYPOGRAPHY_TOKENS as T } from '@lcw/ui';
import { ARENA_RULES, PVP_MODES, TUNING, type ArenaRule, type ArenaTeam, type ArenaView, type PvpMode } from '@lcw/sim-core';
import type { ArenaScreenState, WorldHandle } from './api.js';
import type { ArenaAction } from './room-client.js';
import { ARENA_STRINGS as AR, pvpName, ruleHelpOf, ruleName, teamName } from './arena-strings.js';
import { fetchTrophies, type TrophiesView } from '../frame/api.js';
import type { FrameAuth, Fetch } from '../frame/menu/types.js';

const TEAM_FILL: Record<ArenaTeam, keyof typeof C> = { a: 'sun', b: 'sky' };

/** mm:ss of a round clock (never negative) */
export function clockText(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** what my screen should show of a view: am I in, which team, how long until the start / the end */
export function arenaRead(v: ArenaView | null, me: string | null, now: number, skewMs: number): { mine: ArenaView['ps'][number] | null; team: ArenaTeam | null; startsInS: number; leftMs: number } {
  const mine = v && me ? (v.ps.find((p) => p[0] === me) ?? null) : null;
  const team = mine && mine[2] ? mine[2] : null;
  const serverNow = now + skewMs;
  return { mine, team, startsInS: v ? Math.max(0, Math.ceil((v.at - serverNow) / 1000)) : 0, leftMs: v ? Math.max(0, v.end - serverNow) : 0 };
}

const btn = (on = false, disabled = false): React.CSSProperties => ({
  minHeight: S.touchTargetMinPx,
  padding: `${SP[1]}px ${SP[3]}px`,
  borderRadius: S.radiusButtonPx,
  border: `${S.borderWidthPx}px solid ${C['ink-900']}`,
  background: on ? C.sun : C['paper-0'],
  color: C['ink-900'],
  fontFamily: T.fonts.ui,
  fontSize: T.scale.small.sizePx,
  fontWeight: 800,
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.5 : 1,
  boxShadow: on ? S.shadowPressed : S.shadowDefault
});

function Hearts({ hp }: { hp: number }): React.ReactElement {
  const max = TUNING.arena.maxHp;
  const full = Math.floor(hp / 2);
  const half = hp - full * 2 >= 1 ? 1 : 0;
  return (
    <span aria-label={`${AR.hearts} ${hp}/${max}`} data-testid="arena-hearts" style={{ letterSpacing: 1 }}>
      {'♥'.repeat(full)}
      {half ? '♡' : ''}
      <span style={{ opacity: 0.35 }}>{'♥'.repeat(Math.max(0, max / 2 - full - half))}</span>
    </span>
  );
}

export interface ArenaLayerProps {
  world: WorldHandle;
  auth: FrameAuth;
  /** another window holds the screen (a dialog, the title, the menu, a lesson): no gate button, no lobby */
  hidden: boolean;
  fetchImpl?: Fetch;
}

export function ArenaLayer({ world, auth, hidden, fetchImpl }: ArenaLayerProps): React.ReactElement | null {
  const [st, setSt] = useState<ArenaScreenState | null>(null);
  const [near, setNear] = useState(false);
  const [open, setOpen] = useState(false);
  const [trophies, setTrophies] = useState<TrophiesView | null>(null);
  const [, setTick] = useState(0);
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => world.onArena?.(setSt), [world]);
  useEffect(
    () =>
      world.onArenaGate?.((e) => {
        setNear(e.near);
        if (e.open) setOpen(true);
      }),
    [world]
  );
  // the lobby counts the room in: opening asks to enter (the room answers with the view), the world waits meanwhile
  useEffect(() => {
    if (!open) return;
    world.arenaAct?.({ a: 'lobby' });
    world.setPaused(true);
    return () => world.setPaused(false);
  }, [open, world]);
  const loadTrophies = (): void => {
    if (!auth.token) return;
    void fetchTrophies(auth, fetchImpl).then((r) => {
      if (r.ok) setTrophies(r.data);
    });
  };
  useEffect(() => {
    if (open) loadTrophies();
  }, [open, auth.token]);
  const view = st?.view ?? null;
  const me = st?.me ?? null;
  const read = arenaRead(view, me, Date.now(), st?.skewMs ?? 0);
  // a round starting closes the lobby (the room puts everyone at their base); the result brings the trophies back
  useEffect(() => {
    if (view?.ph === 'round' && read.team && openRef.current) setOpen(false);
    if (view?.ph === 'done' && read.team) loadTrophies();
  }, [view?.ph, read.team]);
  // the clock on the strip and the countdown
  useEffect(() => {
    if (!view || (view.ph !== 'round' && view.ph !== 'count' && view.ph !== 'done')) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, [view?.ph]);

  if (!st) return null;
  return (
    <ArenaScreen
      st={st}
      now={Date.now()}
      near={near}
      open={open}
      hidden={hidden}
      hasToken={!!auth.token}
      trophies={trophies}
      act={(a) => world.arenaAct?.(a) ?? false}
      setMode={(m) => world.setRoomPvpMode?.(m) ?? false}
      onOpen={() => setOpen(true)}
      onClose={() => {
        if (!read.mine?.[3] && view?.ph !== 'round') world.arenaAct?.({ a: 'leave' });
        setOpen(false);
      }}
    />
  );
}

export interface ArenaScreenProps {
  st: ArenaScreenState;
  /** this screen's clock (ms): with st.skewMs the round clock */
  now: number;
  near: boolean;
  open: boolean;
  hidden: boolean;
  hasToken: boolean;
  trophies: TrophiesView | null;
  act(a: ArenaAction): boolean;
  setMode(m: PvpMode): boolean;
  onOpen(): void;
  onClose(): void;
}

/** What the arena draws for a state (the gate button, the lobby G13, the round strip): no effects, so tests render it. */
export function ArenaScreen({ st, now, near, open, hidden, hasToken, trophies, act, setMode, onOpen, onClose }: ArenaScreenProps): React.ReactElement | null {
  const view = st.view;
  const me = st.me;
  const read = arenaRead(view, me, now, st.skewMs);
  const inRound = read.team !== null && (view?.ph === 'count' || view?.ph === 'round' || view?.ph === 'done');
  const close = onClose;
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  const strip = inRound && view ? <ArenaStrip view={view} team={read.team!} hp={st.hp} leftMs={read.leftMs} startsInS={read.startsInS} /> : null;
  const gateBtn =
    near && !open && !hidden ? (
      <button type="button" data-testid="arena-gate" onClick={onOpen} style={{ ...btn(true), position: 'absolute', left: '50%', bottom: 'calc(var(--lcw-hud-stack, 120px) + 16px)', transform: 'translateX(-50%)', pointerEvents: 'auto', fontSize: T.scale.body.sizePx }}>
        🏟️ {AR.gateOpen}
        {/* with the mouse held by the world (pointer lock) the button cannot be clicked: E opens the lobby too */}
        {coarse ? null : (
          <span aria-hidden="true" style={{ marginLeft: SP[1], padding: `0 ${SP[1]}px`, border: `${S.borderWidthPx}px solid ${C['ink-900']}`, borderRadius: S.radiusButtonPx, background: C['paper-0'], fontSize: T.scale.micro.sizePx }}>
            E
          </span>
        )}
      </button>
    ) : null;
  if (!open || hidden) return strip || gateBtn ? <>{strip}{gateBtn}</> : null;

  const phase = view?.ph ?? 'idle';
  const lobbyOpen = phase === 'idle' || phase === 'lobby';
  const canSetMode = st.inRoom && !!view && lobbyOpen;
  const people = view?.ps ?? [];
  const ready = read.mine?.[3] === 1;
  return (
    <>
      {strip}
      <div role="dialog" aria-modal="true" aria-labelledby="lcw-arena-title" data-testid="arena-lobby" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: SP[3], pointerEvents: 'auto', background: `${C['night-900']}66` }}>
        <div style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflowY: 'auto', background: C['paper-50'], border: `${S.borderWidthPx}px solid ${C['ink-900']}`, borderRadius: S.radiusCardPx, boxShadow: S.shadowDefault, padding: SP[4], display: 'flex', flexDirection: 'column', gap: SP[3], fontFamily: T.fonts.ui, color: C['ink-900'] }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: SP[2] }}>
            <h2 id="lcw-arena-title" style={{ margin: 0, fontSize: T.scale.h3.sizePx, lineHeight: `${T.scale.h3.lineHeightPx}px` }}>
              🏟️ {AR.title}
            </h2>
            {hasToken ? (
              <span data-testid="arena-trophies" style={{ fontWeight: 800, fontSize: T.scale.small.sizePx }}>
                {AR.trophies} 🏆 {trophies?.total ?? '…'}
              </span>
            ) : null}
            <button type="button" onClick={close} style={btn()} data-testid="arena-close">
              {AR.close}
            </button>
          </div>
          {st.lesson ? <p style={{ margin: 0 }}>{AR.inLesson}</p> : !st.inRoom || !view ? <p style={{ margin: 0 }} data-testid="arena-no-room">{AR.noRoom}</p> : null}
          {view ? (
            <>
              <section aria-label={AR.rules}>
                <div style={{ display: 'flex', gap: SP[2], flexWrap: 'wrap' }}>
                  {ARENA_RULES.map((r: ArenaRule) => (
                    <button key={r} type="button" data-testid={`arena-rule-${r}`} aria-pressed={view.rule === r} disabled={!lobbyOpen} onClick={() => act({ a: 'rule', r })} style={btn(view.rule === r, !lobbyOpen)}>
                      {ruleName(r)}
                    </button>
                  ))}
                </div>
                <p style={{ margin: `${SP[1]}px 0 0`, fontSize: T.scale.small.sizePx }}>{ruleHelpOf(view.rule)}</p>
                <p style={{ margin: `${SP[0]}px 0 0`, fontSize: T.scale.micro.sizePx, color: C['ink-500'] }}>{AR.roundLen(TUNING.arena.roundSec / 60)}</p>
              </section>
              {lobbyOpen ? (
                <section aria-label={AR.waiting}>
                  <h3 style={{ margin: `0 0 ${SP[1]}px`, fontSize: T.scale.body.sizePx }}>{AR.waiting}</h3>
                  {people.length === 0 ? <p style={{ margin: 0 }}>{AR.nobody}</p> : null}
                  <ul data-testid="arena-people" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: SP[1] }}>
                    {people.map((p) => (
                      <li key={p[0]} style={{ display: 'flex', justifyContent: 'space-between', padding: `${SP[1]}px ${SP[2]}px`, background: C['paper-0'], border: `${S.borderWidthPx}px solid ${C['ink-900']}`, borderRadius: S.radiusButtonPx }}>
                        <span style={{ fontWeight: 700 }}>
                          {p[1] || AR.you}
                          {p[0] === me ? ` (${AR.you})` : ''}
                        </span>
                        <span style={{ fontWeight: 800, color: p[3] ? C['leaf-d'] : C['ink-500'] }}>{p[3] ? `✓ ${AR.ready}` : AR.notReady}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : (
                <section aria-label={AR.teams} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: SP[2] }} data-testid="arena-teams">
                  {(['a', 'b'] as const).map((t) => (
                    <div key={t} style={{ background: C[TEAM_FILL[t]], border: `${S.borderWidthPx}px solid ${C['ink-900']}`, borderRadius: S.radiusButtonPx, padding: SP[2] }}>
                      <div style={{ fontWeight: 800 }}>{teamName(t)}</div>
                      {people.filter((p) => p[2] === t).map((p) => (
                        <div key={p[0]}>{p[1] || AR.you}{p[0] === me ? ` (${AR.you})` : ''}</div>
                      ))}
                    </div>
                  ))}
                </section>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: SP[2], flexWrap: 'wrap' }}>
                {lobbyOpen || phase === 'count' ? (
                  <button type="button" data-testid="arena-ready" aria-pressed={ready} disabled={st.mode === 'off'} onClick={() => act({ a: 'ready', on: !ready })} style={btn(ready, st.mode === 'off')}>
                    {ready ? AR.cancelReady : AR.imReady}
                  </button>
                ) : null}
                <span data-testid="arena-status" style={{ fontSize: T.scale.small.sizePx }}>
                  {st.mode === 'off' ? AR.pvpOffNote : phase === 'count' ? AR.startsIn(read.startsInS) : lobbyOpen ? AR.needTwo(TUNING.arena.minPlayers) : ''}
                </span>
              </div>
              <section aria-label={AR.pvpTitle}>
                <h3 style={{ margin: `0 0 ${SP[1]}px`, fontSize: T.scale.small.sizePx }}>{AR.pvpTitle}</h3>
                <div style={{ display: 'flex', gap: SP[1], flexWrap: 'wrap' }} role="radiogroup" aria-label={AR.pvpTitle}>
                  {PVP_MODES.map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={st.mode === m} data-testid={`arena-pvp-${m}`} disabled={!canSetMode} onClick={() => setMode(m)} style={btn(st.mode === m, !canSetMode)}>
                      {pvpName(m)}
                    </button>
                  ))}
                </div>
              </section>
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** The round strip over the field: rule, clock, Sun : Sky, my hearts; the countdown before; the result after. */
export function ArenaStrip({ view, team, hp, leftMs, startsInS }: { view: ArenaView; team: ArenaTeam; hp: number; leftMs: number; startsInS: number }): React.ReactElement {
  const res = view.ph === 'done' ? view.res : null;
  const line = res
    ? res.win === 'a' || res.win === 'b'
      ? `${AR.win(res.win)}${res.win === team && res.tro > 0 ? ` · ${AR.gotTrophies(res.tro)}` : ''}`
      : res.win === 'draw'
        ? AR.draw
        : AR.stopped
    : view.ph === 'count'
      ? AR.startsIn(startsInS)
      : clockText(leftMs);
  return (
    <div
      data-testid="arena-strip"
      data-hud-part="arena"
      style={{
        position: 'absolute',
        top: 'calc(var(--lcw-hud-top-b, 56px) + 8px)',
        left: '50%',
        transform: 'translateX(-50%)',
        display: 'flex',
        alignItems: 'center',
        gap: SP[2],
        padding: `${SP[1]}px ${SP[3]}px`,
        background: C['night-900'],
        color: C['paper-0'],
        border: `${S.borderWidthPx}px solid ${C[TEAM_FILL[team]]}`,
        borderRadius: S.radiusCardPx,
        fontFamily: T.fonts.ui,
        fontSize: T.scale.small.sizePx,
        fontWeight: 800,
        pointerEvents: 'none',
        whiteSpace: 'nowrap'
      }}
    >
      <span>{ruleName(view.rule)}</span>
      <span style={{ background: C[TEAM_FILL.a], color: C['ink-900'], borderRadius: S.radiusButtonPx, padding: `0 ${SP[1]}px` }} aria-label={teamName('a')}>
        ☀ {view.sc[0]}
      </span>
      <span data-testid="arena-clock" style={{ fontSize: T.scale.body.sizePx }}>{line}</span>
      <span style={{ background: C[TEAM_FILL.b], color: C['ink-900'], borderRadius: S.radiusButtonPx, padding: `0 ${SP[1]}px` }} aria-label={teamName('b')}>
        {view.sc[1]} ☁
      </span>
      <span style={{ color: C[TEAM_FILL[team]] }}>{teamName(team)}</span>
      {view.ph === 'round' ? (
        <span style={{ color: C.danger }}>
          <Hearts hp={hp} />
        </span>
      ) : null}
    </div>
  );
}
