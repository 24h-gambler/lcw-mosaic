/**
 * R3227 the arena in the town meadow (docs/03 D9, docs/08 G13): the gate at the field's west edge (the way into the
 * lobby), the two team flags on their bases and the corner posts of the field. These are props, not blocks: no town
 * block changes (the server's town and every saved plot stay the same), and the field is open meadow already
 * (TUNING.arena.field, scanned with buildTown). One merged geometry per prop (props.ts), team colours from the tokens.
 */
import * as THREE from 'three';
import { COLOR_TOKENS as C } from '@lcw/ui';
import { TUNING, arenaBase, type ArenaTeam } from '@lcw/sim-core';
import { mergePieces } from './props.js';

const hex = (t: keyof typeof C): number => parseInt(C[t].slice(1), 16);
export const TEAM_COLOR: Record<ArenaTeam, number> = { a: hex('sun'), b: hex('sky') };
const WOOD = hex('sun-d');
const POST = hex('ink-700');
const CLOTH = hex('paper-50');

function flagGeometry(team: ArenaTeam, pole = 2.6): THREE.BufferGeometry {
  return mergePieces([
    { w: 0.12, h: pole, d: 0.12, color: POST, x: 0, y: pole / 2, z: 0 },
    { w: 0.05, h: 0.62, d: 0.9, color: TEAM_COLOR[team], x: 0, y: pole - 0.38, z: 0.5 },
    { w: 0.18, h: 0.18, d: 0.18, color: CLOTH, x: 0, y: pole + 0.06, z: 0 }
  ]);
}

function gateGeometry(): THREE.BufferGeometry {
  const w = 3.2;
  return mergePieces([
    { w: 0.34, h: 3.6, d: 0.34, color: WOOD, x: 0, y: 1.8, z: -w / 2 },
    { w: 0.34, h: 3.6, d: 0.34, color: WOOD, x: 0, y: 1.8, z: w / 2 },
    { w: 0.4, h: 0.4, d: w + 0.6, color: WOOD, x: 0, y: 3.6, z: 0 },
    // the sign board under the beam: half Sun, half Sky (the two teams), a white rim
    { w: 0.12, h: 0.7, d: 2.2, color: CLOTH, x: -0.08, y: 3.0, z: 0 },
    { w: 0.14, h: 0.5, d: 1.0, color: TEAM_COLOR.a, x: -0.12, y: 3.0, z: -0.52 },
    { w: 0.14, h: 0.5, d: 1.0, color: TEAM_COLOR.b, x: -0.12, y: 3.0, z: 0.52 },
    // pennants hanging from the beam
    { w: 0.05, h: 0.7, d: 0.4, color: TEAM_COLOR.a, x: 0.1, y: 3.05, z: -1.25 },
    { w: 0.05, h: 0.7, d: 0.4, color: TEAM_COLOR.b, x: 0.1, y: 3.05, z: 1.25 }
  ]);
}

/** The gate, the two base flags and the field's corner posts; carried flags follow their carrier. */
export class ArenaProps {
  readonly root = new THREE.Group();
  private readonly baseFlag: Record<ArenaTeam, THREE.Mesh>;
  private readonly carried: Record<ArenaTeam, THREE.Mesh>;
  /** the ground height a prop stands on (the world's stand height at x, z) */
  constructor(groundAt: (x: number, z: number) => number) {
    this.root.name = 'arena';
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const g = TUNING.arena.gate;
    const gate = new THREE.Mesh(gateGeometry(), mat);
    gate.position.set(g.x, groundAt(g.x, g.z), g.z);
    gate.name = 'arena-gate';
    this.root.add(gate);
    const f = TUNING.arena.field;
    const corner = mergePieces([
      { w: 0.22, h: 1.1, d: 0.22, color: WOOD, x: 0, y: 0.55, z: 0 },
      { w: 0.3, h: 0.16, d: 0.3, color: CLOTH, x: 0, y: 1.12, z: 0 }
    ]);
    for (const [sx, sz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const) {
      const m = new THREE.Mesh(corner, mat);
      const x = f.x + sx * f.halfX;
      const z = f.z + sz * f.halfZ;
      m.position.set(x, groundAt(x, z), z);
      this.root.add(m);
    }
    const make = (team: ArenaTeam, pole: number): THREE.Mesh => new THREE.Mesh(flagGeometry(team, pole), mat);
    this.baseFlag = { a: make('a', 2.6), b: make('b', 2.6) };
    this.carried = { a: make('a', 1.2), b: make('b', 1.2) };
    for (const t of ['a', 'b'] as const) {
      const b = arenaBase(t);
      this.baseFlag[t].position.set(b.x, groundAt(b.x, b.z), b.z);
      this.baseFlag[t].name = `arena-flag-${t}`;
      this.root.add(this.baseFlag[t]);
      this.carried[t].visible = false;
      this.root.add(this.carried[t]);
    }
  }

  /** A flag carried by someone stands on their back (x, y = their feet, z); null = it is home on its base. */
  setFlag(team: ArenaTeam, at: { x: number; y: number; z: number } | null): void {
    this.baseFlag[team].visible = at === null;
    const c = this.carried[team];
    c.visible = at !== null;
    if (at) c.position.set(at.x, at.y + 1.1, at.z);
  }
}
