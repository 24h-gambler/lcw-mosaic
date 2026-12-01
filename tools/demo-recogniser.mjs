// Shared by tools/site-captures.mjs and tools/site-play-clips.mjs: the only stand-in in the site's real /world
// pictures is the microphone (no child voice, docs/14 §10.3). Injected with page.addInitScript.
/** Browser recogniser stand-in: interim words one by one, then the final sentence (same events Chrome fires). */
export const DEMO_RECOGNISER = `(() => {
  class DemoRec {
    constructor() { this.lang = 'en-US'; this.continuous = true; this.interimResults = true; this.maxAlternatives = 1; this._t = []; }
    start() {
      // one sentence per __lcwDemoSay: the world listens on (continuous) until "I'm done", and a restart hears quiet
      const said = window.__lcwDemoSaid === window.__lcwDemoSay;
      window.__lcwDemoSaid = window.__lcwDemoSay;
      if (said) { this._t.push(setTimeout(() => { this.onend && this.onend({}); }, 400)); return; }
      const text = String(window.__lcwDemoSay || 'Hello.');
      const words = text.split(' ');
      const at = (ms, f) => this._t.push(setTimeout(f, ms));
      at(150, () => { this.onaudiostart && this.onaudiostart({}); this.onstart && this.onstart({}); this.onspeechstart && this.onspeechstart({}); });
      words.forEach((_, i) => at(450 + i * 330, () => {
        const r = [{ transcript: words.slice(0, i + 1).join(' '), confidence: 0.9 }]; r.isFinal = false;
        this.onresult && this.onresult({ resultIndex: 0, results: [r] });
      }));
      at(450 + words.length * 330 + 250, () => {
        const r = [{ transcript: text, confidence: 0.93 }]; r.isFinal = true;
        this.onresult && this.onresult({ resultIndex: 0, results: [r] });
        this.onspeechend && this.onspeechend({}); this.onend && this.onend({});
      });
    }
    stop() { setTimeout(() => this.onend && this.onend({}), 50); }
    abort() { this._t.forEach(clearTimeout); this.onend && this.onend({}); }
    addEventListener(k, f) { this['on' + k] = f; }
    removeEventListener() {}
  }
  window.SpeechRecognition = DemoRec; window.webkitSpeechRecognition = DemoRec;
})();`;
