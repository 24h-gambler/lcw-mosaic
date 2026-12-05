import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PVP_DEFAULT_MODE, RoomCore, TUNING, type ArenaView, type VoiceSkill } from '@lcw/sim-core';
import { recognizeVoiceSkill } from '@lcw/converse';
import { COLOR_TOKENS } from '@lcw/ui';
import { RoomClient, parseArenaView, type RoomSink } from '../room-client.js';
import { ArenaScreen, ArenaStrip, arenaRead, clockText } from '../ArenaLayer.js';
import type { ArenaScreenState } from '../api.js';
import { fetchTrophies } from '../../frame/api.js';
import { ARENA_STRINGS_EN } from '../arena-strings.js';

class FakeSocket {
  readyState = 1;
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  send(d: string) {
    this.sent.push(d);
  }
  close() {
    this.readyState = 3;
  }
  frame(f: unknown) {
    this.onmessage?.({ data: typeof f === 'string' ? f : JSON.stringify(f) });
  }
}
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function client() {
  const log: unknown[] = [];
  const sink: RoomSink = {
    hello: () => undefined,
    join: () => undefined,
    leave: () => undefined,
    pose: () => undefined,
    emote: () => undefined,
    full: () => undefined,
    reset: () => undefined,
    hit: (from, to, d, arena) => log.push({ hit: [from, to, d, arena ?? null] }),
    pvp: (on) => log.push({ pvp: on }),
    pvpMode: (m) => log.push({ mode: m }),
    arena: (v) => log.push({ arena: v }),
    skill: (sk) => log.push({ skill: sk })
  };
  const sockets: FakeSocket[] = [];
  const c = new RoomClient({
    token: () => 'k'.repeat(40),
    source: { pose: () => [0, 0, 0, 0, 0] },
    sink,
    base: 'https://lcw.test',
    fetchImpl: (async () => new Response(JSON.stringify({ ticket: 't'.repeat(48), room: 'family-f', connect: '/v1/room/connect' }))) as unknown as typeof fetch,
    socket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => Date.now()
  });
  return { c, sockets, log };
}

/** a real room core (the same rules the Durable Object runs) wired to two fake sockets through RoomClient's frames */
const skillOf = (t: string): VoiceSkill | null => {
  const m = recognizeVoiceSkill(t);
  return m.matched && m.verb && m.grade ? { verb: m.verb, grade: m.grade } : null;
};

describe('room client arena frames (R3227 docs/19 §10)', () => {
  it('reads the arena and the setting from hello, the view and the arena hit; sends lobby, ready, rule, setting and skill words', async () => {
    const { c, sockets, log } = client();
    c.start();
    await flush();
    const ws = sockets[0]!;
    const core = new RoomCore(8, TUNING.multi, { arena: true, recognize: skillOf });
    const j = core.join({ id: 'me', key: 'kid-1', name: 'Juno', role: 'player' }, 0);
    core.join({ id: 'you', key: 'kid-2', name: 'Mint', role: 'player' }, 0);
    ws.frame(j.ok ? j.hello : '');
    expect(PVP_DEFAULT_MODE).toBe('arena_only');
    expect(log).toContainEqual({ mode: PVP_DEFAULT_MODE });
    expect(log).toContainEqual({ arena: expect.objectContaining({ ph: 'idle', rule: 'talk' }) });
    // what the lobby sends is what the room reads
    expect(c.arena({ a: 'lobby' })).toBe(true);
    expect(c.arena({ a: 'rule', r: 'flag' })).toBe(true);
    expect(c.arena({ a: 'ready', on: true })).toBe(true);
    expect(c.setPvpMode('on')).toBe(true);
    expect(c.skill('you', 'Burn the slime '.repeat(30))).toBe(true);
    const sent = ws.sent.filter((s) => s !== 'ping').map((s) => JSON.parse(s));
    expect(sent.slice(-5)).toEqual([
      { t: 'ar', a: 'lobby' },
      { t: 'ar', a: 'rule', r: 'flag' },
      { t: 'ar', a: 'ready', on: true },
      { t: 'pvp', mode: 'on' },
      { t: 'vs', to: 'you', x: 'Burn the slime '.repeat(30).slice(0, 160) }
    ]);
    for (const m of sent.slice(-5)) core.receive('me', JSON.stringify(m), 10);
    expect(core.arena!.rule).toBe('flag');
    expect(core.pvpMode).toBe('on');
    // the room's frames come back through the sink
    for (const f of core.takeOutbox()) ws.frame(f);
    ws.frame({ t: 'pvp', on: false, mode: 'arena_only' });
    ws.frame({ t: 'h', from: 'you', to: 'me', d: [1, 0], dmg: 1.5, hp: 18.5 });
    ws.frame({ t: 'h', from: 'you', to: 'me', d: [1, 0] });
    ws.frame({ t: 'vs', from: 'you', to: 'me', v: 'freeze', g: 'sentence', dmg: 5, hp: 13.5, fell: false });
    expect(log).toContainEqual({ mode: 'arena_only' });
    expect(log).toContainEqual({ arena: expect.objectContaining({ ph: 'lobby', rule: 'flag', ps: [['me', 'Juno', '', 1, 20, 0]] }) });
    expect(log).toContainEqual({ hit: ['you', 'me', [1, 0], { dmg: 1.5, hp: 18.5, fell: false }] });
    // an everyday hit (no dmg) stays the gauges' as before (R326)
    expect(log).toContainEqual({ hit: ['you', 'me', [1, 0], null] });
    expect(log).toContainEqual({ skill: { from: 'you', to: 'me', verb: 'freeze', grade: 'sentence', dmg: 5, hp: 13.5, fell: false } });
    // an older room (no mode field) still reads as on / off
    ws.frame({ t: 'pvp', on: false });
    expect(log[log.length - 1]).toEqual({ mode: 'off' });
  });

  it('a malformed arena frame is no view', () => {
    expect(parseArenaView({ ph: 'round', rule: 'chess', ps: [], sc: [0, 0] })).toBeNull();
    expect(parseArenaView({ ph: 'party', rule: 'team', ps: [], sc: [0, 0] })).toBeNull();
    expect(parseArenaView(null)).toBeNull();
  });
});

const view = (over: Partial<ArenaView> = {}): ArenaView => ({ ph: 'lobby', rule: 'team', at: 0, end: 0, now: 0, sc: [0, 0], fl: { a: null, b: null }, ps: [], res: null, ...over });
const state = (over: Partial<ArenaScreenState> = {}): ArenaScreenState => ({ inRoom: true, me: 'me', mode: 'on', view: view(), skewMs: 0, hp: 20, lesson: false, ...over });
const noop = () => true;
const screen = (st: ArenaScreenState, more: Partial<Parameters<typeof ArenaScreen>[0]> = {}) =>
  renderToStaticMarkup(<ArenaScreen st={st} now={1000} near={false} open hidden={false} hasToken trophies={{ total: 12, today: 3, day_cap: 30, wins: 4 }} act={noop} setMode={noop} onOpen={() => undefined} onClose={() => undefined} {...more} />);

describe('G13 arena lobby (docs/08 8.6: teams, rules, ready)', () => {
  it('the lobby shows the three rules, who waits and who is ready, my ready switch, the setting and my trophies', () => {
    const html = screen(state({ view: view({ ps: [['me', 'Juno', '', 1, 20, 0], ['you', 'Mint', '', 0, 20, 0]] }) }));
    for (const r of ['team', 'flag', 'talk']) expect(html).toContain(`data-testid="arena-rule-${r}"`);
    expect(html).toContain(ARENA_STRINGS_EN.rule.team);
    expect(html).toContain(ARENA_STRINGS_EN.ruleHelp.team);
    expect(html).toContain('Juno (you)');
    expect(html).toContain(`✓ ${ARENA_STRINGS_EN.ready}`);
    expect(html).toContain(ARENA_STRINGS_EN.notReady);
    expect(html).toContain(`aria-pressed="true"`);
    expect(html).toContain(ARENA_STRINGS_EN.cancelReady);
    for (const m of ['off', 'arena_only', 'on']) expect(html).toContain(`data-testid="arena-pvp-${m}"`);
    expect(html).toContain('🏆 12');
    // tokens only, no price, no deadline words on a child screen (AGENTS 4.9)
    expect(html).not.toMatch(/₩|원|price|pay|expire|until/i);
    expect(html).toContain(COLOR_TOKENS['paper-50']);
  });

  it('during the countdown the two teams and the start; play fighting off says no round can start', () => {
    const html = screen(state({ view: view({ ph: 'count', at: 4000, ps: [['me', 'Juno', 'a', 1, 20, 0], ['you', 'Mint', 'b', 1, 20, 0]] }) }));
    expect(html).toContain('data-testid="arena-teams"');
    expect(html).toContain(ARENA_STRINGS_EN.team.a);
    expect(html).toContain(ARENA_STRINGS_EN.team.b);
    expect(html).toContain(ARENA_STRINGS_EN.startsIn(3));
    expect(screen(state({ mode: 'off' }))).toContain(ARENA_STRINGS_EN.pvpOffNote);
  });

  it('no room (alone, a guest) says where the arena opens; the gate button shows only near the gate and closed', () => {
    expect(screen(state({ inRoom: false, view: null }))).toContain('data-testid="arena-no-room"');
    expect(screen(state(), { open: false, near: true })).toContain('data-testid="arena-gate"');
    expect(screen(state(), { open: false, near: false })).toBe('');
    expect(screen(state(), { open: true, near: true, hidden: true })).toBe('');
  });

  it('the round strip: rule, clock, Sun : Sky, my hearts; the result with the trophies for my winning team', () => {
    const v = view({ ph: 'round', rule: 'flag', at: 0, end: 125_000, now: 0, sc: [2, 1], ps: [['me', 'Juno', 'a', 1, 13, 1]] });
    const r = arenaRead(v, 'me', 0, 0);
    expect(r).toMatchObject({ team: 'a', leftMs: 125_000 });
    const html = renderToStaticMarkup(<ArenaStrip view={v} team="a" hp={13} leftMs={r.leftMs} startsInS={0} />);
    expect(html).toContain('2:05');
    expect(html).toContain('☀ 2');
    expect(html).toContain('1 ☁');
    expect(html).toContain('♥♥♥♥♥♥♡');
    const done = renderToStaticMarkup(<ArenaStrip view={{ ...v, ph: 'done', res: { win: 'a', sc: [2, 1], tro: 3 } }} team="a" hp={20} leftMs={0} startsInS={0} />);
    expect(done).toContain(ARENA_STRINGS_EN.win('a'));
    expect(done).not.toContain('Sun team · 해 팀 wins');
    expect(done).toContain(ARENA_STRINGS_EN.gotTrophies(3));
    expect(clockText(180_000)).toBe('3:00');
    expect(clockText(-5)).toBe('0:00');
  });

  it('the lobby buttons ask the room: rule, ready, setting, close (the screen decides nothing itself)', () => {
    // ArenaScreen has no hooks: walk the element tree it returns and press the buttons by their test ids
    const find = (n: unknown, id: string): { onClick?: () => void; disabled?: boolean } | null => {
      if (!n || typeof n !== 'object') return null;
      if (Array.isArray(n)) {
        for (const c of n) {
          const f = find(c, id);
          if (f) return f;
        }
        return null;
      }
      const el = n as { type?: unknown; props?: Record<string, unknown> };
      if (typeof el.type === 'function') return find((el.type as (p: unknown) => unknown)(el.props), id);
      if (el.props?.['data-testid'] === id) return el.props as { onClick?: () => void; disabled?: boolean };
      return find(el.props?.children, id);
    };
    const acts: unknown[] = [];
    const modes: unknown[] = [];
    let closed = 0;
    const tree = ArenaScreen({ st: state({ view: view({ ps: [['me', 'Juno', '', 0, 20, 0]] }) }), now: 0, near: false, open: true, hidden: false, hasToken: true, trophies: null, act: (a) => (acts.push(a), true), setMode: (m) => (modes.push(m), true), onOpen: () => undefined, onClose: () => closed++ });
    find(tree, 'arena-rule-flag')!.onClick!();
    find(tree, 'arena-ready')!.onClick!();
    find(tree, 'arena-pvp-arena_only')!.onClick!();
    find(tree, 'arena-close')!.onClick!();
    expect(acts).toEqual([{ a: 'rule', r: 'flag' }, { a: 'ready', on: true }]);
    expect(modes).toEqual(['arena_only']);
    expect(closed).toBe(1);
    // during a round the rules and the setting are locked
    const round = ArenaScreen({ st: state({ view: view({ ph: 'round', ps: [['me', 'Juno', 'a', 1, 20, 0]] }) }), now: 0, near: false, open: true, hidden: false, hasToken: true, trophies: null, act: () => true, setMode: () => true, onOpen: () => undefined, onClose: () => undefined });
    expect(find(round, 'arena-rule-team')!.disabled).toBe(true);
    expect(find(round, 'arena-pvp-off')!.disabled).toBe(true);
  });

  it('trophies are read from the server with the child token (never computed on screen)', async () => {
    const calls: string[] = [];
    const f = async (u: string, init?: RequestInit) => {
      calls.push(`${u} ${(init?.headers as Record<string, string>).authorization}`);
      return new Response(JSON.stringify({ total: 9, today: 3, day_cap: 30, wins: 3 }));
    };
    expect(await fetchTrophies({ kind: 'child', token: 'tok' }, f)).toEqual({ ok: true, data: { total: 9, today: 3, day_cap: 30, wins: 3 } });
    expect(calls).toEqual(['/v1/arena/trophies Bearer tok']);
    expect(await fetchTrophies({ kind: 'guest', token: null }, f)).toEqual({ ok: false, error: 'guest' });
  });
});
