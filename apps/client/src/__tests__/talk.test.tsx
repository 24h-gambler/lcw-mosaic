import { createHash } from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SHOP_CATALOG, TALK_LIMITS, UI_STRINGS_EN, starPrice } from '@lcw/content';
import { PlatformDO, type LcwEnv } from '../../../edge/src/platform.js';
import { fakeDurableStorage } from '../../../edge/src/__tests__/fake-do.js';
import { DialogPanel } from '../dialog/DialogPanel.js';
import { createTalkSession } from '../dialog/talk.js';
import { itemFor, picturesFor, shopSayOffersForTest } from './talk-helpers.js';
import { createScriptedSpeechEngine } from '../dialog/speech.js';
import { createSoloSubmitWith } from '../dialog/submit.js';
import type { DialogPanelProps, NpcRef } from '../dialog/types.js';

/**
 * R3227 (Dan 12-05 "자유도 있게 회화하는 것이 key 목표"): the solo town windows take free talk. What a child says is read as a
 * sentence on screen, an order for a thing of the place, or plain talk; the real platform decides every price, item and coin.
 */

const toby: NpcRef = { id: 'shop_owner', ctx: 'trade_shop', nameKo: '토비', nameEn: 'Toby' };
const mia: NpcRef = { id: 'errand_neighbor', ctx: 'errand', nameKo: '미아', nameEn: 'Mia' };
const luna: NpcRef = { id: 'guide', ctx: 'guide', nameKo: '루나', nameEn: 'Luna' };
const hannah: NpcRef = { id: 'cafe_owner', ctx: 'cafe', nameKo: '해나', nameEn: 'Hannah' };

const TOKEN = 'op-token-0123456789abcdef';
const GOOD = { response: { reply: "I'm playing near the cafe! What do you like to do?", ideas: [{ stars: 1, text: 'I play today.' }, { stars: 2, text: 'I play with a friend today.' }] } };

async function platform() {
  const calls: unknown[] = [];
  const ai = { run: async (_m: string, input: unknown) => { calls.push(input); return GOOD; } };
  const p = new PlatformDO({ storage: fakeDurableStorage() }, { PLATFORM: undefined as never, LCW_OPERATOR_TOKEN: TOKEN, BUILD_SHA: 'test', AI: ai } as LcwEnv);
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => p.fetch(new Request(`https://lcw.test${String(input)}`, init))) as typeof fetch;
  await f('/v1/admin/players', {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ family_id: 'fam', guardian_id: 'g', player_id: 'kid', nickname: 'Jiho', level: 'L2' })
  });
  const tok = 'z'.repeat(48);
  p.sql.run('insert into devices (id, player_id, family_id, token_hash, label, created_at, last_seen_at, revoked_at) values (?, ?, ?, ?, ?, ?, ?, null)', [
    'dev-1', 'kid', 'fam', createHash('sha256').update(tok).digest('hex'), 'tablet', Date.now(), Date.now()
  ]);
  return { p, f, tok, calls };
}

describe('the solo window opens for free talk (docs/04 4.1)', () => {
  const base = (npc: NpcRef): DialogPanelProps => ({
    npc,
    level: 'L2',
    mode: 'guided',
    offers: [],
    hint: 'full',
    submit: async () => ({ pass: false, stars: 0, feedbackKo: '' }),
    onDone: () => undefined,
    onClose: () => undefined,
    speech: createScriptedSpeechEngine([]),
    talk: createTalkSession({ npc, persona: npc.ctx === 'errand' ? 'errand' : npc.ctx, level: 'L2' })!
  });

  it.each([toby, mia, luna, hannah])('%s: "say anything" title, the sentences stay as ideas, the mic is open', (npc) => {
    const html = renderToStaticMarkup(<DialogPanel {...base(npc)} />);
    expect(html).toContain(UI_STRINGS_EN.dialog.talkPrompt);
    expect(html).not.toContain(`<span>${UI_STRINGS_EN.dialog.chooseTitle}`);
    expect(html).toContain(UI_STRINGS_EN.dialog.ideas);
    expect(html).toContain('lcw-offer');
    expect(html).toMatch(/class="lcw-mic"[^>]*>/);
    expect(html).not.toMatch(/class="lcw-mic"[^>]*disabled/);
  });

  it('without a talk session the window is the old "pick a sentence" one (lessons keep working)', () => {
    const { talk: _t, ...rest } = base(toby);
    const html = renderToStaticMarkup(<DialogPanel {...rest} />);
    expect(html).toContain(`<span>${UI_STRINGS_EN.dialog.chooseTitle}`);
    expect(html).not.toContain(UI_STRINGS_EN.dialog.talkPrompt);
  });
});

describe('createTalkSession.classify: sentence on screen / order / chat', () => {
  const session = (npc: NpcRef) => createTalkSession({ npc, persona: npc.ctx, level: 'L2' })!;

  it('Toby: "Can I have an axe, please?" is an order for the axe; the helmet sentence on screen is read', () => {
    const s = session(toby);
    const shown = s.classify('anything', [], 'full'); // nothing on screen
    expect(shown.kind).toBe('chat');
    const helmetOffers = [{ stars: 1 as const, text: 'I want the red helmet.', hintTags: [] }];
    const axe = s.classify('Can I have an axe, please?', helmetOffers, 'full');
    expect(axe).toMatchObject({ kind: 'order', itemKey: 'axe' });
    if (axe.kind === 'order') {
      expect(axe.offers.map((o) => o.stars)).toEqual([1, 2, 3]);
      expect(axe.offers[0]!.price).toBe(starPrice(100, 1));
      expect(axe.npcLine).toMatch(/axe/i);
    }
    expect(s.classify('I want the red helmet', helmetOffers, 'full')).toEqual({ kind: 'read' });
    expect(s.classify('도끼 주세요', helmetOffers, 'full')).toMatchObject({ kind: 'order', itemKey: 'axe' });
  });

  it('every town NPC: small talk is chat; Hannah takes a drink order; Luna a place', () => {
    for (const npc of [toby, mia, luna, hannah]) expect(session(npc).classify('Hi! What are you doing today?', [], 'full').kind).toBe('chat');
    expect(session(hannah).classify('I want a cold smoothie, please', [], 'full')).toMatchObject({ kind: 'order', itemKey: 'smoothie' });
    expect(session(luna).classify('Where is the trade shop?', [], 'full')).toMatchObject({ kind: 'order', itemKey: 'trade_shop' });
  });

  it('an idea under a chat answer is not a bank sentence: saying it is chat, never a purchase', () => {
    const s = session(mia);
    const ideas = [{ stars: 2 as const, text: 'I play with a friend today.', hintTags: [], idea: true }];
    expect(s.classify('I play with a friend today', ideas, 'full').kind).toBe('chat');
  });

  it('a misread of a sentence on screen is still a try at it (scored, REPEAT, ECHO); words of other things are not', () => {
    const s = session(toby);
    const shown = [{ stars: 3 as const, text: 'Can I get a sharp axe because I have work to do?', hintTags: [] }];
    // most of the content words said, grammar and the rest wrong: a try, the server scores it
    expect(s.classify('can i get sharp axe work', shown, 'full').kind).toBe('read');
    expect(s.classify('I get sharp axe', shown, 'full').kind).toBe('read');
    // only "please" and a greeting overlap nothing: the child is talking
    expect(s.classify('Hello Toby, please tell me about your shop', [{ stars: 1 as const, text: 'The helmet, please.', hintTags: [] }], 'full').kind).toBe('chat');
  });

  it('the preview knows the shop things: the axe picture and the axe thing', () => {
    expect(picturesFor('Can I get a sharp axe?')).toContain(SHOP_CATALOG.find((g) => g.key === 'axe')!.emoji);
    expect(itemFor('Can I get a sharp axe?')?.itemKey).toBe('axe');
    expect(itemFor('Can I get a cold water bottle?')?.itemKey).toBe('water_bottle');
    expect(itemFor('Can I get some cold water?')?.itemKey).toBe('water');
    expect(shopSayOffersForTest()).toBeGreaterThan(0);
  });
});

describe('free talk on the real platform (edge routes, quota ladder, bank prices)', () => {
  it('the axe: said in the child own words → axe offers → the server sells it at the star price into the bag', async () => {
    const { f, tok } = await platform();
    const s = createTalkSession({ npc: toby, persona: 'trade_shop', level: 'L2', player: { deviceToken: tok }, fetchImpl: f })!;
    const intent = s.classify('Can I have an axe, please?', [], 'full');
    expect(intent.kind).toBe('order');
    if (intent.kind !== 'order') return;
    const pick = intent.offers[1]!; // ★★
    const submit = createSoloSubmitWith({ token: tok, npc: toby, fetchImpl: f, dialogId: 'axe-1' });
    const r = await submit({ target_text: pick.text, transcript: pick.text, chosen_stars: 2, hint_level: 'full', latency_ms: 500, dur_ms: 2000, stt_source: 'browser', confidence: 0.9 });
    expect(r.pass).toBe(true);
    expect(r.itemKey).toBe('axe');
    // the home world starts with 200 coins: the ★★ axe at its star price, plus what two stars of speaking earn (R326 ⑤)
    expect(r.coinsTotal).toBe(200 - starPrice(100, 2) + 10);
  });

  it('small talk: the NPC answers through the model (ideas to say better), the turn is paid, history grows; the bank when the server is unreachable', async () => {
    const { f, tok, calls } = await platform();
    const s = createTalkSession({ npc: mia, persona: 'errand', level: 'L2', player: { deviceToken: tok }, fetchImpl: f })!;
    const turn = { transcript: 'Hi Mia! What are you doing today?', source: 'browser' as const, confidence: 0.9, durMs: 2500, latencyMs: 900, dialogId: 'talk-win-1', history: [] };
    const r = await s.reply(turn);
    expect(r).toMatchObject({ source: 'ai', pass: true });
    expect(r.line).toContain('playing near the cafe');
    expect(r.ideas.map((i) => i.stars)).toEqual([1, 2]);
    expect(r.ideas.every((i) => i.idea)).toBe(true);
    expect(r.coinsEarned).toBeGreaterThan(0);
    expect(r.turnsLeft).toBe(TALK_LIMITS.maxTurns - 1);
    expect(calls).toHaveLength(1);

    const down = createTalkSession({ npc: mia, persona: 'errand', level: 'L2', player: { deviceToken: tok }, fetchImpl: (async () => { throw new Error('offline'); }) as unknown as typeof fetch })!;
    const b = await down.reply(turn);
    expect(b.source).toBe('bank');
    expect(b.line.length).toBeGreaterThan(3);
    expect(b.ideas.length).toBe(3);
  });

  it('a guest (no linked device, no lesson) talks too: the bank answers on the device and nothing is paid', async () => {
    const s = createTalkSession({ npc: luna, persona: 'guide', level: 'L1' })!;
    const r = await s.reply({ transcript: 'Hello Luna, how are you?', source: 'keyboard', confidence: 1, durMs: 0, latencyMs: 0, dialogId: 'g', history: [] });
    expect(r).toMatchObject({ source: 'bank', practice: true, pass: true });
    expect(r.coinsEarned).toBeUndefined();
    expect(r.stars).toBeLessThanOrEqual(2);
  });

  it('a lost login ends the talk the way a lost score does', async () => {
    const { f } = await platform();
    const s = createTalkSession({ npc: mia, persona: 'errand', level: 'L2', player: { deviceToken: 'w'.repeat(48) }, fetchImpl: f })!;
    await expect(s.reply({ transcript: 'Hello Mia', source: 'browser', confidence: 1, durMs: 0, latencyMs: 0, dialogId: 'x', history: [] })).rejects.toMatchObject({ kind: 'auth' });
  });
});
