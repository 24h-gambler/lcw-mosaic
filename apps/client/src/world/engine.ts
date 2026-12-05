/**
 * The running world: renderer, town, characters, camera, input, HUD and the WorldHandle methods (docs/19 2장).
 * Rendering is Three.js (AGENTS 2); every block change goes through VoxelWorld.setBlock (AGENTS 4.1).
 */
import * as THREE from 'three';
import { drawState } from './draw-state.js';
import { BK, TRADE_COUNTER, TUNING, VoxelWorld, armourSum, getVerticalBandAtY, AIRLOCK, HAZARD_SUIT, bandHazard, hashSeedToUint32, hitOnChild, hitOnEnemy, hpToPct, lootChestAt, mineTierOf, parseRef, pickTier, planSpawns, skillEffect, skillReady, structureAt, dungeonGuards, toolBreakSeconds, weaponInHand, weaponKit, effectiveHeld, wearKeyOf, type ItemRef, type PlotOp, type SpawnSpot } from '@lcw/sim-core';
import { recognizeVoiceSkill } from '@lcw/converse';
import { arenaBase, arenaSkillReach, type ArenaTeam, type ArenaView, type PvpMode } from '@lcw/sim-core';
import { ArenaProps } from './arena-props.js';
import { ARENA_STRINGS as AR } from './arena-strings.js';
import { EnemyField, enemyHeight, enemyRadius, floorFrom, probeColumn, inTownMap, type Enemy } from './combat.js';
import { createBrowserSpeechEngine, type SpeechSession } from '../dialog/speech.js';
import type { BuildAccess, CreateWorldOptions, DirectorEventKind, GraphicsSettings, NpcRef, RoomCheckInfo, SceneId, WorldHandle, WorldStats, WorldTier } from './api.js';
import { SCENE_IDS } from './api.js';
import { atlasSteps, TILE_PX } from './atlas.js';
import { TILE_NAMES, blockLook, collideHeight } from './blocks.js';
import type { RoomOut } from './room-client.js';
import { OPEN_SHOP_EVENT, OPEN_TRADE_EVENT } from '../frame/shop-api.js';
import { BlobShadows, CHAR_HEIGHT, VoxelCharacter } from './character.js';
import { ChunkRenderer } from './chunks.js';
import { makeBlockMaterials } from './materials.js';
import { AutoTierPicker, ResolutionGovernor, TIER_SETTINGS, graphicsFor } from './tiers.js';
import { Effects } from './effects.js';
import { WorldHud } from './hud.js';
import { STEP_UP_MAX, STEP_UP_SMALL, jumpWanted, makeBody, pickVoxel, raycastDistance, stepBody, type Body, type MoveIntent } from './physics.js';
import { Butterflies, Windmill, makeItemModel } from './props.js';
import { Storefronts } from './storefront.js';
import { MINIMAP_AREA, Wayfinder, minimapSteps, type MapPerson } from './wayfinding.js';
import { TILE_LAYER, BLOCK_LOOKS } from './blocks.js';
import { tileAverageColor } from './atlas.js';
import { Sfx } from './sfx.js';
import { onPageActivation } from '../audio/runtime.js';
import { Sky } from './sky.js';
import { BLOCK_NAMES_KO, ENEMY_NAMES, ITEM_NAMES_KO, NPC_GREETINGS_EN, PLACE_NAMES_KO, SCENE_TITLES_KO, WORLD_STRINGS as W, type OpenPlace, npcName, welcomeBackEn, buildHelpDesktopFor, buildHelpGuestDesktopFor, buildHelpWorldDesktopFor, DEFAULT_KEY_HINTS, type KeyHintLabels, worldSay } from './strings.js';
import { PlotBuilder, type Aim, type BuildReason, type CellChange } from './build.js';
import { BuildHud, BuildIcons, refNameKo } from './build-hud.js';
import { BuildView } from './build-view.js';
import { PLOT_REFRESH_EVENT, PlotSync } from './plot-sync.js';
import { PLACE_EVENT, openPlaceAt } from './explore-place.js';
import { buildMapInfo } from './map-info.js';
import { DEFAULT_CAM_MODE, EYE_Y, NPC_FACE_Y, cycleCamMode, dialogShot, toggleMirror, toggleThirdPerson, type CamMode } from './dialog-shot.js';
import { FirstPersonHands } from './viewmodel.js';
import { PeerAvatars, peerLook } from './peers.js';
import { Buddy } from './buddy.js';
import { SeasonWeather } from './season.js';
import { clampPitch, firstPersonDir, followCamera, makeCamFollow, viewErrorDeg } from './cam-follow.js';
import { TEACHER_NPC_ID, disposePlate, makePlate, npcTalkScore, pickableNpc, plateText, teacherDef, teacherTarget } from './visitor.js';
import { BLOCK_PALETTE, WORLD_TIME_FLOWS, WORLD_TIME_HOUR, type WorldSetupChoice } from '@lcw/content';
import { browserStore } from './identity.js';
import { blockTokenMap, plotSnapshot, publishShowroom } from './showroom.js';
import { NPCS, SCENES, WANDERERS, buildTownSteps, npcTalkable, sceneRoute, standHeight, talkSpotFor, terrainHeight, type NpcDef, type NpcLook, type Spot } from './town.js';

export { TIER_SETTINGS };

const PLAYER_LOOK: NpcLook = { skin: 0xf2c7a5, hair: 0x2a2320, shirt: 0x3fa9f5, pants: 0x2f3b52, shoes: 0xff6b4a, hairStyle: 'short' };
export const TALK_RANGE = 3.6;
/** a hand turn of the view holds off the walk's own view pull and arrival turn this long (ms) */
const LOOK_HOLD_MS = 800;
/** within this of a scene's standing spot the child is visiting that scene (m) */
const VISIT_R = 10;
const CAM_DIST_DEFAULT = 6.2;


interface NpcRt {
  def: NpcDef;
  ref: NpcRef;
  char: VoxelCharacter;
  pos: THREE.Vector3;
  yaw: number;
  homeYaw: number;
  path: Array<[number, number]>;
  speed: number;
  greeted: boolean;
  /** a play-fighting hit just landed on the person this figure stands for (the hop's time left, s) */
  hurtT?: number;
}

interface WalkerRt {
  char: VoxelCharacter;
  route: Array<[number, number]>;
  i: number;
  pos: THREE.Vector3;
  yaw: number;
  pause: number;
}


/** A text box: every key is its own (review M1). */
export function keyIsTyping(t: HTMLElement | null): boolean {
  if (!t) return false;
  if (t.tagName === 'INPUT') return !PRESS_INPUT_TYPES.has(((t as HTMLInputElement).type || 'text').toLowerCase());
  return t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable === true;
}

/** Something a key presses (a button, a link, a checkbox): only Space, Enter and Tab stay with it. */
export function keyIsPressable(t: HTMLElement | null): boolean {
  if (!t) return false;
  if (t.tagName === 'INPUT') return PRESS_INPUT_TYPES.has(((t as HTMLInputElement).type || 'text').toLowerCase());
  return t.tagName === 'BUTTON' || t.tagName === 'A' || t.tagName === 'SUMMARY' || t.getAttribute?.('role') === 'button';
}

const PRESS_INPUT_TYPES: ReadonlySet<string> = new Set(['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'color', 'file']);
/** Keys a focused button keeps (press it, or move to the next one); every other key plays. */
export const PAGE_KEYS_ON_BUTTONS: ReadonlySet<string> = new Set(['Space', 'Enter', 'NumpadEnter', 'Tab']);
/**
 * R331 (Dan 11-23 '마우스 안 눌러도 화면이 움직이고'): a walk or talk key takes the pointer, no click needed. The browser
 * wants one user gesture for a pointer lock; a key press is one (HTML user activation: any keydown but Esc). Measured
 * 11-24 in a headed Chromium: a lock asked with no gesture and one asked on Esc are refused (NotAllowedError), one
 * asked on W or E is granted. Esc stays the key that frees the mouse.
 */
export const LOCK_KEYS: ReadonlySet<string> = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function isTouchDevice(): boolean {
  return typeof window !== 'undefined' && (('ontouchstart' in window) || navigator.maxTouchPoints > 0) && matchMedia('(pointer: coarse)').matches;
}

/** Chunk rings meshed before the first frame (Chebyshev distance in chunks; 2 = an 80 m square). */
export const FIRST_RING = 2;
/** Longest the first-ring meshing may hold the loading card (the rest of the 3 s budget is town + first frame). */
export const FIRST_SCREEN_CAP_MS = 2000;

/**
 * Longest the start-up waits for the ground around the player before showing the world anyway (a child must never
 * sit on the loading card forever; under normal load the ground is ready in well under a second).
 */
export const GROUND_CAP_MS = 30_000;
/** Main-thread slice for start-up work between handing the frame back (well under the 50 ms long-task line). */
export const START_SLICE_MS = 12;

function wait(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Hand the main thread back for a moment (input, paint) between start-up slices. */
function yieldToMain(): Promise<void> {
  const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (s?.yield) return s.yield();
  return new Promise((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => r();
    ch.port2.postMessage(0);
  });
}

/** Run a step generator in slices of about START_SLICE_MS, yielding to the main thread in between. */
async function runSliced<T>(steps: Generator<void, T>): Promise<T> {
  let t0 = performance.now();
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (performance.now() - t0 >= START_SLICE_MS) {
      await yieldToMain();
      t0 = performance.now();
    }
  }
}

export async function createWorldEngine(opts: CreateWorldOptions): Promise<WorldHandle> {
  const { canvas } = opts;
  // Start-up phases (ms since createWorld), read back through getStats().startup for the 3 s first-screen budget.
  const tStart = performance.now();
  const startup: Record<string, number> = {};
  const mark = (k: string): void => {
    startup[k] = Math.round(performance.now() - tStart);
    // also on the page timeline, so a trace (Lighthouse, DevTools) shows where each start-up phase ends
    try {
      performance.mark(`lcw:${k}`);
    } catch {
      /* marks unsupported */
    }
  };
  const tier = TIER_SETTINGS[opts.tier];
  const hudParent = opts.hudRoot ?? canvas.parentElement ?? document.body;
  const touch = isTouchDevice();
  let reduceMotion = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** headless picture runs (?shots=1) and dev builds get the debugPose hook */
  const shotsMode = import.meta.env.DEV || (typeof location !== 'undefined' && /[?&]shots=1(?:&|$)/.test(location.search));
  // G14 look settings (setLookSettings): mouse and touch drag speed, up/down inversion (-1).
  let lookMouse = 1;
  let lookTouch = 1;
  let lookY = 1;
  /** G14 "auto jump" (off by default, R2625 ②): walk up a whole block without pressing jump */
  let autoJump = false;

  // ---- HUD first so the loading card shows while the town is built.
  /** R3227: when a jump press began (ms of performance.now): physics.ts jumpWanted keeps it for JUMP_BUFFER_MS, so a tap shorter than one frame of a slow device is still a jump */
  let jumpPressedAt = -1e9;
  let ladderHinted = false;
  const jumpTrack: { from: { body: number; cam: number; bodyMax: number; camMax: number } | null; last: { body: number; cam: number; n: number } | null } = { from: null, last: null };
  const input = { fwd: 0, side: 0, run: false, jump: false, stickX: 0, stickZ: 0, stick: false, keys: new Set<string>() };
  // docs/08 7.1 (Dan 11-16 09:20): first person by default, F5 third person, Tab the mirror
  let camMode: CamMode = DEFAULT_CAM_MODE;
  let viewErr = 0;
  let viewErrMax = 0;
  let camBeforeMirror: Exclude<CamMode, 'mirror'> = DEFAULT_CAM_MODE;
  let camYaw = 0;
  let camPitch = 0.32;
  let camDist = CAM_DIST_DEFAULT;
  const sfx = new Sfx();
  let tryTalk = (): void => undefined;
  const hud = new WorldHud(hudParent, {
    onTalk: () => tryTalk(),
    onJump: (down) => {
      if (down) jumpPressedAt = performance.now();
      input.jump = down;
    },
    onView: () => cycleView(),
    onAttack: () => attackAt(viewW / 2, viewH / 2),
    onGuard: (down) => guardOn(down),
    onSkill: (down) => (down ? startSkillVoice() : stopSkillVoice()),
    onStick: (dx, dz, active) => {
      input.stickX = dx;
      input.stickZ = dz;
      input.stick = active;
    },
    onLook: (dx, dy) => {
      camYaw -= dx * 0.008 * lookTouch;
      lookAt = performance.now();
      camPitch = clampPitch(camPitch + dy * 0.006 * lookTouch * lookY, camMode === 'first');
    },
    onSlot: (i) => {
      hud.selectSlot(i);
      sfx.play('ui.click');
      slotPicked(i);
    }
  });
  hud.setTouch(touch);
  hud.setCamMode(camMode);
  hud.setLoading(0.05, false);
  await wait(16);

  // ---- Town (deterministic, system actor through setBlock).
  // Built in slices between frames (~12 ms each): one 300–900 ms task froze the page and the loading bar on tablets.
  const world = new VoxelWorld();
  await runSliced(buildTownSteps(world));
  mark('town');
  hud.setLoading(0.45, false);
  await wait(0);

  // ---- Renderer.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: tier.antialias, powerPreference: 'high-performance', alpha: false });
  const basePixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  // G14 화면 설정 over the start tier (setGraphics changes these live). Antialias and the particle cap stay what the
  // world started with; the block material follows the tier (high or shadows on: lit, else fast), so shadows come and go
  // with a tier change or the shadow switch on any world (applyGraphics swaps the chunk materials).
  let tierName: WorldTier = opts.tier;
  const canShadow = true;
  let gfxReq: GraphicsSettings = opts.graphics ?? { quality: opts.tier, viewChunks: null, shadows: null, renderScale: null };
  if (gfxReq.quality !== 'auto') tierName = gfxReq.quality;
  let gfx = graphicsFor(tierName, gfxReq, canShadow);
  let autoPick: AutoTierPicker | null = gfxReq.quality === 'auto' ? new AutoTierPicker(tierName) : null;
  let governor = new ResolutionGovernor({ pixelScale: gfx.renderScale, minScale: gfx.minScale, targetFps: gfx.targetFps });
  renderer.setPixelRatio(basePixelRatio * governor.scale);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = gfx.shadows;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 600);
  let viewChunks = gfx.viewChunks;
  let viewDistance = viewChunks * 16;
  const sky = new Sky(scene, viewDistance);
  const skyDefaultHour = sky.hour;
  sky.clouds.visible = gfx.clouds;
  {
    sky.sun.castShadow = gfx.shadows;
    sky.sun.shadow.mapSize.set(2048, 2048);
    const c = sky.sun.shadow.camera;
    c.left = -45;
    c.right = 45;
    c.top = 45;
    c.bottom = -45;
    c.near = 1;
    c.far = 220;
    sky.sun.shadow.bias = -0.0006;
    sky.sun.shadow.normalBias = 0.04;
  }

  const atlasPixels = await runSliced(atlasSteps());
  const atlas = new THREE.DataArrayTexture(atlasPixels, TILE_PX, TILE_PX, TILE_NAMES.length);
  atlas.format = THREE.RGBAFormat;
  atlas.type = THREE.UnsignedByteType;
  // Soft painted toy look: linear filtering on 32 px tiles (array layers never bleed into each other).
  atlas.magFilter = THREE.LinearFilter;
  atlas.minFilter = THREE.LinearMipmapLinearFilter;
  // anisotropic filtering only where the GPU has room (it is expensive on tablets and software GL)
  if (opts.tier === 'high') atlas.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  atlas.generateMipmaps = true;
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.needsUpdate = true;
  mark('atlas');
  /** Block materials per mode, made once each (a tier change swaps them on every chunk mesh). */
  const matsByMode: Partial<Record<'fast' | 'lit', ReturnType<typeof makeBlockMaterials>>> = {};
  const matsFor = (mode: 'fast' | 'lit') => (matsByMode[mode] ??= makeBlockMaterials(atlas, mode));
  const materialModeOf = (t: WorldTier, shadows: boolean): 'fast' | 'lit' => (t === 'high' || shadows ? 'lit' : 'fast');
  let chunkMats = matsFor(materialModeOf(tierName, gfx.shadows));
  const workerCount = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
  const chunks = new ChunkRenderer(world, chunkMats, workerCount, () =>
    new Worker(new URL('./mesh.worker.ts', import.meta.url), { type: 'module' })
  );
  chunks.setShadows(gfx.shadows);
  scene.add(chunks.group);
  const effects = new Effects(tier.particles);
  scene.add(effects.group);

  // ---- Building on my plot (docs/03 D13, WP-201/207): shared rules, optimistic, saved by the server.
  await yieldToMain(); // the plot copy below is its own task
  const buildView = new BuildView();
  scene.add(buildView.group);
  const roomCbs = new Set<(r: RoomCheckInfo) => void>();
  let lastRoom: RoomCheckInfo | null = null;
  let buildHud: BuildHud | null = null;
  // the player's own key names for the help lines (frame G14 키 바꾸기)
  let keyHints: Readonly<KeyHintLabels> = DEFAULT_KEY_HINTS;
  const builder = new PlotBuilder(
    world,
    {
      blockChanged: (x, y, z) => chunks.markDirtyAt(x, y, z),
      furnitureChanged: () => buildView.setFurniture(builder.state.furniture),
      inventoryChanged: () => refreshBuildSlots(),
      roomChecked: (r) => {
        lastRoom = { missing: r.missing, sentence: r.sentence, ok: r.ok, resident: r.resident };
        buildHud?.showRoom(r);
        for (const cb of roomCbs) cb(lastRoom);
      }
    },
    performance.now()
  );
  let plotSync: PlotSync | null = null;
  /** R2861①: this device may put its own world's town back (a linked child at home, not a lesson or a guest pass) */
  let restoreAllowed = false;
  const RESTORE_RADIUS = 48;
  let buildToken: { token: string; base?: string } | null = null;
  let tokenOf: ((id: number) => import('@lcw/ui').ColorTokenName) | null = null;
  let buildAccess: BuildAccess['kind'] | 'loading' = 'local';

  const blockAt = (x: number, y: number, z: number): number => world.getBlock(x, y, z);

  // ---- Characters.
  const startScene = SCENES[opts.startScene ?? 'plaza'];
  const spotY = (s: Spot): number => standHeight(world, s.x, s.z, Math.ceil(s.y) + 1);
  const body: Body = makeBody(startScene.player.x, spotY(startScene.player), startScene.player.z);
  let playerYaw = startScene.player.yaw;
  camYaw = playerYaw + startScene.cameraYaw;
  camPitch = startScene.camPitch ?? camPitch;
  camDist = startScene.camDist ?? camDist;
  // player + NPCs + townsfolk + up to (room capacity - 1) people from a multi room
  VoxelCharacter.shadows = new BlobShadows(40);
  scene.add(VoxelCharacter.shadows.mesh);
  const player = new VoxelCharacter(PLAYER_LOOK);
  scene.add(player.root);
  // Other people in the same multi room (room-client.ts feeds them through handle.multi).
  const peerShirts = NPCS.map((n) => n.look.shirt);
  // A teacher who walks in from the console (role 'teacher', docs/02 §11) looks and is named like the visiting teacher.
  const peers = new PeerAvatars(
    scene,
    hud.root,
    (p) => (p.role === 'teacher' ? teacherDef(p.name).look : peerLook(p.id, PLAYER_LOOK, peerShirts)),
    (p) => (p.role === 'teacher' ? plateText(p.name) : p.name),
    (plate, sx, sy) => hud.fadePlate(plate, sx, sy)
  );
  /**
   * The lesson's last teacher presence. One teacher figure in the child's world (R325): the visiting teacher NPC, which
   * E, a click or a tap reach (the trade window). While the real teacher walks in the room (role 'teacher') the same
   * figure stands where the teacher is, so the teacher's own peer avatar is not drawn a second time.
   */
  let teacherWanted: { present: boolean; name: string | null } | null = null;
  peers.hiddenRole = 'teacher';
  const syncTeacherFigure = (): void => {
    const real = peers.countRole('teacher') > 0 ? (peers.roleAt('teacher')?.name ?? null) : null;
    const want = real !== null || (teacherWanted?.present ?? false);
    showTeacher(want ? (real ?? teacherWanted?.name ?? '') : null);
  };
  /** The teacher's own page (?teach=): walk along with the nearest person of this role (R325 "같이 걷기"); null = off. */
  let followRole: string | null = null;
  let followAuto = false;
  const hands = new FirstPersonHands(PLAYER_LOOK);
  // one character per task (each is a few dozen boxes; all of them at once was a 150 ms task on a throttled tablet)
  await yieldToMain();
  let heldItem: THREE.Group | null = null;
  let heldKey: string | null = null;
  // R3227 wear (sim-core wear.ts): carried things the frame says are broken, and who hears each use of the thing in hand
  // (a swing that lands, a shot, a block broken by hand) — the frame gathers them into one server request
  const brokenKeys = new Set<string>();
  const wearListeners = new Set<(itemKey: string) => void>();
  let wearUses = 0;
  const wearHeld = (): void => {
    if (!heldKey || !wearKeyOf(heldKey) || brokenKeys.has(heldKey)) return;
    wearUses++;
    for (const cb of wearListeners) cb(heldKey);
  };
  // R2904①: the pickaxe tier in hand decides which ores break (sim-core pickTier; the server checks owned tools)
  // R2904①: the screen mirrors the server (mineTierOf owned tools): a pickaxe bought in the shop or kept in the bag lets the
  // child mine its ores without first having it in hand; the best of what is owned and what is held
  let ownedTier = 0;
  builder.state.mineTier = () => Math.max(pickTier(heldKey), ownedTier);

  const npcs = new Map<string, NpcRt>();
  for (const def of NPCS) {
    const char = new VoxelCharacter(def.look);
    scene.add(char.root);
    const homeScene = SCENES[def.home];
    let spot: Spot = def.spot ?? (homeScene.npc?.id === def.id ? homeScene.npc.spot : homeScene.player);
    if (def.roams && opts.startScene && SCENES[opts.startScene].npc?.id === def.id) spot = SCENES[opts.startScene].npc!.spot;
    const pos = new THREE.Vector3(spot.x, spotY(spot), spot.z);
    npcs.set(def.id, {
      def,
      ref: { id: def.id, ctx: def.ctx, nameKo: def.nameKo, nameEn: def.nameEn },
      char,
      pos,
      yaw: spot.yaw,
      homeYaw: spot.yaw,
      path: [],
      speed: 0,
      greeted: false
    });
    await yieldToMain();
  }
  const walkers: WalkerRt[] = [];
  for (const [k, w] of WANDERERS.entries()) {
    const char = new VoxelCharacter(w.look);
    scene.add(char.root);
    const [x, z] = w.route[0]!;
    walkers.push({ char, route: w.route, i: 1, pos: new THREE.Vector3(x + 0.5, standHeight(world, x, z, terrainHeight(x, z) + 2), z + 0.5), yaw: 0, pause: k * 1.5 });
    await yieldToMain();
  }
  const windmill = new Windmill(137.5, standHeight(world, 137, 98) + 6.4, 99.9);
  scene.add(windmill.root);
  const butterflies = new Butterflies([
    [131, 1, 131],
    [156, 1, 156],
    [128, 1, 182],
    [150, 7, 112],
    [136, 7, 96],
    [163, 1, 129]
  ]);
  scene.add(butterflies.root);
  // Store fronts, signs and landmark badges (storefront.ts) and the way-finding minimap / goal arrow (wayfinding.ts), R2627.
  const storefronts = new Storefronts(world, opts.tier === 'high' ? Math.min(4, renderer.capabilities.getMaxAnisotropy()) : 1, opts.tier === 'low');
  scene.add(storefronts.root);
  const wayfinder = new Wayfinder(hud.root);
  scene.add(wayfinder.beam);
  // R3227 the arena field east of the plaza (docs/03 D9, G13): a gate, two team flags, corner posts — props, no blocks
  const arenaProps = new ArenaProps((x, z) => standHeight(world, x, z));
  scene.add(arenaProps.root);
  {
    const topColor = new Map<number, readonly [number, number, number] | null>();
    const colorOf = (id: number): readonly [number, number, number] | null => {
      let c = topColor.get(id);
      if (c === undefined) {
        const look = BLOCK_LOOKS[id];
        c = !look || look.shape === 'plant' || look.shape === 'none' ? null : (tileAverageColor(atlasPixels, TILE_LAYER[look.top] ?? 0).map((v) => v * 255) as [number, number, number]);
        topColor.set(id, c);
      }
      return c;
    };
    // ~300k block reads: sliced so the start-up has no long task on a slow phone
    const ground = await runSliced(minimapSteps((x, y, z) => world.getBlock(x, y, z), colorOf));
    wayfinder.setGround(ground, MINIMAP_AREA.x1 - MINIMAP_AREA.x0, MINIMAP_AREA.z1 - MINIMAP_AREA.z0);
  }
  /** people to talk to on the minimap (read by the wayfinder at its own pace, not per frame) */
  /** R325 warmth gauge: blocks that are cold to stand on and blocks that warm (by key: the ids stay in @lcw/content) */
  const blockIds = (keys: readonly string[]): ReadonlySet<number> => new Set(BLOCK_PALETTE.filter((b) => keys.includes(b.key)).map((b) => b.id));
  const COLD_BLOCKS = blockIds(['snow_block', 'ice_brick']);
  const FIRE_BLOCKS = blockIds(['torch', 'lantern']);
  /** someone came into the room: say who, and where to look (the minimap pin) */
  const greeted = new Set<string>();
  /** a small room (two, three people): a class room of many children gets no line per child and no pins (review R325) */
  const FRIEND_ROOM_MAX = 3;
  const sayFriendHere = (id: string, name: string, role: string): void => {
    if (role === 'bot' || disposed || greeted.has(id)) return;
    greeted.add(id);
    if (peers.count > FRIEND_ROOM_MAX) return;
    const who = name.trim() || W.friendDefault;
    const s = worldSay('friendHere');
    const line = (t: string): string => t.replace('{name}', who);
    hud.notice(s.help ? `${line(s.text)}
${line(s.help)}` : line(s.text), 4000);
  };
  /**
   * R325: everyone starts on the same spawn spot, so two people met inside each other (first person: inside a head).
   * Once after someone joins or play starts (the title closes): when the other stands within a metre, the one of the two
   * with the larger room id (one of them only, else both would move) steps 2.2 m ahead and turns round to face them, or
   * back / to a side when the front is a wall or a drop. Waits while a dialog or a card holds the world or the world
   * walks the child; gives up after ASIDE_WAIT_MS (not a teleport every time two friends walk close later).
   */
  const ASIDE_WAIT_MS = 10_000;
  let myRoomId = '';
  let asideUntil = 0;
  const clearBetween = (ox: number, oz: number, x: number, z: number, y: number): boolean => {
    for (let i = 1; i <= 4; i++) {
      const bx = Math.floor(ox + ((x - ox) * i) / 4);
      const bz = Math.floor(oz + ((z - oz) * i) / 4);
      for (let dy = 0; dy < 2; dy++) {
        const id = world.getBlock(bx, Math.floor(y + 0.05) + dy, bz);
        if (id !== 0 && collideHeight(id) > 0.5) return false;
      }
    }
    return true;
  };
  const stepAsideIfOnPeer = (): void => {
    if (!peers.anyWithin(body.x, body.z, 1, myRoomId)) return;
    asideUntil = 0;
    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    const ox = body.x;
    const oz = body.z;
    for (const [f, r] of [[2.2, 0], [-2.2, 0], [0, 1.8], [0, -1.8]] as const) {
      const x = ox + fx * f - fz * r;
      const z = oz + fz * f + fx * r;
      const y = standHeight(world, x, z, Math.ceil(body.y) + 2);
      if (Math.abs(y - body.y) > 1.01 || !clearBetween(ox, oz, x, z, Math.max(y, body.y))) continue;
      body.x = x;
      body.z = z;
      body.y = y;
      body.vx = body.vz = 0;
      playerYaw = camYaw = Math.atan2(ox - x, oz - z);
      return;
    }
  };
  const mapPeople = (): MapPerson[] => [
    ...[...npcs.values()].filter((n) => n.char.root.visible && n.def.id !== TEACHER_NPC_ID).map((n) => ({ id: n.def.id, x: n.pos.x, z: n.pos.z })),
    // the others in the multi room (R325: two people could not find each other)
    ...(peers.count > FRIEND_ROOM_MAX ? [] : peers.placed()).map((p) => ({ id: `peer:${p.id}`, x: p.x, z: p.z, friend: { initial: ([...(p.name || '?').trim()][0] ?? '?').toUpperCase() } }))
  ];
  await yieldToMain();

  // ---- State.
  let currentScene: SceneId = startScene.id;
  let paused = false;
  // Title screen (start flow): the camera circles the town, the HUD hides and the world takes no input.
  let attract = false;
  let attractT = 0;
  let buddy: Buddy | null = null;
  let greetPending = false;
  let teacherPlate: THREE.Sprite | null = null;
  /** Where the teacher's name plate (a sprite in the 3D view) is on the screen this frame, for the layout check. */
  let teacherLabel: { name: string; x: number; y: number; w: number; h: number; opacity: number } | null = null;
  const plateWorld = new THREE.Vector3();
  const plateScale = new THREE.Vector3();
  /** Where the child looks (camYaw in every view, R326), for who stands in view. */
  const viewYaw = (): number => camYaw;
  /** The teacher's avatar near the child (NPC 'teacher' with a name plate); null removes it. The same name: kept. */
  // One teacher figure for the page (a character claims a blob-shadow slot for good): shown and hidden, renamed by
  // its plate only (review of #86: re-creating it on every presence beat leaked shadow slots and meshes).
  let teacherRt: NpcRt | null = null;
  const showTeacher = (name: string | null): void => {
    if (name === null) {
      if (!teacherRt || !npcs.has(TEACHER_NPC_ID)) return;
      npcs.delete(TEACHER_NPC_ID);
      if (nearNpc === teacherRt) nearNpc = null;
      if (focusNpc === teacherRt) focusNpc = null;
      teacherRt.path = [];
      teacherRt.char.root.visible = false;
      // puts its shadow away (a hidden figure places a zero-size shadow)
      teacherRt.char.update(0, { speed: 0, talking: false, lookYaw: 0 });
      return;
    }
    const def = teacherDef(name);
    if (!teacherRt) {
      const char = new VoxelCharacter(def.look);
      char.root.visible = false;
      scene.add(char.root);
      teacherRt = { def, ref: { id: def.id, ctx: def.ctx, nameKo: def.nameKo, nameEn: def.nameEn }, char, pos: new THREE.Vector3(), yaw: 0, homeYaw: 0, path: [], speed: 0, greeted: false };
    }
    const t = teacherRt;
    if (!teacherPlate || t.def.nameKo !== def.nameKo) {
      t.def = def;
      t.ref = { id: def.id, ctx: def.ctx, nameKo: def.nameKo, nameEn: def.nameEn };
      if (teacherPlate) {
        t.char.root.remove(teacherPlate);
        disposePlate(teacherPlate);
      }
      teacherPlate = makePlate(plateText(name));
      teacherPlate.name = plateText(name);
      teacherPlate.position.set(0, CHAR_HEIGHT + 0.3, 0);
      t.char.root.add(teacherPlate);
    }
    if (npcs.has(TEACHER_NPC_ID)) return;
    const [x, z] = teacherTarget(body.x, body.z, viewYaw(), body.x, body.z) ?? [body.x + 2, body.z + 2];
    t.pos.set(x, standHeight(world, x, z, Math.ceil(body.y) + 2), z);
    t.yaw = t.homeYaw = Math.atan2(body.x - x, body.z - z);
    t.path = [];
    t.char.root.visible = true;
    npcs.set(TEACHER_NPC_ID, t);
    t.char.wave();
  };
  let weather: SeasonWeather | null = null;
  let disposed = false;
  let focusNpc: NpcRt | null = null;
  let playerName: string | null = null;
  let greetedByName = false;
  /** The guide greets a signed-in child by name when they are near (once per page). */
  const greetByName = (): void => {
    greetPending = false;
    const guide = npcs.get('guide');
    if (!playerName || !guide || Math.hypot(guide.pos.x - body.x, guide.pos.z - body.z) >= 14) return;
    hud.bubble('guide', npcName(guide.def), welcomeBackEn(playerName), {}, performance.now());
    guide.char.wave();
    sfx.play('mp.bubble');
  };
  let nearNpc: NpcRt | null = null;
  /** R2625 ⑤: the NPC to talk to next (errand step) and the ones already talked to in this visit */
  let goalNpcId: string | null = null;
  const talkedTo = new Set<string>();
  /** the scene spot the child is at (within VISIT_R), however they got there: a new one starts a new visit */
  let visitScene: SceneId | null = null;
  /** For the real-play check (getStats().interact / motion): talks opened by E, by a click or tap, jumps and climbs */
  const counts = { talkE: 0, talkTap: 0, jumps: 0, unpressedJumps: 0, autoClimbs: 0, passerTaps: 0, sips: 0, hitsSent: 0, hitsTaken: 0, arenaHitsTaken: 0, arenaSkills: 0, arenaFalls: 0, arenaWarps: 0 };
  let promptOn = false;
  /** when the child last turned the view by hand (ms): the walk's view pull and arrival turn wait for it */
  let lookAt = -Infinity;
  /** when interact() last set the dialog focus (ms) */
  let focusAt = 0;
  /** why the talk prompt is off ('' = shown): none / paused / walking / bubble / talked / behind */
  let promptWhy = 'none';
  let autopilot: Array<[number, number]> = [];
  let autoStuck = 0;
  let autoTime = 0;
  let lastAutoPos = new THREE.Vector3();
  const interactCbs = new Set<(npc: NpcRef) => void>();
  const hotbar: Array<string | null> = [null, null, null, null, null];
  // the child picked a slot holding a thing: a use of that thing (frame domain records it on the server, docs/09 P4)
  const holdListeners = new Set<(itemKey: string) => void>();
  // picking the slot that is already in hand uses the thing (eat, drink: G01 gauges, frame/gauges.ts)
  const useListeners = new Set<(itemKey: string) => void>();
  /** R325: falls the child's own movement ended (health gauge), and the teacher's snowstorm (warmth gauge) */
  const fallListeners = new Set<(meters: number) => void>();
  let fallTop = Number.NaN;
  let fallLastX = 0;
  let fallLastY = 0;
  let fallLastZ = 0;
  let lastPicked = -1;
  /** the thing in the child's hand (model, hands overlay, heldKey): one place for a pick, a gift and a bag refresh */
  const setHeld = (itemKey: string | null): void => {
    if (itemKey === heldKey) return;
    if (heldItem) player.hand.remove(heldItem);
    heldItem = itemKey ? makeItemModel(itemKey) : null;
    heldKey = itemKey;
    if (heldItem) player.hand.add(heldItem);
    hands.setItem(itemKey);
  };
  const slotPicked = (i: number): void => {
    // R326: while the hotbar shows the carried blocks, picking a slot picks a block, never eats what the bag holds there
    if (blockBarShown()) return;
    const k = hotbar[i];
    const again = i === lastPicked;
    lastPicked = i;
    if (!k) return;
    setHeld(k);
    for (const cb of holdListeners) cb(k);
    if (again) for (const cb of useListeners) cb(k);
  };
  // G01 gauges: walking speed and running follow hunger/thirst (docs/03 D1); the frame sets them
  let moveMult = 1;
  let canRun = true;
  let possessedId: string | null = null;
  /** a lesson is live (setLessonBadge): solo-only NPCs (the errand giver) step out of it */
  let lessonMode = false;
  let stepTimer = 0;
  let fps = 60;
  let frameMs = 16.7;
  let lastStats = { draw: 0, tris: 0 };
  let showFps = new URLSearchParams(location.search).has('fps');
  hud.setScene(SCENE_TITLES_KO[currentScene]);

  // ---- Initial meshing: the chunks right around the start spot (FIRST_RING) are meshed and merged before the world
  // shows, nearest first; the rest of the view streams in behind the first frame (the frame loop keeps calling
  // chunks.update). The loading card stays until that ground is there — never a child standing in the air over an
  // empty town (live check 11-16: a busy tablet showed the plaza empty 10 s after entering). FIRST_SCREEN_CAP_MS only
  // marks a slow start in the stats; GROUND_CAP_MS is the last-resort cap.
  const meshUntilReady = async (onProgress: (done: number) => void): Promise<void> => {
    const t0 = performance.now();
    let total = -1;
    while (performance.now() - t0 < GROUND_CAP_MS) {
      chunks.update(body.x, body.z, FIRST_RING, 24);
      const left = chunks.outstanding(body.x, body.z, FIRST_RING);
      if (total < 0) total = Math.max(1, left);
      onProgress(1 - left / total);
      if (left === 0) return;
      await wait(30);
    }
    startup.groundCapped = 1;
  };
  mark('characters');
  await meshUntilReady((done) => hud.setLoading(0.45 + 0.55 * done, false));
  mark('mesh');
  if (startup.mesh! - startup.characters! > FIRST_SCREEN_CAP_MS) startup.slowGround = 1;

  // ---- Building controls.
  /** R326: here the child can build (the plot, or the open ground of their own world): the build controls show */
  let buildActive = false;
  /** R326: the hotbar shows the carried blocks (true) or the bag; the child flips it, a new thing in the bag shows the bag */
  let blockBar = true;
  let wasInPlot = false;
  const blockBarShown = (): boolean => buildActive && blockBar;
  // ---- R326 block relay: what I change goes to the others in this world through the room (display only there).
  const relayListeners = new Set<(tag: string, c: CellChange) => void>();
  const RELAY = TUNING.building.relay;
  // R326: what my edit made of a cell, kept with the op until the server answers it ok (PlotSync onSaved); then it
  // waits here for the room, one entry per cell / furniture spot (the latest wins), at most resyncCellsMax. An op the
  // server refused, or one never answered (pass ended, seat stopped, offline), is never relayed.
  const relayOfOp = new WeakMap<PlotOp, CellChange>();
  const relayHeld = new Map<string, [number, number, number, number]>();
  const relayHeldFurniture = new Map<string, [number, number, number, string, number]>();
  let relayTimer: ReturnType<typeof setTimeout> | null = null;
  const relaySchedule = (ms: number): void => {
    relayTimer ??= setTimeout(relayFlush, ms);
  };
  const relayFlush = (): void => {
    relayTimer = null;
    if (relayHeld.size === 0 && relayHeldFurniture.size === 0) return;
    if (!builder.worldTag || relayListeners.size === 0) {
      relayHeld.clear();
      relayHeldFurniture.clear();
      return;
    }
    // the room closes a sender past its message rate (sim-core room.ts ROOM_CLOSE.rate, poses share it): a few frames
    // a flush, the rest at the next one
    for (let f = 0; f < RELAY.framesPerFlush && (relayHeld.size > 0 || relayHeldFurniture.size > 0); f++) {
      const cells = [...relayHeld.entries()].slice(0, RELAY.sendCells);
      const furniture = [...relayHeldFurniture.entries()].slice(0, RELAY.sendFurniture);
      for (const [k] of cells) relayHeld.delete(k);
      for (const [k] of furniture) relayHeldFurniture.delete(k);
      const part = { cells: cells.map(([, c]) => c), furniture: furniture.map(([, c]) => c) };
      for (const cb of relayListeners) cb(builder.worldTag, part);
    }
    if (relayHeld.size > 0 || relayHeldFurniture.size > 0) relaySchedule(RELAY.holdMs);
  };
  const relayCells = (c: CellChange): void => {
    if (relayListeners.size === 0) return;
    for (const cell of c.cells) {
      const k = `${cell[0]},${cell[1]},${cell[2]}`;
      if (relayHeld.has(k) || relayHeld.size < RELAY.resyncCellsMax) relayHeld.set(k, [cell[0], cell[1], cell[2], cell[3]]);
    }
    for (const f of c.furniture) relayHeldFurniture.set(`${f[0]},${f[1]},${f[2]}`, [f[0], f[1], f[2], f[3], f[4]]);
    // a held place repeats 4 a second: one frame for a short burst
    relaySchedule(RELAY.holdMs);
  };
  const relayDrop = (): void => {
    relayHeld.clear();
    relayHeldFurniture.clear();
  };
  // R326: the relay cap on this screen was reached: read the plot again, at most once per remoteRefreshMinMs (one
  // asked inside that time waits for it instead of being lost)
  let remoteRefreshAt = -Infinity;
  let remoteRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  builder.onRemoteFull = () => {
    if (remoteRefreshTimer) return;
    const wait = Math.max(0, remoteRefreshAt + RELAY.remoteRefreshMinMs - performance.now());
    remoteRefreshTimer = setTimeout(() => {
      remoteRefreshTimer = null;
      remoteRefreshAt = performance.now();
      void plotSync?.refresh();
    }, wait);
  };
  builder.onCells = (c, op) => relayOfOp.set(op, c);
  // R326: a block bundle bought in the shop opened into the stock on the server: read the hand and the chest again
  const onPlotRefresh = (): void => void plotSync?.refresh();
  window.addEventListener(PLOT_REFRESH_EVENT, onPlotRefresh);
  let tool: 'place' | 'break' = 'place';
  let aim: Aim | null = null;
  let mouseAt: { x: number; y: number } | null = null;
  /** a press that may become a place / break (mouse button or a still finger) */
  let hold: { kind: 'place' | 'break'; id: number; sx: number; sy: number; x: number; y: number; t0: number; moved: boolean; cell: string; progress: number; lastPlace: number } | null = null;
  const icons = new BuildIcons(atlasPixels);
  const selectedRef = (): string | null => builder.inv.slots[hud.selectedSlot]?.ref ?? null;
  const refreshBuildSlots = (): void => {
    if (!buildHud) return;
    buildHud.setBar(blockBar);
    if (buildActive && blockBar) {
      hud.setBuildSlots(builder.inv.slots.map((s) => (s ? { icon: icons.icon(s.ref), count: s.n, name: refNameKo(s.ref) } : null)));
    } else hud.setBuildSlots(null);
    const ref = selectedRef();
    buildHud.setRotateVisible(!!ref && parseRef(ref)?.kind === 'furniture');
    buildHud.renderChest(builder.inv, hud.selectedSlot);
  };
  const sayReason = (reason: BuildReason | string | undefined): void => {
    if (!reason || !buildHud) return;
    buildHud.say(reason);
    if (reason !== 'rate') sfx.play('ui.click', { pitch: -6 });
  };
  /** the selected build slot holds nothing to place (R326 bare hands: a press breaks, by the block's hardness) */
  const handEmpty = (): boolean => !blockBar || !builder.inv.slots[hud.selectedSlot];
  const helpText = (): string => {
    if (builder.guestCells) return touch ? W.buildHelpGuestTouch : buildHelpGuestDesktopFor(keyHints);
    if (builder.inPlot(body.x, body.z)) return touch ? W.buildHelpTouch : buildHelpDesktopFor(keyHints);
    return touch ? W.buildHelpWorldTouch : buildHelpWorldDesktopFor(keyHints);
  };
  const doPlace = (): boolean => {
    if (!aim) return false;
    if (aim.placeReason) {
      sayReason(aim.placeReason);
      return false;
    }
    const r = builder.place(aim.place, hud.selectedSlot, performance.now());
    if (!r.ok) {
      sayReason(r.reason);
      return false;
    }
    sfx.play('blk.place', { pitch: (Math.random() - 0.5) * 2 });
    return true;
  };
  const doBreak = (cell: { x: number; y: number; z: number }, byHand = true): boolean => {
    const before = world.getBlock(cell.x, cell.y, cell.z);
    const r = builder.breakAt(cell, performance.now());
    if (!r.ok) {
      sayReason(r.reason);
      return false;
    }
    sfx.play('blk.break', { pitch: (Math.random() - 0.5) * 2 });
    if (byHand) wearHeld();
    const look = blockLook(before);
    const col = before ? new THREE.Color(look.sound === 'wood' ? 0xc98a4a : look.sound === 'glass' ? 0xbfe6ff : look.sound === 'cloth' ? 0xfff3d6 : look.sound === 'dirt' || look.sound === 'plant' ? 0x7a5a3a : 0x9aa3b2) : new THREE.Color(0xc98a4a);
    if (!reduceMotion) effects.burst(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5, col, 14, 2.5, 0.1, 0.7);
    return true;
  };
  const openChest = (): void => {
    if (!buildHud) return;
    // the chest is the host's on a guest pass (docs/19 §8): say so instead of showing it
    if (builder.guestCells) {
      sayReason('not_yours');
      return;
    }
    sfx.play('ui.open');
    buildHud.openChest(builder.inv, hud.selectedSlot);
  };
  /**
   * R2904① a loot chest of the open land (an old cabin's, a mine's): a tap / click on it opens it on the server once
   * (blocks into the hand and chest, a tool into the child's things) and the HUD says what was in it. True when the
   * aim was such a chest (the press does nothing else then).
   */
  let lootBusy = false;
  let lastLoot: { chest: string; blocks: Array<[number, number]>; item: string | null } | null = null;
  const blockKeyOf = (id: number): string => BLOCK_PALETTE.find((b) => b.id === id)?.key ?? '';
  const tryLoot = (cell: { x: number; y: number; z: number } | undefined | null): boolean => {
    if (!cell || world.getBlock(cell.x, cell.y, cell.z) !== BK.chest || !lootChestAt(cell.x, cell.y, cell.z)) return false;
    const s = plotSync;
    if (!s || builder.guestCells) {
      buildHud?.say(W.lootDenied, false);
      return true;
    }
    if (lootBusy) return true;
    lootBusy = true;
    sfx.play('ui.open');
    void s.openLoot(cell).then((r) => {
      lootBusy = false;
      if (plotSync !== s) return;
      if (!r.ok) {
        buildHud?.say(r.reason === 'offline' ? W.lootOffline : W.lootDenied, false);
        return;
      }
      if (r.repeated) {
        buildHud?.say(W.lootAgain, false);
        return;
      }
      sfx.play('item.get');
      if (!reduceMotion) effects.burst(cell.x + 0.5, cell.y + 1, cell.z + 0.5, new THREE.Color(0xffc53d), 30, 3);
      const names = r.blocks.map(([id, n]) => `${BLOCK_NAMES_KO[blockKeyOf(id)] ?? W.blockWord} ×${n}`);
      if (r.item) names.unshift(ITEM_NAMES_KO[r.item] ?? r.item);
      hud.notice(`${W.lootFound} ${names.join(' · ')}`, 5000);
      lastLoot = { chest: `${cell.x},${cell.y},${cell.z}`, blocks: r.blocks, item: r.item };
      // a tool from the chest is the child's own now: the bag and the menus read it again
      if (r.item) window.dispatchEvent(new Event(PLOT_REFRESH_EVENT));
    });
    return true;
  };
  buildHud = new BuildHud(
    hud.root,
    icons,
    {
      onTool: (t) => {
        tool = t;
        buildHud?.setTool(t);
        sfx.play('ui.click');
      },
      onChest: () => openChest(),
      onUndo: () => {
        const r = builder.undoLast(performance.now());
        if (!r.ok) sayReason(r.reason === 'no_block' ? undefined : r.reason);
        else sfx.play('blk.place', { pitch: -4 });
      },
      onRotate: () => {
        builder.rot = (builder.rot + 1) % 4;
        sfx.play('ui.click');
        buildHud?.say(`${W.rotate} ${builder.rot * 90}°`, false);
      },
      onTake: (ref) => {
        const what = parseRef(ref);
        const r = builder.take(ref, what?.kind === 'furniture' ? 1 : 16, hud.selectedSlot, performance.now());
        if (!r.ok) sayReason(r.reason);
        else sfx.play('item.get');
      },
      onStore: (slot) => {
        const r = builder.store(slot, performance.now());
        if (!r.ok) sayReason(r.reason);
        else sfx.play('ui.click');
      },
      onCloseChest: () => buildHud?.closeChest(),
      onBar: () => {
        blockBar = !blockBar;
        sfx.play('ui.click');
        refreshBuildSlots();
      },
      // R2861① (Dan "마을도 부술 수 있게"): the town around here comes back from the server's record of this world
      onRestoreTown: () => {
        const s = plotSync;
        if (!s || !restoreAllowed) {
          buildHud?.say(W.restoreTownDenied, false);
          return;
        }
        void s.restoreTown({ x: Math.floor(body.x), z: Math.floor(body.z), r: RESTORE_RADIUS }).then((r) => {
          if (plotSync !== s) return;
          if (r.ok) sfx.play('blk.place', { pitch: -4 });
          buildHud?.say(r.ok ? (r.restored > 0 ? `${W.restoreTownDone} · ${r.restored}` : W.restoreTownNone) : r.reason === 'offline' ? W.restoreTownOffline : W.restoreTownDenied, false);
        });
      },
      onShowroom: async (title) => {
        if (!buildToken) return { ok: false, reason: 'unlinked' };
        tokenOf ??= blockTokenMap(atlasPixels);
        const snap = plotSnapshot(world, builder.state.furniture, tokenOf, title, { shirt: PLAYER_LOOK.shirt, pants: PLAYER_LOOK.pants, hair: PLAYER_LOOK.hair });
        return publishShowroom(buildToken.token, snap, undefined, buildToken.base ?? '');
      }
    },
    touch
  );

  /** Point the build aim at a screen position: the block under it within reach, judged for both tools. */
  const aimAt = (cx: number, cy: number): Aim | null => {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((cx - rect.left) / rect.width) * 2 - 1, -((cy - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const o = raycaster.ray.origin;
    const d = raycaster.ray.direction;
    const reach = o.distanceTo(new THREE.Vector3(body.x, body.y + 1.5, body.z)) + 6;
    const hit = pickVoxel(builder.pickAt, o.x, o.y, o.z, d.x, d.y, d.z, reach);
    if (!hit) return null;
    return builder.aim(hit, body, hud.selectedSlot);
  };

  // ---- Input.
  const keyDown = (e: KeyboardEvent): void => {
    sfx.unlock();
    const t = e.target as HTMLElement | null;
    // R326 ⑫: F5 never reloads the world (a reload put the child back on the title), and while playing Tab is the
    // mirror wherever focus is (a focused HUD button let the browser move focus on, and the next Tab landed in the page)
    const typing = keyIsTyping(t);
    if (e.code === 'F5') {
      e.preventDefault();
      if (!typing && !paused && !attract && !uiHoldsMouse()) {
        camMode = toggleThirdPerson(camMode);
        camPitch = clampPitch(camPitch, camMode === 'first');
        enterView();
      }
      return;
    }
    // (a window that does not pause the world, like the lesson trade window, keeps Tab for its own buttons)
    if (e.code === 'Tab' && !typing && !paused && !attract && !uiHoldsMouse()) {
      e.preventDefault();
      if (camMode !== 'mirror') camBeforeMirror = camMode;
      camMode = toggleMirror(camMode, camBeforeMirror);
      camPitch = clampPitch(camPitch, camMode === 'first');
      enterView();
      if (t && t !== canvas && keyIsPressable(t)) focusWorld();
      return;
    }
    // A text box takes every key (typing "wasd" must not walk). A focused button or link keeps only the keys that
    // press or leave it (Space, Enter, Tab); walking, E, digits and the build keys still play (review M1).
    if (typing) return;
    if (keyIsPressable(t) && PAGE_KEYS_ON_BUTTONS.has(e.code)) return;
    if (attract) return;
    // R331: the first walk or talk key takes the pointer (the key press is the gesture the browser asks for)
    if (LOCK_KEYS.has(e.code) && !locked()) lockNow();
    input.keys.add(e.code);
    if (buildActive && !paused && !buildHud?.chestOpen) {
      if (e.code === 'KeyZ' && !e.repeat) {
        const r = builder.undoLast(performance.now());
        if (r.ok) sfx.play('blk.place', { pitch: -4 });
      }
      if (e.code === 'KeyR' && !e.repeat) {
        builder.rot = (builder.rot + 1) % 4;
        buildHud?.say(`${W.rotate} ${builder.rot * 90}°`, false);
      }
      if (e.code === 'KeyC' && !e.repeat) openChest();
    }
    if (e.code === 'Escape' && buildHud?.chestOpen) buildHud.closeChest();
    // Esc frees the mouse (the browser does it too; a key the page sends itself does not reach the browser)
    if (e.code === 'Escape' && locked()) document.exitPointerLock?.();
    if (e.code === 'KeyE') tryTalk();
    if (e.code === 'KeyV' && !e.repeat && !paused) startSkillVoice();
    if (e.code.startsWith('Digit') && !paused) {
      const n = Number(e.code.slice(5)) - 1;
      if (n >= 0 && n < 5) {
        hud.selectSlot(n);
        refreshBuildSlots();
        slotPicked(n);
      }
    }
    if (e.code === 'Space' && !e.repeat) jumpPressedAt = performance.now();
    // Space jumps; keep the page from scrolling only when nothing on the page has focus (or the canvas has).
    if (e.code === 'Space' && (!t || t === document.body || t === document.documentElement || t === canvas)) e.preventDefault();
  };
  const keyUp = (e: KeyboardEvent): void => {
    input.keys.delete(e.code);
    if (e.code === 'KeyV') stopSkillVoice();
  };
  /** A new view: the mirror starts looking at the child's face (its yaw is the camera's, see the walk above). */
  function enterView(): void {
    if (camMode === 'mirror') camYaw = playerYaw;
    hud.setCamMode(camMode);
  }
  const cycleView = (): void => {
    camMode = cycleCamMode(camMode);
    camPitch = clampPitch(camPitch, camMode === 'first');
    if (camMode !== 'mirror') camBeforeMirror = camMode;
    enterView();
    sfx.play('ui.click');
  };
  let dragging = false;
  let dragMoved = 0;
  let lastX = 0;
  let lastY = 0;
  /** Start a build press (mouse button or finger) when standing on my plot. */
  const buildPress = (e: PointerEvent, pressKind: 'place' | 'break'): void => {
    if (!buildActive || paused || buildHud?.chestOpen) return;
    // R326: nothing to place in hand (the bag shows, or an empty slot): the press is bare hands, holding breaks
    const kind = pressKind === 'place' && handEmpty() ? 'break' : pressKind;
    const now = performance.now();
    hold = { kind, id: e.pointerId, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, t0: now, moved: false, cell: '', progress: 0, lastPlace: 0 };
    aim = aimAt(e.clientX, e.clientY);
    if (e.pointerType === 'mouse' && kind === 'place') {
      hold.lastPlace = now;
      if (tryLoot(aim?.hit)) {
        hold = null;
        return;
      }
      doPlace();
    }
  };
  const buildMove = (e: PointerEvent): void => {
    if (!hold || hold.id !== e.pointerId) return;
    hold.x = e.clientX;
    hold.y = e.clientY;
    if (Math.hypot(e.clientX - hold.sx, e.clientY - hold.sy) > (e.pointerType === 'mouse' ? 6 : 12)) {
      // it became a camera drag or a stick: not an edit
      hold.moved = true;
      hold.progress = 0;
      buildView.showBreak(null, 0);
    }
  };
  const buildRelease = (e: PointerEvent): void => {
    if (!hold || hold.id !== e.pointerId) return;
    const h = hold;
    hold = null;
    buildView.showBreak(null, 0);
    if (h.moved || !buildActive) return;
    if (e.pointerType === 'mouse') {
      if (h.kind === 'break' && performance.now() - h.t0 < 250) {
        // a click: open the chest when it is the chest, otherwise nothing (breaking needs a hold)
        const a = aimAt(e.clientX, e.clientY);
        if (a && builder.isChest(a.hit.x, a.hit.y, a.hit.z)) openChest();
        else tryLoot(a?.hit);
      }
      return;
    }
    const a = aimAt(e.clientX, e.clientY);
    if (a && builder.isChest(a.hit.x, a.hit.y, a.hit.z) && performance.now() - h.t0 < 450) {
      openChest();
      return;
    }
    if (performance.now() - h.t0 < 450 && tryLoot(a?.hit)) return;
    if (h.kind === 'place' && performance.now() - h.t0 < 450) {
      aim = a;
      doPlace();
    }
  };
  // ---- R326 ⑦⑩⑫: pointer lock, and what a click does at the crosshair.
  // Desktop: the first click on the world locks the pointer (the usual block-game feel): the mouse alone turns the view and clicks act
  // at the crosshair: left = hit a friend / talk to a townsperson / hold to break a block (an empty hand punches),
  // right = drink water / place a block / use the thing in hand. Esc frees the mouse (the browser's own); a dialog, a
  // menu or any modal window frees it while it is open and the world takes it back when it closes. Touch keeps its
  // sticks and taps (a tap on a friend hits, on water drinks).
  const canLock = !touch && typeof canvas.requestPointerLock === 'function';
  const locked = (): boolean => typeof document !== 'undefined' && document.pointerLockElement === canvas;
  /** the world freed the mouse for a window: take it back when the window closes */
  let relock = false;
  const lockNow = (): void => {
    // R2861①: the teacher's page locks like a child's (look, break, place, hit); Esc frees the mouse for the bar
    if (!canLock || locked() || paused || attract || disposed || uiHoldsMouse()) return;
    try {
      const r = canvas.requestPointerLock() as unknown;
      if (r && typeof (r as Promise<void>).catch === 'function') (r as Promise<void>).catch(() => undefined);
    } catch {
      /* not allowed right now (no gesture): the hint stays, the next click locks */
    }
  };
  const uiHoldsMouse = (): boolean =>
    paused ||
    attract ||
    !!buildHud?.chestOpen ||
    (typeof document !== 'undefined' && !!document.querySelector('.lw-hud.dlg, .lcw-dlg, [aria-modal="true"], [role="dialog"], [role="alertdialog"]'));
  const centre = (): { x: number; y: number } => {
    const r = canvas.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  let lockedSince = -Infinity;
  /** the pointer was taken once on this page: a free mouse now means Esc (or a window) freed it — say how to go on */
  let lockedOnce = false;
  const onLockChange = (): void => {
    const on = locked();
    // R331: freed with nothing on screen holding the mouse = the child's own Esc (or the browser's) — stay free until
    // the next walk key or click; a stale relock from an earlier window must not grab it back (measured: re-locked 170 ms later)
    if (!on && !uiHoldsMouse()) relock = false;
    if (on) {
      mouseAt = centre();
      lockedSince = performance.now();
      lockedOnce = true;
    }
    hud.setLockHint(on || (canLock && !uiHoldsMouse()), on, lockedOnce);
  };
  document.addEventListener('pointerlockchange', onLockChange);
  const lockWatch = window.setInterval(() => {
    if (!canLock || disposed) return;
    const ui = uiHoldsMouse();
    if (locked() && ui) {
      relock = true;
      document.exitPointerLock?.();
    } else if (!locked() && relock && !ui) {
      relock = false;
      lockNow();
    }
    // locked: the Esc line for the first few seconds of each lock
    const lk = locked();
    hud.setLockHint((!lk && !ui) || (lk && performance.now() - lockedSince < TUNING.multi.escHintMs), lk, lockedOnce);
  }, 250);
  /** the press that just went down was made with the pointer locked (its release goes the same way) */
  let lockedAtDown = false;
  /** the same press, at the crosshair (pointer lock) */
  const atCentre = (e: PointerEvent): PointerEvent => {
    const c = centre();
    return { pointerId: e.pointerId, pointerType: e.pointerType, button: e.button, clientX: c.x, clientY: c.y } as PointerEvent;
  };

  // play fighting (R326 ⑩): the room says when a hit lands (multi.hit); the gauges take the health (useGauges)
  let roomOut: RoomOut | null = null;
  let pvpOn = true;
  /** this screen pressed the teacher's switch (its own echo is not news) */
  let pvpMine = false;
  const pvpListeners = new Set<(on: boolean) => void>();
  let myHitShieldUntil = 0;
  const hitListeners = new Set<(from: string) => void>();
  let pvpToldAt = -1e9;
  // R3227 arena (docs/03 D9, G13): the room's round as it last told it, the PvP setting, and who listens (the lobby)
  let pvpMode: PvpMode = 'on';
  let arenaView: ArenaView | null = null;
  /** arenaView.now - Date.now() when it came: the round clock on this screen without a shared clock */
  let arenaSkew = 0;
  let arenaHp: number = TUNING.arena.maxHp;
  let arenaGateNear = false;
  const arenaListeners = new Set<() => void>();
  const gateListeners = new Set<(e: { near: boolean; open: boolean }) => void>();
  const arenaTeamOf = (id: string): ArenaTeam | null => {
    const p = arenaView?.ps.find((q) => q[0] === id);
    return p && p[2] ? p[2] : null;
  };
  const tellArena = (): void => {
    for (const cb of arenaListeners) cb();
  };
  /** back to my team's base (a round starts, or I fell): a little to the side by my place in the list, facing the field */
  const arenaWarp = (team: ArenaTeam): void => {
    const b = arenaBase(team);
    const i = Math.max(0, arenaView?.ps.filter((p) => p[2] === team).findIndex((p) => p[0] === myRoomId) ?? 0);
    const z = b.z + ((i % 4) - 1.5) * 1.6;
    // a step inside the base, toward the field (the gate stays behind team a, out of its reach)
    const x = b.x + (team === 'a' ? 1.5 : -1.5);
    body.x = x;
    body.z = z;
    body.y = standHeight(world, x, z);
    body.vx = body.vy = body.vz = 0;
    playerYaw = camYaw = Math.atan2(TUNING.arena.field.x - x, 0);
    counts.arenaWarps++;
  };
  /** the room says a hit or a skill took my arena health (the push and the red edge; the gauges take nothing) */
  const arenaHurtMe = (from: string, hp: number, fell: boolean, d: readonly [number, number] | null): void => {
    arenaHp = hp;
    counts.arenaHitsTaken++;
    if (!paused && !attract && !disposed && d) {
      body.vx += d[0] * TUNING.gauges.pvpKnockback;
      body.vz += d[1] * TUNING.gauges.pvpKnockback;
      if (body.onGround) body.vy = TUNING.gauges.pvpKnockUp;
    }
    hud.hurt();
    sfx.play('body.land', { pitch: 4 });
    if (fell) {
      counts.arenaFalls++;
      const team = arenaTeamOf(myRoomId);
      if (team) arenaWarp(team);
      hud.notice(AR.fell, 3000);
    }
    void from;
    tellArena();
  };
  /** a new view from the room: announce what changed, put me at my base when a round starts, colour the plates */
  const arenaOnView = (view: ArenaView | null): void => {
    const before = arenaView;
    arenaView = view;
    if (view) arenaSkew = view.now - Date.now();
    const team = arenaTeamOf(myRoomId);
    if (view && team) {
      const mine = view.ps.find((p) => p[0] === myRoomId);
      if (mine) arenaHp = mine[4];
      if (view.ph === 'round' && before?.ph !== 'round') {
        arenaWarp(team);
        hud.notice(AR.roundGo(view.rule), 3000);
      }
      if (view.ph === 'round' && before?.ph === 'round') {
        for (const t of ['a', 'b'] as const) {
          if (view.fl[t] && !before.fl[t]) hud.notice(AR.flagTaken(t), 2500);
          else if (!view.fl[t] && before.fl[t]) hud.notice(view.sc[0] + view.sc[1] > before.sc[0] + before.sc[1] ? AR.point(t === 'a' ? 'b' : 'a') : AR.flagHome(t), 2500);
        }
      }
      if (view.ph === 'done' && before?.ph === 'round' && view.res) {
        const w = view.res.win;
        hud.notice(w === 'a' || w === 'b' ? AR.win(w) : w === 'draw' ? AR.draw : AR.stopped, 5000);
      }
    }
    if (!view || view.ph !== 'round') arenaHp = TUNING.arena.maxHp;
    // team colours on the plates while a round is set (count, round, result)
    const teamed = view && (view.ph === 'count' || view.ph === 'round' || view.ph === 'done');
    for (const p of peers.placed()) peers.setTeam(p.id, teamed ? arenaTeamOf(p.id) : null);
    tellArena();
  };
  const peerAt = (cx: number, cy: number): string | null => (peers.count === 0 ? null : peers.pick(rayAt(cx, cy), body, TUNING.multi.hitPickM));
  let lastHitSentAt = -Infinity;
  /** a little over the room's gap, so network jitter never lands a sent hit inside it (swing shown, hit dropped) */
  const HIT_SEND_SLACK_MS = 50;
  /** "play fighting is off" is said again only after this quiet gap of clicks (ms) */
  const PVP_TOLD_GAP_MS = 4000;
  /** a friend on the crosshair unless an NPC there stands nearer (the click then talks) */
  const nearerFriend = (cx: number, cy: number): string | null => {
    const id = peerAt(cx, cy);
    if (!id) return null;
    const n = npcAt(cx, cy);
    if (!n) return id;
    // R2861①: the teacher figure is the real teacher (same spot): a left click hits them, a right click talks
    if (n.def.id === TEACHER_NPC_ID && peers.roleOf(id) === 'teacher') return id;
    const f = peers.placed().find((q) => q.id === id);
    return f && Math.hypot(f.x - body.x, f.z - body.z) < Math.hypot(n.pos.x - body.x, n.pos.z - body.z) ? id : null;
  };
  /**
   * R3227 docs/03 D9: may a swing at this person go to the room? The room decides again (sim-core hitVerdict); this
   * only keeps the socket quiet and tells the child why not (the setting, the arena round, the talk rule).
   */
  const swingWhyNot = (id: string): string | null => {
    const mine = arenaTeamOf(myRoomId);
    const theirs = arenaTeamOf(id);
    if (pvpMode === 'off') return W.pvpOff;
    if (arenaView?.ph === 'round' && (mine || theirs)) {
      if (!mine || !theirs) return AR.inRoundOther;
      if (mine === theirs) return '';
      if (arenaView.rule === 'talk') return AR.talkOnly;
      return null;
    }
    if (pvpMode === 'arena_only') return AR.pvpArenaOnly;
    return pvpOn ? null : W.pvpOff;
  };
  const tryHit = (id: string): void => {
    hands.swing();
    const why = swingWhyNot(id);
    if (why !== null) {
      if (why && performance.now() - pvpToldAt > PVP_TOLD_GAP_MS) hud.notice(why);
      pvpToldAt = performance.now();
      return;
    }
    // the room takes one hit per hitCooldownMs from each child: a quicker click is only the swing (and a child who
    // clicks very fast never runs the socket into the room's message limit)
    const now = performance.now();
    if (now - lastHitSentAt < TUNING.multi.hitCooldownMs + HIT_SEND_SLACK_MS) return;
    lastHitSentAt = now;
    roomOut?.hit(id);
    counts.hitsSent++;
    sfx.play('blk.dig', { pitch: 6 });
  };

  // drinking (R326 ⑧): water under the crosshair (or a tap) or right at the feet (E), as many sips as wanted
  const WATER_IDS = blockIds(['water']);
  const drinkListeners = new Set<() => void>();
  let lastSip = -1e9;
  const waterAt = (cx: number, cy: number): boolean => {
    const r = rayAt(cx, cy);
    for (let t = 0.2; t <= TUNING.multi.useRayM; t += 0.15) {
      const x = r.origin.x + r.direction.x * t;
      const y = r.origin.y + r.direction.y * t;
      const z = r.origin.z + r.direction.z * t;
      if (Math.hypot(x - body.x, z - body.z) > TUNING.multi.useReachM) return false;
      const id = world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z));
      if (WATER_IDS.has(id)) return true;
      if (id !== 0 && collideHeight(id) > 0) return false;
    }
    return false;
  };
  const waterNear = (): boolean => {
    const fx = Math.floor(body.x);
    const fz = Math.floor(body.z);
    const fy = Math.floor(body.y + 0.01);
    for (let y = fy - 1; y <= fy + 1; y++)
      for (let z = fz - 1; z <= fz + 1; z++) for (let x = fx - 1; x <= fx + 1; x++) if (WATER_IDS.has(world.getBlock(x, y, z))) return true;
    return false;
  };
  const sip = (): void => {
    const now = performance.now();
    if (now - lastSip < TUNING.gauges.waterSipMs) return;
    lastSip = now;
    counts.sips++;
    hands.swing();
    sfx.play('item.get', { pitch: 8 });
    for (const cb of drinkListeners) cb();
  };
  /** the thing in hand, used (a food or a drink fills the gauges; useGauges ignores anything else) */
  const useHeld = (): void => {
    const k = hotbar[hud.selectedSlot];
    if (!k) return;
    hands.swing();
    for (const cb of useListeners) cb(k);
  };
  // docs/19 §9 (R326): the trade shop's counter opens the town shop window; another child opens the trade window
  /** the shop shelf a screen point looks at on the trade shop counter (within reach): a category, '' = all, null = no */
  const counterAt = (cx: number, cy: number): string | null => {
    const r = rayAt(cx, cy);
    for (let t = 0.2; t <= TUNING.multi.useRayM; t += 0.15) {
      const x = Math.floor(r.origin.x + r.direction.x * t);
      const y = Math.floor(r.origin.y + r.direction.y * t);
      const z = Math.floor(r.origin.z + r.direction.z * t);
      const id = world.getBlock(x, y, z);
      if (id === 0 || collideHeight(id) <= 0) continue;
      const k = TRADE_COUNTER;
      if (x !== k.x || z < k.z0 || z > k.z1 || y < k.yMin || y > k.yMax || Math.hypot(x + 0.5 - body.x, z + 0.5 - body.z) > TUNING.multi.useReachM) return null;
      return k.shelf[z] ?? '';
    }
    return null;
  };
  const openShop = (cat: string): void => {
    hands.swing();
    sfx.play('ui.open');
    window.dispatchEvent(new CustomEvent(OPEN_SHOP_EVENT, { detail: cat ? { cat } : {} }));
  };
  /** E or a right click on another child: the trade window (a left click / tap on them is play fighting) */
  const openTrade = (id: string): void => {
    const p = peers.placed().find((q) => q.id === id);
    window.dispatchEvent(new CustomEvent(OPEN_TRADE_EVENT, { detail: { peerId: id, name: p?.name ?? '' } }));
  };
  /**
   * right click: water first, a person or townsperson (the nearer: a friend trades, a townsperson or the teacher figure
   * talks, R2861①), the shop counter, then a block to place (where building is on), then the thing in hand
   */
  const rightAction = (e: PointerEvent): void => {
    // R3227: with an enemy close the right button is the guard (held), not a use
    if (enemiesNear(14) && !lessonMode) return guardOn(true);
    if (waterAt(e.clientX, e.clientY)) return sip();
    const friend = peerAt(e.clientX, e.clientY);
    const n = npcAt(e.clientX, e.clientY);
    const nearerNpc =
      !!n &&
      (!friend ||
        (n.def.id === TEACHER_NPC_ID && peers.roleOf(friend) === 'teacher') ||
        Math.hypot(n.pos.x - body.x, n.pos.z - body.z) <= Math.hypot((peers.placed().find((q) => q.id === friend)?.x ?? Infinity) - body.x, (peers.placed().find((q) => q.id === friend)?.z ?? Infinity) - body.z));
    if (nearerNpc) {
      tapPick(e.clientX, e.clientY);
      return;
    }
    if (friend) return openTrade(friend);
    const shelf = counterAt(e.clientX, e.clientY);
    if (shelf !== null) return openShop(shelf);
    if (buildActive) return buildPress(e, 'place');
    useHeld();
  };


  // ---- R3227 combat (docs/03 D9): weapons in hand, the enemies of the table, guard, voice skills on V. The rules are
  // sim-core combat.ts; the child's health is the gauges' (onDamage), coins are the server's (onEnemyDown -> /v1/combat/kill).
  const wornNow: Record<string, string | null> = {};
  let ownedNow: string[] = [];
  let combatHurtUntil = 0;
  let skillShieldUntil = 0;
  let dizzyUntil = 0;
  let lastSwingAt = -1e9;
  let lastSkillAt = -1e9;
  let guarding = false;
  let spawnBucket = -1;
  let voiceSession: SpeechSession | null = null;
  let combatTouchOn = false;
  const combatCounts = { kills: 0, swings: 0, shots: 0, hurts: 0, skills: 0, spawned: 0 };
  const bandListeners = new Set<(band: string, y: number) => void>();
  const bandsTold = new Map<string, number>();
  let bandCheckAt = 0;
  const downListeners = new Set<(kind: string) => void>();
  const damageListeners = new Set<(pct: number, hp: number) => void>();
  const healListeners = new Set<(pct: number) => void>();
  const skillLight = new THREE.PointLight(0xfff0c0, 0, 16);
  scene.add(skillLight);
  let lightUntil = 0;
  const AMMO_KEY = 'lcw.ammoUsed';
  const ammoUsed: Record<string, number> = (() => {
    try {
      return JSON.parse(localStorage.getItem(AMMO_KEY) ?? '{}') as Record<string, number>;
    } catch {
      return {};
    }
  })();
  const AMMO_ITEM: Record<string, string> = { arrow: 'arrows', pebble: 'pebbles' };
  /** the thing in hand counts as an empty hand while it is broken (sim-core wear.ts; nothing is lost) */
  const heldNow = (): string | null => effectiveHeld(heldKey, (k) => brokenKeys.has(k));
  const ammoLeft = (a: string): number => Math.max(0, ownedNow.filter((k) => k === AMMO_ITEM[a]).length * (TUNING.combat.ammoPack[a] ?? 0) - (ammoUsed[a] ?? 0));
  const useAmmo = (a: string): void => {
    ammoUsed[a] = (ammoUsed[a] ?? 0) + 1;
    try {
      localStorage.setItem(AMMO_KEY, JSON.stringify(ammoUsed));
    } catch {
      /* private mode: the count stays for this visit */
    }
  };
  const isSolid = (x: number, y: number, z: number): boolean => collideHeight(blockAt(x, y, z)) > 0;
  const enemies = new EnemyField({
    hurt: (e, hp, fx, fz) => {
      const now = performance.now();
      if (now < combatHurtUntil || now < skillShieldUntil || now < myHitShieldUntil) return;
      combatHurtUntil = now + TUNING.combat.hurtGapMs;
      const dmg = hitOnChild(hp, armourSum(wornNow), guarding);
      const d = Math.hypot(body.x - fx, body.z - fz) || 1;
      body.vx += ((body.x - fx) / d) * TUNING.combat.hitKnockback * (guarding ? 0.4 : 1);
      body.vz += ((body.z - fz) / d) * TUNING.combat.hitKnockback * (guarding ? 0.4 : 1);
      if (body.onGround) body.vy = TUNING.gauges.pvpKnockUp * 0.7;
      hud.hurt();
      sfx.play('body.land', { pitch: guarding ? -2 : 4 });
      combatCounts.hurts++;
      void e;
      for (const cb of damageListeners) cb(hpToPct(dmg), dmg);
    },
    floorAt: (x, z, fromY) => floorFrom(blockAt, x, z, fromY, fromY - 24),
    solidAt: isSolid,
    burst: (x, y, z, c, n, speed, size, life) => {
      if (!reduceMotion || n > 8) effects.burst(x, y, z, new THREE.Color(c), reduceMotion ? Math.ceil(n / 3) : n, speed, size, life);
    },
    sound: (name) => sfx.play(name === 'down' ? 'item.get' : 'blk.dig', { pitch: name === 'down' ? 4 : 6 })
  });
  scene.add(enemies.root);
  const fell = (e: Enemy): void => {
    enemies.poof(e);
    enemies.remove(e);
    combatCounts.kills++;
    for (const cb of downListeners) cb(e.kind);
  };
  const enemyCbs = {
    shotHit: (e: Enemy, dmg: number) => {
      if (enemies.damage(e, dmg)) fell(e);
    },
    burnFell: (e: Enemy) => fell(e)
  };
  const enemiesNear = (m: number): boolean => {
    for (const e of enemies.enemies.values()) if (Math.hypot(e.x - body.x, e.z - body.z) < m) return true;
    return false;
  };
  /**
   * A press at (cx, cy) as an attack with the weapon in hand. True = the press was an attack (the build break does not
   * start): a melee weapon with an enemy in reach at the crosshair (or close in front), or any shot of a bow / slingshot.
   */
  const attackAt = (cx: number, cy: number): boolean => {
    if (lessonMode || paused || attract) return false;
    const weapon = weaponInHand(heldNow());
    const kit = weaponKit(weapon);
    const now = performance.now();
    const ray = rayAt(cx, cy);
    if (kit.ranged) {
      if (now - lastSwingAt < kit.cooldownSec * 1000) return true;
      const ammo = kit.ammo ?? 'arrow';
      if (ammoLeft(ammo) <= 0) {
        hud.notice(W.noAmmo, 2600);
        return true;
      }
      lastSwingAt = now;
      useAmmo(ammo);
      wearHeld();
      combatCounts.shots++;
      hands.swing();
      sfx.play('blk.place', { pitch: 10 });
      // aim at the enemy on the crosshair when there is one (a small help for small hands), else along the view
      const pick = enemies.pick(ray, kit.reachM + camDist + 4);
      const from = new THREE.Vector3(body.x, body.y + body.stepOffset + 1.4, body.z);
      const dir = new THREE.Vector3();
      if (pick) dir.set(pick.enemy.x - from.x, pick.enemy.y + enemyHeight(pick.enemy.kind) * 0.5 - from.y, pick.enemy.z - from.z).normalize();
      else dir.copy(ray.direction);
      enemies.shoot(from, dir, hitOnEnemy(weapon), ammo);
      return true;
    }
    // melee: the enemy on the crosshair within reach, else the nearest one in front within reach
    let target: Enemy | null = null;
    const pick = enemies.pick(ray, kit.reachM + camDist + 6);
    if (pick && Math.hypot(pick.enemy.x - body.x, pick.enemy.z - body.z) <= kit.reachM + enemyRadius(pick.enemy.kind)) target = pick.enemy;
    if (!target) {
      let bestD = Infinity;
      for (const e of enemies.enemies.values()) {
        const dx = e.x - body.x;
        const dz = e.z - body.z;
        const d = Math.hypot(dx, dz);
        if (d > kit.reachM + enemyRadius(e.kind) * 0.5 || Math.abs(wrapAngle(Math.atan2(dx, dz) - viewYaw())) > 0.6) continue;
        if (d < bestD) {
          bestD = d;
          target = e;
        }
      }
    }
    if (!target) return false;
    if (now - lastSwingAt < kit.cooldownSec * 1000) return true;
    lastSwingAt = now;
    combatCounts.swings++;
    wearHeld();
    hands.swing();
    const d = Math.hypot(target.x - body.x, target.z - body.z) || 1;
    target.x += ((target.x - body.x) / d) * 0.5;
    target.z += ((target.z - body.z) / d) * 0.5;
    if (enemies.damage(target, hitOnEnemy(weapon))) fell(target);
    return true;
  };
  /** the guard goes up while the right button is held with an enemy close (it replaces the right click's other uses then) */
  const guardOn = (on: boolean): void => {
    if (on === guarding) return;
    guarding = on;
    if (on) hud.notice(W.guardUp, 600);
  };
  /** Voice skills (V): the enemies in front, within reach of the skill, take what the verb does. */
  const skillTargets = (reach: number): Enemy[] =>
    [...enemies.enemies.values()].filter((e) => {
      const dx = e.x - body.x;
      const dz = e.z - body.z;
      return Math.hypot(dx, dz) <= reach + enemyRadius(e.kind) && Math.abs(wrapAngle(Math.atan2(dx, dz) - viewYaw())) < 1.2;
    });
  /** R3227: the other team's player a skill aims at (the nearest in front within the skill's reach), or null */
  const arenaSkillTarget = (grade: 'word' | 'phrase' | 'sentence'): string | null => {
    const mine = arenaTeamOf(myRoomId);
    let best: string | null = null;
    let bestD = arenaSkillReach(grade) - 0.5;
    for (const p of peers.placed()) {
      const t = arenaTeamOf(p.id);
      if (!t || t === mine) continue;
      const dx = p.x - body.x;
      const dz = p.z - body.z;
      const d = Math.hypot(dx, dz);
      if (d > bestD || Math.abs(wrapAngle(Math.atan2(dx, dz) - viewYaw())) > 1.2) continue;
      bestD = d;
      best = p.id;
    }
    return best;
  };
  const castSkill = (text: string): { cast: boolean; verb?: string; grade?: string; power?: number; targets?: number; wait?: boolean; arena?: boolean } => {
    const m = recognizeVoiceSkill(text);
    const sk = m.matched && m.verb && m.grade ? { verb: m.verb, grade: m.grade } : null;
    if (!sk) {
      hud.notice(W.skillMissed, 2600);
      return { cast: false };
    }
    const now = performance.now();
    const ready = skillReady(lastSkillAt, now);
    if (!ready.ready) {
      hud.notice(W.skillWait, 2200);
      return { cast: false, wait: true };
    }
    lastSkillAt = now;
    combatCounts.skills++;
    // R3227 in an arena round the words go to the room: it matches them again and judges grade, reach and damage
    // (docs/03 D9 "말로만 싸우기"); the burst shows here at once, the hit comes back from the room for everyone
    if (arenaView?.ph === 'round' && arenaTeamOf(myRoomId)) {
      const target = ['heal', 'shield', 'jump', 'light', 'hide'].includes(sk.verb) ? null : arenaSkillTarget(sk.grade);
      const sent = roomOut?.skill?.(target, text) ?? false;
      effects.burst(body.x, body.y + 1.2, body.z, new THREE.Color(sk.verb === 'heal' ? 0x6fe08a : 0x9ad8ff), sk.grade === 'sentence' ? 40 : 22, 4, 0.14, 0.9);
      hands.swing();
      if (sk.verb === 'jump') body.vy = Math.min(14, 8 + TUNING.combat.voiceSkillMultiplier[sk.grade] * 2);
      counts.arenaSkills++;
      return { cast: sent, verb: sk.verb, grade: sk.grade, targets: target ? 1 : 0, arena: true };
    }
    const fx = skillEffect(sk, weaponInHand(heldNow()));
    const targets = skillTargets(fx.reachM);
    const col = new THREE.Color(({ freeze: 0x9ad8ff, burn: 0xff8a3a, push: 0xffffff, pull: 0xc9a0ff, heal: 0x6fe08a, shield: 0x7ab8ff, jump: 0xfff3a0, light: 0xffe08a, call: 0xffa0d0, break: 0xb0b0b0, slow: 0x8fa8ff, hide: 0x7a7a8c } as Record<string, number>)[sk.verb] ?? 0xffffff);
    effects.burst(body.x, body.y + 1.2, body.z, col, fx.bonus ? 40 : 22, 4, 0.14, 0.9);
    sfx.play('item.get', { pitch: 2 + Math.round(fx.power * 2) });
    hands.swing();
    for (const e of targets) {
      if (sk.verb === 'freeze') e.frozen = fx.seconds;
      else if (sk.verb === 'slow') e.slowed = fx.seconds;
      else if (sk.verb === 'burn') {
        e.burning = 3;
        if (fx.damage > 0 && enemies.damage(e, fx.damage)) fell(e);
      } else if (sk.verb === 'push' || sk.verb === 'pull') {
        const dx = e.x - body.x;
        const dz = e.z - body.z;
        const d = Math.hypot(dx, dz) || 1;
        const k = (sk.verb === 'push' ? 1 : -1) * Math.min(fx.distance * 0.5, 6) / d;
        e.x += dx * k;
        e.z += dz * k;
      } else if (sk.verb === 'call') {
        if (enemies.damage(e, 2 * fx.count)) fell(e);
      }
    }
    if (sk.verb === 'heal') for (const cb of healListeners) cb(fx.healPct);
    else if (sk.verb === 'shield') skillShieldUntil = now + fx.seconds * 1000;
    else if (sk.verb === 'jump') body.vy = Math.min(14, 8 + fx.power * 2);
    else if (sk.verb === 'light') lightUntil = now + fx.seconds * 1000;
    else if (sk.verb === 'hide') enemies.hiddenUntil = now / 1000 + fx.seconds;
    else if (sk.verb === 'break') {
      const a = aimAt(viewW / 2, viewH / 2);
      if (a && buildActive) doBreak(a.hit, false);
    }
    return { cast: true, verb: sk.verb, grade: sk.grade, power: fx.power, targets: targets.length };
  };
  const startSkillVoice = (): void => {
    if (voiceSession || lessonMode || paused || attract) return;
    if (!skillReady(lastSkillAt, performance.now()).ready) {
      hud.notice(W.skillWait, 2200);
      return;
    }
    const eng = createBrowserSpeechEngine();
    if (!eng.availability().ok) {
      hud.notice(W.skillMicOff, 2600);
      return;
    }
    hud.notice(W.skillListen, 4000);
    voiceSession = eng.start({
      onInterim: () => undefined,
      onEnd: (r) => {
        voiceSession = null;
        if (r?.transcript) castSkill(r.transcript);
      },
      onError: () => {
        voiceSession = null;
        hud.notice(W.skillMicOff, 2600);
      }
    });
  };
  const stopSkillVoice = (): void => voiceSession?.stop();
  const probeSpot = (x: number, z: number, aroundY: number): SpawnSpot | null => probeColumn(blockAt, x, z, aroundY);
  const worldSeed = (): number => hashSeedToUint32(builder.worldTag || 'solo', 'combat');
  const combatTick = (dt: number, now: number): void => {
    // R3227 which vertical band the child stands in (the elevator's stops, a shaft, a tower): told once per band
    if (now - bandCheckAt > 500) {
      bandCheckAt = now;
      const id = getVerticalBandAtY(body.y).id;
      if (!bandsTold.has(id)) {
        bandsTold.set(id, body.y);
        for (const cb of bandListeners) cb(id, body.y);
      }
    }
    const play = !paused && !attract && !lessonMode;
    if (lessonMode && enemies.alive > 0) enemies.clear();
    if (play) {
      const bucket = Math.floor(Date.now() / (TUNING.combat.spawn.bucketSec * 1000));
      if (bucket !== spawnBucket) {
        spawnBucket = bucket;
        const night = sky.hour < 5 || sky.hour > 19;
        for (const sp of planSpawns({ seed: worldSeed(), bucket, player: { x: body.x, y: body.y, z: body.z }, night, alive: enemies.alive, probe: probeSpot, safe: inTownMap })) {
          if (enemies.add(sp, '')) combatCounts.spawned++;
        }
        // R3227 a dungeon's guards stand in its second and third room while the child is inside its box
        const dg = structureAt(Math.floor(body.x), Math.floor(body.z));
        if (dg && dg.kind === 'dungeon' && body.y >= dg.y0 && body.y <= dg.y1) {
          const prefix = `${dg.id}.r`;
          const alive = (room: number): number => [...enemies.enemies.keys()].filter((k) => k.startsWith(`${prefix}${room}.`)).length;
          for (const sp of dungeonGuards(dg, bucket, alive)) if (enemies.add(sp, '')) combatCounts.spawned++;
        }
        enemies.despawnFar(body.x, body.z);
      }
    }
    const canHurt = play && now >= myHitShieldUntil;
    if (enemies.alive > 0 || enemies.shots.length > 0) enemies.update(dt, { x: body.x, y: body.y, z: body.z }, canHurt, enemyCbs);
    if (guarding && !enemiesNear(14)) guardOn(false);
    const fight = touch && play && (enemiesNear(22) || weaponKit(weaponInHand(heldKey)).ranged);
    if (fight !== combatTouchOn) {
      combatTouchOn = fight;
      hud.setCombatTouch(fight);
    }
    skillLight.intensity = now < lightUntil ? 1.8 : 0;
    if (skillLight.intensity > 0) skillLight.position.set(body.x, body.y + 2, body.z);
  };

  const pointerDown = (e: PointerEvent): void => {
    sfx.unlock();
    sfx.startAmbient();
    if (attract) return;
    if (e.pointerType !== 'mouse') {
      // touch taps on NPCs (the HUD touch layer handles sticks; taps reach here only when it is off): a tap on an NPC
      // is a talk only, never also a block edit behind it (R2625)
      if (!tapPick(e.clientX, e.clientY)) buildPress(e, tool);
      return;
    }
    if (locked()) {
      lockedAtDown = true;
      // at the crosshair, at once (no drag to tell a click from a look any more)
      const c = atCentre(e);
      if (e.button === 2) return rightAction(c);
      if (e.button !== 0) return;
      const friend = nearerFriend(c.clientX, c.clientY);
      if (friend) return tryHit(friend);
      if (tapPick(c.clientX, c.clientY)) return;
      if (attackAt(c.clientX, c.clientY)) return;
      const shelf = counterAt(c.clientX, c.clientY);
      if (shelf !== null) return openShop(shelf);
      // an empty hand punches: the arm swings, and a block under the crosshair starts breaking where building is on
      hands.swing();
      buildPress(c, 'break');
      return;
    }
    // the first click takes the pointer; it still acts where it is (an NPC under it talks on release, which follows
    // the state at the press: the lock usually lands before the button comes up)
    lockedAtDown = false;
    lockNow();
    if (e.button === 2) {
      rightAction(e);
      return;
    }
    if (e.button === 0 && !attackAt(e.clientX, e.clientY)) buildPress(e, 'break');
    dragging = true;
    dragMoved = 0;
    lastX = e.clientX;
    lastY = e.clientY;
    try {
      canvas.setPointerCapture?.(e.pointerId);
    } catch {
      /* the pointer lock taken on this same press owns the pointer now */
    }
  };
  const pointerMove = (e: PointerEvent): void => {
    if (locked()) {
      if (paused || attract) return;
      // the first press (which took the lock) turned the view: its release is a look, not a click
      if (!lockedAtDown) dragMoved += Math.abs(e.movementX || 0) + Math.abs(e.movementY || 0);
      camYaw -= (e.movementX || 0) * 0.0028 * lookMouse;
      camPitch = clampPitch(camPitch + (e.movementY || 0) * 0.0024 * lookMouse * lookY, camMode === 'first');
      lookAt = performance.now();
      return;
    }
    if (e.pointerType === 'mouse') mouseAt = { x: e.clientX, y: e.clientY };
    buildMove(e);
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    dragMoved += Math.abs(dx) + Math.abs(dy);
    camYaw -= dx * 0.006 * lookMouse;
    lookAt = performance.now();
    camPitch = clampPitch(camPitch + dy * 0.005 * lookMouse * lookY, camMode === 'first');
  };
  const pointerUp = (e: PointerEvent): void => {
    if (e.button === 2) guardOn(false);
    if (lockedAtDown && locked() && e.pointerType === 'mouse') {
      dragging = false;
      buildRelease(atCentre(e));
      return;
    }
    // a click (no camera drag) on an NPC or a friend in reach talks / hits and is not also a block click behind it
    // (R2625 ③)
    const click = dragging && dragMoved < 6 && e.button === 0;
    dragging = false;
    const friend = click ? nearerFriend(e.clientX, e.clientY) : null;
    if (click && (friend || npcAt(e.clientX, e.clientY))) {
      if (hold && hold.id === e.pointerId) {
        hold = null;
        buildView.showBreak(null, 0);
      }
      if (friend) tryHit(friend);
      else tapPick(e.clientX, e.clientY);
      return;
    }
    const shelf = click ? counterAt(e.clientX, e.clientY) : null;
    if (shelf !== null) {
      if (hold && hold.id === e.pointerId) {
        hold = null;
        buildView.showBreak(null, 0);
      }
      openShop(shelf);
      return;
    }
    buildRelease(e);
  };
  // a key held while the window loses focus never gets its keyup (walking went on by itself); R326 ⑫
  const dropKeys = (): void => {
    input.keys.clear();
    input.jump = false;
    guardOn(false);
    stopSkillVoice();
  };
  const onHidden = (): void => {
    if (document.visibilityState === 'hidden') dropKeys();
  };
  window.addEventListener('blur', dropKeys);
  document.addEventListener('visibilitychange', onHidden);
  const contextMenu = (e: Event): void => e.preventDefault();
  const wheel = (e: WheelEvent): void => {
    e.preventDefault();
    camDist = Math.max(3, Math.min(11, camDist + e.deltaY * 0.004));
  };
  window.addEventListener('keydown', keyDown);
  window.addEventListener('keyup', keyUp);
  // Focus comes back to the world (review M1): the canvas takes focus when it is pressed, and a pointer click on a
  // world HUD button hands focus back, so the next Space jumps instead of pressing that button again.
  canvas.tabIndex = -1;
  canvas.style.outline = 'none';
  const focusWorld = (): void => {
    if (disposed || document.activeElement === canvas || keyIsTyping(document.activeElement as HTMLElement | null)) return;
    canvas.focus({ preventScroll: true });
  };
  canvas.addEventListener('pointerdown', focusWorld);
  hud.root.addEventListener('click', (e) => {
    if (e.detail > 0 && keyIsPressable(e.target as HTMLElement | null)) setTimeout(focusWorld, 0);
  });
  canvas.addEventListener('pointerdown', pointerDown);
  window.addEventListener('pointermove', pointerMove);
  window.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('contextmenu', contextMenu);
  // Touch layer: a still finger is a build tap or hold on my plot; short touches without moving also pick NPCs.
  // Where and when each finger went down: only a short, still touch is a tap (a stick or look drag that ends over an
  // NPC is not a talk).
  const touchDown = new Map<number, { x: number; y: number; t: number; far: boolean }>();
  hud.root.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    touchDown.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now(), far: false });
    // a press on a classmate is a hit or (held) a trade, never also a block broken behind them
    if (peers.count > 0 && peerAt(e.clientX, e.clientY)) return;
    buildPress(e, tool);
  });
  hud.root.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') return;
    const d = touchDown.get(e.pointerId);
    if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 12) d.far = true;
    buildMove(e);
  });
  hud.root.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'mouse') return;
    // A still tap on an NPC in talk range is a talk, never also a block placed behind it (390 real check: one tap
    // placed a block on the plot and opened the guide's talk). A drag that ends on an NPC is neither.
    const own = hold && hold.id === e.pointerId ? hold : null;
    const down = touchDown.get(e.pointerId);
    touchDown.delete(e.pointerId);
    const held = down ? performance.now() - down.t : 0;
    const still = !!down && !down.far && Math.hypot(e.clientX - down.x, e.clientY - down.y) <= 12 && held < 600;
    // a long still press on a classmate is a trade (a short tap hits): the phone's way to lcw:open-trade
    if (down && !down.far && !own?.moved && held >= TUNING.multi.tradeHoldMs && Math.hypot(e.clientX - down.x, e.clientY - down.y) <= 12) {
      // an NPC under the finger wins here too (as for a short tap)
      const mate = npcAt(e.clientX, e.clientY) ? null : peerAt(e.clientX, e.clientY);
      if (mate) {
        if (own) {
          hold = null;
          buildView.showBreak(null, 0);
        }
        openTrade(mate);
        return;
      }
    }
    const npc = still && !own?.moved ? npcAt(e.clientX, e.clientY) : null;
    if (still && !own?.moved && !npc && enemies.alive > 0 && attackAt(e.clientX, e.clientY)) {
      if (own) {
        hold = null;
        buildView.showBreak(null, 0);
      }
      return;
    }
    const friend = still && !own?.moved && !npc ? peerAt(e.clientX, e.clientY) : null;
    // (an NPC under the finger wins: a talk is never a hit on a classmate standing behind)
    const water = still && !own?.moved && !npc && !friend && waterAt(e.clientX, e.clientY);
    const shelf = still && !own?.moved && !npc && !friend && !water ? counterAt(e.clientX, e.clientY) : null;
    if (friend || water || shelf !== null) {
      if (own) {
        hold = null;
        buildView.showBreak(null, 0);
      }
      if (friend) tryHit(friend);
      else if (water) sip();
      else openShop(shelf ?? '');
      return;
    }
    if (npc) {
      if (own) {
        hold = null;
        buildView.showBreak(null, 0);
      }
      if (!isPasser(npc)) counts.talkTap++;
      interact(npc);
      return;
    }
    buildRelease(e);
  });
  hud.root.addEventListener('pointercancel', (e) => {
    touchDown.delete(e.pointerId);
    if (hold && hold.id === e.pointerId) hold = null;
  });
  const unlockOnce = (): void => {
    sfx.unlock();
    sfx.startAmbient();
  };
  hud.root.addEventListener('pointerdown', unlockOnce);
  // Touch screens: the first pointerdown is not an activation yet, so open audio on the first pointerup/click too.
  const stopAudioTap = onPageActivation(unlockOnce);

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pickFoot = new THREE.Vector3();
  const pickHead = new THREE.Vector3();
  /** The view ray through a screen point (crosshair picks: friends, water). */
  function rayAt(cx: number, cy: number): THREE.Ray {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((cx - rect.left) / rect.width) * 2 - 1, -((cy - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    return raycaster.ray;
  }
  /** A click or tap at (cx, cy): talks to the NPC there when one is in reach; false = nobody there. */
  function tapPick(cx: number, cy: number): boolean {
    const n = npcAt(cx, cy);
    if (!n) return false;
    if (!isPasser(n)) counts.talkTap++;
    interact(n);
    return true;
  }

  /** The pickable NPC under a screen point and within talk reach, or null. */
  function npcAt(cx: number, cy: number): NpcRt | null {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((cx - rect.left) / rect.width) * 2 - 1, -((cy - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    let best: NpcRt | null = null;
    let bestD = Infinity;
    for (const n of npcs.values()) {
      if (!pickableNpc(n.def, lessonMode) || !n.char.root.visible) continue;
      // the whole body from the knees to the top of the head (R2625 ③: up close only the head or the legs are on
      // screen, and a click there missed the one point at the chest)
      pickFoot.set(n.pos.x, n.pos.y + 0.2, n.pos.z);
      pickHead.set(n.pos.x, n.pos.y + CHAR_HEIGHT, n.pos.z);
      const hit = raycaster.ray.distanceSqToSegment(pickFoot, pickHead);
      const along = raycaster.ray.origin.distanceTo(n.pos);
      if (hit < 0.36 && along < bestD) {
        best = n;
        bestD = along;
      }
    }
    if (!best) return null;
    const d = Math.hypot(best.pos.x - body.x, best.pos.z - body.z);
    return d <= TALK_RANGE + 2.5 ? best : null;
  }

  /**
   * A lesson is live and this is not its NPC. Talking to it stays possible (Dan 11-19 "자유도도 없앴다": #152 had made
   * passers-by quiet in a lesson): the app opens a free talk with it while the lesson window folds. Talks with it are
   * counted apart (passerTaps), so the lesson NPC's click/E counts stay the lesson's.
   */
  function isPasser(n: NpcRt): boolean {
    return lessonMode && !!goalNpcId && n.def.id !== goalNpcId;
  }

  function interact(n: NpcRt): void {
    if (paused) return;
    if (isPasser(n)) counts.passerTaps++;
    talkedTo.add(n.def.id);
    sfx.play('ui.open');
    focusNpc = n;
    focusAt = performance.now();
    // NPC turns to the player and waves once.
    n.yaw = Math.atan2(body.x - n.pos.x, body.z - n.pos.z);
    playerYaw = Math.atan2(n.pos.x - body.x, n.pos.z - body.z);
    n.char.wave();
    if (interactCbs.size === 0) {
      say(n.def.id, NPC_GREETINGS_EN[n.def.id] ?? 'Hello!', possessedId === n.def.id);
      return;
    }
    for (const cb of interactCbs) cb(n.ref);
  }
  tryTalk = () => {
    // the townsperson in talk reach first (a lesson NPC with a classmate in front of it stays a talk), then a friend
    const n = nearNpc ?? npcAt(viewW / 2, viewH / 2);
    if (!n) {
      // R3227: standing at the arena gate, E (or the talk button) opens the lobby (G13)
      if (arenaGateNear) {
        for (const cb of gateListeners) cb({ near: true, open: true });
        return;
      }
      const friend = peerAt(viewW / 2, viewH / 2);
      if (friend) return openTrade(friend);
      const shelf = counterAt(viewW / 2, viewH / 2);
      if (shelf !== null) return openShop(shelf);
      if (waterAt(viewW / 2, viewH / 2) || waterNear()) sip();
      return;
    }
    if (!isPasser(n)) counts.talkE++;
    interact(n);
  };

  function say(npcId: string, text: string, possessed: boolean): void {
    const n = npcs.get(npcId);
    if (!n) return;
    hud.bubble(npcId, npcName(n.def), text, { possessed }, performance.now());
    n.char.speak(Math.min(6, 0.6 + text.length * 0.05));
    sfx.play('mp.bubble');
  }

  // ---- Scene travel.
  function pathTo(target: SceneId): Array<[number, number]> | null {
    const pts = sceneRoute(currentScene, target, body.x, body.z);
    let len = 0;
    let px = body.x;
    let pz = body.z;
    for (const [x, z] of pts) {
      len += Math.hypot(x - px, z - pz);
      px = x;
      pz = z;
    }
    return len <= 46 ? pts : null;
  }

  function placeNpcForScene(target: SceneId, walk: boolean): void {
    const s = SCENES[target];
    if (!s.npc) return;
    const n = npcs.get(s.npc.id);
    if (!n) return;
    const spot = s.npc.spot;
    if (walk && Math.hypot(n.pos.x - spot.x, n.pos.z - spot.z) < 50) {
      n.path = [[spot.x, spot.z]];
    } else {
      n.pos.set(spot.x, spotY(spot), spot.z);
      n.path = [];
    }
    n.homeYaw = spot.yaw;
    n.yaw = spot.yaw;
  }

  function snapToScene(target: SceneId): void {
    const s = SCENES[target];
    hud.clearBubbles();
    body.x = s.player.x;
    body.z = s.player.z;
    body.y = spotY(s.player);
    body.vx = body.vy = body.vz = 0;
    playerYaw = s.player.yaw;
    camYaw = s.player.yaw + s.cameraYaw;
    camPitch = s.camPitch ?? 0.3;
    camDist = s.camDist ?? CAM_DIST_DEFAULT;
  }

  /** A lesson can pause the world without a tap on an NPC: frame whoever stands closest (counters are ~4 m wide). */
  function focusNearest(): void {
    if (focusNpc) return;
    let best = 6;
    for (const n of npcs.values()) {
      if (!pickableNpc(n.def, lessonMode)) continue;
      const d = Math.hypot(n.pos.x - body.x, n.pos.z - body.z);
      if (d < best) {
        best = d;
        focusNpc = n;
      }
    }
  }

  let lastArrival: { scene: SceneId; groundMs: number } | null = null;
  /**
   * The jump to a scene while the fade card is up: the card lifts only once the ground around the new spot is meshed
   * (a scene change must not show an empty town either; the frame loop streams it, nearest first).
   */
  const arriveBehindFade =
    (target: SceneId) =>
    async (): Promise<void> => {
      snapToScene(target);
      placeNpcForScene(target, false);
      chunks.update(body.x, body.z, FIRST_RING, 24);
      if (paused) {
        focusNpc = null;
        focusNearest();
      }
      const t0 = performance.now();
      while (!disposed && chunks.outstanding(body.x, body.z, FIRST_RING) > 0 && performance.now() - t0 < GROUND_CAP_MS) {
        chunks.update(body.x, body.z, FIRST_RING, 24);
        await wait(30);
      }
      lastArrival = { scene: target, groundMs: Math.round(performance.now() - t0) };
    };

  let travel: Promise<void> | null = null;
  async function goToScene(target: SceneId): Promise<void> {
    if (disposed) return;
    if (travel) await travel;
    if (target === currentScene && Math.hypot(body.x - SCENES[target].player.x, body.z - SCENES[target].player.z) < 2) {
      placeNpcForScene(target, true);
      return;
    }
    travel = (async () => {
      const pts = pathTo(target);
      hud.setScene(sceneTitle(target));
      if (pts && !reduceMotion) {
        placeNpcForScene(target, true);
        autopilot = pts;
        autoStuck = 0;
        autoTime = 0;
        lastAutoPos.set(body.x, body.y, body.z);
        while (autopilot.length > 0 && !disposed && !paused) {
          await wait(50);
          if (autoStuck > 0.9 || autoTime > 9) break;
        }
        autopilot = [];
        // Arrival is judged by position, not by the path running out: a pause (a dialog opening in the same tick as
        // a lesson step, setPaused clears the walk) or a stuck walk must still end in the target scene.
        const spot = SCENES[target].player;
        if (Math.hypot(body.x - spot.x, body.z - spot.z) > 1.5) {
          sfx.play('wld.door');
          await hud.fadeTo(sceneTitle(target), arriveBehindFade(target));
        } else {
          // settle on the exact spot and facing
          playerYaw = SCENES[target].player.yaw;
          // a view the child is turning right now stays theirs (review: counter NPC walks end here)
          if (performance.now() - lookAt > LOOK_HOLD_MS) {
            camYaw = playerYaw + SCENES[target].cameraYaw;
            camPitch = SCENES[target].camPitch ?? camPitch;
          }
          camDist = SCENES[target].camDist ?? camDist;
        }
      } else {
        sfx.play('wld.door');
        await hud.fadeTo(sceneTitle(target), arriveBehindFade(target));
      }
      currentScene = target;
    })();
    try {
      await travel;
    } finally {
      travel = null;
    }
  }

  /**
   * Walk up to an NPC and face it (the talk lane's "미아에게 가기"). A scene's NPC on its own spot (a counter) is the
   * scene walk itself; anyone else: its scene first when it is far, then about 1.5 m in front of it (talkSpotFor),
   * well inside the talk range. Reduced motion, or a walk that got stuck, steps there.
   */
  async function walkToNpc(npcId: string): Promise<void> {
    if (disposed) return;
    const n = npcs.get(npcId);
    if (!n || !npcTalkable(n.def, lessonMode)) return;
    if (travel) await travel;
    const counter = (Object.keys(SCENES) as SceneId[]).find((id) => {
      const sn = SCENES[id].npc;
      return sn?.id === npcId && Math.hypot(sn.spot.x - n.pos.x, sn.spot.z - n.pos.z) < 1.5;
    });
    if (counter) {
      await goToScene(counter);
      return;
    }
    if (Math.hypot(n.pos.x - body.x, n.pos.z - body.z) > 12) {
      // the scene whose standing spot is nearest to where the NPC is now (a roaming guide follows the lesson)
      let scene: SceneId = n.def.home;
      let best = Infinity;
      for (const id of Object.keys(SCENES) as SceneId[]) {
        const d = Math.hypot(SCENES[id].player.x - n.pos.x, SCENES[id].player.z - n.pos.z);
        if (d < best) {
          best = d;
          scene = id;
        }
      }
      await goToScene(scene);
    }
    if (disposed || paused) return;
    const spot = talkSpotFor(world, { x: n.pos.x, y: n.pos.y, z: n.pos.z, yaw: n.homeYaw });
    if (spot && Math.hypot(spot.x - body.x, spot.z - body.z) > 0.6) {
      travel = (async () => {
        if (!reduceMotion) {
          autopilot = [[spot.x, spot.z]];
          autoStuck = 0;
          autoTime = 0;
          lastAutoPos.set(body.x, body.y, body.z);
          while (autopilot.length > 0 && !disposed && !paused) {
            await wait(50);
            if (autoStuck > 0.9 || autoTime > 6) break;
          }
          autopilot = [];
        }
        if (!disposed && Math.hypot(n.pos.x - body.x, n.pos.z - body.z) > TALK_RANGE - 0.4) {
          body.x = spot.x;
          body.z = spot.z;
          body.y = standHeight(world, spot.x, spot.z, Math.ceil(n.pos.y) + 2);
          body.vx = body.vy = body.vz = 0;
        }
      })();
      try {
        await travel;
      } finally {
        travel = null;
      }
    }
    if (disposed) return;
    playerYaw = Math.atan2(n.pos.x - body.x, n.pos.z - body.z);
    if (performance.now() - lookAt > LOOK_HOLD_MS) camYaw = playerYaw;
    n.yaw = Math.atan2(body.x - n.pos.x, body.z - n.pos.z);
  }

  // ---- Camera.
  const camTarget = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  /** R2861①: the follow (cam-follow.ts): in first person the gaze rides with the eye (the jump / strafe shake) */
  const camFollow = makeCamFollow();
  /** Where the dialog NPC's face lands on screen (CSS px), for the headless framing check. */
  const dialogShotStats = (): { npc: string; face: [number, number] } | null => {
    if (!paused || !focusNpc) return null;
    const v = new THREE.Vector3(focusNpc.pos.x, focusNpc.pos.y + NPC_FACE_Y, focusNpc.pos.z).project(camera);
    return { npc: focusNpc.def.id, face: [Math.round(((v.x + 1) / 2) * viewW), Math.round(((1 - v.y) / 2) * viewH)] };
  };
  const updateCamera = (dt: number): void => {
    // R325 (Dan 11-19): the view rides with the body through a jump, the way the reference sandbox does. The 15%
    // follow of R2625 left the eye near the take-off height (0.17 m of a 1.1 m jump: "점프를 높이 안 하는 느낌") and,
    // landing on a block, lifted it ~0.85 m in the 0.1-0.2 s after the feet stopped (the jolt read as shaking). The
    // per-frame wobble came from one Euler step per frame; physics.ts now moves the body in fixed 1/120 s steps.
    // Step-ups (stairs, slabs) still ease through stepOffset.
    const viewY = body.y + body.stepOffset;
    const headY = viewY + 1.45;
    camTarget.set(body.x, headY, body.z);
    let wantPos: THREE.Vector3;
    let wantLook: THREE.Vector3;
    if (attract) {
      // Title screen: a slow circle over the plaza, high enough to see the roofs and the hill.
      attractT += dt;
      const c = SCENES.plaza.player;
      const a = attractT * 0.06 + 0.8;
      wantLook = new THREE.Vector3(c.x, body.y + 2.5, c.z - 4);
      wantPos = new THREE.Vector3(c.x + Math.sin(a) * 30, body.y + 13, c.z - 4 + Math.cos(a) * 30);
    } else if (paused && focusNpc) {
      // Dialog (dialog-shot.ts): face to face from the player's own eyes, whatever the walking view; the view offset
      // (setViewInset) puts the face in the middle of the strip the dialog window leaves free.
      const shot = dialogShot(body, focusNpc.pos, body.stepOffset, (ox, oy, oz, dx, dy, dz, max) => raycastDistance(blockAt, ox, oy, oz, dx, dy, dz, max));
      wantLook = new THREE.Vector3(shot.look.x, shot.look.y, shot.look.z);
      wantPos = new THREE.Vector3(shot.pos.x, shot.pos.y, shot.pos.z);
    } else if (camMode === 'first') {
      wantPos = new THREE.Vector3(body.x, viewY + EYE_Y, body.z);
      const dir = firstPersonDir(camYaw, camPitch);
      wantLook = wantPos.clone().add(new THREE.Vector3(dir.x, dir.y, dir.z));
    } else {
      const sign = camMode === 'mirror' ? -1 : 1;
      const yaw = camYaw;
      const dirX = -Math.sin(yaw) * Math.cos(camPitch) * sign;
      const dirZ = -Math.cos(yaw) * Math.cos(camPitch) * sign;
      const dirY = Math.sin(camPitch);
      const want = camMode === 'mirror' ? 3.4 : camDist;
      const free = raycastDistance(blockAt, camTarget.x, camTarget.y, camTarget.z, dirX, dirY, dirZ, want);
      const d = Math.max(0.8, free - 0.25);
      wantPos = new THREE.Vector3(camTarget.x + dirX * d, camTarget.y + dirY * d, camTarget.z + dirZ * d);
      wantLook = camTarget.clone();
      // Squeezed against a wall: let the camera see through the player instead of a wall of hair.
      player.setFade(d < 2.2 ? 0.25 + (d - 0.8) * 0.4 : 1);
    }
    // first person: the eye moves with the body and the gaze is the mouse's (no lag); a dialog, which looks from the
    // eyes, eases the gaze onto the face (cam-follow.ts)
    const eyes = !attract && (camMode === 'first' || (paused && !!focusNpc));
    followCamera(camFollow, wantPos, wantLook, dt, { first: !attract && !paused && camMode === 'first', dialogEyes: paused && !!focusNpc, paused, attract });
    // R2861①: how far the drawn gaze is off the asked-for gaze (headless shake check, getStats().view)
    viewErr = viewErrorDeg(camFollow, wantPos, wantLook);
    if (!paused && !attract && viewErr > viewErrMax) viewErrMax = viewErr;
    camPos.set(camFollow.pos.x, camFollow.pos.y, camFollow.pos.z);
    camLook.set(camFollow.look.x, camFollow.look.y, camFollow.look.z);
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    player.setHeadVisible(!(camMode === 'first' && !paused));
    if (camMode !== 'third' || paused) player.setFade(1);
    // looking out of the player's eyes: the body is not drawn (the first-person hands stand in for it)
    player.root.visible = !eyes;
  };
  camPos.set(body.x - Math.sin(camYaw) * camDist, body.y + 3, body.z - Math.cos(camYaw) * camDist);
  camFollow.pos = { x: camPos.x, y: camPos.y, z: camPos.z };

  // ---- Resize.
  // CSS size of the canvas, cached here: reading clientWidth every frame after the HUD wrote to the DOM forced a
  // layout per frame (the largest main-thread cost in a profile on a fast GPU).
  let viewW = window.innerWidth;
  let viewH = window.innerHeight;
  // Pixels a panel covers at the bottom and on the right (setViewInset; landscape phones put the dialog on the
  // right): the projection's centre moves into the part of the screen the panel leaves free.
  let viewInset = 0;
  let viewInsetRight = 0;
  const applyViewInset = (): void => {
    const bottom = Math.min(viewH * 0.78, Math.max(0, viewInset));
    const right = Math.min(viewW * 0.78, Math.max(0, viewInsetRight));
    if (bottom > 0 || right > 0) camera.setViewOffset(viewW, viewH, right / 2, bottom / 2, viewW, viewH);
    else camera.clearViewOffset();
  };
  const resize = (): void => {
    const w = canvas.clientWidth || hudParent.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || hudParent.clientHeight || window.innerHeight;
    viewW = w;
    viewH = h;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.fov = camera.aspect < 0.8 ? 80 : 70;
    applyViewInset();
    camera.updateProjectionMatrix();
    // under the pointer lock the aim is the crosshair, which moved with the window
    if (locked()) mouseAt = centre();
  };
  resize();
  window.addEventListener('resize', resize);
  // the canvas can also change size without a window resize (panels, rotation on some tablets)
  const resizeObs = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => resize()) : null;

  /** Re-applies G14 graphics over the current tier (setGraphics, or quality 'auto' stepping down). */
  const applyGraphics = (): void => {
    const next = graphicsFor(tierName, gfxReq, canShadow);
    if (next.viewChunks !== viewChunks) {
      viewChunks = next.viewChunks;
      viewDistance = viewChunks * 16;
      sky.setViewDistance(viewDistance);
    }
    const mode = materialModeOf(tierName, next.shadows);
    if (mode !== chunkMats.mode) {
      chunkMats = matsFor(mode);
      chunks.setMaterials(chunkMats);
    }
    if (next.shadows !== gfx.shadows) {
      renderer.shadowMap.enabled = next.shadows;
      sky.sun.castShadow = next.shadows;
      chunks.setShadows(next.shadows);
      // lit programs compile with or without the shadow map: rebuild them once
      scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        for (const mm of Array.isArray(m) ? m : m ? [m] : []) mm.needsUpdate = true;
      });
    }
    sky.clouds.visible = next.clouds;
    if (next.renderScale !== gfx.renderScale || next.minScale !== gfx.minScale || next.targetFps !== gfx.targetFps) {
      governor = new ResolutionGovernor({ pixelScale: next.renderScale, minScale: next.minScale, targetFps: next.targetFps });
      renderer.setPixelRatio(basePixelRatio * governor.scale);
      resize();
    }
    gfx = next;
  };
  let autoAcc = 0;
  resizeObs?.observe(canvas);

  // ---- Building, per frame: plot entry/exit, aim outline, held break / place.
  function updateBuild(dt: number, now: number): void {
    // R326: anywhere the child can build (the plot, the open ground of their own world), not only inside the fence
    const want = builder.canBuildNear(body.x, body.z) && !paused && autopilot.length === 0;
    const inPlot = builder.inPlot(body.x, body.z);
    if (inPlot !== wasInPlot) {
      wasInPlot = inPlot;
      // stepping onto the plot is coming to build: the blocks come up (the help line says where I am)
      if (inPlot && !blockBar) {
        blockBar = true;
        if (buildActive) refreshBuildSlots();
      }
      if (buildActive && want) buildHud?.setActive(true, helpText());
    }
    if (want !== buildActive) {
      buildActive = want;
      buildHud?.setActive(want, helpText());
      buildHud?.setSync(buildAccess === 'saved' ? (plotSync?.status === 'offline' ? 'offline' : plotSync && plotSync.pending > 0 ? 'saving' : 'saved') : buildAccess === 'loading' ? 'loading' : buildAccess === 'local' ? 'local' : 'idle');
      if (want) refreshBuildSlots();
      else {
        hud.setBuildSlots(null);
        buildHud?.closeChest();
        hold = null;
        aim = null;
        buildView.showAim(null, false);
        buildView.showBreak(null, 0);
      }
    }
    if (!buildActive) return;
    // aim: the held press first, else the mouse hover (desktop shows the outline before any click)
    const at = hold ? { x: hold.x, y: hold.y } : !touch ? mouseAt : null;
    aim = at ? aimAt(at.x, at.y) : null;
    const mode: 'place' | 'break' = hold ? hold.kind : (touch ? tool : 'place') === 'place' && !handEmpty() ? 'place' : 'break';
    if (!aim) buildView.showAim(null, false);
    else if (mode === 'place') buildView.showAim(aim.place, !!aim.placeReason);
    else buildView.showAim(aim.hit, !!aim.breakReason);
    if (!hold || hold.moved || !aim) {
      buildView.showBreak(null, 0);
      return;
    }
    if (hold.kind === 'break') {
      const key = `${aim.hit.x},${aim.hit.y},${aim.hit.z}`;
      if (key !== hold.cell) {
        hold.cell = key;
        hold.progress = 0;
        if (aim.breakReason) sayReason(aim.breakReason);
      }
      if (aim.breakReason) {
        buildView.showBreak(null, 0);
        return;
      }
      // R2861①: the axe cuts wood, the shovel digs earth, the pickaxe mines stone (sim-core toolBreakSeconds)
      const handS = toolBreakSeconds(blockAt(aim.hit.x, aim.hit.y, aim.hit.z), heldNow());
      hold.progress += dt / Math.max(0.001, Math.min(aim.breakS, handS));
      if (hold.progress >= 1) {
        doBreak(aim.hit);
        hold.progress = 0;
        hold.cell = '';
        buildView.showBreak(null, 0);
      } else buildView.showBreak(aim.hit, hold.progress);
    } else {
      // holding place repeats at D13 4 a second (a finger waits a moment first, so a tap stays one block)
      const first = touch ? 450 : 300;
      if (now - hold.t0 >= first && now - hold.lastPlace >= 250) {
        hold.lastPlace = now;
        doPlace();
      }
    }
  }

  /** The HUD place name: the plot is the friend's on a guest pass. */
  const sceneTitle = (id: SceneId): string => (id === 'build_plot' && builder.guestCells ? W.friendPlot : SCENE_TITLES_KO[id]);

  /**
   * R2904① the HUD's place name past the town's streets (explore-place.ts): the open land, the desert, the snowfield,
   * a lakeside, an old cabin or mine; back in town the scene's own title again (unless a scene walk set it already).
   */
  let openPlace: OpenPlace | null = null;
  let placeClock = 1;
  const updatePlace = (): void => {
    const p = openPlaceAt(body.x, body.z);
    if (p === openPlace) return;
    openPlace = p;
    if (p) hud.setScene(PLACE_NAMES_KO[p]);
    else if (!travel) hud.setScene(sceneTitle(currentScene));
    try {
      window.dispatchEvent(new CustomEvent(PLACE_EVENT, { detail: { place: p } }));
    } catch {
      /* no window (tests) */
    }
  };

  const startBuildAccess = (a: BuildAccess): void => {
    plotSync?.stop();
    plotSync = null;
    const own = a.kind === 'saved' && !('lesson' in a && a.lesson) && !('pass' in a && a.pass);
    // a friend on a guest pass: place freely, break only their own cells, leave the chest and slots alone
    builder.guestCells = a.kind === 'saved' && 'pass' in a && a.pass ? new Set() : null;
    // R326: a lesson builds on the plot only (the class shares the lesson's town); everyone else in the whole world
    builder.scope = a.kind === 'saved' && 'lesson' in a && a.lesson ? 'plot' : 'world';
    builder.worldTag = '';
    // edits of the world left behind never go out under the next world's tag
    relayDrop();
    if (currentScene === 'build_plot') hud.setScene(sceneTitle(currentScene));
    // the help line follows who owns the plot (shown again on the next entry)
    if (buildActive) buildHud?.setActive(true, helpText());
    buildToken = own ? { token: a.token, base: a.base } : null;
    // the showroom is the plot owner's (a lesson student's and a guest's never)
    buildHud?.setShowroomVisible(own);
    restoreAllowed = false;
    buildHud?.setRestoreVisible(false);
    if (a.kind === 'paused') {
      buildAccess = 'paused';
      builder.access = 'paused';
      buildHud?.setSync('idle');
      return;
    }
    if (a.kind === 'local') {
      buildAccess = 'local';
      builder.access = 'local';
      builder.onOp = null;
      if (buildActive) buildHud?.setSync('local');
      return;
    }
    buildAccess = 'loading';
    builder.access = 'paused';
    if (buildActive) buildHud?.setSync('loading');
    const sync = new PlotSync({
      token: a.token,
      pass: 'pass' in a && a.pass === true,
      base: a.base,
      store: browserStore(),
      onResync: (snap) => {
        builder.applySnapshot(snap);
      },
      // the server took these: what they made goes to the others in this world (never a refused or unanswered edit)
      onSaved: (ops) => {
        if (plotSync !== sync) return;
        for (const op of ops) {
          const c = relayOfOp.get(op);
          if (c) relayCells(c);
        }
      },
      onStatus: (st) => {
        if (buildActive && buildAccess === 'saved') buildHud?.setSync(st);
      },
      onDenied: (kind) => {
        if (plotSync !== sync) return;
        // a guest pass ran out (410) or the host's seat stopped: the friend may still look until /guest-end, never build
        // on this device as if the host's plot were theirs
        const passOver = 'pass' in a && a.pass === true;
        if (passOver || (kind === 'paused' && !('lesson' in a && a.lesson))) {
          // the seat stopped while playing: look, don't build (plot-sync already told the shell, world/seat.ts)
          buildAccess = 'paused';
          builder.access = 'paused';
          buildHud?.setShowroomVisible(false);
        } else {
          // not linked any more (or the lesson token ran out): keep building on this device only
          buildAccess = 'local';
          builder.access = 'local';
          builder.onOp = null;
        }
        if (buildActive) buildHud?.setSync(buildAccess === 'local' ? 'local' : 'idle');
      }
    });
    plotSync = sync;
    // the town restore is the child's own world's (a lesson's town is the class's, a pass is a friend's)
    restoreAllowed = !('pass' in a && a.pass === true) && !('lesson' in a && a.lesson);
    buildHud?.setRestoreVisible(restoreAllowed);
    void sync.start().then((snap) => {
      if (plotSync !== sync || disposed) return;
      if (!snap) {
        if (buildAccess === 'loading') {
          // offline at start: build on what is here; the queue (and later ops) still go up when the line is back
          buildAccess = 'saved';
          builder.access = 'local';
          builder.onOp = (op) => sync.push(op);
          if (buildActive) buildHud?.setSync('offline');
        }
        return;
      }
      builder.applySnapshot(snap);
      buildAccess = 'saved';
      builder.access = 'saved';
      builder.onOp = (op) => sync.push(op);
      if (buildActive) buildHud?.setSync('saved');
    });
  };

  // ---- Frame loop.
  const tmp = new THREE.Vector3();
  const project = (x: number, y: number, z: number): { sx: number; sy: number; vis: boolean } => {
    tmp.set(x, y, z).project(camera);
    return { sx: (tmp.x * 0.5 + 0.5) * viewW, sy: (-tmp.y * 0.5 + 0.5) * viewH, vis: tmp.z < 1 && tmp.z > -1 };
  };
  const forward = new THREE.Vector3();
  let last = performance.now();
  let fpsAcc = 0;
  let fpsFrames = 0;
  let raf = 0;
  const fountain = new THREE.Vector3(144, 5.2, 144);

  const frame = (): void => {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    fpsAcc += dt;
    fpsFrames++;
    // quality 'auto': one sample a second; a tier that stays slow at the resolution floor steps down
    autoAcc += dt;
    if (autoAcc >= 1) {
      autoAcc = 0;
      const next = autoPick?.sample(fps, governor.scale <= gfx.minScale + 0.001);
      if (next) {
        tierName = next;
        applyGraphics();
      }
    }
    if (fpsAcc >= 0.5) {
      fps = fpsFrames / fpsAcc;
      frameMs = (fpsAcc / fpsFrames) * 1000;
      fpsAcc = 0;
      fpsFrames = 0;
      if (showFps) hud.setFps(`${fps.toFixed(0)} fps · ${lastStats.draw} dc · ${(lastStats.tris / 1000).toFixed(0)}k`);
    }

    // "같이 걷기" on the teacher's page (R325): walk after the child, stop a few steps short; the teacher's own keys or
    // stick win at once (the follow walk is dropped while they steer).
    if (followRole) {
      const steering = input.stick || ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].some((k) => input.keys.has(k));
      const who = !paused && !attract && travel === null && !steering ? peers.nearest(player.root.position, followRole) : null;
      if (steering && followAuto) {
        autopilot = [];
        followAuto = false;
      } else if (who) {
        const d = Math.hypot(who.x - body.x, who.z - body.z);
        if (d > 4.5 && d < 80) {
          const k = (d - 2.5) / d;
          autopilot = [[body.x + (who.x - body.x) * k, body.z + (who.z - body.z) * k]];
          followAuto = true;
        } else if (followAuto && d < 3) {
          autopilot = [];
          followAuto = false;
        }
      }
    }
    // Movement intent.
    const intent: MoveIntent = { dx: 0, dz: 0, run: false, jump: false };
    if (autopilot.length > 0) {
      const [tx, tz] = autopilot[0]!;
      const dx = tx - body.x;
      const dz = tz - body.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.6) autopilot.shift();
      else {
        intent.dx = dx / d;
        intent.dz = dz / d;
        intent.run = true;
      }
      autoTime += dt;
      const moved = Math.hypot(body.x - lastAutoPos.x, body.z - lastAutoPos.z);
      autoStuck = moved < dt * 1.0 ? autoStuck + dt : Math.max(0, autoStuck - dt);
      lastAutoPos.set(body.x, body.y, body.z);
      // the view leans into the walk unless the child is turning it (their drag wins for a moment, review R2625)
      if ((intent.dx !== 0 || intent.dz !== 0) && performance.now() - lookAt > LOOK_HOLD_MS)
        camYaw += wrapAngle(Math.atan2(intent.dx, intent.dz) - camYaw) * (1 - Math.exp(-3 * dt));
    } else if (!paused && !attract) {
      const k = input.keys;
      let f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
      let s = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
      if (input.stick) {
        f = -input.stickZ;
        s = input.stickX;
      }
      // R326 ⑫: every view walks along camYaw. The mirror walked along playerYaw + π while the body turned toward its
      // own walk (playerYaw follows the velocity), so W spun the child on the spot (measured: 0.11 m in 1.5 s after Tab)
      const yaw = camYaw;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      // right vector = (-cos, 0, sin) for this yaw convention
      intent.dx = fx * f - fz * s;
      intent.dz = fz * f + fx * s;
      intent.run = k.has('ShiftLeft') || k.has('ShiftRight') || (input.stick && Math.hypot(input.stickX, input.stickZ) > 0.92);
      intent.jump = jumpWanted(k.has('Space') || input.jump, jumpPressedAt, performance.now());
      const mm = performance.now() < dizzyUntil ? Math.min(moveMult, TUNING.combat.dizzySpeedMult) : moveMult;
      if (mm < 1) {
        // cap the length at 1 first (physics clamps it there): a diagonal (about 1.41) times 0.85 stayed over 1 and the
        // hungry child walked at full speed
        const len = Math.hypot(intent.dx, intent.dz);
        const k2 = (len > 1 ? 1 / len : 1) * mm;
        intent.dx *= k2;
        intent.dz *= k2;
      }
      if (!canRun) intent.run = false;
    }
    const wasGround = body.onGround;
    // In first person the eye is the body: a wider ring keeps a bumped-into face from filling the screen.
    const npcRing = camMode === 'first' ? 0.55 : 0.35;
    const pushers = [...npcs.values()].filter((n) => n.def.id !== TEACHER_NPC_ID).map((n) => ({ x: n.pos.x, z: n.pos.z, r: npcRing }));
    const preVy = body.vy;
    const preY = body.y;
    // moved by something other than physics since the last frame (scene change, teleport, a rescue): not a fall
    if (Math.abs(body.x - fallLastX) + Math.abs(body.z - fallLastZ) > 2 || Math.abs(body.y - fallLastY) > 2) fallTop = Number.NaN;
    // the world's own walks (walk buttons, scene arrivals) still climb a whole block so they never get stuck
    const walking = autopilot.length > 0;
    const stepMax = autoJump || walking ? STEP_UP_MAX : STEP_UP_SMALL;
    if (stepBody(body, intent, dt, blockAt, pushers, stepMax) && !walking && body.y - preY > STEP_UP_SMALL + 1e-3) counts.autoClimbs++;
    if (intent.jump && wasGround && !body.onGround) {
      counts.jumps++;
      sfx.play('body.jump');
    } else if (!intent.jump && wasGround && !body.onGround && body.vy > 0) counts.unpressedJumps++;
    if (!wasGround && body.onGround && preVy < -6) sfx.play('body.land');
    // R325 health: the highest point of this time in the air; on landing, the drop goes to the gauges (a walk the world
    // does is not the child's fall; a scene change or a teleport resets it above)
    // climbing a ladder is not a fall (R3227)
    if (body.onLadder && !ladderHinted) {
      ladderHinted = true;
      hud.notice(W.ladderHint, 4200);
    }
    if (body.onLadder) fallTop = Number.NaN;
    else if (!body.onGround) fallTop = Number.isFinite(fallTop) ? Math.max(fallTop, body.y) : Math.max(preY, body.y);
    else if (Number.isFinite(fallTop)) {
      const drop = fallTop - body.y;
      fallTop = Number.NaN;
      if (!walking && !paused && drop > 0 && drop < 64) for (const cb of fallListeners) cb(drop);
    }
    fallLastX = body.x;
    fallLastY = body.y;
    fallLastZ = body.z;
    const speed = Math.hypot(body.vx, body.vz);
    if (speed > 0.4) {
      const want = Math.atan2(body.vx, body.vz);
      playerYaw += wrapAngle(want - playerYaw) * (1 - Math.exp(-12 * dt));
      if (body.onGround) {
        stepTimer -= dt * speed;
        if (stepTimer <= 0) {
          stepTimer = 1.6;
          const under = blockLook(world.getBlock(Math.floor(body.x), Math.floor(body.y - 0.05), Math.floor(body.z)));
          sfx.play(`step.${under.sound}`, { pitch: (Math.random() - 0.5) * 3 });
        }
      }
    }
    player.root.position.set(body.x, body.y + body.stepOffset, body.z);
    player.root.rotation.y = playerYaw;
    player.update(dt, { speed: body.onGround ? speed : 0, talking: hud.bubbleTyping('player'), lookYaw: 0 });
    if (heldItem) heldItem.rotation.y = Math.sin(now / 400) * 0.1;

    // The teacher in my world (visitor.ts) keeps a few steps from the child and turns to face them.
    const tch = npcs.get(TEACHER_NPC_ID);
    const realTeacher = tch ? peers.roleAt('teacher') : null;
    if (tch && realTeacher) {
      // the real teacher in the room: the figure is where they walk (their pose, eased by the peer motion)
      const step = Math.hypot(realTeacher.x - tch.pos.x, realTeacher.z - tch.pos.z);
      if (dt > 0) tch.speed += (step / dt - tch.speed) * Math.min(1, dt * 8);
      tch.pos.set(realTeacher.x, realTeacher.y, realTeacher.z);
      tch.path = [];
      tch.homeYaw = realTeacher.yaw;
      tch.yaw = realTeacher.yaw;
    } else if (tch) {
      const far = Math.hypot(tch.pos.x - body.x, tch.pos.z - body.z);
      if (far > 20) {
        const t = teacherTarget(body.x, body.z, viewYaw(), tch.pos.x, tch.pos.z) ?? [body.x + 2, body.z + 2];
        tch.pos.set(t[0], standHeight(world, t[0], t[1], Math.ceil(body.y) + 2), t[1]);
        tch.path = [];
      } else if (tch.path.length === 0) {
        const t = teacherTarget(body.x, body.z, viewYaw(), tch.pos.x, tch.pos.z);
        if (t) tch.path = [t];
      }
      tch.homeYaw = Math.atan2(body.x - tch.pos.x, body.z - tch.pos.z);
      if (tch.path.length === 0) tch.yaw += wrapAngle(tch.homeYaw - tch.yaw) * Math.min(1, dt * 4);
    }
    // NPCs: walk if they have a path, otherwise idle and look at the player when near.
    nearNpc = null;
    let nearD = Infinity;
    for (const n of npcs.values()) {
      const inPlay = npcTalkable(n.def, lessonMode);
      n.char.root.visible = inPlay;
      if (!inPlay) continue;
      // the teacher figure standing in for the real teacher walks at the speed the teacher moves (R325)
      let sp = n === tch && realTeacher ? Math.min(5.5, n.speed) : 0;
      if (n.path.length > 0) {
        const [tx, tz] = n.path[0]!;
        const dx = tx - n.pos.x;
        const dz = tz - n.pos.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.15) {
          n.path.shift();
          if (n.path.length === 0) n.yaw = n.homeYaw;
        } else {
          sp = Math.min(5.5, d * 3 + 1);
          const step = Math.min(d, sp * dt);
          n.pos.x += (dx / d) * step;
          n.pos.z += (dz / d) * step;
          n.pos.y += (standHeight(world, n.pos.x, n.pos.z, Math.ceil(n.pos.y) + 2) - n.pos.y) * Math.min(1, dt * 12);
          n.yaw += wrapAngle(Math.atan2(dx, dz) - n.yaw) * Math.min(1, dt * 10);
        }
      }
      const pd = Math.hypot(body.x - n.pos.x, body.z - n.pos.z);
      let look = 0;
      if (pd < 7 && sp === 0) {
        look = wrapAngle(Math.atan2(body.x - n.pos.x, body.z - n.pos.z) - n.yaw);
        if (!n.greeted && pd < 5) {
          n.greeted = true;
          n.char.wave();
        }
      }
      if (pd > 12) n.greeted = false;
      n.char.root.position.copy(n.pos);
      if (n.hurtT && n.hurtT > 0) {
        n.hurtT = Math.max(0, n.hurtT - dt);
        n.char.root.position.y += Math.sin((n.hurtT / 0.35) * Math.PI) * 0.35;
      }
      n.char.root.rotation.y = n.yaw;
      n.char.possessed = possessedId === n.def.id;
      n.char.update(dt, { speed: sp, talking: hud.bubbleTyping(n.def.id), lookYaw: look });
      // the visiting teacher is not an E/tap target: E and the dialog frame stay on the lesson's own NPCs
      // R2625 ④: among NPCs in reach, the one in front of the view wins over one just behind the child's back
      const off = Math.abs(wrapAngle(Math.atan2(n.pos.x - body.x, n.pos.z - body.z) - viewYaw()));
      // in a lesson a passer-by is "near" too: E and the talk prompt open a free talk with them (Dan 11-19); when both
      // are in reach the lesson's NPC wins unless the passer-by is clearly the one in front (its score 1.5 better).
      // R331: the real teacher in front of the view wins over the guide at the child's feet (npcTalkScore).
      const score = npcTalkScore({ dist: pd, off, passer: isPasser(n), realTeacher: n === tch && !!realTeacher });
      if (pd < TALK_RANGE && score < nearD && Math.abs(body.y - n.pos.y) < 2.5 && pickableNpc(n.def, lessonMode)) {
        nearD = score;
        nearNpc = n;
      }
    }
    // Townsfolk stroll.
    for (const w of walkers) {
      let sp = 0;
      if (w.pause > 0) w.pause -= dt;
      else {
        const [tx, tz] = w.route[w.i]!;
        const dx = tx + 0.5 - w.pos.x;
        const dz = tz + 0.5 - w.pos.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.2) {
          w.i = (w.i + 1) % w.route.length;
          w.pause = 1 + ((w.i * 7) % 5) * 0.6;
        } else {
          sp = 1.5;
          w.pos.x += (dx / d) * sp * dt;
          w.pos.z += (dz / d) * sp * dt;
          w.pos.y += (standHeight(world, w.pos.x, w.pos.z, Math.ceil(w.pos.y) + 2) - w.pos.y) * Math.min(1, dt * 10);
          w.yaw += wrapAngle(Math.atan2(dx, dz) - w.yaw) * Math.min(1, dt * 6);
        }
      }
      w.char.root.position.copy(w.pos);
      w.char.root.rotation.y = w.yaw;
      const dist = w.pos.distanceTo(player.root.position);
      w.char.root.visible = dist < viewDistance;
      if (w.char.root.visible) w.char.update(dt, { speed: sp, talking: false, lookYaw: 0 });
    }

    windmill.update(dt);
    butterflies.update(dt);
    storefronts.update(dt, sky.hour, reduceMotion);
    if (player.root.position.distanceTo(fountain) < viewDistance) effects.spray(fountain.x, fountain.y, fountain.z, dt);
    effects.update(dt);
    sky.update(dt, player.root.position);
    hud.tickStatus(sky.hour, body.y);
    placeClock += dt;
    if (placeClock > 0.5) {
      placeClock = 0;
      updatePlace();
    }
    buddy?.update(dt, body.x, body.y, body.z, viewYaw(), (x, z, fromY) => standHeight(world, x, z, fromY));
    weather?.update(dt, camera.position);
    chunkMats.sync(sky);
    chunks.update(body.x, body.z, viewChunks, 4, body.y);
    updateCamera(dt);
    // R3227: how high the body and the eye rose in the last jump (read by the real-play check; it samples a few times a
    // second, a jump lasts well under a second, so the peak has to be kept here)
    if (!body.onGround) {
      if (jumpTrack.from === null) jumpTrack.from = { body: body.y + body.stepOffset, cam: camera.position.y, bodyMax: 0, camMax: 0 };
      jumpTrack.from.bodyMax = Math.max(jumpTrack.from.bodyMax, body.y + body.stepOffset - jumpTrack.from.body);
      jumpTrack.from.camMax = Math.max(jumpTrack.from.camMax, camera.position.y - jumpTrack.from.cam);
    } else if (jumpTrack.from) {
      // the body's top comes from the physics steps (body.peakY); the eye rides with the body, so its rise is the body's
      // rise scaled by how much of it the frames showed (a slow frame rate misses both tops the same way)
      const exact = Math.max(jumpTrack.from.bodyMax, body.lastRise ?? 0);
      const ride = jumpTrack.from.bodyMax > 0.05 ? Math.min(1, jumpTrack.from.camMax / jumpTrack.from.bodyMax) : 1;
      jumpTrack.last = { body: Math.round(exact * 100) / 100, cam: Math.round(exact * ride * 100) / 100, n: (jumpTrack.last?.n ?? 0) + 1 };
      jumpTrack.from = null;
    }
    updateBuild(dt, now);
    combatTick(dt, now);

    // HUD projections.
    const nowMs = now;
    for (const n of npcs.values()) {
      if (!hud.hasBubble(n.def.id, nowMs)) continue;
      const p = project(n.pos.x, n.pos.y + CHAR_HEIGHT + 0.45, n.pos.z);
      hud.updateBubble(n.def.id, p.sx, p.sy, p.vis, nowMs, dt);
    }
    if (hud.hasBubble('player', nowMs)) {
      const p = project(body.x, body.y + CHAR_HEIGHT + 0.45, body.z);
      hud.updateBubble('player', p.sx, p.sy, p.vis, nowMs, dt);
    }
    if (playerName) {
      const p = project(body.x, body.y + CHAR_HEIGHT + 0.25, body.z);
      hud.placePlate(p.sx, p.sy, p.vis && camMode !== 'first');
    }
    if (peers.count > 0) peers.update(dt, project, viewDistance, player.root.position, true);
    // R3227 the arena: a carried flag rides on its carrier, the gate offers the lobby when the child stands at it
    if (arenaView) {
      for (const t of ['a', 'b'] as const) {
        const id = arenaView.ph === 'round' ? arenaView.fl[t] : null;
        arenaProps.setFlag(t, !id ? null : id === myRoomId ? { x: body.x, y: body.y, z: body.z } : peers.posOf(id));
      }
    }
    // the gate is the way into the lobby: a player in a round (count, round, result) is not offered it
    const playing = arenaView !== null && arenaView.ph !== 'idle' && arenaView.ph !== 'lobby' && arenaTeamOf(myRoomId) !== null;
    const nearGate = !lessonMode && !playing && Math.hypot(body.x - TUNING.arena.gate.x, body.z - TUNING.arena.gate.z) <= TUNING.arena.gate.reachM;
    if (nearGate !== arenaGateNear) {
      arenaGateNear = nearGate;
      for (const cb of gateListeners) cb({ near: nearGate, open: false });
    }
    if (now < asideUntil && peers.count > 0 && !paused && !attract && autopilot.length === 0) stepAsideIfOnPeer();
    hud.flushBubbles();
    // R2625 ⑤: the talk prompt stays for the NPC to talk to next and for NPCs not met yet in this visit; one already
    // talked to keeps quiet (E and a tap still open the talk), so the same button does not pop up at every corner.
    promptOn = false;
    // (the floating "E" tag gives way to a speech bubble over the head; the touch talk button sits in the corner and stays)
    // R2625 ⑤ "not met yet in this visit": arriving at another scene's spot (walked, warped or by the walk button)
    // starts a new visit, so the prompt shows again for NPCs met on an earlier one (review)
    let atScene: SceneId | null = null;
    let atD = VISIT_R;
    for (const id of SCENE_IDS) {
      const d = Math.hypot(SCENES[id].player.x - body.x, SCENES[id].player.z - body.z);
      if (d < atD) {
        atD = d;
        atScene = id;
      }
    }
    if (atScene && atScene !== visitScene) {
      if (visitScene) talkedTo.clear();
      visitScene = atScene;
    }
    promptWhy = !nearNpc
      ? 'none'
      : paused
        ? 'paused'
        : autopilot.length > 0 || travel !== null
          ? 'walking'
          : !touch && hud.hasBubble(nearNpc.def.id, nowMs)
            ? 'bubble'
            : nearNpc.def.id !== goalNpcId && talkedTo.has(nearNpc.def.id)
              ? 'talked'
              : '';
    if (nearNpc && promptWhy === '') {
      const p = project(nearNpc.pos.x, nearNpc.pos.y + CHAR_HEIGHT + 0.35, nearNpc.pos.z);
      promptOn = p.vis;
      if (!p.vis) promptWhy = 'behind';
      hud.showPrompt(p.vis, p.sx, p.sy, touch);
    } else hud.showPrompt(false, 0, 0, touch);
    const goal = goalNpcId && !paused ? npcs.get(goalNpcId) : undefined;
    const goalShown = !!goal && goal.char.root.visible;
    if (goal && goalShown && !(promptOn && nearNpc === goal)) {
      const g = project(goal.pos.x, goal.pos.y + CHAR_HEIGHT + 0.55, goal.pos.z);
      hud.showGoalMark(g.vis, g.sx, g.sy);
    } else hud.showGoalMark(false);
    // the way to the goal NPC (wayfinding.ts, R2627): its store's pin, an arrow at the screen edge while it is out of
    // view, a beam over it that fades out up close where the mark above takes over
    wayfinder.update(
      dt,
      camera,
      body,
      viewYaw(),
      goal && goalShown ? { x: goal.pos.x, y: goal.pos.y, z: goal.pos.z, npcId: goal.def.id } : null,
      mapPeople,
      viewW,
      viewH,
      paused || attract,
      nowMs,
      reduceMotion
    );

    // the teacher's name plate is drawn in the 3D view: under a HUD card (status chip, goal card) it fades instead of
    // showing through the card (prod shot 11-18, 'Teacher' behind the chip)
    if (teacherPlate && teacherRt?.char.root.visible) {
      teacherPlate.getWorldPosition(plateWorld);
      teacherPlate.getWorldScale(plateScale);
      const p = project(plateWorld.x, plateWorld.y, plateWorld.z);
      const depth = -plateWorld.applyMatrix4(camera.matrixWorldInverse).z;
      const mat = teacherPlate.material;
      if (p.vis && depth > 0.05) {
        const px = viewH / (2 * Math.tan((camera.fov * Math.PI) / 360) * depth);
        const w = plateScale.x * px;
        const h = plateScale.y * px;
        const x = p.sx - w / 2;
        const y = p.sy - h / 2;
        const target = hud.underHud(x, y, x + w, y + h) ? 0.12 : 1;
        mat.opacity += (target - mat.opacity) * Math.min(1, dt * 14);
        teacherLabel = { name: teacherPlate.name || 'teacher', x, y, w, h, opacity: mat.opacity };
      } else teacherLabel = null;
    } else teacherLabel = null;

    renderer.render(scene, camera);
    lastStats = { draw: renderer.info.render.calls, tris: renderer.info.render.triangles };
    if (camMode === 'first' && !(paused && focusNpc) && !attract) {
      hands.update(dt, body.onGround ? Math.hypot(body.vx, body.vz) : 0, camera.aspect, camera.fov);
      hands.render(renderer);
    }
    // Dynamic resolution (docs/08 6.6 목표 프레임): slow frames lower the render scale, fast ones restore it.
    if (governor.frame(dt * 1000)) {
      renderer.setPixelRatio(basePixelRatio * governor.scale);
      resize();
    }
    forward.set(0, 0, 0);
  };
  // The atlas upload and the shader programs go to the GPU before the first frame, each in its own task: done inside
  // the first render they were one 400–500 ms task on a throttled tablet (the loading bar froze at the end). A program
  // links on its first draw (compileAsync alone does not link without the parallel-compile extension), so each
  // material is drawn once on its own behind the loading card, one task per material.
  const warmPrograms = async (): Promise<void> => {
    const drawables: THREE.Object3D[] = [];
    scene.traverse((o) => {
      const d = o as THREE.Object3D & { isMesh?: boolean; isPoints?: boolean; isLine?: boolean; isSprite?: boolean };
      if (d.isMesh || d.isPoints || d.isLine || d.isSprite) drawables.push(o);
    });
    const saved = drawables.map((o) => ({ o, visible: o.visible, culled: o.frustumCulled }));
    const firstByMaterial = new Map<THREE.Material, THREE.Object3D>();
    for (const { o, visible } of saved) {
      if (!visible) continue;
      const m = (o as THREE.Mesh).material;
      for (const mm of Array.isArray(m) ? m : [m]) if (mm && !firstByMaterial.has(mm)) firstByMaterial.set(mm, o);
    }
    try {
      for (const o of new Set(firstByMaterial.values())) {
        for (const d of drawables) d.visible = false;
        o.visible = true;
        o.frustumCulled = false;
        renderer.render(scene, camera);
        o.frustumCulled = saved.find((x) => x.o === o)!.culled;
        await yieldToMain();
        if (disposed) return;
      }
    } finally {
      for (const { o, visible, culled } of saved) {
        o.visible = visible;
        o.frustumCulled = culled;
      }
    }
  };
  try {
    renderer.initTexture(atlas);
  } catch {
    /* uploaded by the first render instead */
  }
  await yieldToMain();
  await warmPrograms();
  mark('gpu');
  hud.setLoading(1, true);
  raf = requestAnimationFrame(() => {
    frame();
    mark('firstFrame');
  });

  // ---- Handle.
  const handle: WorldHandle = {
    goToScene,
    walkToNpc,
    onNpcInteract(cb) {
      interactCbs.add(cb);
      return () => {
        interactCbs.delete(cb);
      };
    },
    npcSay(npcId, text, o) {
      say(npcId, text, !!o?.possessed || possessedId === npcId);
    },
    playerSay(text) {
      hud.bubble('player', '', text, { me: true }, performance.now());
      player.speak(Math.min(6, 0.6 + text.length * 0.05));
      sfx.play('mp.bubble');
    },
    giveItem(itemKey) {
      // a new thing in the bag: the hotbar shows the bag so the child sees it land (R326 bar switch)
      if (blockBar) {
        blockBar = false;
        refreshBuildSlots();
      }
      let slot = hotbar.indexOf(null);
      if (slot < 0) slot = hud.selectedSlot;
      hotbar[slot] = itemKey;
      hud.putItem(slot, itemKey);
      setHeld(itemKey);
      const hp = new THREE.Vector3();
      player.hand.getWorldPosition(hp);
      effects.sparkle(hp.x, hp.y, hp.z);
      sfx.play('item.get');
    },
    setBag(keys) {
      for (let i = 0; i < hotbar.length; i++) {
        const k = keys[i] ?? null;
        if (hotbar[i] === k) continue;
        hotbar[i] = k;
        hud.setItem(i, k);
      }
      if (heldItem && heldKey && !hotbar.includes(heldKey)) setHeld(null);
    },
    setOwnedTools(keys) {
      ownedNow = [...keys];
      ownedTier = mineTierOf(keys);
    },
    takeItem(itemKey) {
      const slot = hotbar.lastIndexOf(itemKey);
      if (slot < 0) return false;
      hotbar[slot] = null;
      hud.clearItem(slot);
      if (heldItem && heldKey === itemKey && !hotbar.includes(itemKey)) {
        player.hand.remove(heldItem);
        heldItem = null;
        heldKey = null;
        hands.setItem(null);
      }
      return true;
    },
    celebrate(stars, opts) {
      hud.celebrate(stars, reduceMotion, Math.max(0, Math.round(opts?.add ?? stars)));
      if (stars === 0) {
        sfx.play('dlg.again');
        return;
      }
      sfx.play(`dlg.pass.${stars}`);
      player.cheer();
      if (focusNpc) focusNpc.char.cheer();
      const color = new THREE.Color(stars === 3 ? 0xffc53d : stars === 2 ? 0x3fa9f5 : 0xc9ced9);
      // Stars fly toward the HUD star counter (top-right of the screen).
      const home = new THREE.Vector3(0.85, 0.85, 0.5).unproject(camera);
      home.sub(camera.position).normalize().multiplyScalar(3).add(camera.position);
      if (!reduceMotion) effects.starBurst(body.x, body.y + CHAR_HEIGHT + 0.3, body.z, stars, color, home);
      window.setTimeout(() => sfx.play('eco.coin_gain'), 1300);
    },
    setGoal(goalKo, targetEn) {
      hud.setGoal(goalKo, targetEn);
    },
    lockPointer() {
      lockNow();
    },
    setAttract(on) {
      if (attract === on) return;
      attract = on;
      attractT = 0;
      // play starts on the spawn spot: check once more for someone standing on it (R325)
      if (!on) asideUntil = performance.now() + ASIDE_WAIT_MS;
      input.keys.clear();
      // Hidden and see-through: a bubble that sets its own visibility still does not show over the title.
      const hudEl = opts.hudRoot ?? hud.root;
      hudEl.style.visibility = on ? 'hidden' : '';
      hudEl.style.opacity = on ? '0' : '';
      if (!on) {
        camYaw = playerYaw;
        focusWorld();
        if (greetPending) greetByName();
      }
    },
    screenLabels() {
      return teacherLabel ? [{ ...teacherLabel }] : [];
    },
    setTeacher(t) {
      // The tag next to the lesson tag (hud, the lesson layer's teacher presence) and, while the teacher is with the
      // child, the teacher's avatar in the child's world (visitor.ts, Dan 11-16 12:10).
      hud.setTeacher(t);
      teacherWanted = t;
      syncTeacherFigure();
    },
    setWorldLook(look: WorldSetupChoice | null) {
      if (weather) {
        scene.remove(weather.points);
        weather.dispose();
        weather = null;
      }
      if (buddy) {
        scene.remove(buddy.root);
        buddy.dispose();
        buddy = null;
      }
      // null (a lesson, no world made): the town's own daytime, no weather, no animal friend
      sky.hour = look ? WORLD_TIME_HOUR[look.time] : skyDefaultHour;
      // R2904①: only a world made with "Day and night" turns to night; a lesson (null) keeps its fixed hour
      sky.timeFlows = look ? WORLD_TIME_FLOWS[look.time] === true : false;
      // the sky repaints itself only while time flows: paint the chosen hour now (colours, sun, light)
      sky.apply();
      if (!look) return;
      weather = new SeasonWeather(look.season, opts.tier === 'low' ? 240 : 480);
      scene.add(weather.points);
      buddy = new Buddy(look.buddy, body.x + 0.8, body.y, body.z - 1);
      scene.add(buddy.root);
    },
    setViewInset(bottomPx, rightPx = 0) {
      viewInset = Number.isFinite(bottomPx) ? bottomPx : 0;
      viewInsetRight = Number.isFinite(rightPx) ? rightPx : 0;
      applyViewInset();
      hud.setDialogOpen(viewInset > 0 || viewInsetRight > 0);
    },
    setPaused(p) {
      paused = p;
      if (p && locked()) {
        relock = true;
        document.exitPointerLock?.();
      }
      if (p) {
        autopilot = [];
        body.vx = 0;
        body.vz = 0;
        // a talk that opens now frames the NPC just touched; an older touch (a tap the lesson ignored) is stale, and the
        // goal NPC in reach comes before whoever happens to be nearest
        if (focusNpc && performance.now() - focusAt > 1500) focusNpc = null;
        const g = goalNpcId ? npcs.get(goalNpcId) : undefined;
        if (!focusNpc && g && g.char.root.visible && Math.hypot(g.pos.x - body.x, g.pos.z - body.z) < 6) focusNpc = g;
        if (!focusNpc && nearNpc) focusNpc = nearNpc;
        focusNearest();
      } else {
        focusNpc = null;
        camYaw = playerYaw;
        // a dialog window closed: its buttons are gone or stay behind, the keys belong to the world again
        const a = document.activeElement as HTMLElement | null;
        if (!a || a === document.body || keyIsPressable(a)) focusWorld();
      }
      hud.setTouchPaused(p);
      hud.showPrompt(false);
    },
    dispose() {
      disposed = true;
      enemies.clear();
      stopSkillVoice();
      peers.clear();
      hands.dispose();
      if (teacherPlate) disposePlate(teacherPlate);
      buddy?.dispose();
      weather?.dispose();
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('blur', dropKeys);
      document.removeEventListener('visibilitychange', onHidden);
      document.removeEventListener('pointerlockchange', onLockChange);
      window.clearInterval(lockWatch);
      if (locked()) document.exitPointerLock?.();
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('pointermove', pointerMove);
      window.removeEventListener('pointerup', pointerUp);
      window.removeEventListener('resize', resize);
      resizeObs?.disconnect();
      canvas.removeEventListener('pointerdown', pointerDown);
      stopAudioTap();
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('contextmenu', contextMenu);
      plotSync?.stop();
      builder.dispose();
      window.removeEventListener(PLOT_REFRESH_EVENT, onPlotRefresh);
      if (relayTimer) clearTimeout(relayTimer);
      if (remoteRefreshTimer) clearTimeout(remoteRefreshTimer);
      buildHud?.dispose();
      buildView.dispose();
      storefronts.dispose();
      wayfinder.dispose();
      chunks.dispose();
      VoxelCharacter.shadows = null;
      sfx.dispose();
      hud.dispose();
      renderer.dispose();
    },
    setPossessed(npcId) {
      possessedId = npcId;
    },
    playDirectorEvent(kind: DirectorEventKind, detail: string) {
      switch (kind) {
        case 'weather_shift':
          hud.director('snow');
          sfx.play('dir.wind');
          window.setTimeout(() => hud.director(null), 20000);
          break;
        case 'blackout':
          hud.director('blackout');
          sfx.play('dir.blackout');
          window.setTimeout(() => hud.director(null), 10000);
          break;
        case 'npc_prompt': {
          const id = possessedId ?? SCENES[currentScene].npc?.id ?? 'guide';
          if (detail) say(id, detail, true);
          break;
        }
        case 'mentor_dungeon_gate':
        case 'review_chest': {
          sfx.play('dir.chime');
          const n = npcs.get(SCENES[currentScene].npc?.id ?? 'guide');
          const at = n ? n.pos : new THREE.Vector3(body.x, body.y, body.z);
          effects.burst(at.x, at.y + 1, at.z, new THREE.Color(kind === 'review_chest' ? 0xffc53d : 0x8e5be8), 40, 4);
          if (detail && n) say(n.def.id, detail, possessedId === n.def.id);
          break;
        }
        case 'star_celebration':
          sfx.play('dlg.pass.3');
          player.cheer();
          effects.starBurst(body.x, body.y + CHAR_HEIGHT + 0.3, body.z, 3, new THREE.Color(0xffc53d), new THREE.Vector3(body.x, body.y + 6, body.z));
          break;
      }
    },
    setBuildAccess: (a) => startBuildAccess(a),
    getPlayerLook: () => ({ ...PLAYER_LOOK }),
    onHold(cb) {
      holdListeners.add(cb);
      return () => holdListeners.delete(cb);
    },
    onBlockRelay(cb) {
      relayListeners.add(cb);
      return () => {
        relayListeners.delete(cb);
      };
    },
    onRoomCheck(cb) {
      roomCbs.add(cb);
      return () => {
        roomCbs.delete(cb);
      };
    },
    getScene: () => currentScene,
    listNpcs: () => [...npcs.values()].map((n) => n.ref),
    setLessonBadge: (on) => {
      hud.setLessonBadge(on);
      lessonMode = on;
      if (on) {
        enemies.clear();
        guardOn(false);
      }
      if (on && nearNpc && !npcTalkable(nearNpc.def, true)) nearNpc = null;
    },
    setCoins: (total) => hud.setCoins(total),
    // Map screen (docs/08 G06): read once when the menu opens (the menu pauses the world). The arrow follows the view;
    // every view (the mirror too, R326) keeps its heading in camYaw.
    getMap: () => buildMapInfo({ player: { x: body.x, z: body.z, yaw: camYaw }, plot: world.plot }),
    setOnline: (on) => hud.setOnline(on),
    setLookSettings: (o) => {
      lookMouse = Math.max(0.1, o.mouse);
      lookTouch = Math.max(0.1, o.touch);
      lookY = o.invertY ? -1 : 1;
      autoJump = o.autoJump === true;
    },
    setGoalNpc: (id) => {
      goalNpcId = id;
    },
    setReduceMotion: (on) => {
      reduceMotion = on;
    },
    onUse: (cb) => {
      useListeners.add(cb);
      return () => useListeners.delete(cb);
    },
    setGauges: (g) => hud.setGauges(g),
    onHit: (cb) => {
      hitListeners.add(cb);
      return () => hitListeners.delete(cb);
    },
    onDrinkWater: (cb) => {
      drinkListeners.add(cb);
      return () => drinkListeners.delete(cb);
    },
    shieldHits: (ms) => {
      myHitShieldUntil = performance.now() + ms;
    },
    setRoomPvp: (on) => {
      pvpMine = !!roomOut?.setPvp(on);
      return pvpMine;
    },
    onRoomPvp: (cb) => {
      pvpListeners.add(cb);
      cb(pvpOn);
      return () => pvpListeners.delete(cb);
    },
    roomPvp: () => pvpOn,
    onArena: (cb) => {
      const call = (): void => cb({ inRoom: roomOut !== null && myRoomId !== '', me: myRoomId || null, mode: pvpMode, view: arenaView, skewMs: arenaSkew, hp: arenaHp, lesson: lessonMode });
      arenaListeners.add(call);
      call();
      return () => arenaListeners.delete(call);
    },
    arenaAct: (a) => roomOut?.arena?.(a) ?? false,
    setRoomPvpMode: (m) => roomOut?.setPvpMode?.(m) ?? false,
    onArenaGate: (cb) => {
      gateListeners.add(cb);
      cb({ near: arenaGateNear, open: false });
      return () => gateListeners.delete(cb);
    },
    onFall: (cb) => {
      fallListeners.add(cb);
      return () => fallListeners.delete(cb);
    },
    climate: () => {
      const fx = Math.floor(body.x);
      const fz = Math.floor(body.z);
      const fy = Math.floor(body.y + 0.01);
      const r = TUNING.gauges.fireRadius;
      let fire = false;
      for (let y = fy - 1; y <= fy + 2 && !fire; y++)
        for (let z = fz - r; z <= fz + r && !fire; z++) for (let x = fx - r; x <= fx + r && !fire; x++) fire = FIRE_BLOCKS.has(world.getBlock(x, y, z));
      let roof = false;
      for (let y = fy + 2; y <= fy + 14 && !roof; y++) {
        const id = world.getBlock(fx, y, fz);
        if (id !== 0 && collideHeight(id) > 0) roof = true;
      }
      const under = world.getBlock(fx, Math.floor(body.y - 0.05), fz);
      const cold: 0 | 1 | 2 = weather?.season === 'winter' || COLD_BLOCKS.has(under) ? 1 : 0;
      // R3227 the bands' hazards: heat in the deep core, no air outside the station's hull; the suit of the body socket keeps it off
      const hazard = bandHazard(body.x, body.y, body.z);
      return { cold, fire, roof, hazard, suited: hazard !== null && wornNow.Body_Socket === HAZARD_SUIT[hazard] };
    },
    returnToAirlock: () => {
      autopilot = [];
      body.x = AIRLOCK.x;
      body.y = AIRLOCK.y;
      body.z = AIRLOCK.z;
      body.vx = body.vy = body.vz = 0;
      camFollow.init = false;
    },
    setMove: (mult, run) => {
      moveMult = Math.min(1, Math.max(0.3, Number.isFinite(mult) ? mult : 1));
      canRun = run;
    },
    notice: (text, ms) => hud.notice(text, ms),
    // R3227 combat (docs/03 D9): the gauges take the health, the frame asks the server for coins and the fee
    setWorn: (sockets) => {
      for (const k of Object.keys(wornNow)) delete wornNow[k];
      Object.assign(wornNow, sockets);
    },
    onDamage: (cb) => {
      damageListeners.add(cb);
      return () => damageListeners.delete(cb);
    },
    onBandEnter: (cb) => {
      bandListeners.add(cb);
      // a listener that comes after the child already stood in a band hears it too (the frame mounts a moment after the world)
      for (const [b, y] of bandsTold) cb(b, y);
      return () => bandListeners.delete(cb);
    },
    onEnemyDown: (cb) => {
      downListeners.add(cb);
      return () => downListeners.delete(cb);
    },
    onHeal: (cb) => {
      healListeners.add(cb);
      return () => healListeners.delete(cb);
    },
    dizzy: (sec) => {
      dizzyUntil = performance.now() + sec * 1000;
    },
    castSkill,
    // R3227 wear: the frame gathers the uses for the server and tells which carried things are broken
    onWear: (cb) => {
      wearListeners.add(cb);
      return () => wearListeners.delete(cb);
    },
    setBroken: (keys) => {
      brokenKeys.clear();
      for (const k of keys) brokenKeys.add(k);
    },
    attackNow: () => {
      attackAt(viewW / 2, viewH / 2);
    },
    debugCombat: !shotsMode
      ? undefined
      : {
          spawn: (kind, dx = 0, dz = 4) => {
            const d = TUNING.combat.enemies[kind];
            if (!d) return false;
            const x = body.x + Math.sin(camYaw) * dz + Math.cos(camYaw) * dx;
            const z = body.z + Math.cos(camYaw) * dz - Math.sin(camYaw) * dx;
            return !!enemies.add({ kind, x, y: d.flies ? body.y + 1 : floorFrom(blockAt, x, z, Math.ceil(body.y) + 3, Math.floor(body.y) - 6), z, id: `dbg${combatCounts.spawned++}` }, '');
          },
          clear: () => enemies.clear(),
          enemies: () => [...enemies.enemies.values()].map((e) => ({ id: e.id, kind: e.kind, hp: e.hp, x: e.x, y: e.y, z: e.z })),
          hour: (h) => {
            sky.hour = h;
            sky.apply();
          }
        },
    setKeyHints: (k) => {
      keyHints = { ...k };
      hud.setKeyHints(keyHints);
    },
    setShowFps: (on) => {
      showFps = on || new URLSearchParams(location.search).has('fps');
      if (!showFps) hud.setFps(null);
    },
    setStars: (total) => hud.setStars(total),
    setPlayerName(name) {
      const clean = name ? name.trim().slice(0, 16) : '';
      playerName = clean || null;
      hud.setPlate(playerName);
      if (playerName && !greetedByName) {
        greetedByName = true;
        // On the title screen the guide waits: the greeting comes when the child steps into the world.
        if (attract) greetPending = true;
        else greetByName();
      }
    },
    setGraphics(g) {
      const quality = g.quality === 'auto' || g.quality === 'low' || g.quality === 'mid' || g.quality === 'high' ? g.quality : 'auto';
      gfxReq = { quality, viewChunks: g.viewChunks ?? null, shadows: g.shadows ?? null, renderScale: g.renderScale ?? null };
      if (quality === 'auto') {
        if (!autoPick) {
          tierName = opts.tier;
          autoPick = new AutoTierPicker(tierName);
        }
      } else {
        tierName = quality;
        autoPick = null;
      }
      applyGraphics();
    },
    multiPose() {
      if (disposed) return null;
      const sp = Math.hypot(body.vx, body.vz);
      const anim = !body.onGround ? 3 : sp > 4.2 ? 2 : sp > 0.3 ? 1 : 0;
      return [body.x, body.y + body.stepOffset, body.z, wrapAngle(playerYaw), anim];
    },
    multi: {
      hello(you, list) {
        peers.clear();
        for (const p of list) peers.add({ id: p.id, name: p.name, role: p.role }, p.pose);
        syncTeacherFigure();
        myRoomId = you;
        asideUntil = performance.now() + ASIDE_WAIT_MS;
        // a reconnect says nothing again (greeted keeps who was already said)
        for (const p of list) sayFriendHere(p.id, p.name, p.role);
      },
      join(id, name, role) {
        peers.add({ id, name, role });
        syncTeacherFigure();
        asideUntil = performance.now() + ASIDE_WAIT_MS;
        sayFriendHere(id, name, role);
      },
      bind(out) {
        roomOut = out;
      },
      pvp(on) {
        for (const cb of pvpListeners) cb(on);
        // the children hear it; the teacher who pressed the switch sees it on the button
        if (on !== pvpOn && peers.count > 0 && !pvpMine) hud.notice(on ? W.pvpOn : W.pvpOffNow, 3000);
        pvpMine = false;
        pvpOn = on;
      },
      pvpMode(mode) {
        if (mode === pvpMode) return;
        pvpMode = mode;
        tellArena();
      },
      arena(view) {
        arenaOnView(view);
      },
      skill(sk) {
        // R3227 a voice skill the room judged: a burst at the caster, the hit on the target (the arena health only)
        const at = sk.from === myRoomId ? { x: body.x, y: body.y, z: body.z } : peers.posOf(sk.from);
        if (at && sk.from !== myRoomId) effects.burst(at.x, at.y + 1.2, at.z, new THREE.Color(sk.verb === 'heal' ? 0x6fe08a : 0x9ad8ff), sk.grade === 'sentence' ? 40 : 22, 4, 0.14, 0.9);
        if (sk.from === myRoomId && sk.hp !== null && sk.to === null) arenaHp = sk.hp;
        if (!sk.to || sk.dmg === null) return;
        if (sk.to !== myRoomId) {
          peers.hurt(sk.to);
          return;
        }
        arenaHurtMe(sk.from, sk.hp ?? arenaHp, sk.fell, null);
        if (sk.verb === 'push' || sk.verb === 'pull') {
          const src = peers.posOf(sk.from);
          if (src) {
            const dx = body.x - src.x;
            const dz = body.z - src.z;
            const dd = Math.hypot(dx, dz) || 1;
            const k = (sk.verb === 'push' ? 1 : -1) * TUNING.gauges.pvpKnockback;
            body.vx += (dx / dd) * k;
            body.vz += (dz / dd) * k;
          }
        }
      },
      hit(from, to, d, arena) {
        if (arena) {
          // R3227 an arena hit: half damage on the arena health, never the gauges (a fall costs nothing)
          if (to !== myRoomId) {
            peers.hurt(to);
            return;
          }
          arenaHurtMe(from, arena.hp, arena.fell, d);
          return;
        }
        if (to !== myRoomId) {
          peers.hurt(to);
          // the teacher is drawn as the world's teacher figure: it hops too (R2861①)
          if (peers.roleOf(to) === 'teacher') {
            const tch = npcs.get(TEACHER_NPC_ID);
            if (tch) tch.hurtT = 0.35;
          }
          return;
        }
        if (paused || attract || disposed || performance.now() < myHitShieldUntil) return;
        // knocked back along the hitter's line and a little up, a red edge, and the gauges take the health
        body.vx += d[0] * TUNING.gauges.pvpKnockback;
        body.vz += d[1] * TUNING.gauges.pvpKnockback;
        const sp = Math.hypot(body.vx, body.vz);
        if (sp > TUNING.gauges.pvpKnockback) {
          body.vx *= TUNING.gauges.pvpKnockback / sp;
          body.vz *= TUNING.gauges.pvpKnockback / sp;
        }
        if (body.onGround) body.vy = TUNING.gauges.pvpKnockUp;
        hud.hurt();
        counts.hitsTaken++;
        sfx.play('body.land', { pitch: 4 });
        for (const cb of hitListeners) cb(from);
      },
      leave(id) {
        peers.remove(id);
        syncTeacherFigure();
      },
      pose(id, x, y, z, yaw, _anim, vx, vz, w) {
        peers.pose(id, x, y, z, yaw, vx ?? 0, vz ?? 0, w ?? 0);
      },
      emote(id, e) {
        peers.emote(id, e);
      },
      blocks(_id, tag, cells, furniture) {
        // R326: someone in this world (a friend on a pass, or the host while I visit) changed blocks
        builder.applyRemote(tag, cells, furniture);
      },
      full() {
        hud.bubble('player', '', W.roomFull, { me: true }, performance.now());
      },
      replaced() {
        hud.bubble('player', '', W.roomReplaced, { me: true }, performance.now());
      },
      reset() {
        peers.clear();
        syncTeacherFigure();
        // R3227: the next hello brings the arena again (a closed socket is no room, no round on this screen)
        if (arenaView) arenaOnView(null);
      }
    },
    whereNow() {
      // the nearest scene spot to where the child stands (they walk on their own in a lesson, R325)
      let best: SceneId = currentScene;
      let bd = Infinity;
      for (const id of Object.keys(SCENES) as SceneId[]) {
        const p = SCENES[id].player;
        const d = Math.hypot(p.x - body.x, p.z - body.z);
        if (d < bd) {
          bd = d;
          best = id;
        }
      }
      return best;
    },
    npcDistance(npcId) {
      const n = npcs.get(npcId);
      return n ? Math.hypot(n.pos.x - body.x, n.pos.z - body.z) : null;
    },
    placeSceneNpc(scene) {
      // the lesson's NPC goes to its stage spot (walking when near); the child stays where they are (R325)
      if (SCENES[scene]) placeNpcForScene(scene, true);
    },
    followPeer(role) {
      followRole = role;
      if (!role && followAuto) {
        autopilot = [];
        followAuto = false;
      }
    },
    async goNearPeer(role) {
      const p = peers.nearest(player.root.position, role);
      if (!p || disposed) return false;
      // two metres in front of them, facing them (the plaza is open; a wall spot still stands on the ground)
      const x = p.x + Math.sin(p.yaw) * 2;
      const z = p.z + Math.cos(p.yaw) * 2;
      await hud.fadeTo(W.goingToPeer, async () => {
        hud.clearBubbles();
        body.x = x;
        body.z = z;
        body.y = standHeight(world, x, z, Math.ceil(p.y) + 2);
        body.vx = body.vy = body.vz = 0;
        playerYaw = Math.atan2(p.x - x, p.z - z);
        camYaw = playerYaw;
        chunks.update(body.x, body.z, FIRST_RING, 24);
        const t0 = performance.now();
        while (!disposed && chunks.outstanding(body.x, body.z, FIRST_RING) > 0 && performance.now() - t0 < GROUND_CAP_MS) {
          chunks.update(body.x, body.z, FIRST_RING, 24);
          await wait(30);
        }
      });
      return true;
    },
    // headless clips only (?shots=1): one build step through the builder's own rules, like a click (R329 room-make)
    debugBuild: !shotsMode
      ? undefined
      : (op) => {
          const now = performance.now();
          if ('take' in op) {
            const r = builder.take(op.take as ItemRef, op.n, op.slot, now);
            refreshBuildSlots();
            return r;
          }
          const r = builder.place(op.place, op.slot, now);
          if (r.ok) {
            sfx.play('blk.place', { pitch: (Math.random() - 0.5) * 2 });
            refreshBuildSlots();
          }
          return r;
        },
    // headless pictures only (tools/visual-shots.mjs with ?shots=1, or a dev build): the same spot, view and hour
    // before and after a change. Not on the handle of a normal visit (no jumping around from the console).
    debugPose: !shotsMode
      ? undefined
      : (p) => {
      autopilot = [];
      body.x = p.x;
      body.z = p.z;
      // `exact`: the feet at p.y as given (a cave floor under the town ground, where standHeight looks no lower than y -8)
      body.y = p.exact && p.y !== undefined ? p.y : standHeight(world, p.x, p.z, Math.ceil(p.y ?? 40));
      body.vx = body.vy = body.vz = 0;
      playerYaw = camYaw = p.yaw;
      camPitch = p.pitch ?? 0.3;
      camFollow.init = false;
      if (p.hour !== undefined) {
        sky.hour = p.hour;
        sky.apply();
      }
    },
    resetViewErr() {
      viewErrMax = 0;
    },
    getStats(): WorldStats {
      return {
        fps,
        frameMs,
        renderScale: governor.scale,
        tier: tierName,
        autoTier: autoPick ? autoPick.settled : null,
        graphics: { viewChunks, shadows: gfx.shadows, renderScale: governor.scale },
        drawCalls: lastStats.draw,
        peers: peers.count,
        triangles: lastStats.tris,
        chunksMeshed: chunks.meshed,
        chunksVisible: chunks.visible,
        arrival: lastArrival ?? undefined,
        ground: { near: chunks.outstanding(body.x, body.z, FIRST_RING), view: chunks.outstanding(body.x, body.z, viewChunks) },
        scene: currentScene,
        // R2904① where on the open land (null in town) and the last loot chest opened
        place: openPlace,
        lastLoot,
        // yaw: where the view looks (the real-play check tells a look input that did not turn the view from a bot miss)
        player: { x: body.x, y: body.y, z: body.z, yaw: Math.round(camYaw * 1000) / 1000 },
        view: (() => {
          const dx = camLook.x - camPos.x;
          const dy = camLook.y - camPos.y;
          const dz = camLook.z - camPos.z;
          const l = Math.hypot(dx, dy, dz) || 1;
          const r = (n: number) => Math.round(n * 10000) / 10000;
          return { mode: camMode, pos: { x: r(camPos.x), y: r(camPos.y), z: r(camPos.z) }, dir: { x: r(dx / l), y: r(dy / l), z: r(dz / l) }, errDeg: r(viewErr), errMaxDeg: r(viewErrMax) };
        })(),
        dialogShot: dialogShotStats(),
        combat: { alive: enemies.alive, kinds: [...enemies.enemies.values()].map((e) => e.kind), ...combatCounts, weapon: weaponInHand(heldNow()), held: heldKey, broken: [...brokenKeys], wears: wearUses, guarding, dizzy: performance.now() < dizzyUntil, arrows: ammoLeft('arrow'), pebbles: ammoLeft('pebble') },
        interact: {
          near: nearNpc?.def.id ?? null,
          goal: goalNpcId,
          prompt: promptOn,
          promptWhy,
          paused,
          // until the walk to an NPC has fully ended (arrival turn included), not only while the path has points (review)
          walking: autopilot.length > 0 || travel !== null,
          talked: [...talkedTo],
          byKey: counts.talkE,
          byTap: counts.talkTap,
          passerTaps: counts.passerTaps,
          sips: counts.sips,
          hitsSent: counts.hitsSent,
          hitsTaken: counts.hitsTaken,
          pointerLocked: locked(),
          pvp: pvpOn,
          pvpMode,
          arena: arenaView ? { ph: arenaView.ph, rule: arenaView.rule, team: arenaTeamOf(myRoomId), hp: arenaHp, sc: arenaView.sc, people: arenaView.ps.length } : null,
          arenaGateNear,
          arenaHitsTaken: counts.arenaHitsTaken,
          arenaSkills: counts.arenaSkills,
          arenaFalls: counts.arenaFalls,
          arenaWarps: counts.arenaWarps,
          camMode
        },
        npcView: [...npcs.values()]
          .filter((n) => n.char.root.visible && pickableNpc(n.def, lessonMode))
          .map((n) => {
            // the middle of the part of the body that is on screen (up close the feet or the head leave it)
            const f = project(n.pos.x, n.pos.y + 0.3, n.pos.z);
            const h = project(n.pos.x, n.pos.y + CHAR_HEIGHT - 0.1, n.pos.z);
            const top = Math.max(0, Math.min(f.sy, h.sy));
            const bot = Math.min(viewH, Math.max(f.sy, h.sy));
            return {
              id: n.def.id,
              sx: Math.round((f.sx + h.sx) / 2),
              sy: Math.round((top + bot) / 2),
              vis: f.vis && h.vis && bot > top,
              dist: Math.round(Math.hypot(n.pos.x - body.x, n.pos.z - body.z) * 10) / 10
            };
          }),
        npcScene: [...npcs.values()].map((n) => {
          return {
            id: n.def.id,
            ...drawState(n.char.root, scene),
            x: Math.round(n.pos.x * 10) / 10,
            y: Math.round(n.pos.y * 10) / 10,
            z: Math.round(n.pos.z * 10) / 10,
            dist: Math.round(Math.hypot(n.pos.x - body.x, n.pos.z - body.z) * 10) / 10
          };
        }),
        motion: {
          jumps: counts.jumps,
          unpressedJumps: counts.unpressedJumps,
          autoClimbs: counts.autoClimbs,
          autoJump,
          bodyY: Math.round((body.y + body.stepOffset) * 100) / 100,
          camY: Math.round(camera.position.y * 100) / 100,
          lastJump: jumpTrack.last
        },
        startup: { ...startup },
        build: {
          active: buildActive,
          access: buildAccess,
          tool,
          slots: builder.inv.slots.map((x) => (x ? `${x.ref}x${x.n}` : null)),
          chestKinds: Object.keys(builder.inv.chest).length,
          furniture: builder.state.furniture.size,
          edits: builder.edits,
          undo: builder.undoDepth,
          pending: plotSync?.pending ?? 0,
          sent: plotSync?.sent ?? 0,
          refused: plotSync?.refused ?? 0,
          sync: plotSync?.status ?? 'idle',
          aim: aim ? { hit: aim.hit, place: aim.place, placeReason: aim.placeReason, breakReason: aim.breakReason } : null,
          tip: buildHud?.tipText ?? '',
          room: lastRoom,
          chestOpen: buildHud?.chestOpen ?? false,
          // R326 free build
          scope: builder.scope,
          blockBar,
          changed: builder.delta.size,
          changedOutside: builder.delta.used,
          worldTag: builder.worldTag ? 'set' : '',
          remoteCells: builder.remoteCells
        }
      };
    }
  };
  return handle;
}
