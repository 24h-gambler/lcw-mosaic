/**
 * R3227 arena (docs/03 D9 "아레나: 3분 라운드, 팀전·깃발 뺏기·말로만 싸우기", docs/08 G13 아레나 대기실) and the room's
 * play-fighting setting (D9 PvP `off` · `arena_only` · `on`).
 *
 * `ArenaCore` is the round of one room: the lobby (who is in, who is ready, which rule), the countdown, the 3-minute
 * clock, the teams, the arena health of each player, the flags and the score, and the result. It is pure: the time
 * comes in as an argument (no Date, no Math.random; teams are shuffled by `hash2i` of the round's start), so the same
 * rules run in the room Durable Object (apps/edge/src/room.ts through sim-core `RoomCore`), in tests and on screen.
 *
 * Who is who: an entrant is a person (`key`: the player id the room seated, stable over a refresh), drawn on the wire
 * by their current socket id. Keys never leave the server (a view carries ids and names only).
 *
 * What it does NOT do: coins. A fall in the arena costs nothing (no gauge, no hospital fee: D9 "쓰러져도 잃는 것이
 * 없습니다"), and the trophy points of the winners are written by the platform (apps/edge/src/arena.ts) with a day cap
 * and one row per round, never from a client's number (AGENTS 4.7). Every number is in TUNING.arena.
 */
import { TUNING } from './tuning.js';
import { hash2i } from './town.js';
import type { VoiceGrade } from './combat.js';

export type ArenaRule = 'team' | 'flag' | 'talk';
export const ARENA_RULES: readonly ArenaRule[] = ['team', 'flag', 'talk'];
/** docs/03 D9 PvP: off = no hits between players, arena_only = only inside a running arena round, on = anywhere */
export type PvpMode = 'off' | 'arena_only' | 'on';
export const PVP_MODES: readonly PvpMode[] = ['off', 'arena_only', 'on'];
export type ArenaTeam = 'a' | 'b';
/** idle: nobody waits · lobby: people wait (G13) · count: all ready, teams shown · round: 3 minutes · done: result */
export type ArenaPhase = 'idle' | 'lobby' | 'count' | 'round' | 'done';

export function isArenaRule(v: unknown): v is ArenaRule {
  return typeof v === 'string' && (ARENA_RULES as readonly string[]).includes(v);
}
export function isPvpMode(v: unknown): v is PvpMode {
  return typeof v === 'string' && (PVP_MODES as readonly string[]).includes(v);
}

export interface ArenaPerson {
  id: string;
  key: string;
  name: string;
  /** room role: bots never enter, teachers may play (R2861①), trophies only go to player keys (arenaTrophyKeys) */
  role: string;
}

export interface ArenaEntrant extends ArenaPerson {
  ready: boolean;
  team: ArenaTeam | null;
  hp: number;
  falls: number;
  /** the person's socket is still in the room (a refresh rebinds the id) */
  here: boolean;
  shieldUntil: number;
  /** last voice skill (ms, server clock): the 8 s cooldown of docs/03 D9 */
  skillAt: number;
}

export interface ArenaResult {
  /** 'draw' on an equal score; null when the round was stopped (a whole team left) */
  win: ArenaTeam | 'draw' | null;
  score: [number, number];
  /** trophy points proposed per winning key (the server writes them, capped) */
  trophies: Record<string, number>;
}

/** What the room sends (`{"t":"arena",…}`): ids and names, never keys. */
export interface ArenaView {
  ph: ArenaPhase;
  rule: ArenaRule;
  /** round start (count: when it begins) and end (ms, server clock); `now` lets a screen count without a shared clock */
  at: number;
  end: number;
  now: number;
  sc: [number, number];
  /** the socket id carrying the flag of team a / b (null = at its base) */
  fl: { a: string | null; b: string | null };
  /** [id, name, team ('' = none yet), ready 0|1, hp, falls] */
  ps: Array<[string, string, ArenaTeam | '', 0 | 1, number, number]>;
  res: { win: ArenaTeam | 'draw' | null; sc: [number, number]; tro: number } | null;
}

/** The serialised round (Durable Object storage, survives hibernation). Server side only. */
export interface ArenaSaved {
  v: 1;
  phase: ArenaPhase;
  rule: ArenaRule;
  startsAt: number;
  endsAt: number;
  doneAt: number;
  score: [number, number];
  carrier: { a: string | null; b: string | null };
  entrants: ArenaEntrant[];
  result: ArenaResult | null;
}

const A = (): typeof TUNING.arena => TUNING.arena;

// ---- pure numbers

/** docs/03 D9 PvP 50%: one arena swing (everyone holds the same practice sword). */
export function arenaSwingDamage(): number {
  const t = A();
  return (TUNING.combat.weapons[t.swordWeapon] ?? 1) * t.pvpDamageScale;
}

/** A voice skill on a player: base × grade (1 / 1.5 / 2.5) × 50%, rounded half up (word 2, phrase 3, sentence 5). */
export function arenaSkillDamage(grade: VoiceGrade): number {
  const t = A();
  return Math.round(t.skillDamage * TUNING.combat.voiceSkillMultiplier[grade] * t.pvpDamageScale);
}

/** heal on oneself in the arena: healPct of the arena health × grade */
export function arenaSkillHeal(grade: VoiceGrade): number {
  return Math.round(((A().maxHp * TUNING.combat.voiceSkill.healPct) / 100) * TUNING.combat.voiceSkillMultiplier[grade] * 10) / 10;
}

/** How far a voice skill reaches a player (m): the skill's reach, ×1.5 for a sentence, plus the pose slack. */
export function arenaSkillReach(grade: VoiceGrade): number {
  return TUNING.combat.voiceSkill.reachM * (grade === 'sentence' ? 1.5 : 1) + A().skillSlackM;
}

/** The verbs that hurt another player; heal and shield act on the caster; jump, light, hide only show. */
export const ARENA_ATTACK_VERBS: readonly string[] = ['freeze', 'burn', 'push', 'pull', 'break', 'slow', 'call'];

/** Where a team's base stands (its flag, where its players appear). */
export function arenaBase(team: ArenaTeam): { x: number; z: number } {
  const f = A().field;
  return { x: f.x + (team === 'a' ? -f.baseDx : f.baseDx), z: f.z };
}

/** Inside the arena field (x, z in metres). */
export function inArenaField(x: number, z: number): boolean {
  const f = A().field;
  return Math.abs(x - f.x) <= f.halfX && Math.abs(z - f.z) <= f.halfZ;
}

/**
 * Teams for a round: the keys shuffled by the round's seed (hash2i, no Math.random), then dealt a, b, a, b … so the
 * two sides differ by one at most. Same keys + same seed = same teams.
 */
export function assignTeams(keys: readonly string[], seed: number): Record<string, ArenaTeam> {
  const sorted = [...keys].sort();
  const order = sorted.map((k, i) => ({ k, r: hash2i(seed | 0, i, k.length) })).sort((x, y) => x.r - y.r || (x.k < y.k ? -1 : 1));
  const out: Record<string, ArenaTeam> = {};
  order.forEach((o, i) => {
    out[o.k] = i % 2 === 0 ? 'a' : 'b';
  });
  return out;
}

/** The winning side for a score. */
export function arenaWinner(score: readonly [number, number]): ArenaTeam | 'draw' {
  return score[0] > score[1] ? 'a' : score[1] > score[0] ? 'b' : 'draw';
}

/**
 * Keys that may get trophies: a seated player (role player or student). A teacher, a load bot and a friend on a
 * guest pass (`pass:` key, no player of their own) play but take nothing home.
 */
export function trophyEligible(p: Pick<ArenaPerson, 'key' | 'role'>): boolean {
  return (p.role === 'player' || p.role === 'student') && !p.key.startsWith('pass:') && !p.key.startsWith('op:') && p.key !== 'operator';
}

/** Trophy points per key for a finished round: each eligible winner gets trophyWin; a draw or a stopped round gives none. */
export function arenaTrophies(win: ArenaTeam | 'draw' | null, entrants: ReadonlyArray<Pick<ArenaEntrant, 'key' | 'role' | 'team'>>): Record<string, number> {
  const out: Record<string, number> = {};
  if (win !== 'a' && win !== 'b') return out;
  for (const e of entrants) if (e.team === win && trophyEligible(e)) out[e.key] = A().trophyWin;
  return out;
}

/**
 * May a hit between these two land, and how (D9 PvP setting + the arena round): 'arena' = arena rules (half damage,
 * arena health, no gauge), 'free' = the room's everyday play fighting (R326), anything else is why not.
 */
export type HitVerdict = 'arena' | 'free' | 'off' | 'outside' | 'same_team' | 'talk_only' | 'shielded';

export function hitVerdict(mode: PvpMode, arena: ArenaCore | null, fromKey: string, toKey: string, kind: 'swing' | 'skill', now: number): HitVerdict {
  if (mode === 'off') return 'off';
  const running = arena?.phase === 'round';
  const a = running ? arena!.entrant(fromKey) : undefined;
  const b = running ? arena!.entrant(toKey) : undefined;
  if (a?.team && b?.team) {
    if (a.team === b.team) return 'same_team';
    if (kind === 'swing' && arena!.rule === 'talk') return 'talk_only';
    if (now < b.shieldUntil) return 'shielded';
    return 'arena';
  }
  // one of them is in a round and the other is not: nobody walks in and knocks a player out of it
  if (a?.team || b?.team) return 'outside';
  if (kind === 'skill') return 'outside';
  return mode === 'on' ? 'free' : 'outside';
}

export interface ArenaHitOutcome {
  /** health taken (arena points of 20) */
  dmg: number;
  hp: number;
  /** the target fell: back at their base with full arena health */
  fell: boolean;
  /** a point was scored by this hit (team and talk rules: a fall) */
  scored: boolean;
  /** a carried flag went home with the fall (flag rule) */
  flagHome: ArenaTeam | null;
}

export interface ArenaFlagEvent {
  kind: 'take' | 'capture';
  team: ArenaTeam;
  by: string;
}

/**
 * One room's arena. Every method takes the time; `changed` says the view must go out again (the room broadcasts it),
 * `saveNeeded` that the Durable Object should store `save()`.
 */
export class ArenaCore {
  phase: ArenaPhase = 'idle';
  /** the rule a fresh room starts on: talking only (session decision 12-06, reversible in the lobby) — the product's point is speaking */
  rule: ArenaRule = 'talk';
  startsAt = 0;
  endsAt = 0;
  doneAt = 0;
  score: [number, number] = [0, 0];
  /** entrant key carrying the flag of team a / b */
  carrier: { a: string | null; b: string | null } = { a: null, b: null };
  readonly entrants = new Map<string, ArenaEntrant>();
  result: ArenaResult | null = null;
  /** results not yet handed to the trophy writer */
  private pending: Array<{ round: number; rule: ArenaRule; result: ArenaResult }> = [];
  changed = false;
  saveNeeded = false;

  entrant(key: string): ArenaEntrant | undefined {
    return this.entrants.get(key);
  }

  private touch(): void {
    this.changed = true;
    this.saveNeeded = true;
  }

  /** A person opens the lobby (G13). During a countdown or a round only those already in may come back. */
  enterLobby(p: ArenaPerson, now: number): boolean {
    this.tick(now);
    if (p.role === 'bot') return false;
    const had = this.entrants.get(p.key);
    if (had) {
      if (had.id !== p.id || !had.here || had.name !== p.name) {
        Object.assign(had, { id: p.id, name: p.name, here: true });
        this.touch();
      }
      return true;
    }
    if (this.phase !== 'idle' && this.phase !== 'lobby') return false;
    if (this.entrants.size >= TUNING.multi.roomCapacity) return false;
    this.entrants.set(p.key, { ...p, ready: false, team: null, hp: A().maxHp, falls: 0, here: true, shieldUntil: 0, skillAt: -1e12 });
    this.phase = 'lobby';
    this.touch();
    return true;
  }

  /** Leaves the lobby (the panel closed without ready, or the person left the room). In a round: marked away. */
  leave(key: string, now: number): boolean {
    const e = this.entrants.get(key);
    if (!e) return false;
    if (this.phase === 'round') {
      if (!e.here) return false;
      e.here = false;
      this.touch();
      this.tick(now);
      return true;
    }
    this.entrants.delete(key);
    if (this.phase === 'count') this.backToLobby();
    if (this.entrants.size === 0 && this.phase === 'lobby') this.phase = 'idle';
    this.touch();
    return true;
  }

  /** The person's socket changed (a refresh): the entrant keeps team, health and score under the new id. */
  rebind(key: string, id: string): void {
    const e = this.entrants.get(key);
    if (e && (e.id !== id || !e.here)) {
      e.id = id;
      e.here = true;
      this.touch();
    }
  }

  setRule(key: string, rule: ArenaRule, now: number): boolean {
    this.tick(now);
    if (!this.entrants.has(key) || this.phase !== 'lobby' || this.rule === rule) return false;
    this.rule = rule;
    // a new rule asks again: nobody walks into a rule they did not pick ready
    for (const e of this.entrants.values()) e.ready = false;
    this.touch();
    return true;
  }

  /**
   * Ready on / off. When at least minPlayers are in and all of them are ready (and play fighting is allowed), the
   * countdown starts and the teams are dealt.
   */
  setReady(key: string, on: boolean, now: number, pvpAllowed = true): boolean {
    this.tick(now);
    const e = this.entrants.get(key);
    if (!e || (this.phase !== 'lobby' && this.phase !== 'count')) return false;
    if (e.ready === on) return false;
    e.ready = on;
    if (!on && this.phase === 'count') this.backToLobby();
    this.touch();
    if (on && pvpAllowed) this.maybeCount(now);
    return true;
  }

  private maybeCount(now: number): void {
    if (this.phase !== 'lobby') return;
    const here = [...this.entrants.values()].filter((e) => e.here);
    if (here.length < A().minPlayers || here.some((e) => !e.ready)) return;
    // away entrants (left the room while waiting) do not hold a round up
    for (const e of [...this.entrants.values()]) if (!e.here) this.entrants.delete(e.key);
    this.phase = 'count';
    this.startsAt = now + A().countdownSec * 1000;
    this.endsAt = this.startsAt + A().roundSec * 1000;
    const teams = assignTeams([...this.entrants.keys()], Math.floor(this.startsAt / 1000));
    for (const e of this.entrants.values()) {
      e.team = teams[e.key] ?? null;
      e.hp = A().maxHp;
      e.falls = 0;
      e.shieldUntil = 0;
    }
    this.score = [0, 0];
    this.carrier = { a: null, b: null };
    this.result = null;
    this.touch();
  }

  private backToLobby(): void {
    this.phase = this.entrants.size > 0 ? 'lobby' : 'idle';
    this.startsAt = this.endsAt = 0;
    for (const e of this.entrants.values()) e.team = null;
  }

  /** Moves the clock: countdown → round → result → lobby. Returns true when the phase changed. */
  tick(now: number): boolean {
    const before = this.phase;
    if (this.phase === 'count' && now >= this.startsAt) {
      this.phase = 'round';
      this.touch();
    }
    if (this.phase === 'round') {
      const teamsHere = new Set([...this.entrants.values()].filter((e) => e.here && e.team).map((e) => e.team));
      if (now >= this.endsAt) this.finish(now, arenaWinner(this.score));
      // a whole team left the room: the round stops, nobody gets trophies for an empty side
      else if (teamsHere.size < 2) this.finish(now, null);
    }
    if (this.phase === 'done' && now >= this.doneAt + A().resultSec * 1000) {
      for (const e of [...this.entrants.values()]) {
        if (!e.here) this.entrants.delete(e.key);
        else Object.assign(e, { ready: false, team: null, hp: A().maxHp, falls: 0, shieldUntil: 0 });
      }
      this.phase = this.entrants.size > 0 ? 'lobby' : 'idle';
      this.carrier = { a: null, b: null };
      this.touch();
    }
    return this.phase !== before;
  }

  private finish(now: number, win: ArenaTeam | 'draw' | null): void {
    const score: [number, number] = [this.score[0], this.score[1]];
    const result: ArenaResult = { win, score, trophies: arenaTrophies(win, [...this.entrants.values()].filter((e) => e.here)) };
    this.result = result;
    this.phase = 'done';
    this.doneAt = now;
    this.carrier = { a: null, b: null };
    this.pending.push({ round: this.startsAt, rule: this.rule, result });
    this.touch();
  }

  /** Finished rounds for the trophy writer (each handed over once). */
  takeResults(): Array<{ round: number; rule: ArenaRule; result: ArenaResult }> {
    const out = this.pending;
    this.pending = [];
    if (out.length) this.saveNeeded = true;
    return out;
  }

  /** When the room must look at the clock next (an alarm), or null when nothing waits. */
  nextDeadline(): number | null {
    if (this.phase === 'count') return this.startsAt;
    if (this.phase === 'round') return this.endsAt;
    if (this.phase === 'done') return this.doneAt + A().resultSec * 1000;
    return null;
  }

  /**
   * A hit that `hitVerdict` called 'arena': the target loses `dmg` arena health; at 0 they fall (full health back at
   * their base, restShieldMs without hits), the hitter's team scores in the team and talk rules, and a carried flag
   * goes home in the flag rule.
   */
  hit(fromKey: string, toKey: string, dmg: number, now: number): ArenaHitOutcome | null {
    const a = this.entrants.get(fromKey);
    const b = this.entrants.get(toKey);
    if (this.phase !== 'round' || !a?.team || !b?.team || a.team === b.team || now < b.shieldUntil) return null;
    b.hp = Math.max(0, Math.round((b.hp - dmg) * 10) / 10);
    let fell = false;
    let scored = false;
    let flagHome: ArenaTeam | null = null;
    if (b.hp <= 0) {
      fell = true;
      b.falls++;
      b.hp = A().maxHp;
      b.shieldUntil = now + A().restShieldMs;
      if (this.rule !== 'flag') {
        this.score[a.team === 'a' ? 0 : 1]++;
        scored = true;
      }
      for (const t of ['a', 'b'] as const) {
        if (this.carrier[t] === toKey) {
          this.carrier[t] = null;
          flagHome = t;
        }
      }
    }
    this.touch();
    return { dmg, hp: b.hp, fell, scored, flagHome };
  }

  /** heal and shield (docs/03 D9 verbs on oneself) in a round */
  heal(key: string, hp: number): number | null {
    const e = this.entrants.get(key);
    if (this.phase !== 'round' || !e?.team) return null;
    e.hp = Math.min(A().maxHp, Math.round((e.hp + hp) * 10) / 10);
    this.touch();
    return e.hp;
  }

  shield(key: string, until: number): boolean {
    const e = this.entrants.get(key);
    if (this.phase !== 'round' || !e?.team) return false;
    e.shieldUntil = Math.max(e.shieldUntil, until);
    return true;
  }

  /** The 8 s cooldown of a voice skill (docs/03 D9), per entrant on the server clock. */
  skillReady(key: string, now: number): boolean {
    const e = this.entrants.get(key);
    return !!e && now - e.skillAt >= TUNING.combat.voiceSkillCooldownSec * 1000;
  }

  noteSkill(key: string, now: number): void {
    const e = this.entrants.get(key);
    if (e) e.skillAt = now;
  }

  /**
   * Capture the flag (the flag rule only): someone of team T within pickM of the other team's flag at its base takes
   * it; carrying it within captureM of T's own base while T's own flag is home scores one and sends it back.
   */
  pose(key: string, x: number, z: number, now: number): ArenaFlagEvent | null {
    if (this.phase !== 'round' || this.rule !== 'flag') return null;
    const e = this.entrants.get(key);
    if (!e?.team || now < e.shieldUntil) return null;
    const mine = e.team;
    const theirs: ArenaTeam = mine === 'a' ? 'b' : 'a';
    const f = A().flag;
    if (this.carrier[theirs] === null) {
      const b = arenaBase(theirs);
      if (Math.hypot(x - b.x, z - b.z) <= f.pickM) {
        this.carrier[theirs] = key;
        this.touch();
        return { kind: 'take', team: theirs, by: e.id };
      }
    } else if (this.carrier[theirs] === key && this.carrier[mine] === null) {
      const b = arenaBase(mine);
      if (Math.hypot(x - b.x, z - b.z) <= f.captureM) {
        this.carrier[theirs] = null;
        this.score[mine === 'a' ? 0 : 1]++;
        this.touch();
        return { kind: 'capture', team: theirs, by: e.id };
      }
    }
    return null;
  }

  /** The wire view: ids and names, no keys. `tro` = this round's trophy points per winner (shown, the server writes). */
  view(now: number): ArenaView {
    const idOf = (k: string | null): string | null => (k ? (this.entrants.get(k)?.id ?? null) : null);
    return {
      ph: this.phase,
      rule: this.rule,
      at: this.startsAt,
      end: this.endsAt,
      now,
      sc: [this.score[0], this.score[1]],
      fl: { a: idOf(this.carrier.a), b: idOf(this.carrier.b) },
      ps: [...this.entrants.values()].filter((e) => e.here).map((e) => [e.id, e.name, e.team ?? '', e.ready ? 1 : 0, e.hp, e.falls]),
      res: this.result ? { win: this.result.win, sc: this.result.score, tro: this.result.win === 'a' || this.result.win === 'b' ? A().trophyWin : 0 } : null
    };
  }

  save(): ArenaSaved {
    this.saveNeeded = false;
    return {
      v: 1,
      phase: this.phase,
      rule: this.rule,
      startsAt: this.startsAt,
      endsAt: this.endsAt,
      doneAt: this.doneAt,
      score: [this.score[0], this.score[1]],
      carrier: { ...this.carrier },
      entrants: [...this.entrants.values()].map((e) => ({ ...e })),
      result: this.result
    };
  }

  /** Back from storage (a Durable Object woke after hibernation); anything malformed starts an empty arena. */
  static load(raw: unknown): ArenaCore {
    const a = new ArenaCore();
    const s = raw as Partial<ArenaSaved> | null;
    if (!s || s.v !== 1 || !Array.isArray(s.entrants)) return a;
    a.phase = (['idle', 'lobby', 'count', 'round', 'done'] as const).includes(s.phase as ArenaPhase) ? (s.phase as ArenaPhase) : 'idle';
    a.rule = isArenaRule(s.rule) ? s.rule : 'team';
    a.startsAt = Number(s.startsAt) || 0;
    a.endsAt = Number(s.endsAt) || 0;
    a.doneAt = Number(s.doneAt) || 0;
    a.score = Array.isArray(s.score) ? [Number(s.score[0]) || 0, Number(s.score[1]) || 0] : [0, 0];
    a.carrier = { a: s.carrier?.a ?? null, b: s.carrier?.b ?? null };
    for (const e of s.entrants.slice(0, TUNING.multi.roomCapacity)) if (e && typeof e.key === 'string') a.entrants.set(e.key, { ...e });
    a.result = s.result ?? null;
    return a;
  }
}
