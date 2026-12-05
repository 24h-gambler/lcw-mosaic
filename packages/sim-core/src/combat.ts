/**
 * R3227 combat of the 3D world (docs/03 D9): the pure rules the screen and the server both read — what a weapon hits
 * for, what hurts the child and how armour and the guard take it down, which enemy lives where and when, the
 * deterministic spawn plan (seed + time bucket in, positions out: no clock, no Math.random), the hospital fee, the
 * voice skills on `V` (12 verbs, three grades: what each verb does; the matching is @lcw/converse) and the kill/knock-out
 * bookkeeping the edge route checks. Every number is in TUNING.combat (one place, AGENTS 4.10).
 */
import { TUNING } from './tuning.js';
import { hash2i } from './town.js';
import { computeAttackDamage, getVerticalBandAtY } from './domains.js';
import { dungeonGuardSpots, naturalBiome, type Biome, type Structure } from './natural.js';

export type EnemyKind = keyof typeof TUNING.combat.enemies;
export const ENEMY_KINDS: readonly string[] = Object.keys(TUNING.combat.enemies);

/** The weapon id (a TUNING.combat.weapons key) a shop item key stands for, or null (not a weapon). */
export function weaponIdOf(itemKey: string | null | undefined): string | null {
  const k = (itemKey ?? '').toLowerCase();
  if (!k) return null;
  const a = TUNING.combat.weaponAlias[k] ?? k;
  return a !== 'hand' && a in TUNING.combat.weapons ? a : null;
}

/** What the child holds: a weapon id, or 'hand' (a tool or an empty hand punches for 1). */
export function weaponInHand(itemKey: string | null | undefined): string {
  return weaponIdOf(itemKey) ?? 'hand';
}

export function weaponKit(weaponId: string): { reachM: number; cooldownSec: number; ranged: boolean; ammo?: string } {
  return TUNING.combat.weaponKit[weaponId] ?? TUNING.combat.weaponKit.hand!;
}

/** Health points one hit of `weaponId` takes off an enemy (docs/03 D9; a voice skill multiplies it). */
export function hitOnEnemy(weaponId: string, grade: 'word' | 'phrase' | 'sentence' | null = null): number {
  return computeAttackDamage({ weaponId, targetArmorSum: 0, voiceSkillGrade: grade });
}

/** The armour sum of what is worn (docs/03 D9: head, body and feet pieces give 0..3 each). */
export function armourSum(worn: Readonly<Partial<Record<string, string | null>>>): number {
  let sum = 0;
  for (const socket of ['Head_Socket', 'Body_Socket', 'Feet_Socket'] as const) {
    const key = worn[socket];
    const a = key ? TUNING.combat.armour[key] : undefined;
    if (a && a.socket === socket) sum += Math.max(0, Math.min(3, a.value));
  }
  return sum;
}

/**
 * Health points an enemy hit takes off the child: its damage minus the armour sum (never under 1), and the guard
 * (right click held) takes the guardShare off first.
 */
export function hitOnChild(enemyDamage: number, armour: number, guarding: boolean): number {
  const raw = guarding ? Math.ceil(enemyDamage * (1 - TUNING.combat.guardShare)) : enemyDamage;
  return Math.max(1, raw - Math.max(0, armour));
}

/** The gauges are a 0..100 bar for 20 health points (frame/gauges.ts): points to bar percent. */
export function hpToPct(hp: number): number {
  return (hp / TUNING.combat.playerMaxHp) * 100;
}

/** docs/03 D9 the fall: 5% of the coins carried, never more than 100; nothing else is lost. */
export function hospitalFee(coins: number): number {
  return Math.min(TUNING.combat.hospitalFeeMax, Math.floor(Math.max(0, coins) * TUNING.combat.hospitalFeePct));
}

export function enemyDrop(kind: string): { coins: number; item: string } | null {
  const e = TUNING.combat.enemies[kind];
  return e ? { coins: e.dropCoins, item: e.drop } : null;
}

// ---- Where an enemy lives (docs/03 D9 出現)

export interface SpawnSpot {
  /** the standing cell the enemy would appear in (feet y) */
  x: number;
  y: number;
  z: number;
  biome: Biome;
  /** a cave cell of the mine band */
  cave: boolean;
  /** open sky over the cell (surface only) */
  openSky: boolean;
}

/**
 * The enemy kinds that may appear at a spot, by band, biome, cave and time. Not every band of the table exists as
 * land yet (sky islands, the station, the black hole have no terrain): their kinds spawn in the open air of their
 * band wherever a child builds or flies up to it, and the surface table is the same data.
 */
export function enemyKindsAt(spot: SpawnSpot, night: boolean): EnemyKind[] {
  const band = getVerticalBandAtY(spot.y).id;
  const out: EnemyKind[] = [];
  for (const [kind, e] of Object.entries(TUNING.combat.enemies)) {
    if (e.band !== band) continue;
    if (e.night && !night) continue;
    const ok =
      e.where === 'surface'
        ? spot.biome === 'meadow' && spot.openSky
        : e.where === 'cave'
          ? spot.cave && spot.biome === 'meadow'
          : e.where === 'desert'
            ? spot.biome === 'desert' && band === 'mine'
            : e.where === 'snow'
              ? spot.biome === 'snow' && band === 'mine'
              : true; // 'deep' and 'air': anywhere in the band
    if (ok) out.push(kind);
  }
  return out;
}

export interface SpawnPlanInput {
  /** the world's tag turned into a number (the same on every device of the world) */
  seed: number;
  /** floor(time / bucketSec): the same bucket gives the same plan */
  bucket: number;
  player: { x: number; y: number; z: number };
  night: boolean;
  /** enemies alive near the child already */
  alive: number;
  /** a cell near (x, z) the child could meet an enemy in, or null (water, town, inside a block) */
  probe: (x: number, z: number, aroundY: number) => SpawnSpot | null;
  /** is this x,z inside a place that keeps enemies out (the town) */
  safe?: (x: number, z: number) => boolean;
}

export interface PlannedSpawn {
  kind: EnemyKind;
  x: number;
  y: number;
  z: number;
  /** stable id inside the world: same seed + bucket + index = same id (no two devices double an enemy) */
  id: string;
}

/**
 * Who appears this bucket: up to `tries` places on a ring 12–26 m from the child, each rolled from (seed, bucket,
 * try), at most maxNear alive at a time. A swarm (bats) appears as `group` enemies on neighbouring cells.
 */
/**
 * R3227 the guards of a dungeon (docs/03 D9 던전): in its second and third room the band's enemy of the dungeon's biome
 * (bats under the meadow, scorpions under the desert, golems under the snow) stand ready each time bucket, two a room at most,
 * none when `alive` of them already do. Deterministic from (dungeon, bucket); ids are stable inside a bucket.
 */
export function dungeonGuards(s: Structure, bucket: number, aliveIn: (room: number) => number): PlannedSpawn[] {
  const biome = naturalBiome(s.x + 30, s.z);
  const kind: EnemyKind = biome === 'desert' ? 'scorpion' : biome === 'snow' ? 'ice_golem' : 'bat';
  const out: PlannedSpawn[] = [];
  for (const sp of dungeonGuardSpots(s)) {
    const want = Math.min(kind === 'bat' ? 3 : 1, 3 - aliveIn(sp.room));
    for (let g = 0; g < want && aliveIn(sp.room) + g < (kind === 'bat' ? 3 : 1); g++) out.push({ kind, x: sp.x + 0.5 + (g - 1) * 1.2, y: sp.y, z: sp.z + 0.5, id: `${s.id}.r${sp.room}.${bucket}.${g}` });
  }
  return out;
}

export function planSpawns(p: SpawnPlanInput): PlannedSpawn[] {
  const c = TUNING.combat.spawn;
  const out: PlannedSpawn[] = [];
  let alive = p.alive;
  for (let i = 0; i < c.tries && alive < c.maxNear; i++) {
    if (hash2i(p.seed + c.chunkRollSalt, p.bucket, i * 7 + 1) > c.chance) continue;
    const ang = hash2i(p.seed + 3, p.bucket, i * 7 + 2) * Math.PI * 2;
    const rad = c.minM + hash2i(p.seed + 5, p.bucket, i * 7 + 3) * (c.maxM - c.minM);
    const x = Math.floor(p.player.x + Math.cos(ang) * rad);
    const z = Math.floor(p.player.z + Math.sin(ang) * rad);
    if (p.safe?.(x, z)) continue;
    const spot = p.probe(x, z, p.player.y);
    if (!spot) continue;
    const kinds = enemyKindsAt(spot, p.night);
    if (kinds.length === 0) continue;
    const kind = kinds[Math.min(kinds.length - 1, Math.floor(hash2i(p.seed + 9, p.bucket, i * 7 + 4) * kinds.length))]!;
    const n = Math.min(TUNING.combat.enemies[kind]!.group, c.maxNear - alive);
    for (let g = 0; g < n; g++) {
      const dx = g === 0 ? 0 : (hash2i(p.seed + 11, p.bucket * 5 + g, i) - 0.5) * 4;
      const dz = g === 0 ? 0 : (hash2i(p.seed + 13, p.bucket * 5 + g, i) - 0.5) * 4;
      out.push({ kind, x: spot.x + 0.5 + dx, y: spot.y, z: spot.z + 0.5 + dz, id: `${p.bucket}.${i}.${g}` });
      alive++;
    }
  }
  return out;
}

// ---- Voice skills (docs/03 D9): V + a command, matched against lists on the device

export type VoiceGrade = 'word' | 'phrase' | 'sentence';
/**
 * A recognised voice skill: the verb and how much was said. The matching itself is one place for the whole app:
 * `recognizeVoiceSkill` in @lcw/converse (WP-508, list matching, no model); the world passes its answer here.
 */
export interface VoiceSkill {
  verb: string;
  grade: VoiceGrade;
}

export interface SkillEffect {
  verb: string;
  grade: VoiceGrade;
  /** the strength: the grade's multiplier, times the wand bonus */
  power: number;
  /** a sentence adds its side effect (a wider circle) */
  bonus: boolean;
  reachM: number;
  /** seconds a state lasts (freeze, slow, shield, jump, light, hide) */
  seconds: number;
  /** health points of damage (burn, break on a tough block) */
  damage: number;
  /** metres or m/s (push, pull) */
  distance: number;
  /** percent of the health bar (heal) */
  healPct: number;
  /** blocks (break) or helpers (call) */
  count: number;
}

export function skillEffect(skill: VoiceSkill, weaponId: string): SkillEffect {
  const b = TUNING.combat.voiceSkill;
  const power = TUNING.combat.voiceSkillMultiplier[skill.grade] * (weaponId === 'wand' ? TUNING.combat.wandSkillBonus : 1);
  const bonus = skill.grade === 'sentence';
  const secs: Record<string, number> = { freeze: b.freezeSec, slow: b.slowSec, shield: b.shieldSec, jump: b.jumpSec, light: b.lightSec, hide: b.hideSec };
  return {
    verb: skill.verb,
    grade: skill.grade,
    power,
    bonus,
    reachM: b.reachM * (bonus ? 1.5 : 1),
    seconds: (secs[skill.verb] ?? 0) * power,
    damage: skill.verb === 'burn' ? Math.round(b.burnDamage * power) : 0,
    distance: skill.verb === 'push' ? b.pushMps * power : skill.verb === 'pull' ? b.pullM * power : 0,
    healPct: skill.verb === 'heal' ? b.healPct * power : 0,
    count: skill.verb === 'break' ? Math.max(1, Math.round(b.breakRadius * power)) : skill.verb === 'call' ? Math.max(1, Math.round(b.callCount * power)) : 0
  };
}

/** One cooldown for every verb (docs/03 D9: 8 s). */
export function skillReady(lastCastMs: number, nowMs: number): { ready: boolean; waitMs: number } {
  const wait = TUNING.combat.voiceSkillCooldownSec * 1000 - (nowMs - lastCastMs);
  return { ready: wait <= 0, waitMs: Math.max(0, wait) };
}

// ---- the edge route's checks (apps/edge/src/combat.ts) read these

export function isEnemyKind(k: string): k is EnemyKind {
  return Object.prototype.hasOwnProperty.call(TUNING.combat.enemies, k);
}

/** Coins a kill pays, cut so the child's day stays under the cap. */
export function killPay(kind: string, paidToday: number): number {
  const d = enemyDrop(kind);
  if (!d) return 0;
  return Math.max(0, Math.min(d.coins, TUNING.combat.serverCaps.dailyCoins - paidToday));
}

/** The vertical band an enemy kind lives in (the surface is open to everyone; the others need the band reached). */
export function enemyBand(kind: string): string | null {
  return TUNING.combat.enemies[kind]?.band ?? null;
}

/** The soonest (ms) a kill of this kind can follow the last kill: the hits of the best sword it takes, one swing apart. */
export function minKillGapMs(kind: string): number {
  const hp = TUNING.combat.enemies[kind]?.hp ?? 0;
  const c = TUNING.combat.serverCaps;
  return Math.ceil(hp / c.bestHit) * c.swingMs;
}

/** The band that must have been reached before this one (null: open to a child who stands in it), or undefined for an unknown band. */
export function bandPrereq(band: string): string | null | undefined {
  return TUNING.combat.serverCaps.bandPrereq[band];
}

/** The soonest (ms) a child can have gone from one band stop's height to another's, by the elevator or any other way. */
export function bandTravelMs(fromY: number, toY: number): number {
  return Math.ceil((Math.abs(toY - fromY) / TUNING.combat.serverCaps.travelMps) * 1000);
}

/** How many kills of one kind may land inside its `minKillGapMs` window (a swarm falls together: bats come three at a time). */
export function killsPerGap(kind: string): number {
  return Math.max(1, TUNING.combat.enemies[kind]?.group ?? 1);
}

/** Is `y` inside the vertical band `band` (TUNING.verticalBands)? */
export function yInBand(band: string, y: number): boolean {
  const b = TUNING.verticalBands.find((x) => x.id === band);
  return !!b && y >= b.minY && y <= b.maxY;
}
