import { describe, expect, it } from 'vitest';
import {
  ArenaCore,
  RoomCore,
  TUNING,
  arenaBase,
  arenaSkillDamage,
  arenaSwingDamage,
  arenaTrophies,
  assignTeams,
  hitVerdict,
  type VoiceSkill
} from '../index.js';

/** A stand-in for @lcw/converse recognizeVoiceSkill (sim-core does not import converse): verb first, grade by length. */
const recognize = (text: string): VoiceSkill | null => {
  const w = text.toLowerCase().replace(/[^a-z ]/g, '').split(' ').filter(Boolean);
  if (!w.length || !TUNING.combat.voiceSkillVerbs.includes(w[0]!)) return null;
  return { verb: w[0]!, grade: w.includes('so') ? 'sentence' : w.length > 1 ? 'phrase' : 'word' };
};

const A = TUNING.arena;
const RS = A.roundSec * 1000;
const CD = A.countdownSec * 1000;

/** two (or more) seated children in a family room with an arena, standing 2 m apart at the field */
function room(n = 2, opts: { arena?: boolean; mode?: 'off' | 'arena_only' | 'on' } = {}) {
  const core = new RoomCore(8, TUNING.multi, { arena: opts.arena ?? true, recognize });
  if (opts.mode) core.pvpMode = opts.mode;
  for (let i = 1; i <= n; i++) {
    core.join({ id: `s${i}`, key: `kid${i}`, name: `K${i}`, role: 'player', proto: 2 }, 0);
    core.receive(`s${i}`, JSON.stringify({ t: 'p', p: [A.field.x + i * 2, 1, A.field.z, 0, 0] }), 1);
  }
  core.takeOutbox();
  return core;
}
const send = (core: RoomCore, id: string, msg: unknown, now: number) => core.receive(id, JSON.stringify(msg), now);
const lastView = (core: RoomCore) => {
  const v = core.takeOutbox().map((f) => JSON.parse(f)).filter((f) => f.t === 'arena');
  return v[v.length - 1];
};
/** lobby → all ready → count → round; returns the round's start time */
function startRound(core: RoomCore, ids: string[], rule: 'team' | 'flag' | 'talk' = 'team', at = 1000): number {
  for (const id of ids) send(core, id, { t: 'ar', a: 'lobby' }, at);
  // a fresh room starts on `talk` (session decision 12-06); the others are chosen
  if (rule !== 'talk') send(core, ids[0]!, { t: 'ar', a: 'rule', r: rule }, at);
  for (const id of ids) send(core, id, { t: 'ar', a: 'ready', on: true }, at);
  expect(core.arena!.phase).toBe('count');
  core.tick(at + CD);
  expect(core.arena!.phase).toBe('round');
  core.takeOutbox();
  return at + CD;
}
/** puts two people on opposite teams by key (the shuffle is the seed's; tests pick the pair it dealt apart) */
function opponents(core: RoomCore): [string, string] {
  const es = [...core.arena!.entrants.values()];
  const a = es.find((e) => e.team === 'a')!;
  const b = es.find((e) => e.team === 'b')!;
  return [a.id, b.id];
}
const place = (core: RoomCore, id: string, x: number, z: number, now: number) => send(core, id, { t: 'p', p: [x, 1, z, 0, 1] }, now);

describe('arena numbers (docs/03 D9: PvP 50%, voice skills by grade)', () => {
  it('an arena swing is the practice sword at half damage; skills are 2 / 3 / 5 of 20', () => {
    expect(A.pvpDamageScale).toBe(0.5);
    expect(arenaSwingDamage()).toBe(TUNING.combat.weapons.wood_sword! * 0.5);
    expect(arenaSwingDamage()).toBe(1.5);
    expect([arenaSkillDamage('word'), arenaSkillDamage('phrase'), arenaSkillDamage('sentence')]).toEqual([2, 3, 5]);
    expect(A.roundSec).toBe(180);
  });

  it('teams: shuffled by the round seed, the same seed the same teams, sides differ by one at most', () => {
    for (const n of [2, 3, 4, 5, 8]) {
      const keys = Array.from({ length: n }, (_, i) => `p${i}`);
      const t = assignTeams(keys, 12345);
      expect(assignTeams([...keys].reverse(), 12345)).toEqual(t);
      const a = Object.values(t).filter((x) => x === 'a').length;
      expect(Math.abs(a - (n - a))).toBeLessThanOrEqual(1);
    }
    const seeds = new Set(Array.from({ length: 12 }, (_, s) => JSON.stringify(assignTeams(['p0', 'p1', 'p2', 'p3'], s))));
    expect(seeds.size).toBeGreaterThan(1);
  });

  it('trophies: every seated winner gets trophyWin; a pass friend and a teacher take none; a draw or a stop gives none', () => {
    const es = [
      { key: 'kid1', role: 'player', team: 'a' as const },
      { key: 'pass:g1', role: 'player', team: 'a' as const },
      { key: 'op:s:x', role: 'teacher', team: 'a' as const },
      { key: 'kid2', role: 'player', team: 'b' as const }
    ];
    expect(arenaTrophies('a', es)).toEqual({ kid1: A.trophyWin });
    expect(arenaTrophies('b', es)).toEqual({ kid2: A.trophyWin });
    expect(arenaTrophies('draw', es)).toEqual({});
    expect(arenaTrophies(null, es)).toEqual({});
  });
});

describe('arena round clock (3 minutes, server time only)', () => {
  it('lobby → all ready → 5 s countdown with teams → round → result after 180 s → lobby again', () => {
    const core = room(2);
    send(core, 's1', { t: 'ar', a: 'lobby' }, 1000);
    expect(lastView(core)).toMatchObject({ ph: 'lobby', rule: 'talk', ps: [['s1', 'K1', '', 0, 20, 0]] });
    send(core, 's2', { t: 'ar', a: 'lobby' }, 1100);
    send(core, 's1', { t: 'ar', a: 'ready', on: true }, 1200);
    expect(core.arena!.phase).toBe('lobby');
    send(core, 's2', { t: 'ar', a: 'ready', on: true }, 1300);
    const v = lastView(core);
    expect(v).toMatchObject({ ph: 'count', at: 1300 + CD, end: 1300 + CD + RS });
    expect(new Set(v.ps.map((p: unknown[]) => p[2]))).toEqual(new Set(['a', 'b']));
    // no key ever leaves the server
    expect(JSON.stringify(v)).not.toContain('kid');
    core.tick(1300 + CD - 1);
    expect(core.arena!.phase).toBe('count');
    core.tick(1300 + CD);
    expect(lastView(core)).toMatchObject({ ph: 'round' });
    expect(core.arena!.nextDeadline()).toBe(1300 + CD + RS);
    core.tick(1300 + CD + RS - 1);
    expect(core.arena!.phase).toBe('round');
    core.tick(1300 + CD + RS);
    expect(lastView(core)).toMatchObject({ ph: 'done', res: { win: 'draw', sc: [0, 0], tro: 0 } });
    expect(core.arena!.takeResults()).toEqual([{ round: 1300 + CD, rule: 'talk', result: { win: 'draw', score: [0, 0], trophies: {} } }]);
    core.tick(1300 + CD + RS + A.resultSec * 1000);
    expect(lastView(core)).toMatchObject({ ph: 'lobby', ps: [['s1', 'K1', '', 0, 20, 0], ['s2', 'K2', '', 0, 20, 0]] });
  });

  it('a rule change asks everyone again; one person alone never starts a round; a lesson room has no arena', () => {
    const core = room(2);
    send(core, 's1', { t: 'ar', a: 'lobby' }, 0);
    send(core, 's1', { t: 'ar', a: 'ready', on: true }, 0);
    expect(core.arena!.phase).toBe('lobby');
    send(core, 's2', { t: 'ar', a: 'lobby' }, 0);
    send(core, 's2', { t: 'ar', a: 'rule', r: 'flag' }, 0);
    expect(core.arena!.entrant('kid1')!.ready).toBe(false);
    expect(core.arena!.rule).toBe('flag');
    send(core, 's2', { t: 'ar', a: 'rule', r: 'chess' }, 0);
    expect(core.arena!.rule).toBe('flag');
    const lesson = room(2, { arena: false });
    expect(send(lesson, 's1', { t: 'ar', a: 'lobby' }, 0)).toEqual({ kind: 'none' });
    expect(lesson.arena).toBeNull();
    const r = lesson.join({ id: 's9', key: 'kid9', name: 'K9', role: 'student' }, 0);
    expect(r.ok && JSON.parse(r.hello).arena).toBeNull();
  });

  it('a whole team leaving the room stops the round: no winner, no trophies', () => {
    const core = room(2);
    const t0 = startRound(core, ['s1', 's2']);
    const [ida] = opponents(core);
    core.leave(ida, t0 + 10_000);
    expect(lastView(core)).toMatchObject({ ph: 'done', res: { win: null } });
    expect(core.arena!.takeResults()[0]!.result.trophies).toEqual({});
  });

  it('a refresh keeps the place in the round under the new socket id', () => {
    const core = room(2);
    const t0 = startRound(core, ['s1', 's2']);
    const team = core.arena!.entrant('kid1')!.team;
    const r = core.join({ id: 's1b', key: 'kid1', name: 'K1', role: 'player', proto: 2 }, t0 + 100);
    expect(r.ok && r.replaces).toBe('s1');
    expect(core.arena!.entrant('kid1')).toMatchObject({ id: 's1b', team, here: true });
    expect(r.ok && JSON.parse(r.hello).arena.ph).toBe('round');
  });
});

describe('team rule: falls score, half damage, nothing lost', () => {
  it('a swing takes 1.5 arena health (no gauge), 14 swings make a fall: the hitter team scores, full health at the base', () => {
    const core = room(2);
    const t0 = startRound(core, ['s1', 's2']);
    const [ida, idb] = opponents(core);
    let now = t0;
    let last: any = null;
    for (let i = 0; i < 14; i++) {
      now += Math.max(TUNING.multi.hitCooldownMs, TUNING.multi.hitTakenGapMs) + 10;
      const r = send(core, ida, { t: 'h', to: idb }, now);
      expect(r.kind).toBe('broadcast');
      last = JSON.parse((r as { frame: string }).frame);
    }
    expect(last).toMatchObject({ t: 'h', from: ida, to: idb, dmg: 1.5, hp: 20, fell: true });
    expect(core.arena!.score).toEqual([1, 0]);
    // the fallen child has restShieldMs without hits
    expect(send(core, ida, { t: 'h', to: idb }, now + 500)).toEqual({ kind: 'none' });
    expect(send(core, ida, { t: 'h', to: idb }, now + A.restShieldMs + 1).kind).toBe('broadcast');
    core.tick(t0 + RS);
    const res = core.arena!.takeResults()[0]!.result;
    expect(res.win).toBe('a');
    expect(res.trophies).toEqual({ [core.arena!.entrants.get('kid1')!.team === 'a' ? 'kid1' : 'kid2']: A.trophyWin });
  });

  it('no friendly hits, and nobody outside the round reaches a player in it', () => {
    const core = room(3);
    send(core, 's3', { t: 'ar', a: 'lobby' }, 0); // s3 waits in the lobby but stays out
    send(core, 's3', { t: 'ar', a: 'leave' }, 0);
    const t0 = startRound(core, ['s1', 's2']);
    const [ida, idb] = opponents(core);
    expect(send(core, 's3', { t: 'h', to: ida }, t0 + 1000)).toEqual({ kind: 'none' });
    expect(send(core, ida, { t: 'h', to: 's3' }, t0 + 2000)).toEqual({ kind: 'none' });
    expect(hitVerdict('on', core.arena, 'kid1', 'kid1', 'swing', t0)).toBe('same_team');
    expect(send(core, ida, { t: 'h', to: idb }, t0 + 3000).kind).toBe('broadcast');
  });
});

describe('talk rule: only voice skills (docs/03 D9 "말로만 싸우기")', () => {
  it('swings are refused, skills land by grade with the 8 s cooldown and the reach between poses', () => {
    const core = room(2);
    const t0 = startRound(core, ['s1', 's2'], 'talk');
    const [ida, idb] = opponents(core);
    expect(send(core, ida, { t: 'h', to: idb }, t0 + 500)).toEqual({ kind: 'none' });
    const r = send(core, ida, { t: 'vs', to: idb, x: 'Freeze the big slime so that I can escape!' }, t0 + 1000);
    expect(JSON.parse((r as { frame: string }).frame)).toMatchObject({ t: 'vs', from: ida, to: idb, v: 'freeze', g: 'sentence', dmg: 5, hp: 15 });
    // cooldown
    expect(send(core, ida, { t: 'vs', to: idb, x: 'burn' }, t0 + 1000 + 7999)).toEqual({ kind: 'none' });
    expect(JSON.parse((send(core, ida, { t: 'vs', to: idb, x: 'burn' }, t0 + 9000) as { frame: string }).frame)).toMatchObject({ g: 'word', dmg: 2, hp: 13 });
    // not a skill word: nothing
    expect(send(core, idb, { t: 'vs', to: ida, x: 'hello there' }, t0 + 9000)).toEqual({ kind: 'none' });
    // heal on oneself
    expect(JSON.parse((send(core, idb, { t: 'vs', x: 'heal' }, t0 + 9100) as { frame: string }).frame)).toMatchObject({ v: 'heal', hp: 16 });
    // out of reach (9 m word + slack)
    place(core, ida, A.field.x - 12, A.field.z, t0 + 20_000);
    place(core, idb, A.field.x + 12, A.field.z, t0 + 20_000);
    expect(send(core, ida, { t: 'vs', to: idb, x: 'burn' }, t0 + 20_100)).toEqual({ kind: 'none' });
    // no recogniser, no skill
    const deaf = new RoomCore(8, TUNING.multi, { arena: true });
    deaf.join({ id: 'x', key: 'kx', name: 'X', role: 'player' }, 0);
    expect(deaf.receive('x', JSON.stringify({ t: 'vs', x: 'burn' }), 1)).toEqual({ kind: 'none' });
  });

  it('a skill outside a round reaches no player', () => {
    const core = room(2);
    expect(send(core, 's1', { t: 'vs', to: 's2', x: 'burn' }, 100)).toEqual({ kind: 'none' });
  });
});

describe('capture the flag', () => {
  it('take the other flag at its base, bring it home to score; a fall sends a carried flag back', () => {
    const core = room(2);
    const t0 = startRound(core, ['s1', 's2'], 'flag');
    const [ida, idb] = opponents(core);
    const bb = arenaBase('b');
    const ba = arenaBase('a');
    place(core, ida, bb.x + 1, bb.z, t0 + 1000);
    expect(core.arena!.carrier.b).toBe(core.arena!.entrants.get([...core.arena!.entrants.keys()].find((k) => core.arena!.entrants.get(k)!.id === ida)!)!.key);
    expect(lastView(core).fl).toEqual({ a: null, b: ida });
    place(core, ida, ba.x, ba.z + 2, t0 + 5000);
    expect(core.arena!.score).toEqual([1, 0]);
    expect(core.arena!.carrier.b).toBeNull();
    // falls do not score in the flag rule, but a fallen carrier drops the flag
    place(core, ida, bb.x, bb.z, t0 + 6000);
    expect(core.arena!.carrier.b).not.toBeNull();
    place(core, idb, bb.x + 1, bb.z, t0 + 6000);
    let now = t0 + 6000;
    for (let i = 0; i < 14; i++) send(core, idb, { t: 'h', to: ida }, (now += 510));
    expect(core.arena!.carrier.b).toBeNull();
    expect(core.arena!.score).toEqual([1, 0]);
  });
});

describe('PvP setting off / arena_only / on (docs/03 D9)', () => {
  it('arena_only: no hits outside a round, arena hits inside; off: no hits and no round starts', () => {
    const core = room(2, { mode: 'arena_only' });
    expect(send(core, 's1', { t: 'h', to: 's2' }, 100)).toEqual({ kind: 'none' });
    const t0 = startRound(core, ['s1', 's2']);
    const [ida, idb] = opponents(core);
    expect(JSON.parse((send(core, ida, { t: 'h', to: idb }, t0 + 100) as { frame: string }).frame)).toMatchObject({ dmg: 1.5 });
    const off = room(2, { mode: 'off' });
    expect(send(off, 's1', { t: 'h', to: 's2' }, 100)).toEqual({ kind: 'none' });
    for (const id of ['s1', 's2']) send(off, id, { t: 'ar', a: 'lobby' }, 0);
    for (const id of ['s1', 's2']) send(off, id, { t: 'ar', a: 'ready', on: true }, 0);
    expect(off.arena!.phase).toBe('lobby');
    // on: the everyday play fighting outside the arena stays as it was (R326: no dmg field, the gauge takes it)
    const on = room(2, { mode: 'on' });
    expect(JSON.parse((send(on, 's1', { t: 'h', to: 's2' }, 100) as { frame: string }).frame)).toEqual({ t: 'h', from: 's1', to: 's2', d: [1, 0] });
  });

  it('who sets it: a seated child or the teacher; not a pass friend; not in a lesson room; never mid-round', () => {
    const core = room(2);
    core.join({ id: 'g', key: 'pass:grant1', name: '', role: 'player' }, 0);
    core.takeOutbox();
    expect(send(core, 'g', { t: 'pvp', mode: 'off' }, 1)).toEqual({ kind: 'none' });
    // a room nobody changed: hits only inside an arena round (the product's point is talking; the guardian or teacher may turn free hits on)
    expect(core.pvpMode).toBe('arena_only');
    expect(send(core, 's1', { t: 'pvp', mode: 'on' }, 1)).toEqual({ kind: 'broadcast', frame: JSON.stringify({ t: 'pvp', on: true, mode: 'on' }), exceptSelf: false });
    expect(send(core, 's1', { t: 'pvp', mode: 'arena_only' }, 1)).toEqual({ kind: 'broadcast', frame: JSON.stringify({ t: 'pvp', on: false, mode: 'arena_only' }), exceptSelf: false });
    expect(core.pvp).toBe(false);
    const r = core.join({ id: 'n', key: 'kid7', name: 'N', role: 'player' }, 2);
    expect(r.ok && JSON.parse(r.hello)).toMatchObject({ pvp: false, pvpMode: 'arena_only' });
    const t0 = startRound(core, ['s1', 's2']);
    expect(send(core, 's1', { t: 'pvp', mode: 'off' }, t0 + 1)).toMatchObject({ kind: 'reply' });
    expect(core.pvpMode).toBe('arena_only');
    const lesson = room(2, { arena: false });
    expect(send(lesson, 's1', { t: 'pvp', mode: 'off' }, 1)).toEqual({ kind: 'none' });
    lesson.join({ id: 't', key: 'op:s:1', name: 'T', role: 'teacher' }, 0);
    expect(send(lesson, 't', { t: 'pvp', on: false }, 1)).toEqual({ kind: 'broadcast', frame: JSON.stringify({ t: 'pvp', on: false, mode: 'off' }), exceptSelf: false });
  });
});

describe('arena storage (Durable Object hibernation)', () => {
  it('save → load gives the same round', () => {
    const core = room(2);
    const t0 = startRound(core, ['s1', 's2']);
    const [ida, idb] = opponents(core);
    send(core, ida, { t: 'h', to: idb }, t0 + 100);
    const back = ArenaCore.load(JSON.parse(JSON.stringify(core.arena!.save())));
    expect(back.view(t0 + 200)).toEqual(core.arena!.view(t0 + 200));
    expect(ArenaCore.load({ v: 9 }).phase).toBe('idle');
    expect(ArenaCore.load(null).phase).toBe('idle');
  });
});
