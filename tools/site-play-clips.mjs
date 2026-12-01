// R329 (Dan 11-23 "플레이 영상들을 다양하게"): the intro page's play-clip gallery — short clips WITH SOUND, each one
// moment where speaking makes something happen, recorded from the running world and adventure:
//   cafe-grow     the honey cafe: a ★ order, then "try higher" and the ★★★ sentence (the sentence grows, 1 → 3 stars)
//   trade-swap    the trade shop: Toby and a ★★★ swap ("Can I trade my blue stone for the helmet?")
//   luna-guide    the plaza: Luna (the guide teacher) is asked the way and walks the child there
//   room-make     the plot: a block house goes up and the room check names what it lacks (light, a seat)
//   adventure-meet The Hushwind Isles: the opening, the first island and the first meeting (keys only)
//
// Picture: CDP screencast frames (like tools/site-captures.mjs). Sound: everything the page plays through Web Audio
// (NPC voices, music, the world's own sounds) is tapped inside the page — every connect() to the speakers also feeds a
// MediaRecorder — so nothing is dubbed in afterwards except the player's spoken line. That line is a demonstration
// voice: Windows' adult synthetic English voice (tools/say-wav.ps1), never a child's voice (docs/14 §10.3,
// AGENTS.md 4.5), and the page says so on every clip. The microphone itself is the same demo recogniser the site
// stills use (tools/demo-recogniser.mjs).
//
//   PLAYWRIGHT_CORE=<playwright-core/index.mjs> node tools/site-play-clips.mjs [base] [rawDir] [clip,clip]
//
// Writes apps/web/public/media/play/<clip>.<hash>.mp4 + poster .webp and apps/web/src/site/play-clips.ts (manifest:
// sizes, seconds, caption marks, measured loudness). ENCODE_ONLY=1 re-encodes a raw folder without recording again.
// Needs Chrome, ffmpeg (libx264, aac, libwebp) and Windows (System.Speech). Headless, the speakers muted.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEMO_RECOGNISER } from './demo-recogniser.mjs';
import { createAutoplay } from './adventure-autoplay.mjs';
import { quiet as quietChromium } from './quiet-browser.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const base = (process.argv[2] ?? 'https://lcw.worldwidesomething.com').replace(/\/$/, '');
const raw = resolve(process.argv[3] ?? join(root, 'node_modules/.lcw-play-clips', String(Date.now())));
const only = (process.argv[4] ?? '').split(',').filter(Boolean);
const pub = join(root, 'apps/web/public/media/play');
mkdirSync(raw, { recursive: true });
mkdirSync(pub, { recursive: true });
const encodeOnly = process.env.ENCODE_ONLY === '1';
const pw = encodeOnly ? null : process.env.PLAYWRIGHT_CORE ? await import(pathToFileURL(process.env.PLAYWRIGHT_CORE).href) : await import('playwright-core');
// R2871: quiet() keeps the PC speakers silent; the clip's sound is the in-page Web Audio tap, not the speakers
const chromium = quietChromium(pw ? (pw.chromium ?? pw.default.chromium) : null);

/** Every connect() to an AudioDestinationNode also feeds one MediaStreamDestination per context, recorded as webm. */
const AUDIO_TAP = `(() => {
  const orig = AudioNode.prototype.connect;
  window.__lcwTap = { recs: [], chunks: [], startWall: null };
  AudioNode.prototype.connect = function (dest, ...rest) {
    const r = orig.call(this, dest, ...rest);
    try {
      if (typeof AudioDestinationNode !== 'undefined' && dest instanceof AudioDestinationNode) {
        const ctx = dest.context;
        if (!ctx.__lcwTapDest) {
          ctx.__lcwTapDest = ctx.createMediaStreamDestination();
          const rec = new MediaRecorder(ctx.__lcwTapDest.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 128000 });
          const idx = window.__lcwTap.recs.length;
          window.__lcwTap.chunks[idx] = [];
          rec.ondataavailable = (e) => { if (e.data.size) window.__lcwTap.chunks[idx].push(e.data); };
          rec.start(250);
          window.__lcwTap.recs.push({ rec, startWall: Date.now() });
        }
        orig.call(this, ctx.__lcwTapDest);
      }
    } catch (e) { window.__lcwTapErr = String(e); }
    return r;
  };
})();`;

const gpuArgs = process.env.SWIFTSHADER ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'];
const browser = encodeOnly ? null : await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', ...gpuArgs] });
const W = 1200;
const H = 900;

async function openPage(url) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  await ctx.addInitScript(DEMO_RECOGNISER);
  await ctx.addInitScript(AUDIO_TAP);
  // a returning player: the first-visit mic guide (FirstVisitGuide.tsx) would cover the scene before and after the talk
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('lcw.firstVisitSeen', '1');
    } catch {}
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message.slice(0, 200)));
  page.on('console', (m) => m.type() === 'error' && errs.push(m.text().slice(0, 200)));
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  return { ctx, page, errs };
}

async function openWorld(scene) {
  const o = await openPage(`${base}/world/?scene=${scene}&tier=high`);
  await o.page.waitForFunction(() => !!window.__lcwWorld, null, { timeout: 90000 });
  await o.page.waitForTimeout(2500);
  // the first tap: the page may make sound from here on (the world builds its audio graph on the first gesture)
  await o.page.mouse.click(W / 2, H / 2);
  await o.page.mouse.move(W / 2, H / 3);
  await o.page.mouse.wheel(0, 700);
  await o.page.waitForTimeout(800);
  return o;
}

/** The sentence on an offer button (stars, price and the 🔊 stripped). */
async function offerText(page, stars) {
  return page.evaluate((n) => {
    const b = document.querySelector(`.lcw-offer[data-s="${n}"]`);
    if (!b) return '';
    return (b.textContent ?? '').replace(/★+/g, '').replace(/🪙\s*\d+/g, '').replace(/🔊/g, '').trim();
  }, stars);
}

/** Say the n-star offer: pick it, the demo voice says it (the dubbed line starts at mark `say-<label>`), wait for the result. */
async function say(page, mark, lines, stars, label) {
  const btn = page.locator(`.lcw-offer[data-s="${stars}"]`).first();
  await btn.waitFor({ timeout: 15000 });
  const text = await offerText(page, stars);
  if (!text) throw new Error(`no ${stars}-star offer on screen`);
  await btn.click();
  await page.waitForTimeout(700);
  await page.evaluate((s) => { window.__lcwDemoSay = s; }, text);
  mark(`say-${label}`);
  lines.push({ mark: `say-${label}`, text });
  await page.locator('.lcw-mic').first().click();
  // the words come in one by one; then the child says "I'm done" (the world keeps listening until then)
  const words = text.split(' ').length;
  await page.waitForTimeout(450 + words * 330 + 900);
  await page.getByRole('button', { name: /I'm done|다 말했어요/ }).first().click({ timeout: 5000 }).catch(() => {});
  await page.locator('.lcw-cta').first().waitFor({ timeout: 20000 });
  mark(`result-${label}`);
  return text;
}

async function talk(page) {
  await page.keyboard.press('KeyE');
  await page.locator('.lcw-offer').first().waitFor({ timeout: 15000 });
}

async function walk(page, ms = 650, key = 'KeyW') {
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
}

/** room-make: interior x 123..125, z 166..168, y 1..2 (the plot's ground is y 0); slots: 0 oak, 1 brick, 2 glass, 3 roof. */
const ROOM = (() => {
  const walls = [];
  for (const y of [1, 2]) {
    for (const x of [123, 124, 125]) {
      if (!(x === 123 && y === 2)) walls.push({ place: { x, y, z: 165 }, slot: 2 }); // glass front (the nameplate goes top left)
      walls.push({ place: { x, y, z: 169 }, slot: 0 });
    }
    for (const z of [166, 167, 168]) {
      if (!(z === 167 && y === 1)) walls.push({ place: { x: 122, y, z }, slot: 1 }); // the door goes there
      walls.push({ place: { x: 126, y, z }, slot: 1 });
    }
  }
  // the roof from the walls inwards (each block touches one already there, as a click needs)
  const roof = [];
  for (const [x, z] of [[123, 166], [124, 166], [125, 166], [125, 167], [125, 168], [124, 168], [123, 168], [123, 167], [124, 167]]) roof.push({ place: { x, y: 3, z }, slot: 3 });
  return {
    walls,
    roof,
    door: { place: { x: 122, y: 1, z: 167 }, slot: 4 },
    nameplate: { place: { x: 123, y: 2, z: 165 }, slot: 4 },
    furniture: [
      { kind: 'light', ref: 'ffurn_lamp_table', at: { x: 125, y: 1, z: 168 } },
      { kind: 'rest', ref: 'ffurn_chair_wood', at: { x: 124, y: 1, z: 168 } },
      { kind: 'flat', ref: 'ffurn_table_dining', at: { x: 123, y: 1, z: 167 } }
    ]
  };
})();
const ROOM_POSE = { x: 124.5, z: Number(process.env.ROOM_Z ?? 161), yaw: 0, pitch: Number(process.env.ROOM_PITCH ?? 0.35) };
async function pose(page) {
  await page.evaluate((p) => window.__lcwWorld.debugPose(p), ROOM_POSE);
}
/** One build step through the plot's own rules (WorldHandle.debugBuild); waits out the 4-a-second pace. */
async function build(page, op) {
  for (let i = 0; i < 20; i++) {
    const r = await page.evaluate((o) => window.__lcwWorld.debugBuild(o), op);
    if (r.ok) {
      await page.waitForTimeout('place' in op ? 260 : 60);
      return;
    }
    if (r.reason !== 'rate') throw new Error(`build ${JSON.stringify(op)}: ${r.reason}`);
    await page.waitForTimeout(150);
  }
  throw new Error(`build ${JSON.stringify(op)}: still rate-limited`);
}

const CLIPS = {
  'cafe-grow': {
    open: () => openWorld('honey_cafe'),
    async run(page, mark, lines) {
      await page.waitForTimeout(600);
      mark('approach');
      await walk(page);
      await page.waitForTimeout(400);
      await talk(page);
      mark('offers');
      await page.waitForTimeout(2600);
      await say(page, mark, lines, 1, 'one');
      await page.waitForTimeout(2200);
      const up = page.locator('.lcw-cta--up').first();
      if (await up.count()) {
        await up.click();
        mark('higher');
        await page.waitForTimeout(1500);
      }
      await say(page, mark, lines, 3, 'three');
      await page.waitForTimeout(2400);
      await page.locator('.lcw-cta--go').first().click().catch(() => {});
      await page.waitForTimeout(2200);
      mark('end');
    }
  },
  'trade-swap': {
    open: () => openWorld('trade_shop'),
    async run(page, mark, lines) {
      await page.waitForTimeout(600);
      mark('approach');
      await walk(page);
      await page.waitForTimeout(400);
      await talk(page);
      mark('offers');
      await page.waitForTimeout(2800);
      await say(page, mark, lines, 3, 'three');
      await page.waitForTimeout(2600);
      await page.locator('.lcw-cta--go').first().click().catch(() => {});
      mark('got');
      await page.waitForTimeout(2600);
      mark('end');
    }
  },
  'luna-guide': {
    open: () => openWorld('plaza'),
    async run(page, mark, lines) {
      await page.waitForTimeout(600);
      mark('approach');
      await walk(page);
      await page.waitForTimeout(400);
      await talk(page);
      mark('offers');
      await page.waitForTimeout(2600);
      await say(page, mark, lines, 3, 'three');
      await page.waitForTimeout(2200);
      await page.locator('.lcw-cta--go').first().click().catch(() => {});
      mark('walk');
      // Luna answers by walking the child there (the world's own guided walk)
      await page.waitForTimeout(7000);
      mark('end');
    }
  },
  'room-make': {
    // the plot of a guest (builds stay on this device): a 3 x 3 x 2 room, the glass wall facing the view 5 m away
    open: async () => {
      const o = await openPage(`${base}/world/?scene=build_plot&tier=high&shots=1`);
      await o.page.waitForFunction(() => !!window.__lcwWorld?.debugBuild, null, { timeout: 90000 });
      await o.page.waitForTimeout(2500);
      // the first gesture without a click (a click on the plot would place a block or lock the mouse): a short step,
      // which also folds the walk-key help line
      await o.page.keyboard.press('Digit1');
      await walk(o.page, 200);
      // Luna's plot spot is between the view and the room: she walks back to her plaza spot (the world's own NPC walk)
      await o.page.evaluate(() => window.__lcwWorld.placeSceneNpc?.('plaza'));
      // the desktop hover outline would sit on the glass in front: the mouse rests on the open sky
      await o.page.mouse.move(880, 150);
      await pose(o.page);
      // the walls go up before the picture starts (33 blocks at the plot's 4 a second); the roof, the door and the
      // nameplate are on camera
      for (const c of ROOM.walls) await build(o.page, c);
      await o.page.waitForTimeout(600);
      return o;
    },
    async run(page, mark, lines) {
      await pose(page);
      await page.waitForTimeout(500);
      mark('roof');
      for (const c of ROOM.roof) await build(page, c);
      await build(page, { take: 'b23', n: 1, slot: 4 });
      await build(page, ROOM.door);
      await build(page, { take: 'b42', n: 1, slot: 4 });
      await build(page, ROOM.nameplate);
      mark('check');
      for (const f of ROOM.furniture) {
        // the room check names what is missing; the child reads it aloud, then puts that thing in
        const line = page.locator('.lcw-readaloud').first();
        await line.waitFor({ timeout: 8000 });
        await page.waitForTimeout(900);
        const text = (await line.locator('[lang="en"]').first().textContent()).replace(/[“”]/g, '').trim();
        await page.evaluate((t) => { window.__lcwDemoSay = t; }, text);
        mark(`say-${f.kind}`);
        lines.push({ mark: `say-${f.kind}`, text });
        await line.locator('button').first().evaluate((b) => b.click());
        await page.waitForTimeout(450 + text.split(' ').length * 330 + 700);
        await line.locator('button').first().evaluate((b) => b.click()).catch(() => {});
        await page.waitForTimeout(1000);
        await build(page, { take: f.ref, n: 1, slot: 4 });
        await build(page, { place: f.at, slot: 4 });
        mark(`put-${f.kind}`);
        await page.waitForTimeout(1100);
      }
      // the last check answers "What a lovely room!" a second after the last piece
      await page.waitForFunction(() => window.__lcwWorld.getStats().build.room?.ok === true, null, { timeout: 8000 });
      await page.waitForTimeout(2600);
      mark('end');
      const room = await page.evaluate(() => window.__lcwWorld.getStats().build.room);
      if (!room?.ok) throw new Error(`the room is not done: ${JSON.stringify(room)}`);
      return { room };
    }
  },
  'adventure-meet': {
    open: async () => {
      const o = await openPage(`${base}/adventure/?autopilot=1`);
      await o.page.waitForFunction(() => !!window.__adv && window.__adv.debugState().scene !== 'boot', null, { timeout: 30000 }).catch(() => {});
      return o;
    },
    async run(page, mark) {
      // the key-only player of tools/adventure-keys.mjs, paced so a viewer can read each line before the next Z
      const brain = createAutoplay({ failBoss: [] });
      const KEY = { z: 'z', x: 'x', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' };
      await page.locator('canvas').first().click({ position: { x: 5, y: 5 } }).catch(() => {});
      mark('title');
      const t0 = Date.now();
      let battleAt = 0;
      const seen = new Set();
      while (Date.now() - t0 < 120000) {
        const s = await page.evaluate(() => window.__adv.debugState());
        if (!seen.has(s.scene)) {
          seen.add(s.scene);
          mark(`scene-${s.scene}`);
        }
        if (s.scene === 'battle' && !battleAt) {
          battleAt = Date.now();
          mark('meet');
        }
        if (battleAt && Date.now() - battleAt > 15000) break;
        const a = brain.next(s);
        if ('done' in a) break;
        if ('key' in a) {
          await page.keyboard.press(KEY[a.key]);
          await page.waitForTimeout(a.key === 'z' ? (s.scene === 'battle' ? 700 : 450) : 120);
        } else if ('hold' in a) {
          await page.keyboard.down(KEY[a.hold]);
          await page.waitForTimeout(Math.max(17, a.ms));
          await page.keyboard.up(KEY[a.hold]);
        } else await page.waitForTimeout(Math.max(17, a.wait));
      }
      if (!battleAt) throw new Error(`no meeting within 120 s (scenes ${[...seen].join(',')})`);
      mark('end');
    }
  }
};

/** CDP screencast → JPEG frames with timestamps; marks are seconds from the first frame. */
async function record(page, dir, script) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  cdp.on('Page.screencastFrame', (f) => {
    const name = `f${String(frames.length).padStart(5, '0')}.jpg`;
    writeFileSync(join(dir, name), Buffer.from(f.data, 'base64'));
    frames.push({ name, ts: f.metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, everyNthFrame: 1 });
  const wall = {};
  const lines = [];
  const extra = await script((label) => { wall[label] = Date.now() / 1000; }, lines);
  await page.waitForTimeout(400);
  await cdp.send('Page.stopScreencast');
  await page.waitForTimeout(300);
  // the page's own sound: stop each recorder, read the webm back with the wall time it started at
  const tap = await page.evaluate(async () => {
    const t = window.__lcwTap;
    const out = [];
    for (let i = 0; i < t.recs.length; i++) {
      const { rec, startWall } = t.recs[i];
      await new Promise((res) => { rec.onstop = res; try { rec.stop(); } catch { res(); } });
      const blob = new Blob(t.chunks[i], { type: 'audio/webm' });
      const b64 = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1] ?? ''); fr.readAsDataURL(blob); });
      out.push({ startWall, b64 });
    }
    return { out, err: window.__lcwTapErr ?? null };
  });
  const first = frames[0].ts;
  const marks = {};
  for (const [k, v] of Object.entries(wall)) marks[k] = +(v - first).toFixed(2);
  const audio = tap.out.map((a, i) => {
    const file = `page-${i}.webm`;
    writeFileSync(join(dir, file), Buffer.from(a.b64, 'base64'));
    return { file, at: +(a.startWall / 1000 - first).toFixed(3) };
  });
  // the screencast can hand a frame over after a later one: keep the picture timeline moving forward only
  const mono = frames.filter((f, i) => i === 0 || f.ts > Math.max(...frames.slice(0, i).map((g) => g.ts)));
  const list = [];
  mono.forEach((f, i) => list.push(`file '${f.name}'`, `duration ${((mono[i + 1]?.ts ?? f.ts + 1 / 30) - f.ts).toFixed(4)}`));
  list.push(`file '${mono.at(-1).name}'`);
  writeFileSync(join(dir, 'list.txt'), list.join('\n'));
  return { marks, lines: lines.map((l) => ({ ...l, at: marks[l.mark] })), audio, tapErr: tap.err, seconds: +(frames.at(-1).ts - first).toFixed(2), frames: frames.length, ...(extra ?? {}) };
}

const report = encodeOnly ? JSON.parse(readFileSync(join(raw, 'capture.json'), 'utf8')) : { base, at: new Date().toISOString(), clips: {}, errors: [] };
for (const [key, c] of encodeOnly ? [] : Object.entries(CLIPS)) {
  if (only.length && !only.includes(key)) continue;
  let o;
  try {
    o = await c.open();
    report.clips[key] = await record(o.page, join(raw, key), (mark, lines) => c.run(o.page, mark, lines));
  } catch (e) {
    report.clips[key] = { failed: String(e.message ?? e).slice(0, 300) };
  }
  if (o) {
    report.errors.push(...o.errs.map((x) => `${key}: ${x}`));
    await o.ctx.close();
  }
  writeFileSync(join(raw, 'capture.json'), JSON.stringify(report, null, 2));
}
await browser?.close();
writeFileSync(join(raw, 'capture.json'), JSON.stringify(report, null, 2));

// ---------- the demonstration voice for the player's lines ----------
function sayWav(text, out) {
  if (existsSync(out)) return;
  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'tools/say-wav.ps1'), '-Out', out], { env: { ...process.env, ADV_SAY_TEXT: text } });
}
/** tools/say-wav.ps1 starts each line after 0.7 s of quiet; the demo recogniser shows the first word 0.45 s after the tap. */
const SAY_LEAD = 0.7 - 0.45;

// ---------- encode: picture + the page's sound + the demonstration voice ----------
const ff = (args, cwd) => execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], cwd ? { cwd } : {});
const hash8 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 8);
function readVolume(file) {
  // volumedetect reports on stderr; read it whole (execFileSync only hands back stdout on success)
  const p = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], { encoding: 'utf8' });
  const txt = String(p.stderr ?? '') + String(p.stdout ?? '');
  const mean = /mean_volume:\s*(-?[\d.]+) dB/.exec(txt);
  const max = /max_volume:\s*(-?[\d.]+) dB/.exec(txt);
  return { meanDb: mean ? +mean[1] : null, maxDb: max ? +max[1] : null };
}

const manifest = {};
for (const [key, r] of Object.entries(report.clips)) {
  if (r.failed || (only.length && !only.includes(key))) continue;
  const dir = join(raw, key);
  const to = r.marks.end ?? r.seconds;
  // a long run-up (the adventure's opening pages) keeps only the last stretch before the meeting
  const from = key === 'adventure-meet' && r.marks.meet !== undefined ? Math.max(0, +r.marks.meet - 13) : 0;
  const inputs = ['-f', 'concat', '-safe', '0', '-i', 'list.txt'];
  const parts = [];
  let n = 1;
  for (const a of r.audio) {
    inputs.push('-i', a.file);
    const d = Math.max(0, Math.round(a.at * 1000));
    parts.push(`[${n}:a]aresample=48000,adelay=${d}|${d}[a${n}]`);
    n++;
  }
  (r.lines ?? []).forEach((l, i) => {
    const wav = `say-${i}.wav`;
    sayWav(l.text, join(dir, wav));
    inputs.push('-i', wav);
    const d = Math.max(0, Math.round((l.at - SAY_LEAD) * 1000));
    // the demonstration voice sits a little under the NPC voices' level (docs/12 voice bus), mono → both ears
    parts.push(`[${n}:a]aresample=48000,volume=0.9,adelay=${d}|${d}[a${n}]`);
    n++;
  });
  if (n === 1) throw new Error(`${key}: no sound at all`);
  const labels = Array.from({ length: n - 1 }, (_, i) => `[a${i + 1}]`).join('');
  const filter = `${parts.join(';')};${labels}amix=inputs=${n - 1}:normalize=0:duration=longest,alimiter=limit=0.89,aformat=channel_layouts=stereo[aout]`;
  const tmp = join(raw, `${key}.mp4`);
  // docs/14 §11: about 100 KB per second for a page clip; raise CRF until the clip (with its sound) fits.
  const budget = Math.round((+to - from) * 100 * 1024);
  let crf = 28;
  for (; crf <= 40; crf += 2) {
    ff([...inputs, '-filter_complex', filter, '-map', '0:v', '-map', '[aout]', '-ss', String(from), '-t', String(+(+to - from).toFixed(2)), '-vf', 'fps=30,scale=960:-2:flags=lanczos', '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-c:a', 'aac', '-b:a', '80k', '-movflags', '+faststart', tmp], dir);
    if (readFileSync(tmp).length <= budget) break;
  }
  const vol = readVolume(tmp);
  const posterAt = (key === 'adventure-meet' ? (r.marks.meet ?? 0) + 1.5 : key === 'room-make' ? (r.marks.end ?? 1) - 0.6 : (r.marks['result-three'] ?? r.marks.offers ?? 0) + 0.8) - from;
  const ptmp = join(raw, `${key}-poster.webp`);
  ff(['-ss', String(Math.max(0, Math.min(posterAt, +to - from - 0.2))), '-i', tmp, '-frames:v', '1', '-vf', 'scale=960:-2', '-c:v', 'libwebp', '-quality', '78', ptmp]);
  const mp4 = `${key}.${hash8(tmp)}.mp4`;
  const webp = `${key}-poster.${hash8(ptmp)}.webp`;
  renameSync(tmp, join(pub, mp4));
  renameSync(ptmp, join(pub, webp));
  manifest[key] = {
    src: `/media/play/${mp4}`,
    poster: `/media/play/${webp}`,
    width: 960,
    height: 720,
    seconds: +(+to - from).toFixed(2),
    marks: Object.fromEntries(Object.entries(r.marks).map(([k, v]) => [k, +(v - from).toFixed(2)]).filter(([, v]) => v >= 0)),
    lines: (r.lines ?? []).map((l) => l.text),
    sound: { meanDb: vol.meanDb, maxDb: vol.maxDb, pageTracks: r.audio.length, demoLines: (r.lines ?? []).length },
    crf
  };
}

// Earlier files the new manifest no longer names move out of the repo (into the raw folder), never deleted.
const prev = (() => {
  try {
    const src = readFileSync(join(root, 'apps/web/src/site/play-clips.ts'), 'utf8');
    return JSON.parse(src.slice(src.indexOf('= {') + 2, src.lastIndexOf('} as const') + 1));
  } catch {
    return {};
  }
})();
const merged = { ...prev, ...manifest };
const keep = new Set(Object.values(merged).flatMap((v) => [v.src, v.poster]).map((p) => p.replace('/media/play/', '')));
mkdirSync(join(raw, 'stale'), { recursive: true });
for (const f of readdirSync(pub)) if (!keep.has(f)) renameSync(join(pub, f), join(raw, 'stale', f));

const ts = `// Generated by tools/site-play-clips.mjs from the real world and adventure (${report.base}). Do not edit by hand; re-run the tool.
/* eslint-disable */
export interface PlayClip { src: string; poster: string; width: number; height: number; seconds: number; marks: Readonly<Record<string, number>>; lines: readonly string[]; sound: { meanDb: number | null; maxDb: number | null; pageTracks: number; demoLines: number }; crf: number }

export const PLAY_CLIPS = ${JSON.stringify(merged, null, 2)} as const satisfies Readonly<Record<string, PlayClip>>;

export type PlayClipKey = keyof typeof PLAY_CLIPS;
`;
writeFileSync(join(root, 'apps/web/src/site/play-clips.ts'), ts);
writeFileSync(join(raw, 'report.json'), JSON.stringify({ ...report, manifest }, null, 2));
const kb = (p) => Math.round(readFileSync(p).length / 1024);
console.log(JSON.stringify({ raw, clips: Object.fromEntries(Object.entries(manifest).map(([k, v]) => [k, { seconds: v.seconds, kb: kb(join(root, 'apps/web/public', v.src)), sound: v.sound, lines: v.lines }])), failed: Object.entries(report.clips).filter(([, v]) => v.failed), errors: report.errors.slice(0, 20) }, null, 1));
