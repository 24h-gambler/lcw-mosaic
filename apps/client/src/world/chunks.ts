/**
 * Chunk renderer: pulls padded block grids out of the sim-core VoxelWorld (read only), meshes them in a
 * Worker pool (or synchronously when Workers are missing), and draws them as merged **region** meshes:
 * REGION x REGION chunk columns become one opaque and one translucent mesh, so the whole town costs a handful of
 * draw calls instead of one or two per chunk (WP-004 budget). A changed chunk re-merges only its own region.
 * View distance follows the device tier (docs/08 6.6: horizontal 4 / 6 / 8 chunks).
 */
import * as THREE from 'three';
import { CHUNK_SIZE, CubicChunk, VoxelWorld, bandChunkYs, fillNaturalChunk, naturalSurfaceChunkRange } from '@lcw/sim-core';
import { PAD, meshChunk, type ChunkMesh, type GeoBuffers } from './mesher.js';

interface ChunkEntry {
  key: string;
  cx: number;
  cy: number;
  cz: number;
  mesh: ChunkMesh | null;
  version: number;
  meshedVersion: number;
  inFlight: boolean;
  empty: boolean;
}

export interface ChunkMaterials {
  opaque: THREE.Material;
  translucent: THREE.Material;
}

/** Chunk columns per region side (4 x 16 m = 64 m). */
export const REGION = 4;

interface Region {
  key: string;
  rx: number;
  rz: number;
  opaque: THREE.Mesh | null;
  translucent: THREE.Mesh | null;
  dirty: boolean;
  chunks: Set<ChunkEntry>;
}

/**
 * R2861① the open land: a chunk the world never made is the natural ground (sim-core natural.ts). The mesher reads it
 * from a filled stand-in kept in a small cache (neighbours are shared by up to 26 meshes), so untouched land costs the
 * world no chunk and the renderer no repeated fill.
 */
const NATURAL_CACHE_MAX = 256;
const naturalCache = new WeakMap<VoxelWorld, Map<string, CubicChunk>>();

export function chunkOrNatural(world: VoxelWorld, cx: number, cy: number, cz: number): CubicChunk | undefined {
  const key = `${cx},${cy},${cz}`;
  const real = world.chunks.get(key);
  if (real || !world.natural) return real;
  let m = naturalCache.get(world);
  if (!m) {
    m = new Map();
    naturalCache.set(world, m);
  }
  let n = m.get(key);
  if (n) {
    m.delete(key);
    m.set(key, n);
    return n;
  }
  n = new CubicChunk(cx, cy, cz);
  fillNaturalChunk(n);
  m.set(key, n);
  if (m.size > NATURAL_CACHE_MAX) m.delete(m.keys().next().value as string);
  return n;
}

export function extractPadded(world: VoxelWorld, cx: number, cy: number, cz: number): Uint16Array {
  const out = new Uint16Array(PAD * PAD * PAD);
  const S = CHUNK_SIZE;
  // The padded grid touches at most 3 x 3 x 3 source chunks: look them up once (27 map reads instead of one string
  // key per voxel), then index by the per-axis neighbour slot (0 = previous chunk, 1 = this one, 2 = next).
  type Src = ReturnType<VoxelWorld['chunks']['get']>;
  const src: Src[] = new Array<Src>(27);
  for (let dy = 0; dy < 3; dy++) {
    for (let dz = 0; dz < 3; dz++) {
      for (let dx = 0; dx < 3; dx++) src[dy * 9 + dz * 3 + dx] = chunkOrNatural(world, cx + dx - 1, cy + dy - 1, cz + dz - 1);
    }
  }
  // padded index p (0..PAD-1) maps to local coordinate p - 1 in this chunk: slot 0 for p = 0, slot 2 for p = S + 1
  const slot = (p: number): number => (p === 0 ? 0 : p === PAD - 1 ? 2 : 1);
  const local = (p: number): number => (p === 0 ? S - 1 : p === PAD - 1 ? 0 : p - 1);
  let i = 0;
  for (let py = 0; py < PAD; py++) {
    const sy = slot(py) * 9;
    const ly = local(py);
    for (let pz = 0; pz < PAD; pz++) {
      const syz = sy + slot(pz) * 3;
      const lz = local(pz);
      for (let px = 0; px < PAD; px++) {
        const ch = src[syz + slot(px)];
        out[i++] = ch ? ch.getVoxel(local(px), ly, lz) : 0;
      }
    }
  }
  return out;
}

/** Concatenate chunk buffers (each offset by its chunk origin relative to the region origin) into one geometry. */
export function mergeGeo(parts: Array<{ g: GeoBuffers; ox: number; oy: number; oz: number }>): THREE.BufferGeometry | null {
  let verts = 0;
  let idx = 0;
  for (const p of parts) {
    verts += p.g.position.length / 3;
    idx += p.g.index.length;
  }
  if (idx === 0) return null;
  const position = new Float32Array(verts * 3);
  const normal = new Int8Array(verts * 3);
  const tile = new Float32Array(verts * 4);
  const color = new Uint8Array(verts * 3);
  const index = verts > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
  let v = 0;
  let k = 0;
  for (const { g, ox, oy, oz } of parts) {
    const n = g.position.length / 3;
    for (let i = 0; i < n; i++) {
      const a = (v + i) * 3;
      const b = i * 3;
      position[a] = g.position[b]! + ox;
      position[a + 1] = g.position[b + 1]! + oy;
      position[a + 2] = g.position[b + 2]! + oz;
      normal[a] = Math.round(g.normal[b]! * 127);
      normal[a + 1] = Math.round(g.normal[b + 1]! * 127);
      normal[a + 2] = Math.round(g.normal[b + 2]! * 127);
      color[a] = Math.round(g.color[b]! * 255);
      color[a + 1] = Math.round(g.color[b + 1]! * 255);
      color[a + 2] = Math.round(g.color[b + 2]! * 255);
    }
    tile.set(g.tile, v * 4);
    for (let i = 0; i < g.index.length; i++) index[k + i] = g.index[i]! + v;
    v += n;
    k += g.index.length;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normal, 3, true));
  geo.setAttribute('aTile', new THREE.BufferAttribute(tile, 4));
  geo.setAttribute('color', new THREE.BufferAttribute(color, 3, true));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

export class ChunkRenderer {
  private entries = new Map<string, ChunkEntry>();
  private regions = new Map<string, Region>();
  private workers: Worker[] = [];
  private nextWorker = 0;
  private jobId = 0;
  private pending = new Map<number, { key: string; version: number }>();
  readonly group = new THREE.Group();
  meshed = 0;
  visible = 0;
  triangles = 0;
  castShadows = false;
  /** region merges done (stats/tests) */
  merges = 0;

  constructor(
    private world: VoxelWorld,
    private materials: ChunkMaterials,
    workerCount: number,
    makeWorker?: () => Worker
  ) {
    this.group.name = 'chunks';
    if (makeWorker) {
      for (let i = 0; i < workerCount; i++) {
        try {
          const w = makeWorker();
          w.onmessage = (ev: MessageEvent<{ id: number; key: string; mesh: ChunkMesh }>) => this.onResult(ev.data);
          this.workers.push(w);
        } catch {
          break;
        }
      }
    }
    for (const ch of world.chunks.values()) this.track(ch.cx, ch.cy, ch.cz);
  }

  private regionOf(cx: number, cz: number): Region {
    const rx = Math.floor(cx / REGION);
    const rz = Math.floor(cz / REGION);
    const key = `${rx},${rz}`;
    let r = this.regions.get(key);
    if (!r) {
      r = { key, rx, rz, opaque: null, translucent: null, dirty: false, chunks: new Set() };
      this.regions.set(key, r);
    }
    return r;
  }

  private track(cx: number, cy: number, cz: number): ChunkEntry {
    const key = `${cx},${cy},${cz}`;
    let e = this.entries.get(key);
    if (!e) {
      e = { key, cx, cy, cz, mesh: null, version: 1, meshedVersion: 0, inFlight: false, empty: false };
      this.entries.set(key, e);
      this.regionOf(cx, cz).chunks.add(e);
    }
    return e;
  }

  /** Call after a setBlock at (x, y, z): remesh its chunk and any neighbor whose border it touches. */
  markDirtyAt(x: number, y: number, z: number): void {
    const S = CHUNK_SIZE;
    const cx = Math.floor(x / S);
    const cy = Math.floor(y / S);
    const cz = Math.floor(z / S);
    const lx = x - cx * S;
    const ly = y - cy * S;
    const lz = z - cz * S;
    const touch = (a: number, b: number, c: number): void => {
      const e = this.track(a, b, c);
      e.version++;
      e.empty = false;
    };
    touch(cx, cy, cz);
    for (const dx of [-1, 0, 1]) {
      for (const dy of [-1, 0, 1]) {
        for (const dz of [-1, 0, 1]) {
          if (dx === 0 && dy === 0 && dz === 0) continue;
          if (dx === -1 && lx !== 0) continue;
          if (dx === 1 && lx !== S - 1) continue;
          if (dy === -1 && ly !== 0) continue;
          if (dy === 1 && ly !== S - 1) continue;
          if (dz === -1 && lz !== 0) continue;
          if (dz === 1 && lz !== S - 1) continue;
          // the natural ground is there even where no chunk was made (a hole dug at a border shows the next chunk's side)
          if (this.world.natural || this.world.chunks.has(`${cx + dx},${cy + dy},${cz + dz}`)) touch(cx + dx, cy + dy, cz + dz);
        }
      }
    }
  }

  private onResult(r: { id: number; key: string; mesh: ChunkMesh }): void {
    const job = this.pending.get(r.id);
    this.pending.delete(r.id);
    const e = this.entries.get(r.key);
    if (!e || !job) return;
    e.inFlight = false;
    this.install(e, r.mesh, job.version);
  }

  private install(e: ChunkEntry, mesh: ChunkMesh, version: number): void {
    const empty = mesh.opaque.quads === 0 && mesh.translucent.quads === 0;
    const had = e.mesh !== null;
    e.mesh = empty ? null : mesh;
    e.meshedVersion = version;
    e.empty = empty;
    this.meshed++;
    if (!empty || had) this.regionOf(e.cx, e.cz).dirty = true;
  }

  private rebuild(r: Region): void {
    r.dirty = false;
    this.merges++;
    for (const m of [r.opaque, r.translucent]) {
      if (m) {
        this.group.remove(m);
        m.geometry.dispose();
      }
    }
    r.opaque = null;
    r.translucent = null;
    const ox = r.rx * REGION * CHUNK_SIZE;
    const oz = r.rz * REGION * CHUNK_SIZE;
    const op: Array<{ g: GeoBuffers; ox: number; oy: number; oz: number }> = [];
    const tr: Array<{ g: GeoBuffers; ox: number; oy: number; oz: number }> = [];
    for (const e of r.chunks) {
      if (!e.mesh) continue;
      const at = { ox: e.cx * CHUNK_SIZE - ox, oy: e.cy * CHUNK_SIZE, oz: e.cz * CHUNK_SIZE - oz };
      if (e.mesh.opaque.quads > 0) op.push({ g: e.mesh.opaque, ...at });
      if (e.mesh.translucent.quads > 0) tr.push({ g: e.mesh.translucent, ...at });
    }
    const go = mergeGeo(op);
    const gt = mergeGeo(tr);
    if (go) {
      const m = new THREE.Mesh(go, this.materials.opaque);
      m.position.set(ox, 0, oz);
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      m.castShadow = this.castShadows;
      m.receiveShadow = this.castShadows;
      r.opaque = m;
      this.group.add(m);
    }
    if (gt) {
      const m = new THREE.Mesh(gt, this.materials.translucent);
      m.position.set(ox, 0, oz);
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      m.renderOrder = 2;
      r.translucent = m;
      this.group.add(m);
    }
  }

  /**
   * Schedule meshing for chunks around (px, pz) within `radius` chunks, re-merge changed regions and toggle region
   * visibility. `budget` limits synchronous meshes per call when no Worker is available.
   */
  update(px: number, pz: number, radius: number, budget = 4, py?: number): void {
    const pcx = Math.floor(px / CHUNK_SIZE);
    const pcz = Math.floor(pz / CHUNK_SIZE);
    this.streamNatural(pcx, pcz, radius);
    if (py !== undefined) this.streamBands(pcx, Math.floor(py / CHUNK_SIZE), pcz, radius);
    const want: Array<{ e: ChunkEntry; d: number }> = [];
    for (const e of this.entries.values()) {
      const d = Math.max(Math.abs(e.cx - pcx), Math.abs(e.cz - pcz));
      if (d <= radius && !e.inFlight && e.meshedVersion < e.version) want.push({ e, d });
    }
    want.sort((a, b) => a.d - b.d);
    if (this.workers.length > 0) {
      const maxInFlight = this.workers.length * 3;
      for (const { e } of want) {
        if (this.pending.size >= maxInFlight) break;
        this.dispatch(e);
      }
    } else {
      for (const { e } of want.slice(0, budget)) {
        const vox = extractPadded(this.world, e.cx, e.cy, e.cz);
        this.install(e, meshChunk(vox, [e.cx * CHUNK_SIZE, e.cy * CHUNK_SIZE, e.cz * CHUNK_SIZE]), e.version);
      }
    }
    // Merge at most two regions per call so a burst of results never stalls one frame for long.
    const dirty = [...this.regions.values()].filter((r) => r.dirty);
    dirty.sort((a, b) => this.regionDist(a, pcx, pcz) - this.regionDist(b, pcx, pcz));
    let merges = 0;
    for (const r of dirty) {
      if (merges >= 2) break;
      // A region merges once every chunk of it that is in range is meshed (one merge instead of one per chunk).
      // Chunks outside the range never hold it back: they are not scheduled, and merge later when they come in range.
      if (this.regionPending(r, pcx, pcz, radius)) continue;
      this.rebuild(r);
      merges++;
    }
    let vis = 0;
    let tris = 0;
    for (const r of this.regions.values()) {
      const inRange = this.regionDist(r, pcx, pcz) <= radius;
      for (const m of [r.opaque, r.translucent]) {
        if (!m) continue;
        m.visible = inRange;
        if (inRange) tris += (m.geometry.index?.count ?? 0) / 3;
      }
      if (inRange) for (const e of r.chunks) if (e.mesh) vis++;
    }
    this.visible = vis;
    this.triangles = tris;
  }

  /** Chunk columns whose natural surface chunks are tracked (R2861① the open land, `streamNatural`). */
  private naturalCols = new Set<string>();
  private streamAt = '';
  /** the widest range asked for: a short ring (FIRST_RING at a teleport) never gives back the view's meshes */
  private keepRadius = 0;
  /** natural columns tracked (stats/tests) */
  get naturalColumns(): number {
    return this.naturalCols.size;
  }

  /**
   * R2861① the open land streams in around the player: every chunk column in range gets the chunks its natural
   * surface (ground faces and trees) lies in, nearest first; the deep needs none (all stone shows no face until dug,
   * and a dig tracks its chunk by markDirtyAt). Regions left far behind give their meshes back; a natural chunk is
   * dropped (it is the ground again when it comes back in range), a written one is kept to be meshed again.
   */
  private streamNatural(pcx: number, pcz: number, radius: number): void {
    if (!this.world.natural) return;
    this.keepRadius = Math.max(this.keepRadius, radius);
    const at = `${pcx},${pcz},${radius}`;
    if (at === this.streamAt) return;
    let added = 0;
    let done = true;
    for (let d = 0; d <= radius && done; d++) {
      for (let dz = -d; dz <= d; dz++) {
        for (let dx = -d; dx <= d; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== d) continue;
          const cx = pcx + dx;
          const cz = pcz + dz;
          const col = `${cx},${cz}`;
          if (this.naturalCols.has(col)) continue;
          if (added >= 24) {
            done = false;
            continue;
          }
          const [lo, hi] = naturalSurfaceChunkRange(cx, cz);
          for (let cy = lo; cy <= hi; cy++) this.track(cx, cy, cz);
          this.naturalCols.add(col);
          added++;
        }
      }
    }
    if (!done) return;
    this.streamAt = at;
    this.evictFar(pcx, pcz, this.keepRadius + 2);
  }

  /** R3227: band chunks (elevator, islands, station, deep halls) already tracked, and each column's list (the lists do not change). */
  private bandTracked = new Set<string>();
  private bandYs = new Map<string, number[]>();
  private bandAt = '';
  /** The chunks of the vertical bands stream in only within this many chunks (up or down) of the player's own height. */
  static readonly BAND_VIEW_Y = 4;

  /**
   * R3227 the bands of docs/03 3.2 as land (sim-core bands.ts): every column in range may hold chunks far above or below the
   * surface (sky islands at 96..285 m, the station at 400, halls under -150). They are tracked and meshed only when the
   * player is within BAND_VIEW_Y chunks of their height — the town's first ring and a walk on the meadow never mesh them.
   */
  private streamBands(pcx: number, pcy: number, pcz: number, radius: number): void {
    if (!this.world.natural) return;
    const at = `${pcx},${pcy},${pcz},${radius}`;
    if (at === this.bandAt) return;
    this.bandAt = at;
    if (this.bandYs.size > 4096) this.bandYs.clear();
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const col = `${cx},${cz}`;
        let ys = this.bandYs.get(col);
        if (!ys) {
          ys = bandChunkYs(cx, cz);
          this.bandYs.set(col, ys);
        }
        for (const cy of ys) {
          if (Math.abs(cy - pcy) > ChunkRenderer.BAND_VIEW_Y) continue;
          const key = `${cx},${cy},${cz}`;
          if (this.bandTracked.has(key)) continue;
          this.bandTracked.add(key);
          this.track(cx, cy, cz);
        }
      }
    }
  }

  private evictFar(pcx: number, pcz: number, keep: number): void {
    for (const r of [...this.regions.values()]) {
      if (this.regionDist(r, pcx, pcz) <= keep) continue;
      let busy = false;
      for (const e of r.chunks) if (e.inFlight) busy = true;
      if (busy) continue;
      for (const m of [r.opaque, r.translucent]) {
        if (m) {
          this.group.remove(m);
          m.geometry.dispose();
        }
      }
      r.opaque = null;
      r.translucent = null;
      r.dirty = false;
      for (const e of [...r.chunks]) {
        if (this.world.chunks.has(e.key)) {
          e.mesh = null;
          e.meshedVersion = 0;
          continue;
        }
        r.chunks.delete(e);
        this.entries.delete(e.key);
        this.naturalCols.delete(`${e.cx},${e.cz}`);
      }
      if (r.chunks.size === 0) this.regions.delete(r.key);
    }
  }

  /** Chebyshev distance in chunks from the player chunk to the nearest chunk column of the region. */
  private regionDist(r: Region, pcx: number, pcz: number): number {
    const x0 = r.rx * REGION;
    const z0 = r.rz * REGION;
    const dx = pcx < x0 ? x0 - pcx : pcx > x0 + REGION - 1 ? pcx - (x0 + REGION - 1) : 0;
    const dz = pcz < z0 ? z0 - pcz : pcz > z0 + REGION - 1 ? pcz - (z0 + REGION - 1) : 0;
    return Math.max(dx, dz);
  }

  private regionPending(r: Region, pcx: number, pcz: number, radius: number): boolean {
    for (const e of r.chunks) {
      if (Math.max(Math.abs(e.cx - pcx), Math.abs(e.cz - pcz)) > radius) continue;
      if (e.inFlight || e.meshedVersion < e.version) return true;
    }
    return false;
  }

  private dispatch(e: ChunkEntry): void {
    const vox = extractPadded(this.world, e.cx, e.cy, e.cz);
    const id = ++this.jobId;
    this.pending.set(id, { key: e.key, version: e.version });
    e.inFlight = true;
    const w = this.workers[this.nextWorker++ % this.workers.length]!;
    w.postMessage({ id, key: e.key, vox, origin: [e.cx * CHUNK_SIZE, e.cy * CHUNK_SIZE, e.cz * CHUNK_SIZE] }, [vox.buffer]);
  }

  /** In-range chunks still waiting for a mesh, plus in-range regions waiting to be merged. */
  outstanding(px: number, pz: number, radius: number): number {
    const pcx = Math.floor(px / CHUNK_SIZE);
    const pcz = Math.floor(pz / CHUNK_SIZE);
    let n = 0;
    for (const e of this.entries.values()) {
      const d = Math.max(Math.abs(e.cx - pcx), Math.abs(e.cz - pcz));
      if (d <= radius && e.meshedVersion < e.version) n++;
    }
    for (const r of this.regions.values()) if (r.dirty && this.regionDist(r, pcx, pcz) <= radius) n++;
    // natural columns in range not streamed in yet (R2861①): the ground there is not even scheduled
    if (this.world.natural) {
      for (let cz = pcz - radius; cz <= pcz + radius; cz++) {
        for (let cx = pcx - radius; cx <= pcx + radius; cx++) if (!this.naturalCols.has(`${cx},${cz}`)) n++;
      }
    }
    return n;
  }

  /** Region meshes currently visible (each is one draw call before frustum culling). */
  get drawMeshes(): number {
    let n = 0;
    for (const r of this.regions.values()) {
      if (r.opaque?.visible) n++;
      if (r.translucent?.visible) n++;
    }
    return n;
  }

  /** Swaps the block materials on every mesh (a tier change between the fast and the lit material). */
  setMaterials(m: ChunkMaterials): void {
    this.materials = m;
    for (const r of this.regions.values()) {
      if (r.opaque) r.opaque.material = m.opaque;
      if (r.translucent) r.translucent.material = m.translucent;
    }
  }

  setShadows(on: boolean): void {
    this.castShadows = on;
    for (const r of this.regions.values()) {
      if (r.opaque) {
        r.opaque.castShadow = on;
        r.opaque.receiveShadow = on;
      }
    }
  }

  dispose(): void {
    for (const w of this.workers) w.terminate();
    for (const r of this.regions.values()) {
      r.opaque?.geometry.dispose();
      r.translucent?.geometry.dispose();
    }
    this.regions.clear();
    this.entries.clear();
  }
}
