# tools — browser rule (R2871)

Every tool that starts Playwright (`chromium.launch`, `chromium.launchPersistentContext`) must go through
`quiet(chromium)` from [`quiet-browser.mjs`](./quiet-browser.mjs) (the existing tools import it as
`import { quiet as quietChromium } from './quiet-browser.mjs'`).

Why: on Windows a headless Chrome with `--mute-audio` still speaks `speechSynthesis` through SAPI, and on 11-23
that audio came out of the home-PC speaker. `quiet()` forces `--mute-audio` and installs a silent
`speechSynthesis` stub that still fires `start → end`, so dialogs awaiting `onend` keep working.

- New tool: wrap the browser type once — `const chromium = quietChromium(pw.chromium ?? pw.default.chromium)`,
  then `chromium.launch(...)` / `chromium.launchPersistentContext(...)` as usual.
- Really need sound for one tool: pass `--dan-allow-audio` in args (the outside watcher also honours it).
- `tools/__tests__/quiet-browser.test.ts` fails if a future Playwright tool forgets the wrapper.
- Do not edit `apps/*` game voice for this — real players still hear the game.
