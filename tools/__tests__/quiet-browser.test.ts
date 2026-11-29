// R2871 headless sound 0: every tool browser launch goes through quiet(chromium) (--mute-audio + silent speechSynthesis).
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs tool without types
import { ALLOW_AUDIO, SPEECH_STUB, quiet, quietArgs } from '../quiet-browser.mjs';

const TOOLS = path.resolve(__dirname, '..');

describe('quiet browser (R2871)', () => {
  it('adds --mute-audio once, keeps the opt-out, never mutates the input', () => {
    const a = ['--foo'];
    expect(quietArgs(a)).toEqual(['--mute-audio', '--foo']);
    expect(a).toEqual(['--foo']);
    expect(quietArgs(['--mute-audio', '--x'])).toEqual(['--mute-audio', '--x']);
    expect(quietArgs([ALLOW_AUDIO])).toEqual([ALLOW_AUDIO]);
    expect(quietArgs(undefined)).toEqual(['--mute-audio']);
  });

  it('launch and launchPersistentContext get the flag and the stub; other members pass through', async () => {
    const seen: { kind: string; opts: { args?: string[] } }[] = [];
    const scripts: string[] = [];
    const ctx = { addInitScript: async (s: { content: string }) => scripts.push(s.content), pages: () => [] };
    const browser = { newContext: async () => ctx, newPage: async () => ({ context: () => ctx }) };
    const fake = {
      name: () => 'chromium',
      launch: async (opts: { args?: string[] }) => (seen.push({ kind: 'launch', opts }), browser),
      launchPersistentContext: async (_d: string, opts: { args?: string[] }) => (seen.push({ kind: 'persistent', opts }), ctx)
    };
    const q = quiet(fake);
    expect(quiet(q)).toBe(q);
    expect(q.name()).toBe('chromium');
    const b = await q.launch({ headless: true, args: ['--x'] });
    await b.newContext();
    await b.newPage();
    await q.launchPersistentContext('dir', { args: [] });
    expect(seen.map((s) => s.opts.args)).toEqual([['--mute-audio', '--x'], ['--mute-audio']]);
    expect(scripts.length).toBe(3);
    expect(scripts.every((s) => s === SPEECH_STUB)).toBe(true);
    await q.launch({ args: [ALLOW_AUDIO] });
    expect(seen[2]!.opts.args).toEqual([ALLOW_AUDIO]);
  });

  it('the stub speaks nothing but still fires start then end, and cancel ends what is queued', async () => {
    class Utt extends EventTarget {
      onstart: ((e: Event) => void) | null = null;
      onend: ((e: Event) => void) | null = null;
      constructor(public text: string) {
        super();
        this.addEventListener('start', (e) => this.onstart?.(e));
        this.addEventListener('end', (e) => this.onend?.(e));
      }
    }
    let real = 0;
    const window: Record<string, unknown> = { speechSynthesis: { speak: () => real++, cancel() {}, speaking: false } };
    vm.runInNewContext(SPEECH_STUB, { window, Event, EventTarget, setTimeout });
    const ss = window.speechSynthesis as { speak(u: Utt): void; cancel(): void; speaking: boolean; __danSilent: boolean };
    expect(ss.__danSilent).toBe(true);
    const log: string[] = [];
    const a = new Utt('a');
    a.onstart = () => log.push('a:start');
    const done = new Promise<void>((r) => (a.onend = () => (log.push('a:end'), r())));
    ss.speak(a);
    await done;
    expect(log).toEqual(['a:start', 'a:end']);
    const b = new Utt('b');
    const c = new Utt('c');
    const ended: string[] = [];
    b.onend = () => ended.push('b');
    c.onend = () => ended.push('c');
    ss.speak(b);
    ss.speak(c);
    ss.cancel();
    expect(ended.sort()).toEqual(['b', 'c']);
    expect(real).toBe(0);
    expect(window.__danSpeechStub).toBe(3);
  });

  it('every tool that loads playwright wraps chromium with quiet()', () => {
    const bare: string[] = [];
    for (const f of fs.readdirSync(TOOLS).filter((f) => f.endsWith('.mjs') && f !== 'quiet-browser.mjs')) {
      const s = fs.readFileSync(path.join(TOOLS, f), 'utf8');
      if (!/playwright-core|PLAYWRIGHT_CORE/.test(s)) continue;
      for (const m of s.matchAll(/const chromium = ([^;]+);/g)) if (!/^quietChromium\(/.test(m[1]!)) bare.push(`${f}: ${m[0]}`);
      if (!/from '\.\/quiet-browser\.mjs'/.test(s)) bare.push(`${f}: no quiet-browser import`);
    }
    expect(bare).toEqual([]);
  });
});
