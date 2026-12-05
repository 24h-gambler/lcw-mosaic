/**
 * R3227 the enemies of docs/03 D9 in the 3D world: drawn, walking toward the child, hurting (the engine says how much
 * through `hurt`), hurt by weapons and voice skills, falling in a puff of stars and smoke (no blood). The rules and
 * numbers are sim-core combat.ts / TUNING.combat; this file is the screen side: meshes, movement, projectiles.
 */
import * as THREE from 'three';
import { TUNING, dungeonRoomAt, getVerticalBandAtY, isCaveCell, naturalBiome, planSpawns, type PlannedSpawn, type EnemyKind, type SpawnSpot } from '@lcw/sim-core';
import { collideHeight } from './blocks.js';

type Def = (typeof TUNING.combat.enemies)[string];

export interface Enemy {
  id: string;
  kind: EnemyKind;
  def: Def;
  hp: number;
  root: THREE.Group;
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** seconds left of each state */
  frozen: number;
  slowed: number;
  burning: number;
  hurtT: number;
  nextAttackAt: number;
  lungeT: number;
  bar: THREE.Mesh;
  barBack: THREE.Mesh;
}

export interface Shot {
  mesh: THREE.Mesh;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  damage: number;
  from: string;
}

const COLORS: Record<string, { body: number; accent: number; eye: number }> = {
  slime: { body: 0x6fd36b, accent: 0x4fb04c, eye: 0x20301f },
  bat: { body: 0x4a3f63, accent: 0x6a5a8c, eye: 0xffe08a },
  scorpion: { body: 0xd9a050, accent: 0x9a6a28, eye: 0x301c08 },
  ice_golem: { body: 0xcfeaff, accent: 0x8cc8f0, eye: 0x2a6fb0 },
  lava_spirit: { body: 0xff7a2b, accent: 0xffc53d, eye: 0xfff3d6 },
  cloud_jellyfish: { body: 0xf4f8ff, accent: 0xbfd8ff, eye: 0x6a8fd0 },
  broken_drone: { body: 0x9aa3b2, accent: 0x5a6270, eye: 0xff5a4a },
  void_fragment: { body: 0x2b1b4a, accent: 0x7a4cc9, eye: 0xe0b8ff }
};

const SIZE: Record<string, number> = { slime: 0.55, bat: 0.28, scorpion: 0.5, ice_golem: 0.95, lava_spirit: 0.7, cloud_jellyfish: 0.6, broken_drone: 0.55, void_fragment: 0.85 };

const boxGeo = new THREE.BoxGeometry(1, 1, 1);
const mats = new Map<number, THREE.MeshLambertMaterial>();
const mat = (c: number): THREE.MeshLambertMaterial => {
  let m = mats.get(c);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color: c, flatShading: true });
    mats.set(c, m);
  }
  return m;
};
const part = (g: THREE.Group, w: number, h: number, d: number, c: number, x: number, y: number, z: number): THREE.Mesh => {
  const m = new THREE.Mesh(boxGeo, mat(c));
  m.scale.set(w, h, d);
  m.position.set(x, y, z);
  g.add(m);
  return m;
};

/** One enemy's body out of a few boxes (each kind its own silhouette). Origin at the feet, facing +z. */
function buildBody(kind: string): THREE.Group {
  const g = new THREE.Group();
  const c = COLORS[kind] ?? COLORS.slime!;
  const s = SIZE[kind] ?? 0.6;
  switch (kind) {
    case 'slime':
      part(g, s * 1.5, s, s * 1.5, c.body, 0, s * 0.5, 0);
      part(g, s * 0.9, s * 0.5, s * 0.9, c.accent, 0, s * 1.15, 0);
      part(g, s * 0.25, s * 0.25, 0.05, c.eye, -s * 0.3, s * 0.65, s * 0.76);
      part(g, s * 0.25, s * 0.25, 0.05, c.eye, s * 0.3, s * 0.65, s * 0.76);
      break;
    case 'bat':
      part(g, s * 1.1, s * 0.9, s * 1.1, c.body, 0, 0, 0);
      part(g, s * 1.8, s * 0.2, s * 1.0, c.accent, -s * 1.3, 0.05, 0);
      part(g, s * 1.8, s * 0.2, s * 1.0, c.accent, s * 1.3, 0.05, 0);
      part(g, s * 0.25, s * 0.25, 0.05, c.eye, -s * 0.25, s * 0.15, s * 0.56);
      part(g, s * 0.25, s * 0.25, 0.05, c.eye, s * 0.25, s * 0.15, s * 0.56);
      break;
    case 'scorpion':
      part(g, s * 1.6, s * 0.6, s * 2.0, c.body, 0, s * 0.4, 0);
      part(g, s * 0.5, s * 0.9, s * 0.5, c.accent, 0, s * 1.0, -s * 1.1);
      part(g, s * 0.35, s * 0.35, s * 0.35, c.eye, 0, s * 1.5, -s * 0.8);
      part(g, s * 0.5, s * 0.4, s * 0.7, c.accent, -s * 0.95, s * 0.4, s * 1.1);
      part(g, s * 0.5, s * 0.4, s * 0.7, c.accent, s * 0.95, s * 0.4, s * 1.1);
      break;
    case 'ice_golem':
      part(g, s * 1.4, s * 1.5, s * 1.0, c.body, 0, s * 1.4, 0);
      part(g, s * 0.8, s * 0.8, s * 0.8, c.accent, 0, s * 2.45, 0);
      part(g, s * 0.5, s * 1.4, s * 0.5, c.body, -s * 1.0, s * 1.4, 0);
      part(g, s * 0.5, s * 1.4, s * 0.5, c.body, s * 1.0, s * 1.4, 0);
      part(g, s * 0.6, s * 0.7, s * 0.6, c.accent, -s * 0.4, s * 0.35, 0);
      part(g, s * 0.6, s * 0.7, s * 0.6, c.accent, s * 0.4, s * 0.35, 0);
      part(g, s * 0.2, s * 0.2, 0.05, c.eye, -s * 0.2, s * 2.5, s * 0.41);
      part(g, s * 0.2, s * 0.2, 0.05, c.eye, s * 0.2, s * 2.5, s * 0.41);
      break;
    case 'lava_spirit':
      part(g, s * 1.0, s * 1.4, s * 1.0, c.body, 0, s * 0.8, 0);
      part(g, s * 0.6, s * 0.6, s * 0.6, c.accent, 0, s * 1.8, 0);
      part(g, s * 0.3, s * 0.3, 0.05, c.eye, 0, s * 1.2, s * 0.52);
      break;
    case 'cloud_jellyfish':
      part(g, s * 1.6, s * 0.8, s * 1.6, c.body, 0, s * 0.9, 0);
      for (const [x, z] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]] as const) part(g, s * 0.18, s * 0.9, s * 0.18, c.accent, x * s, s * 0.2, z * s);
      part(g, s * 0.25, s * 0.25, 0.05, c.eye, -s * 0.3, s * 0.95, s * 0.81);
      part(g, s * 0.25, s * 0.25, 0.05, c.eye, s * 0.3, s * 0.95, s * 0.81);
      break;
    case 'broken_drone':
      part(g, s * 1.2, s * 0.5, s * 1.2, c.body, 0, s * 0.5, 0);
      part(g, s * 2.2, s * 0.1, s * 0.3, c.accent, 0, s * 0.85, 0);
      part(g, s * 0.3, s * 0.1, s * 2.2, c.accent, 0, s * 0.85, 0);
      part(g, s * 0.3, s * 0.3, 0.05, c.eye, 0, s * 0.5, s * 0.61);
      break;
    default:
      part(g, s * 1.2, s * 1.2, s * 1.2, c.body, 0, s * 0.8, 0);
      part(g, s * 0.6, s * 0.6, s * 0.6, c.accent, s * 0.7, s * 1.5, 0);
      part(g, s * 0.3, s * 0.3, 0.05, c.eye, 0, s * 0.9, s * 0.62);
  }
  return g;
}

/** The sphere a click or shot has to touch: about as tall as the body. */
export function enemyRadius(kind: string): number {
  return (SIZE[kind] ?? 0.6) * 1.1 + 0.25;
}
export function enemyHeight(kind: string): number {
  return (SIZE[kind] ?? 0.6) * (kind === 'ice_golem' ? 3.0 : kind === 'lava_spirit' ? 2.2 : 1.4);
}

const SHOT_GEO = new THREE.BoxGeometry(0.07, 0.07, 0.5);
const ARROW_MAT = new THREE.MeshLambertMaterial({ color: 0xe8d9b0 });
const PEBBLE_MAT = new THREE.MeshLambertMaterial({ color: 0xb8bcc4 });

export interface EnemyHooks {
  /** an enemy reached the child: how many health points it takes, and from where it came (m) */
  hurt(e: Enemy, hp: number, fromX: number, fromZ: number): void;
  /** the floor of a cell column: the surface y for a walker (fromY down); a flyer ignores it */
  floorAt(x: number, z: number, fromY: number): number;
  /** is the cell solid (a flyer or a shot stops at it) */
  solidAt(x: number, y: number, z: number): boolean;
  burst(x: number, y: number, z: number, color: number, n: number, speed: number, size: number, life: number): void;
  sound(name: string): void;
}

export class EnemyField {
  readonly root = new THREE.Group();
  readonly enemies = new Map<string, Enemy>();
  readonly shots: Shot[] = [];
  /** the child cannot be found until then (voice skill hide), performance.now seconds */
  hiddenUntil = 0;
  private t = 0;

  constructor(private readonly hooks: EnemyHooks) {}

  get alive(): number {
    return this.enemies.size;
  }

  add(p: PlannedSpawn, idPrefix: string): Enemy | null {
    const id = `${idPrefix}${p.id}`;
    if (this.enemies.has(id)) return null;
    const def = TUNING.combat.enemies[p.kind];
    if (!def) return null;
    const root = buildBody(p.kind);
    root.position.set(p.x, p.y, p.z);
    const h = enemyHeight(p.kind);
    const barBack = new THREE.Mesh(boxGeo, new THREE.MeshBasicMaterial({ color: 0x20242c, depthTest: false, transparent: true }));
    barBack.scale.set(0.9, 0.09, 0.02);
    barBack.position.set(0, h + 0.35, 0);
    barBack.renderOrder = 10;
    const bar = new THREE.Mesh(boxGeo, new THREE.MeshBasicMaterial({ color: 0x4cd964, depthTest: false, transparent: true }));
    bar.scale.set(0.86, 0.06, 0.03);
    bar.position.set(0, h + 0.35, 0.01);
    bar.renderOrder = 11;
    root.add(barBack, bar);
    this.root.add(root);
    const e: Enemy = { id, kind: p.kind, def, hp: def.hp, root, x: p.x, y: p.y, z: p.z, yaw: 0, frozen: 0, slowed: 0, burning: 0, hurtT: 0, nextAttackAt: this.t + 0.8, lungeT: 0, bar, barBack };
    this.enemies.set(id, e);
    return e;
  }

  remove(e: Enemy): void {
    this.root.remove(e.root);
    this.enemies.delete(e.id);
    (e.bar.material as THREE.Material).dispose();
    (e.barBack.material as THREE.Material).dispose();
  }

  clear(): void {
    for (const e of [...this.enemies.values()]) this.remove(e);
    for (const s of this.shots) this.root.remove(s.mesh);
    this.shots.length = 0;
  }

  /** Enemies far from the child go (they were spawned for where it is). */
  despawnFar(px: number, pz: number): void {
    for (const e of [...this.enemies.values()]) if (Math.hypot(e.x - px, e.z - pz) > TUNING.combat.spawn.despawnM) this.remove(e);
  }

  /** The nearest enemy a ray touches within `maxDist`: its sphere around the middle of the body. */
  pick(ray: THREE.Ray, maxDist: number): { enemy: Enemy; dist: number } | null {
    let best: { enemy: Enemy; dist: number } | null = null;
    const c = new THREE.Vector3();
    const tmp = new THREE.Vector3();
    for (const e of this.enemies.values()) {
      c.set(e.x, e.y + enemyHeight(e.kind) * 0.5, e.z);
      const r = enemyRadius(e.kind) + (enemyHeight(e.kind) > 2 ? 0.3 : 0);
      ray.closestPointToPoint(c, tmp);
      if (tmp.distanceTo(c) > r) continue;
      const along = ray.origin.distanceTo(tmp);
      if (along > maxDist || ray.direction.dot(tmp.clone().sub(ray.origin)) < 0) continue;
      if (!best || along < best.dist) best = { enemy: e, dist: along };
    }
    return best;
  }

  /** Take `hp` off an enemy; true when it fell. */
  damage(e: Enemy, hp: number): boolean {
    e.hp -= hp;
    e.hurtT = 0.3;
    const mid = enemyHeight(e.kind) * 0.5;
    this.hooks.burst(e.x, e.y + mid, e.z, 0xffe08a, 6, 3.2, 0.1, 0.7); // stars
    this.hooks.burst(e.x, e.y + mid, e.z, 0xd8dde6, 5, 1.4, 0.18, 0.9); // smoke
    this.hooks.sound('hit');
    const w = Math.max(0, e.hp / e.def.hp);
    e.bar.scale.x = 0.86 * w;
    e.bar.position.x = -0.43 * (1 - w);
    (e.bar.material as THREE.MeshBasicMaterial).color.setHex(w > 0.5 ? 0x4cd964 : w > 0.25 ? 0xffc53d : 0xff5a4a);
    return e.hp <= 0;
  }

  /** The puff an enemy leaves when it falls. */
  poof(e: Enemy): void {
    const mid = enemyHeight(e.kind) * 0.5;
    this.hooks.burst(e.x, e.y + mid, e.z, 0xffe08a, 16, 4, 0.14, 1.1);
    this.hooks.burst(e.x, e.y + mid, e.z, 0xd8dde6, 12, 2, 0.24, 1.2);
    this.hooks.sound('down');
  }

  shoot(from: THREE.Vector3, dir: THREE.Vector3, damage: number, ammo: string): void {
    const mesh = new THREE.Mesh(SHOT_GEO, ammo === 'pebble' ? PEBBLE_MAT : ARROW_MAT);
    mesh.position.copy(from);
    mesh.lookAt(from.clone().add(dir));
    this.root.add(mesh);
    const v = TUNING.combat.projectileSpeed;
    this.shots.push({ mesh, x: from.x, y: from.y, z: from.z, vx: dir.x * v, vy: dir.y * v, vz: dir.z * v, life: TUNING.combat.projectileLifeSec, damage, from: ammo });
  }

  /**
   * One frame: walkers and flyers go for the child (unless it hides, a frozen one stands, a slowed one drags), hit when
   * close and the swing is ready, burn, and shots fly. the callbacks say a shot landed or a burn finished one.
   */
  update(dt: number, child: { x: number; y: number; z: number }, canHurt: boolean, cbs: { shotHit(e: Enemy, dmg: number): void; burnFell(e: Enemy): void }): void {
    this.t += dt;
    const hidden = performance.now() / 1000 < this.hiddenUntil;
    for (const e of [...this.enemies.values()]) {
      e.hurtT = Math.max(0, e.hurtT - dt);
      e.lungeT = Math.max(0, e.lungeT - dt);
      if (e.frozen > 0) e.frozen -= dt;
      if (e.slowed > 0) e.slowed -= dt;
      if (e.burning > 0) {
        e.burning -= dt;
        if (Math.floor((e.burning + dt) * 2) !== Math.floor(e.burning * 2)) {
          this.hooks.burst(e.x, e.y + 0.6, e.z, 0xff9a3a, 3, 1.2, 0.1, 0.6);
          if (this.damage(e, 1)) {
            cbs.burnFell(e);
            continue;
          }
        }
      }
      const dx = child.x - e.x;
      const dz = child.z - e.z;
      const dist = Math.hypot(dx, dz);
      const aware = !hidden && dist < e.def.aggroM;
      if (e.frozen <= 0 && aware && dist > 0.9) {
        const sp = e.def.speed * (e.slowed > 0 ? 0.4 : 1) * dt;
        const nx = e.x + (dx / dist) * sp;
        const nz = e.z + (dz / dist) * sp;
        if (e.def.flies) {
          const ty = child.y + 1.0 + Math.sin(this.t * 2 + e.x) * 0.4;
          const ny = e.y + Math.max(-sp, Math.min(sp, ty - e.y));
          if (!this.hooks.solidAt(Math.floor(nx), Math.floor(ny), Math.floor(nz))) {
            e.x = nx;
            e.z = nz;
            e.y = ny;
          } else e.y += sp; // over the wall
        } else {
          const fy = this.hooks.floorAt(nx, nz, Math.ceil(e.y) + 2);
          // a step up of at most one block, down any way; a wall (more than that) turns it aside
          if (fy - e.y <= 1.05) {
            e.x = nx;
            e.z = nz;
            e.y += (fy - e.y) * Math.min(1, dt * 12);
          }
        }
        e.yaw = Math.atan2(dx, dz);
      } else if (e.frozen <= 0 && !e.def.flies) {
        e.y += (this.hooks.floorAt(e.x, e.z, Math.ceil(e.y) + 2) - e.y) * Math.min(1, dt * 12);
      }
      // the swing at the child
      const dy = child.y + 0.9 - (e.y + enemyHeight(e.kind) * 0.5);
      if (canHurt && !hidden && e.frozen <= 0 && dist < 1.5 + enemyRadius(e.kind) * 0.4 && Math.abs(dy) < 1.8 && this.t >= e.nextAttackAt) {
        e.nextAttackAt = this.t + e.def.attackCdSec;
        e.lungeT = 0.25;
        this.hooks.hurt(e, e.def.damage, e.x, e.z);
      }
      const bob = e.def.flies ? Math.sin(this.t * 3 + e.x) * 0.15 : 0;
      const lunge = e.lungeT > 0 ? Math.sin((e.lungeT / 0.25) * Math.PI) * 0.35 : 0;
      e.root.position.set(e.x + Math.sin(e.yaw) * lunge, e.y + bob + (e.hurtT > 0 ? Math.sin((e.hurtT / 0.3) * Math.PI) * 0.25 : 0), e.z + Math.cos(e.yaw) * lunge);
      e.root.rotation.y = e.yaw;
      const sq = e.frozen > 0 ? 1 : 1 + Math.sin(this.t * 6 + e.z) * 0.04;
      e.root.scale.set(1, sq, 1);
      // the bar and its backing face the camera loosely: they stay on the body's front, always upright
      e.bar.visible = e.barBack.visible = e.hp < e.def.hp;
    }
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const s = this.shots[i]!;
      s.life -= dt;
      s.vy -= (s.from === 'pebble' ? 14 : 6) * dt;
      const nx = s.x + s.vx * dt;
      const ny = s.y + s.vy * dt;
      const nz = s.z + s.vz * dt;
      let gone = s.life <= 0 || this.hooks.solidAt(Math.floor(nx), Math.floor(ny), Math.floor(nz));
      if (!gone) {
        for (const e of this.enemies.values()) {
          const c = enemyRadius(e.kind) + 0.15;
          if (Math.hypot(nx - e.x, nz - e.z) < c && ny > e.y - 0.2 && ny < e.y + enemyHeight(e.kind) + 0.3) {
            cbs.shotHit(e, s.damage);
            gone = true;
            break;
          }
        }
      }
      s.x = nx;
      s.y = ny;
      s.z = nz;
      s.mesh.position.set(nx, ny, nz);
      if (gone) {
        this.root.remove(s.mesh);
        this.shots.splice(i, 1);
      }
    }
  }
}

/** The surface a walker may stand on at (x,z), scanning down from `fromY`: the top of the first solid block. */
export function floorFrom(getBlock: (x: number, y: number, z: number) => number, x: number, z: number, fromY: number, minY: number): number {
  const bx = Math.floor(x);
  const bz = Math.floor(z);
  for (let y = fromY; y >= minY; y--) {
    const h = collideHeight(getBlock(bx, y, bz));
    if (h > 0) return y + h;
  }
  return minY;
}

/**
 * What the spawn plan may find at (x, z) near height `aroundY`: the standing cell (floor with two cells of air over it,
 * its biome, whether it is a natural cave cell and whether the sky is open), or in the open-air bands (sky island,
 * station, deep space) an air cell at the child's height; null = no floor or no room (water, rock, a wall).
 */
export function probeColumn(getBlock: (x: number, y: number, z: number) => number, x: number, z: number, aroundY: number): SpawnSpot | null {
  const band = getVerticalBandAtY(aroundY).id;
  const biome = naturalBiome(x, z);
  const solid = (y: number): boolean => collideHeight(getBlock(x, y, z)) > 0;
  const air = (y: number): boolean => !solid(y) && getBlock(x, y, z) === 0;
  if (band === 'sky_island' || band === 'space_station' || band === 'deep_space') {
    const y = Math.floor(aroundY) + 1;
    return air(y) && air(y + 1) ? { x, y, z, biome: 'meadow', cave: false, openSky: true } : null;
  }
  for (let y = Math.floor(aroundY) + 8; y >= Math.floor(aroundY) - 12; y--) {
    if (!solid(y)) continue;
    const fy = y + collideHeight(getBlock(x, y, z));
    if (!air(y + 1) || !air(y + 2)) return null;
    let open = true;
    for (let u = y + 3; u <= y + 12 && open; u++) if (solid(u)) open = false;
    return { x, y: fy, z, biome, cave: isCaveCell(x, y + 1, z) || dungeonRoomAt(x, y + 1, z) !== null, openSky: open };
  }
  return null;
}

/** The town map (288 m square, the sectors and the minimap) keeps enemies out: they live on the open land around it. */
export const inTownMap = (x: number, z: number): boolean => x >= 0 && z >= 0 && x < TUNING.world.sizeX && z < TUNING.world.sizeZ;

export { planSpawns };
