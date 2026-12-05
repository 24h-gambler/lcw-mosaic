import { describe, expect, it } from 'vitest';
import { TALK_LIMITS, SHOP_CATALOG, TALK_PERSONA_CTXS } from '@lcw/content';
import {
  buildTalkRequest,
  parseTalkModelOutput,
  scrubForLlm,
  talkFallbackReply,
  talkOrderLine,
  talkStars,
  understandOrder
} from '../index.js';

/** R3227 (Dan 12-05): free talk — UNDERSTAND maps what a child asks for to real goods; the rest is small talk. */
describe('understandOrder: any shop thing a child names becomes its own 1-3★ offers', () => {
  it('"Can I have an axe, please?" at the trade shop → the axe lines, not the helmet', () => {
    const o = understandOrder({ ctx: 'trade_shop', level: 'L1', transcript: 'Can I have an axe, please?' });
    expect(o?.itemKey).toBe('axe');
    expect(o?.source).toBe('catalog');
    expect(o?.offers.map((x) => x.stars)).toEqual([1, 2, 3]);
    expect(o?.offers.every((x) => /axe/i.test(x.text))).toBe(true);
    expect(o?.offers[0]!.price).toBeGreaterThan(o!.offers[2]!.price);
  });

  it('finds every thing of the town shop by its own name (all catalog items, plain label)', () => {
    for (const g of SHOP_CATALOG) {
      const o = understandOrder({ ctx: 'trade_shop', level: 'L2', transcript: `I want ${g.label}, please` });
      expect(o, g.key).not.toBeNull();
      // a pack shared by two colours (roof tiles) resolves to one of them; everything else to itself
      if (!SHOP_CATALOG.some((x) => x.key !== g.key && x.label === g.label)) expect(o!.itemKey, g.key).toBe(g.key);
    }
  });

  it('pickaxe tiers, sword, drill, pets, food and blocks', () => {
    const key = (t: string) => understandOrder({ ctx: 'trade_shop', level: 'L1', transcript: t })?.itemKey;
    expect(key('I want an iron pickaxe')).toBe('iron_pickaxe');
    expect(key('a pickaxe please')).toBe('pickaxe');
    expect(key('Can I get a sword?')).toBe('sword');
    expect(key('Do you have a drill?')).toBe('drill');
    expect(key('I want a dog, please')).toBe('pet_puppy');
    expect(key('Can I have a cookie?')).toBe('cookie');
    expect(key('I need bricks')).toBe('mat_brick');
    expect(key('I want a blue roof tile please')).toBe('mat_roof_tile_blue');
  });

  it('Korean words go through the dictionary: "도끼 주세요" → axe', () => {
    expect(understandOrder({ ctx: 'trade_shop', level: 'L1', transcript: '도끼 주세요' })?.itemKey).toBe('axe');
    expect(understandOrder({ ctx: 'trade_shop', level: 'L1', transcript: '칼 주세요' })?.itemKey).toBe('sword');
    expect(understandOrder({ ctx: 'trade_shop', level: 'L1', transcript: 'I want 강아지 please' })?.itemKey).toBe('pet_puppy');
  });

  it('the barter goods and the furniture keep working at the shop', () => {
    expect(understandOrder({ ctx: 'trade_shop', level: 'L1', transcript: 'The helmet, please.' })).toMatchObject({ itemKey: 'helmet', source: 'barter' });
    expect(understandOrder({ ctx: 'trade_shop', level: 'L2', transcript: 'I want a chair' })).toMatchObject({ itemKey: 'furn_chair_wood', source: 'furniture' });
    // "lantern" is the barter good, "lanterns" the block pack
    expect(understandOrder({ ctx: 'trade_shop', level: 'L1', transcript: 'a lantern please' })?.itemKey).toBe('lantern');
    expect(understandOrder({ ctx: 'trade_shop', level: 'L1', transcript: 'lanterns please' })?.itemKey).toBe('mat_lantern');
  });

  it('cafe: a drink and its modifier; the guide: a place', () => {
    const d = understandOrder({ ctx: 'cafe', level: 'L2', transcript: 'I want a warm milk' });
    expect(d?.itemKey).toBe('milk');
    expect(d?.offers[0]!.text.toLowerCase()).toContain('milk');
    expect(understandOrder({ ctx: 'cafe', level: 'L1', transcript: '시원한 스무디 주세요' })?.itemKey).toBe('smoothie');
    const p = understandOrder({ ctx: 'guide', level: 'L1', transcript: 'Where is the cafe?' });
    expect(p).toMatchObject({ itemKey: 'cafe', source: 'place' });
    expect(p!.offers.every((x) => x.price === 0)).toBe(true);
  });

  it('small talk is not an order: no thing named, or the thing only talked about', () => {
    for (const t of ['Hi Mia! What are you doing today?', 'How are you?', 'I like your shop and the sunny day today']) {
      expect(understandOrder({ ctx: 'trade_shop', level: 'L2', transcript: t })).toBeNull();
    }
    expect(understandOrder({ ctx: 'errand', level: 'L2', transcript: 'I want an axe' })).toBeNull();
    // a sentence about the thing that is no request
    expect(understandOrder({ ctx: 'trade_shop', level: 'L2', transcript: 'My brother has a very big axe at home' })).toBeNull();
  });

  it('the NPC names the thing in its line', () => {
    const o = understandOrder({ ctx: 'trade_shop', level: 'L1', transcript: 'an axe please' })!;
    expect(talkOrderLine('trade_shop', o)).toMatch(/^An axe\?/);
    expect(talkOrderLine('cafe', { source: 'drink', label: 'milk', article: 'some' })).toMatch(/^Some milk\?/);
  });
});

describe('model request and answer (docs/04 4.7, AGENTS 4.6)', () => {
  const input = { npc_ctx: 'errand' as const, level: 'L2' as const, transcript: 'Hi! What are you doing today?', history: [{ who: 'npc' as const, text: 'Hi there!' }] };

  it('the request carries the persona, the level and the lines, and nothing that identifies a child', () => {
    const req = buildTalkRequest(input);
    const all = JSON.stringify(req);
    expect(all).toContain('Mia');
    expect(all).toContain('L2');
    expect(all).toContain('What are you doing today');
    expect(req.response_format.type).toBe('json_schema');
    expect(all).not.toMatch(/player|account|nickname|dialog_id|world_id|device|student|session/i);
  });

  it('scrubForLlm removes the nickname, "my name is X", digit runs and links', () => {
    expect(scrubForLlm('My name is Jiho and I am Jiho', ['Jiho'])).not.toMatch(/Jiho/);
    expect(scrubForLlm('call me Minsu 01012345678 www.x.com')).not.toMatch(/Minsu|01012345678|www/);
    expect(scrubForLlm('I like apples')).toBe('I like apples');
  });

  it('accepts a good schema-forced answer (object or JSON text) and keeps only valid ideas', () => {
    const good = { response: { reply: "I'm playing in the sun! What do you like to do?", ideas: [{ stars: 1, text: 'I am playing today.' }, { stars: 2, text: 'Elephants dance in the clouds' }, { stars: 3, text: 'I like playing today because it is fun.' }] } };
    const v = parseTalkModelOutput(good, { level: 'L2', ctx: 'errand', childText: 'I playing today' });
    expect(v?.reply).toContain('playing');
    // the idea that keeps nothing of what the child said is dropped
    expect(v?.ideas.map((i) => i.stars)).toEqual([1, 3]);
    const asText = { response: JSON.stringify({ reply: 'Nice to meet you! How are you?' }) };
    expect(parseTalkModelOutput(asText, { level: 'L1', ctx: 'cafe', childText: 'hi' })?.reply).toBe('Nice to meet you! How are you?');
  });

  it('rejects invalid JSON, Korean, too long, off-vocabulary and wrong-shape answers (→ bank)', () => {
    const p = { level: 'L1' as const, ctx: 'guide' as const, childText: 'hello' };
    expect(parseTalkModelOutput({ response: 'not json at all' }, p)).toBeNull();
    expect(parseTalkModelOutput({ response: { reply: '안녕하세요 반가워요' } }, p)).toBeNull();
    expect(parseTalkModelOutput({ response: { replyy: 'x' } }, p)).toBeNull();
    expect(parseTalkModelOutput({ response: { reply: 'Hello! '.repeat(30) } }, p)).not.toBeNull(); // cut to whole sentences within the cap
    const cut = parseTalkModelOutput({ response: { reply: 'Hello! '.repeat(30) } }, p)!;
    expect(cut.reply.split(/\s+/).length).toBeLessThanOrEqual(TALK_LIMITS.replyMaxWords.L1);
    expect(parseTalkModelOutput({ response: { reply: 'Quantum chromodynamics entangles photosynthetic mitochondria.' } }, p)).toBeNull();
    expect(parseTalkModelOutput({ response: { reply: 'Hi there, my friend 😀' } }, p)).toBeNull();
    expect(parseTalkModelOutput({ response: { reply: 'Hi!', extra: 1 } }, p)).toBeNull();
  });
});

describe('the bank answers when the model cannot (docs/04 4.4)', () => {
  it('every persona answers every kind of small talk with an English line and model sentences at the level', () => {
    for (const ctx of TALK_PERSONA_CTXS) {
      for (const t of ['hello', 'How are you?', 'What is your name?', 'What are you doing?', 'What do you sell?', 'Where is the park?', 'I like cats', 'thank you', 'bye', 'blah blah zzz']) {
        const r = talkFallbackReply({ ctx, level: 'L2', transcript: t, turn: 1 });
        expect(r.line.length).toBeGreaterThan(3);
        expect(r.line).not.toContain('{name}');
        expect(r.ideas.map((i) => i.stars)).toEqual([1, 2, 3]);
      }
    }
    expect(talkFallbackReply({ ctx: 'errand', level: 'L1', transcript: 'What is your name?', turn: 1 }).line).toContain('Mia');
  });

  it('rotates the variants so a talk never repeats itself', () => {
    const a = talkFallbackReply({ ctx: 'cafe', level: 'L1', transcript: 'hello', turn: 1 }).line;
    const b = talkFallbackReply({ ctx: 'cafe', level: 'L1', transcript: 'hello', turn: 2 }).line;
    expect(a).not.toBe(b);
  });
});

describe('talkStars: a free sentence earns by its length (docs/04 4.10, 4.1)', () => {
  it('passes 2 words at L1-L2 and 4 at L3+, ★ grows with length, typed counts at most ★★, gibberish earns nothing', () => {
    expect(talkStars({ level: 'L1', transcript: 'Hi Mia', source: 'browser' })).toMatchObject({ pass: true, stars: 1 });
    expect(talkStars({ level: 'L3', transcript: 'Hi Mia', source: 'browser' }).pass).toBe(false);
    expect(talkStars({ level: 'L2', transcript: 'I like this town because it is very fun and nice', source: 'browser' }).stars).toBe(3);
    expect(talkStars({ level: 'L2', transcript: 'I like this town because it is very fun and nice', source: 'keyboard' }).stars).toBe(2);
    expect(talkStars({ level: 'L1', transcript: 'asdf qwrt zxcv bnmk', source: 'keyboard' }).pass).toBe(false);
    expect(talkStars({ level: 'L1', transcript: '안녕하세요', source: 'browser' }).pass).toBe(false);
  });
});
