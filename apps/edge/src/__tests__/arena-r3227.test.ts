import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TUNING } from '@lcw/sim-core';
import { PlatformDO, type LcwEnv } from '../platform.js';
import { ROOM_HEADERS, WorldRoomDO, roomSkillOf, type ArenaAward } from '../room.js';
import { fakeDurableStorage } from './fake-do.js';

const TOKEN = 'op-token-0123456789abcdef';
const op = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const anon = { 'content-type': 'application/json' };
const A = TUNING.arena;

function platform() {
  return new PlatformDO({ storage: fakeDurableStorage() }, { PLATFORM: undefined as never, LCW_OPERATOR_TOKEN: TOKEN } as LcwEnv);
}
async function call(p: PlatformDO, method: string, path: string, body?: unknown, headers: Record<string, string> = op) {
  const res = await p.fetch(new Request(`https://x${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: (await res.json()) as any };
}
/** a linked child (guardian consent, device code, link): the device bearer */
async function linked(p: PlatformDO, kid: string, fam: string, nickname: string) {
  await call(p, 'POST', '/v1/admin/players', { family_id: fam, guardian_id: `g-${fam}`, player_id: kid, nickname, birth_year: 2016, level: 'L1' });
  const inv = await call(p, 'POST', '/v1/admin/family-invites', { player_id: kid });
  const sess = await call(p, 'POST', '/v1/family/session', { invite: inv.body.invite_path.split('#k=')[1] }, anon);
  const g = { authorization: `Bearer ${sess.body.guardian_token}`, 'content-type': 'application/json' };
  await call(p, 'POST', '/v1/family/service-consent', { granted: true }, g);
  await call(p, 'POST', '/v1/admin/seats', { payer_guardian_id: `g-${fam}`, plan: 'solo', term: 'month', player_ids: [kid] });
  const code = await call(p, 'POST', `/v1/family/children/${kid}/device-code`, {}, g);
  const link = await call(p, 'POST', '/v1/device/link', { code: code.body.code, label: 't' }, anon);
  return { authorization: `Bearer ${link.body.device_token}`, 'content-type': 'application/json' };
}
const award = (p: PlatformDO, sent: unknown[]): ArenaAward => async (body) => {
  sent.push(body);
  const res = await p.fetch(new Request('https://platform/internal/arena-result', { method: 'POST', headers: { 'x-lcw-internal': 'arena', 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  if (!res.ok) throw new Error(String(res.status));
};

class FakeWs {
  sent: string[] = [];
  closed: { code: number; reason: string } | null = null;
  att: unknown = null;
  tags: string[] = [];
  send(d: string) {
    if (this.closed) throw new Error('closed');
    this.sent.push(d);
  }
  close(code: number, reason: string) {
    this.closed = { code, reason };
  }
  serializeAttachment(v: unknown) {
    this.att = structuredClone(v);
  }
  deserializeAttachment() {
    return this.att;
  }
  frames(): any[] {
    return this.sent.map((s) => JSON.parse(s));
  }
  arena(): any {
    const f = this.frames().filter((x) => x.t === 'arena' || (x.t === 'hello' && x.arena));
    const last = f[f.length - 1];
    return last?.t === 'hello' ? last.arena : last;
  }
}
class KvState {
  sockets: FakeWs[] = [];
  kv = new Map<string, unknown>();
  alarms: number[] = [];
  storage = {
    get: async (k: string) => structuredClone(this.kv.get(k)),
    put: async (k: string, v: unknown) => void this.kv.set(k, structuredClone(v)),
    setAlarm: async (at: number) => void this.alarms.push(at)
  };
  acceptWebSocket(ws: FakeWs, tags: string[] = []) {
    ws.tags = tags;
    this.sockets.push(ws);
  }
  getWebSockets(tag?: string) {
    return this.sockets.filter((w) => !w.closed && (!tag || w.tags.includes(tag)));
  }
}

let lastServer: FakeWs | null = null;
beforeEach(() => {
  (globalThis as any).WebSocketPair = class {
    0: FakeWs;
    1: FakeWs;
    constructor() {
      this[0] = new FakeWs();
      this[1] = new FakeWs();
      lastServer = this[1];
    }
  };
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-06T03:00:00Z'));
});
afterEach(() => {
  delete (globalThis as any).WebSocketPair;
  vi.useRealTimers();
});

async function join(room: WorldRoomDO, key: string, role = 'player', roomName = 'family-fam-a') {
  const headers = new Headers({ upgrade: 'websocket', [ROOM_HEADERS.room]: roomName, [ROOM_HEADERS.key]: key, [ROOM_HEADERS.name]: key, [ROOM_HEADERS.role]: role, [ROOM_HEADERS.proto]: '2' });
  await room.fetch(new Request('https://room/r', { headers })).catch(() => undefined);
  return lastServer!;
}
const msg = async (room: WorldRoomDO, ws: FakeWs, m: unknown) => {
  await room.webSocketMessage(ws as never, JSON.stringify(m));
  await Promise.resolve();
};
const youOf = (ws: FakeWs): string => ws.frames().find((f) => f.t === 'hello').you;

/** both children at the field, in the lobby, ready, through the countdown: the round runs */
async function startRound(room: WorldRoomDO, a: FakeWs, b: FakeWs, rule = 'team') {
  await msg(room, a, { t: 'p', p: [A.field.x - 1, 1, A.field.z, 0, 0] });
  await msg(room, b, { t: 'p', p: [A.field.x + 1, 1, A.field.z, 0, 0] });
  await msg(room, a, { t: 'ar', a: 'lobby' });
  await msg(room, b, { t: 'ar', a: 'lobby' });
  if (rule !== 'talk') await msg(room, a, { t: 'ar', a: 'rule', r: rule });
  await msg(room, a, { t: 'ar', a: 'ready', on: true });
  await msg(room, b, { t: 'ar', a: 'ready', on: true });
  expect(a.arena()).toMatchObject({ ph: 'count' });
  vi.advanceTimersByTime(A.countdownSec * 1000);
  await room.alarm();
  expect(a.arena()).toMatchObject({ ph: 'round' });
}

describe('WorldRoomDO arena (R3227 docs/03 D9, G13)', () => {
  it('a full round in a family room: the alarm runs the clock, the winner gets trophies from the server, the loser none', async () => {
    const p = platform();
    const da = await linked(p, 'kid-a', 'fam-a', 'Oreo');
    const db = await linked(p, 'kid-b', 'fam-a', 'Mint');
    const state = new KvState();
    const sent: unknown[] = [];
    const room = new WorldRoomDO(state as never, {}, award(p, sent));
    const coinsBefore = [(await call(p, 'GET', '/v1/shop', undefined, da)).body.coins_total, (await call(p, 'GET', '/v1/shop', undefined, db)).body.coins_total];
    const a = await join(room, 'kid-a');
    const b = await join(room, 'kid-b');
    expect(a.frames()[0]).toMatchObject({ t: 'hello', pvpMode: 'arena_only', arena: { ph: 'idle' } });
    await startRound(room, a, b);
    // the count set an alarm for the round's start, the round one for its end
    const round = a.arena();
    expect(state.alarms).toContain(round.at);
    expect(state.alarms).toContain(round.end);
    // teams were dealt apart; whoever is on team a hits until the other falls
    const team = Object.fromEntries(round.ps.map((x: any[]) => [x[0], x[2]]));
    const [hitter, target] = team[youOf(a)] === 'a' ? [a, b] : [b, a];
    for (let i = 0; i < 14; i++) {
      vi.advanceTimersByTime(TUNING.multi.hitTakenGapMs + 20);
      await msg(room, hitter, { t: 'h', to: youOf(target) });
    }
    const hits = target.frames().filter((f) => f.t === 'h');
    expect(hits).toHaveLength(14);
    expect(hits[0]).toMatchObject({ dmg: 1.5, hp: 18.5 });
    expect(hits[13]).toMatchObject({ fell: true, hp: 20 });
    expect(target.arena().sc).toEqual([1, 0]);
    // 3 minutes later the alarm ends it; the winners go to the platform once
    vi.advanceTimersByTime(A.roundSec * 1000);
    await room.alarm();
    await vi.runOnlyPendingTimersAsync();
    expect(a.arena()).toMatchObject({ ph: 'done', res: { win: 'a', sc: [1, 0], tro: A.trophyWin } });
    const winnerKey = hitter === a ? 'kid-a' : 'kid-b';
    expect(sent).toEqual([{ room: 'family-fam-a', round: round.at, rule: 'team', winners: [winnerKey] }]);
    const ta = await call(p, 'GET', '/v1/arena/trophies', undefined, da);
    const tb = await call(p, 'GET', '/v1/arena/trophies', undefined, db);
    const [won, lost] = hitter === a ? [ta, tb] : [tb, ta];
    expect(won.body).toEqual({ total: A.trophyWin, today: A.trophyWin, day_cap: A.serverCaps.dailyTrophies, wins: 1 });
    expect(lost.body).toMatchObject({ total: 0, wins: 0 });
    // no coins moved either way (a fall costs nothing, a trophy is a score)
    expect([(await call(p, 'GET', '/v1/shop', undefined, da)).body.coins_total, (await call(p, 'GET', '/v1/shop', undefined, db)).body.coins_total]).toEqual(coinsBefore);
    // the result shows resultSec, then the lobby opens again
    vi.advanceTimersByTime(A.resultSec * 1000);
    await room.alarm();
    expect(a.arena()).toMatchObject({ ph: 'lobby' });
  });

  it('the round survives the room sleeping: a woken object reads it from storage and goes on', async () => {
    const state = new KvState();
    const room = new WorldRoomDO(state as never, {});
    const a = await join(room, 'kid-a');
    const b = await join(room, 'kid-b');
    await startRound(room, a, b, 'talk');
    expect(state.kv.get('arena')).toMatchObject({ phase: 'round', rule: 'talk' });
    const woke = new WorldRoomDO(state as never, {});
    const ida = youOf(a);
    const idb = youOf(b);
    // talk rule: a swing does nothing, a skill sentence lands half damage (the room matched the words itself)
    await msg(woke, a, { t: 'h', to: idb });
    expect(b.frames().filter((f) => f.t === 'h')).toHaveLength(0);
    await msg(woke, a, { t: 'vs', to: idb, x: 'Freeze the big slime so that I can escape!' });
    expect(b.frames().find((f) => f.t === 'vs')).toMatchObject({ from: ida, to: idb, v: 'freeze', g: 'sentence', dmg: 5, hp: 15 });
    expect(roomSkillOf('Freeze!')).toEqual({ verb: 'freeze', grade: 'word' });
  });

  it('a lesson room has no arena (no damage in lessons) and a child cannot switch the setting there', async () => {
    const room = new WorldRoomDO(new KvState() as never, {});
    const k = await join(room, 'kid-a', 'student', 'lesson-l1');
    expect(k.frames()[0]).toMatchObject({ t: 'hello', arena: null });
    await msg(room, k, { t: 'ar', a: 'lobby' });
    await msg(room, k, { t: 'pvp', mode: 'off' });
    expect(k.frames().filter((f) => f.t === 'arena' || f.t === 'pvp')).toHaveLength(0);
  });

  it('the PvP setting a child picks in a family room outlives the room emptying (arena_only)', async () => {
    const state = new KvState();
    const room = new WorldRoomDO(state as never, {});
    const a = await join(room, 'kid-a');
    await msg(room, a, { t: 'pvp', mode: 'arena_only' });
    expect(a.frames().find((f) => f.t === 'pvp')).toEqual({ t: 'pvp', on: false, mode: 'arena_only' });
    expect(state.kv.get('pvpMode')).toBe('arena_only');
    const empty = new KvState();
    empty.kv = state.kv;
    const fresh = new WorldRoomDO(empty as never, {});
    expect((await join(fresh, 'kid-b')).frames()[0]).toMatchObject({ pvp: false, pvpMode: 'arena_only' });
    // a friend on a guest pass cannot change it
    const g = await join(fresh, 'pass:grant-1');
    await msg(fresh, g, { t: 'pvp', mode: 'on' });
    expect(state.kv.get('pvpMode')).toBe('arena_only');
  });
});

describe('arena trophies on the platform (apps/edge/src/arena.ts)', () => {
  const result = (p: PlatformDO, body: unknown, internal = 'arena') =>
    p.fetch(new Request('https://platform/internal/arena-result', { method: 'POST', headers: { 'x-lcw-internal': internal, 'content-type': 'application/json' }, body: JSON.stringify(body) }));

  it('once per round, capped per KST day, only for children of that family room; outsiders cannot post', async () => {
    const p = platform();
    const da = await linked(p, 'kid-a', 'fam-a', 'Oreo');
    await linked(p, 'kid-x', 'fam-x', 'Other');
    const r1 = await result(p, { room: 'family-fam-a', round: 1000, rule: 'team', winners: ['kid-a', 'kid-x', 'nobody'] });
    expect(await r1.json()).toEqual({ ok: true, awarded: [{ player: 'kid-a', points: A.trophyWin }] });
    // the same round again: nothing twice
    expect(await (await result(p, { room: 'family-fam-a', round: 1000, rule: 'team', winners: ['kid-a'] })).json()).toEqual({ ok: true, awarded: [{ player: 'kid-a', points: 0, repeated: true }] });
    for (let i = 2; i <= 15; i++) await result(p, { room: 'family-fam-a', round: i * 1000, rule: 'flag', winners: ['kid-a'] });
    expect((await call(p, 'GET', '/v1/arena/trophies', undefined, da)).body).toMatchObject({ total: A.serverCaps.dailyTrophies, today: A.serverCaps.dailyTrophies, wins: 15 });
    // the next KST day has room again
    vi.setSystemTime(new Date('2026-12-07T03:00:00Z'));
    await result(p, { room: 'family-fam-a', round: 99_000, rule: 'talk', winners: ['kid-a'] });
    expect((await call(p, 'GET', '/v1/arena/trophies', undefined, da)).body).toMatchObject({ total: A.serverCaps.dailyTrophies + A.trophyWin, today: A.trophyWin });
    // a lesson room or a bad body writes nothing; the route is internal only
    expect(await (await result(p, { room: 'lesson-l1', round: 5, rule: 'team', winners: ['kid-a'] })).json()).toEqual({ ok: true, awarded: [] });
    expect((await result(p, { room: 'family-fam-a', round: 5, rule: 'chess', winners: [] })).status).toBe(400);
    expect((await result(p, { room: 'family-fam-a', round: 6, rule: 'team', winners: ['kid-a'] }, 'cron')).status).toBe(403);
    // a guest sees nothing (operator-only answer), and the screen cannot write trophies
    expect((await call(p, 'GET', '/v1/arena/trophies', undefined, anon)).status).toBe(401);
    expect((await call(p, 'POST', '/v1/arena/trophies', { total: 999 }, da)).status).toBe(401);
  });
});
