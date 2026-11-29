// R2871 headless sound 0: every tool browser goes through quiet(chromium), so no tool can reach the PC speaker.
//
// 11-23 22:5x a headless adventure test Chrome (--headless --mute-audio) spoke English lines through the home PC
// speaker. On Windows Chrome's speechSynthesis talks to SAPI from the browser process itself, which --mute-audio does
// not cover (11-24 measured: device peak 0.26 with --mute-audio, 0.000 with this stub). So quiet():
//   1. forces --mute-audio on launch / launchPersistentContext (Web Audio, <audio>, media);
//   2. adds SPEECH_STUB as an init script on every context, so speechSynthesis.speak makes no sound but still fires
//      start -> end (a dialog awaiting onend keeps going; a bare `speak = () => {}` would hang it).
// Opt out for a tool that must be heard: put '--dan-allow-audio' in args (the home PC watcher honours it too).
// Backstop outside this repo: recognition-card tools/headless-mute.ps1 mutes any automation browser audio session.

export const ALLOW_AUDIO = '--dan-allow-audio';

// Same body as automation shared/speech_silence.js (kept inline so this repo stays self-contained).
export const SPEECH_STUB = `(() => {
  try {
    const ss = window.speechSynthesis;
    if (!ss || ss.__danSilent) return;
    const queue = [];
    let busy = null;
    const fire = (u, type) => {
      try {
        const e = new Event(type);
        Object.assign(e, { utterance: u, charIndex: 0, charLength: 0, elapsedTime: 0, name: '' });
        if (typeof EventTarget !== 'undefined' && u instanceof EventTarget) u.dispatchEvent(e);
        else if (u && typeof u['on' + type] === 'function') u['on' + type](e);
      } catch (_) {}
    };
    const next = () => {
      if (busy || !queue.length) return;
      busy = queue.shift();
      setTimeout(() => {
        const u = busy;
        fire(u, 'start');
        setTimeout(() => { busy = null; fire(u, 'end'); next(); }, 0);
      }, 0);
    };
    const def = (k, v) => Object.defineProperty(ss, k, { configurable: true, ...v });
    def('speak', { value: (u) => { window.__danSpeechStub = (window.__danSpeechStub || 0) + 1; queue.push(u); next(); } });
    def('cancel', { value: () => { const left = queue.splice(0); if (busy) { left.unshift(busy); busy = null; } left.forEach((u) => fire(u, 'end')); } });
    def('pause', { value: () => {} });
    def('resume', { value: () => {} });
    def('speaking', { get: () => !!busy });
    def('pending', { get: () => queue.length > 0 });
    def('paused', { get: () => false });
    def('__danSilent', { value: true });
  } catch (_) {}
})();`;

/** Launch args with --mute-audio added, unless the tool opted out or already has it. Never mutates the input. */
export function quietArgs(args) {
  const list = Array.isArray(args) ? args : [];
  if (list.includes(ALLOW_AUDIO) || list.includes('--mute-audio')) return list;
  return ['--mute-audio', ...list];
}

const allowed = (opts) => Array.isArray(opts?.args) && opts.args.includes(ALLOW_AUDIO);

async function stubContext(ctx) {
  await ctx.addInitScript({ content: SPEECH_STUB });
  return ctx;
}

function quietBrowser(browser) {
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  browser.newContext = async (...a) => stubContext(await newContext(...a));
  // browser.newPage makes its own context; the stub goes on that context before the caller navigates
  browser.newPage = async (...a) => {
    const page = await newPage(...a);
    await page.context().addInitScript({ content: SPEECH_STUB });
    return page;
  };
  return browser;
}

/** Wrap a Playwright BrowserType (chromium) so every browser it starts is silent. Idempotent. */
export function quiet(chromium) {
  if (!chromium || chromium.__danQuiet) return chromium;
  return new Proxy(chromium, {
    get(target, key) {
      if (key === '__danQuiet') return true;
      if (key === 'launch') {
        return async (opts = {}) => {
          const browser = await target.launch({ ...opts, args: quietArgs(opts.args) });
          return allowed(opts) ? browser : quietBrowser(browser);
        };
      }
      if (key === 'launchPersistentContext') {
        return async (dir, opts = {}) => {
          const ctx = await target.launchPersistentContext(dir, { ...opts, args: quietArgs(opts.args) });
          if (allowed(opts)) return ctx;
          await stubContext(ctx);
          // pages already open at launch were created before the init script: reload them under the stub
          for (const p of ctx.pages()) if (p.url() !== 'about:blank') await p.reload().catch(() => {});
          return ctx;
        };
      }
      const v = Reflect.get(target, key, target);
      return typeof v === 'function' ? v.bind(target) : v;
    }
  });
}
