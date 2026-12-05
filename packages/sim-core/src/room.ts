/**
 * Multi room protocol and relay rules (docs/03 D11, docs/02 §3 "멀티: WebSocket", §11 measured capacity).
 *
 * One `WorldRoomDO` per room (apps/edge/src/room.ts) owns a `RoomCore`. The core is pure: ids, names and time come in
 * as arguments, every outgoing frame comes back as a string, so the same rules run in the Durable Object, in tests and
 * in the load bots (packages/bots). Poses are display only (where a friend stands); nothing authoritative (coins,
 * blocks, stars) ever rides on them (AGENTS 4.7).
 *
 * Wire format (JSON text frames, compact arrays to keep 10 Hz cheap):
 *   client → room   {"t":"p","p":[x,y,z,yaw,anim,seq?,vx?,vz?,w?]}   pose with ground velocity (m/s) and turn rate
 *                                                        (rad/s, predictPose): only when the
 *                                                        receivers' prediction (pose + velocity × age) would be off,
 *                                                        within a per-sender budget (TUNING.multi.poseBudgetHz)
 *                   {"t":"e","e":"wave"}                    emote from TUNING.multi.emotes
 *                   {"t":"h","to":id}                       a hit on another player (R326 PvP): only when play fighting is
 *                                                        on in the room, the target is a person (not a bot) within
 *                                                        hitReachM of the hitter's last pose, at most one per hitCooldownMs
 *                   {"t":"pvp","on":bool}                   the teacher turns play fighting on / off for the room
 *                   {"t":"pvp","mode":"off"|"arena_only"|"on"}  R3227 docs/03 D9 PvP setting: the teacher, or in a family
 *                                                        room a seated child (not a friend on a pass); never mid-round
 *                   {"t":"ar","a":"lobby"|"leave"|"rule"|"ready","r"?,"on"?}  R3227 arena lobby (G13, arena.ts)
 *                   {"t":"vs","to"?:id,"x":text}             R3227 a voice skill in an arena round: the room matches the
 *                                                        words itself (the recogniser option, @lcw/converse) and judges
 *                                                        grade, reach, cooldown and damage; the client's grade is not sent
 *                   {"t":"ping","c":<client ms>}            round trip through the room (load bots, latency read-out)
 *                   {"t":"b","w":tag,"c":[[x,y,z,id],...],"f":[[x,y,z,key,rot],...]}  R326: blocks (and furniture,
 *                                                        key '' = removed) the sender just changed in the world `w`
 *                                                        (the plot snapshot's world_tag); display only, sent once
 *                                                        the plot store answered the edit ok (client PlotSync
 *                                                        onSaved) and bounded on the receiver (docs/03 D13)
 *                   "ping"                                  keep-alive, answered "pong" by the platform without waking the room
 *   room → client   {"t":"hello","you":id,"cap":8,"peers":[[id,name,role,x,y,z,yaw,anim,proto,vx,vz,w,ageMs],...]}
 *                   {"t":"join","id","name","role","v":proto} / {"t":"leave","id"}
 *                   proto 2 = draws others from velocity + turn rate (connect URL `&v=2`); a sender keeps the old
 *                   steady 5 Hz while anyone with proto 1 (a page loaded before the change) is in the room
 *                   {"t":"poses","p":[[id,x,y,z,yaw,anim,seq,vx,vz,w],...]}  every changed pose, batched per broadcastMs
 *                   {"t":"e","id","e"} / {"t":"pong","c"}
 *                   {"t":"b","id","w","c","f"}             R326 block relay to everyone else in the room; a receiver
 *                                                        applies it only when `w` is the world it has open (a friend
 *                                                        on a guest pass and the host; siblings each have their own)
 *                   {"t":"h","from","to","d":[dx,dz]}        a hit (everyone draws it; the target takes it, d = push direction)
 *                   {"t":"pvp","on","mode"}                 play fighting on / off (also in hello as "pvp", "pvpMode")
 *                   {"t":"h",…,"dmg","hp","fell"?}          an arena hit (dmg = arena health of 20, half damage; no gauge)
 *                   {"t":"vs","from","to"?,"v","g","dmg"?,"hp"?,"fell"?}  an arena voice skill everyone draws
 *                   {"t":"arena",…ArenaView}                the arena round (also in hello as "arena"; null = no arena here)
 *                   {"t":"full","cap"} then close 4003     the room is at capacity ("방이 가득 찼어요")
 */
import { TUNING } from './tuning.js';
import {
  ARENA_ATTACK_VERBS,
  ArenaCore,
  arenaSkillDamage,
  arenaSkillHeal,
  arenaSkillReach,
  arenaSwingDamage,
  hitVerdict,
  isArenaRule,
  isPvpMode,
  type PvpMode
} from './arena.js';
import type { VoiceSkill } from './combat.js';

export type RoomRole = 'student' | 'player' | 'teacher' | 'bot';
/**
 * x, y, z (metres), yaw (radians), anim (0 idle, 1 walk, 2 run, 3 jump, …), seq (sender's counter, latency probes),
 * vx, vz (ground velocity, m/s) and w (how fast the walking direction turns, rad/s): the receiver moves the figure
 * along that arc until the next pose (predictPose, docs/02 §11.3).
 */
export type RoomPose = [number, number, number, number, number, number, number, number, number];

/** most a walking direction may turn per second in a pose (a tight circle is ~1.5) */
export const MAX_TURN_RATE = 6;

/**
 * Where a pose has gone after `ageS` seconds: along its ground velocity, the direction turning at w rad/s (heading as
 * yaw: x = sin, z = cos). Sender and receivers use the same function, so the sender knows exactly what the others
 * draw and sends only when that is off.
 */
export function predictPose(x: number, z: number, vx: number, vz: number, w: number, ageS: number): [number, number] {
  if (Math.abs(w) < 1e-3) return [x + vx * ageS, z + vz * ageS];
  const sp = Math.hypot(vx, vz);
  const h0 = Math.atan2(vx, vz);
  const h1 = h0 + w * ageS;
  return [x + (sp * (Math.cos(h0) - Math.cos(h1))) / w, z + (sp * (Math.sin(h1) - Math.sin(h0))) / w];
}

export const ROOM_CLOSE = {
  full: 4003,
  rate: 4008,
  replaced: 4009,
  silent: 4010,
  invalid: 4011
} as const;

export interface RoomMember {
  id: string;
  /** stable per person (player id, or the bot name): a second socket of the same person replaces the first */
  key: string;
  name: string;
  role: RoomRole;
  pose: RoomPose;
  /** 1 = an older page that only eases toward the last pose; 2 = predicts from velocity + turn rate */
  proto: number;
  /** when the pose was last set (ms, server clock): a newcomer gets its age to carry it along */
  poseAt: number;
  lastMsgAt: number;
  winStart: number;
  winCount: number;
  invalid: number;
  dirty: boolean;
  /** last hit this member gave (ms, server clock), for hitCooldownMs */
  hitAt?: number;
  /** last hit this member took, for hitTakenGapMs (many hitting one child) */
  hurtAt?: number;
}

export interface RoomCounters {
  joins: number;
  full: number;
  msgsIn: number;
  framesOut: number;
  bytesOut: number;
  dropped: number;
  closedRate: number;
}

export type RoomReceive =
  | { kind: 'none' }
  | { kind: 'reply'; frame: string }
  | { kind: 'broadcast'; frame: string; exceptSelf: boolean }
  | { kind: 'dirty' }
  | { kind: 'close'; code: number; reason: string };

const NAME_MAX = 16;
const ZERO_POSE: RoomPose = [0, 0, 0, 0, 0, 0, 0, 0, 0];

export function cleanRoomName(raw: unknown): string {
  // Control characters and bidi overrides out, trimmed, at most 16 visible characters.
  const s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '')
    .trim();
  return Array.from(s).slice(0, NAME_MAX).join('') || '친구';
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r3 = (n: number): number => Math.round(n * 1000) / 1000;

/** Validates a pose array from the wire; null when anything is off (wrong length, not finite, out of the world). */
export function parseRoomPose(p: unknown, limit = TUNING.multi.coordLimit): RoomPose | null {
  if (!Array.isArray(p) || p.length < 5 || p.length > 9) return null;
  for (const v of p) if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const [x, y, z, yaw, anim] = p as number[];
  const seq = (p[5] as number | undefined) ?? 0;
  const vx = (p[6] as number | undefined) ?? 0;
  const vz = (p[7] as number | undefined) ?? 0;
  const w = (p[8] as number | undefined) ?? 0;
  if (Math.abs(x!) > limit || Math.abs(y!) > limit || Math.abs(z!) > limit) return null;
  if (Math.abs(yaw!) > 100) return null;
  if (!Number.isInteger(anim) || anim! < 0 || anim! > 15) return null;
  if (!Number.isInteger(seq) || seq < 0 || seq > 2 ** 31) return null;
  if (Math.abs(vx) > TUNING.multi.maxPoseSpeed || Math.abs(vz) > TUNING.multi.maxPoseSpeed) return null;
  if (Math.abs(w) > MAX_TURN_RATE) return null;
  return [r2(x!), r2(y!), r2(z!), r3(yaw!), anim!, seq, r2(vx), r2(vz), r3(w)];
}

/** R326 block relay limits: one message carries at most this many cells and furniture changes. */
export const BLOCK_RELAY_MAX_CELLS = TUNING.building.relay.frameCells;
export const BLOCK_RELAY_MAX_FURNITURE = TUNING.building.relay.frameFurniture;
const RELAY_TAG_RE = /^[a-z0-9]{4,24}$/;
const FURN_KEY_RE = /^[a-z0-9_]{0,48}$/;

export interface BlockRelay {
  w: string;
  c: Array<[number, number, number, number]>;
  f: Array<[number, number, number, string, number]>;
}

/**
 * A block relay from the wire (R326), or null when anything is off. Display only (AGENTS 4.7): every cell was judged
 * and saved by the plot store; a receiver still runs its own build rule over each cell before drawing it.
 */
export function parseBlockRelay(msg: { w?: unknown; c?: unknown; f?: unknown }, limit = TUNING.multi.coordLimit): BlockRelay | null {
  if (typeof msg.w !== 'string' || !RELAY_TAG_RE.test(msg.w)) return null;
  const cells = msg.c === undefined ? [] : msg.c;
  const furn = msg.f === undefined ? [] : msg.f;
  if (!Array.isArray(cells) || !Array.isArray(furn) || cells.length > BLOCK_RELAY_MAX_CELLS || furn.length > BLOCK_RELAY_MAX_FURNITURE) return null;
  if (cells.length === 0 && furn.length === 0) return null;
  const int = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  const c: BlockRelay['c'] = [];
  for (const e of cells) {
    if (!Array.isArray(e) || e.length !== 4) return null;
    const [x, y, z, id] = e as unknown[];
    if (!int(x, -limit, limit) || !int(y, -limit, limit) || !int(z, -limit, limit) || !int(id, 0, 255)) return null;
    c.push([x, y, z, id]);
  }
  const f: BlockRelay['f'] = [];
  for (const e of furn) {
    if (!Array.isArray(e) || e.length !== 5) return null;
    const [x, y, z, key, rot] = e as unknown[];
    if (!int(x, -limit, limit) || !int(y, -limit, limit) || !int(z, -limit, limit) || typeof key !== 'string' || !FURN_KEY_RE.test(key) || !int(rot, 0, 3)) return null;
    f.push([x, y, z, key, rot]);
  }
  return { w: msg.w, c, f };
}

export interface RoomCoreOptions {
  /**
   * R3227: this room has an arena (family, Duo and guest-pass rooms). A lesson room has none: lessons take no damage
   * (docs/03 D9 "수업 중에는 피해 없음") and the teacher's switch stays the only setting there.
   */
  arena?: boolean;
  /** R3227: the voice-skill matcher (@lcw/converse recognizeVoiceSkill, list matching, no model); without it no skill lands */
  recognize?: (text: string) => VoiceSkill | null;
}

/** The PvP setting of a room nobody changed (docs/03 D9: free hits only where the guardian or teacher turned them on). */
export const PVP_DEFAULT_MODE: PvpMode = 'arena_only';

export class RoomCore {
  readonly members = new Map<string, RoomMember>();
  readonly counters: RoomCounters = { joins: 0, full: 0, msgsIn: 0, framesOut: 0, bytesOut: 0, dropped: 0, closedRate: 0 };
  /**
   * docs/03 D9 PvP setting (R3227). `arena_only` by default in every room (session decision 12-06, reversible: the
   * product's point is talking freely, so a hit between children happens inside an arena round, not anywhere; R326's
   * free hits are the `on` setting a guardian or teacher may still choose); the teacher's switch is on ↔ off. Kept in each
   * socket's attachment and the room's storage over hibernation.
   */
  pvpMode: PvpMode = PVP_DEFAULT_MODE;
  /** R3227 the arena round of this room (null = a lesson room) */
  arena: ArenaCore | null;
  /** frames for everyone that are not the answer to one message (the arena view after a change) */
  private outbox: string[] = [];
  private readonly recognize: ((text: string) => VoiceSkill | null) | null;

  constructor(
    readonly capacity: number = TUNING.multi.roomCapacity,
    private readonly t = TUNING.multi,
    opts: RoomCoreOptions = {}
  ) {
    this.arena = opts.arena === false ? null : new ArenaCore();
    this.recognize = opts.recognize ?? null;
  }

  /** play fighting anywhere (R326 wire `pvp`): true only for `on` */
  get pvp(): boolean {
    return this.pvpMode === 'on';
  }
  set pvp(on: boolean) {
    this.pvpMode = on ? 'on' : 'off';
  }

  /** The arena view frame, or null in a room without an arena. */
  arenaFrame(now: number): string | null {
    return this.arena ? JSON.stringify({ t: 'arena', ...this.arena.view(now) }) : null;
  }

  /** Frames for everyone produced since the last call (send them after the answer to the message). */
  takeOutbox(): string[] {
    const out = this.outbox;
    this.outbox = [];
    return out;
  }

  /** Moves the arena clock (an alarm, or any message): a phase change goes out as a view. */
  tick(now: number): void {
    if (!this.arena) return;
    this.arena.tick(now);
    this.collectArena(now);
  }

  private collectArena(now: number): void {
    if (!this.arena?.changed) return;
    this.arena.changed = false;
    this.outbox.push(this.arenaFrame(now)!);
  }

  /** Who may change the PvP setting: the teacher; in an arena room also a seated child (not a pass friend, not a bot). */
  private canSetPvp(m: RoomMember): boolean {
    if (m.role === 'teacher') return true;
    return !!this.arena && (m.role === 'player' || m.role === 'student') && !m.key.startsWith('pass:');
  }

  get size(): number {
    return this.members.size;
  }

  /** The member a new socket of the same person would replace (refresh, second tab). */
  memberByKey(key: string): RoomMember | undefined {
    for (const m of this.members.values()) if (m.key === key) return m;
    return undefined;
  }

  /**
   * Admits a socket. A person already in the room is replaced (their old id leaves first, see `replaces`); otherwise
   * the room refuses once it holds `capacity` people.
   */
  join(
    p: { id: string; key: string; name: string; role: RoomRole; pose?: RoomPose; proto?: number },
    now: number
  ): { ok: true; hello: string; joinFrame: string; replaces: string | null } | { ok: false; frame: string } {
    const old = this.memberByKey(p.key);
    if (!old && this.members.size >= this.capacity) {
      this.counters.full++;
      return { ok: false, frame: JSON.stringify({ t: 'full', cap: this.capacity }) };
    }
    if (old) this.members.delete(old.id);
    // a refresh keeps the person's place in an arena round (team, health, score) under the new socket id
    this.arena?.rebind(p.key, p.id);
    if (this.arena?.changed) {
      this.arena.changed = false;
      this.outbox.push(this.arenaFrame(now)!);
    }
    const m: RoomMember = {
      id: p.id,
      key: p.key,
      name: cleanRoomName(p.name),
      role: p.role,
      pose: p.pose ?? old?.pose ?? [...ZERO_POSE],
      proto: p.proto === 2 ? 2 : 1,
      poseAt: p.pose || !old ? now : old.poseAt,
      lastMsgAt: now,
      winStart: now,
      winCount: 0,
      invalid: 0,
      dirty: false
    };
    this.members.set(m.id, m);
    this.counters.joins++;
    const peers = [...this.members.values()].filter((o) => o.id !== m.id).map((o) => [o.id, o.name, o.role, ...o.pose.slice(0, 5), o.proto, o.pose[6], o.pose[7], o.pose[8], Math.min(Math.max(0, now - o.poseAt), 60_000)]);
    return {
      ok: true,
      hello: JSON.stringify({ t: 'hello', you: m.id, cap: this.capacity, pvp: this.pvp, pvpMode: this.pvpMode, arena: this.arena ? this.arena.view(now) : null, peers }),
      joinFrame: JSON.stringify({ t: 'join', id: m.id, name: m.name, role: m.role, v: m.proto }),
      replaces: old?.id ?? null
    };
  }

  /** Puts a member back after the Durable Object woke from hibernation (from the socket's attachment). */
  restore(m: { id: string; key: string; name: string; role: RoomRole; pose: RoomPose; proto?: number; at?: number }, now: number): void {
    const { at, ...rest } = m;
    this.members.set(m.id, { ...rest, proto: m.proto === 2 ? 2 : 1, poseAt: typeof at === 'number' && at <= now ? at : now, lastMsgAt: now, winStart: now, winCount: 0, invalid: 0, dirty: false });
  }

  leave(id: string, now = 0): string | null {
    const m = this.members.get(id);
    if (!m) return null;
    this.members.delete(id);
    // R3227: a person who left is away from the arena (a whole team away stops the round)
    if (this.arena?.entrant(m.key)?.id === id) {
      this.arena.leave(m.key, now);
      this.collectArena(now);
    }
    return JSON.stringify({ t: 'leave', id });
  }

  receive(id: string, raw: string, now: number): RoomReceive {
    const r = this.receiveOne(id, raw, now);
    this.tick(now);
    return r;
  }

  private receiveOne(id: string, raw: string, now: number): RoomReceive {
    const m = this.members.get(id);
    if (!m) return { kind: 'none' };
    this.counters.msgsIn++;
    m.lastMsgAt = now;
    if (now - m.winStart >= 1000) {
      m.winStart = now;
      m.winCount = 0;
    }
    if (++m.winCount > this.t.maxMsgPerSec) {
      this.counters.closedRate++;
      return { kind: 'close', code: ROOM_CLOSE.rate, reason: 'rate' };
    }
    if (raw.length > this.t.maxMsgBytes) return this.bad(m);
    let msg: { t?: unknown; p?: unknown; e?: unknown; c?: unknown };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return this.bad(m);
    }
    if (!msg || typeof msg !== 'object') return this.bad(m);
    if (msg.t === 'p') {
      const pose = parseRoomPose(msg.p, this.t.coordLimit);
      if (!pose) return this.bad(m);
      m.pose = pose;
      m.poseAt = now;
      m.dirty = true;
      // R3227 capture the flag: the room takes and scores flags from where people stand (never from a client's claim)
      if (this.arena?.pose(m.key, pose[0], pose[2], now)) this.collectArena(now);
      return { kind: 'dirty' };
    }
    if (msg.t === 'ping') {
      const c = typeof msg.c === 'number' && Number.isFinite(msg.c) ? msg.c : 0;
      return { kind: 'reply', frame: JSON.stringify({ t: 'pong', c }) };
    }
    if (msg.t === 'b') {
      const b = parseBlockRelay(msg as { w?: unknown; c?: unknown; f?: unknown }, this.t.coordLimit);
      if (!b) return this.bad(m);
      return { kind: 'broadcast', frame: JSON.stringify({ t: 'b', id, w: b.w, c: b.c, f: b.f }), exceptSelf: true };
    }
    if (msg.t === 'h') {
      const to = typeof (msg as { to?: unknown }).to === 'string' ? this.members.get((msg as { to: string }).to) : undefined;
      if (!to || to.id === id) return this.bad(m);
      // R2861①: the teacher plays too (teacher <-> student hits land); only bots stay out
      if (m.role === 'bot' || to.role === 'bot') return { kind: 'none' };
      // R3227 docs/03 D9: the PvP setting and the arena round decide whether and how a hit lands
      const verdict = hitVerdict(this.pvpMode, this.arena, m.key, to.key, 'swing', now);
      if (verdict !== 'arena' && verdict !== 'free') return { kind: 'none' };
      if (m.hitAt !== undefined && now - m.hitAt < this.t.hitCooldownMs) return { kind: 'none' };
      const dx = to.pose[0] - m.pose[0];
      const dz = to.pose[2] - m.pose[2];
      const d = Math.hypot(dx, dz);
      if (d > this.t.hitReachM || Math.abs(to.pose[1] - m.pose[1]) > this.t.hitHeightM) return { kind: 'none' };
      if (to.hurtAt !== undefined && now - to.hurtAt < this.t.hitTakenGapMs) return { kind: 'none' };
      m.hitAt = now;
      to.hurtAt = now;
      const dir = d > 1e-3 ? [r2(dx / d), r2(dz / d)] : [0, 0];
      if (verdict === 'arena') {
        const o = this.arena!.hit(m.key, to.key, arenaSwingDamage(), now);
        if (!o) return { kind: 'none' };
        this.collectArena(now);
        return { kind: 'broadcast', frame: JSON.stringify({ t: 'h', from: id, to: to.id, d: dir, dmg: o.dmg, hp: o.hp, ...(o.fell ? { fell: true } : {}) }), exceptSelf: false };
      }
      return { kind: 'broadcast', frame: JSON.stringify({ t: 'h', from: id, to: to.id, d: dir }), exceptSelf: false };
    }
    if (msg.t === 'pvp') {
      const body = msg as { on?: unknown; mode?: unknown };
      // the on/off form is the teacher's switch (R326); the three-way setting may also come from a seated child (R3227)
      const mode: PvpMode | null = isPvpMode(body.mode) ? body.mode : typeof body.on === 'boolean' && m.role === 'teacher' ? (body.on ? 'on' : 'off') : null;
      if (!mode || !this.canSetPvp(m)) return this.bad(m);
      // a running round keeps the setting it started with (nobody switches hits off to stop a losing round)
      if (this.arena && (this.arena.phase === 'round' || this.arena.phase === 'count')) return { kind: 'reply', frame: JSON.stringify({ t: 'pvp', on: this.pvp, mode: this.pvpMode }) };
      this.pvpMode = mode;
      return { kind: 'broadcast', frame: JSON.stringify({ t: 'pvp', on: this.pvp, mode: this.pvpMode }), exceptSelf: false };
    }
    if (msg.t === 'ar') return this.arenaAction(m, msg as { a?: unknown; r?: unknown; on?: unknown }, now);
    if (msg.t === 'vs') return this.voiceSkill(m, msg as { to?: unknown; x?: unknown }, now);
    if (msg.t === 'e') {
      if (typeof msg.e !== 'string' || !this.t.emotes.includes(msg.e)) return this.bad(m);
      return { kind: 'broadcast', frame: JSON.stringify({ t: 'e', id, e: msg.e }), exceptSelf: false };
    }
    return this.bad(m);
  }

  /** R3227 arena lobby (G13): enter, leave, pick a rule, ready. The changed view goes out through the outbox. */
  private arenaAction(m: RoomMember, msg: { a?: unknown; r?: unknown; on?: unknown }, now: number): RoomReceive {
    const arena = this.arena;
    if (!arena) return { kind: 'none' };
    if (m.role === 'bot') return { kind: 'none' };
    const person = { id: m.id, key: m.key, name: m.name, role: m.role };
    if (msg.a === 'lobby') arena.enterLobby(person, now);
    else if (msg.a === 'leave') arena.leave(m.key, now);
    else if (msg.a === 'rule' && isArenaRule(msg.r)) arena.setRule(m.key, msg.r, now);
    else if (msg.a === 'ready' && typeof msg.on === 'boolean') arena.setReady(m.key, msg.on, now, this.pvpMode !== 'off');
    else return this.bad(m);
    this.collectArena(now);
    return { kind: 'none' };
  }

  /**
   * R3227 a voice skill in an arena round (docs/03 D9 "말로만 싸우기"): the room matches the words, checks the 8 s
   * cooldown, the reach between the two last poses and the setting, then applies half damage (or heal / shield on the
   * caster). Outside a round a skill reaches only the world's creatures (the client's own job).
   */
  private voiceSkill(m: RoomMember, msg: { to?: unknown; x?: unknown }, now: number): RoomReceive {
    const arena = this.arena;
    if (typeof msg.x !== 'string' || msg.x.length > 200) return this.bad(m);
    if (!arena || !this.recognize || arena.phase !== 'round' || !arena.entrant(m.key)?.team) return { kind: 'none' };
    const sk = this.recognize(msg.x);
    if (!sk || !arena.skillReady(m.key, now)) return { kind: 'none' };
    const base = { t: 'vs', from: m.id, v: sk.verb, g: sk.grade };
    const power = TUNING.combat.voiceSkillMultiplier[sk.grade];
    if (ARENA_ATTACK_VERBS.includes(sk.verb)) {
      const to = typeof msg.to === 'string' ? this.members.get(msg.to) : undefined;
      if (!to || to.id === m.id) return { kind: 'none' };
      if (hitVerdict(this.pvpMode, arena, m.key, to.key, 'skill', now) !== 'arena') return { kind: 'none' };
      const d = Math.hypot(to.pose[0] - m.pose[0], to.pose[2] - m.pose[2]);
      if (d > arenaSkillReach(sk.grade) || Math.abs(to.pose[1] - m.pose[1]) > this.t.hitHeightM) return { kind: 'none' };
      const o = arena.hit(m.key, to.key, arenaSkillDamage(sk.grade), now);
      if (!o) return { kind: 'none' };
      arena.noteSkill(m.key, now);
      this.collectArena(now);
      return { kind: 'broadcast', frame: JSON.stringify({ ...base, to: to.id, dmg: o.dmg, hp: o.hp, ...(o.fell ? { fell: true } : {}) }), exceptSelf: false };
    }
    arena.noteSkill(m.key, now);
    if (sk.verb === 'heal') {
      const hp = arena.heal(m.key, arenaSkillHeal(sk.grade));
      this.collectArena(now);
      return { kind: 'broadcast', frame: JSON.stringify({ ...base, hp }), exceptSelf: false };
    }
    if (sk.verb === 'shield') arena.shield(m.key, now + TUNING.combat.voiceSkill.shieldSec * power * 1000);
    return { kind: 'broadcast', frame: JSON.stringify(base), exceptSelf: false };
  }

  private bad(m: RoomMember): RoomReceive {
    this.counters.dropped++;
    // A client that keeps sending junk is broken or hostile; 20 strikes and it goes.
    if (++m.invalid >= 20) return { kind: 'close', code: ROOM_CLOSE.invalid, reason: 'invalid' };
    return { kind: 'none' };
  }

  /** One frame with every pose that changed since the last flush (null when nothing moved). */
  flush(): { frame: string; moved: RoomMember[] } | null {
    const moved: RoomMember[] = [];
    for (const m of this.members.values()) {
      if (!m.dirty) continue;
      m.dirty = false;
      moved.push(m);
    }
    if (moved.length === 0) return null;
    return { frame: JSON.stringify({ t: 'poses', p: moved.map((m) => [m.id, ...m.pose]) }), moved };
  }

  /** Members that sent nothing (not even the keep-alive, which `aliveAt` reports) for silentDropMs. */
  silent(now: number, aliveAt: (id: string) => number = () => 0): string[] {
    const out: string[] = [];
    for (const m of this.members.values()) {
      if (now - Math.max(m.lastMsgAt, aliveAt(m.id)) > this.t.silentDropMs) out.push(m.id);
    }
    return out;
  }

  noteSent(frames: number, bytes: number): void {
    this.counters.framesOut += frames;
    this.counters.bytesOut += bytes;
  }
}

/**
 * Room names the server accepts. A lesson room follows the lesson, a family room the child's family (siblings share
 * the town), `smoke-` rooms are operator-only load tests.
 */
export const ROOM_ID_RE = /^(lesson|family|smoke)-[A-Za-z0-9_-]{1,64}$/;
