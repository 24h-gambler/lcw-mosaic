import {
  CAFE_MENU,
  CAFE_MODIFIER_INFO,
  CONNECTORS,
  FUNCTION_WORDS,
  FURNITURE_SHOP_GOODS,
  SHOP_CATALOG,
  TRADE_SHOP_GOODS,
  lookupPhraseBank,
  type CafeModifier,
  type LangLevel
} from '@lcw/content';
import { normalizeMixedUtterance, scoreUtterance, tokenizeForScoring, wordsMatch } from '@lcw/converse';
import type { DialogHint, DialogOffer, NpcRef } from './types.js';

/** One display token of a target sentence at a hint level (docs/08 8.2: full → keyword → initial → picture). */
export interface HintToken {
  /** Original word including trailing punctuation. */
  word: string;
  /** What the child sees. */
  shown: string;
  /** True when this word is part of a hint tag (rendered as a highlighted keyword). */
  key: boolean;
  /** Normalized form used to colour hits/misses after scoring. */
  norm: string;
}

const PUNCT_RE = /^([^A-Za-z0-9']*)(.*?)([^A-Za-z0-9']*)$/;

export function splitWords(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

function normWord(w: string): string {
  return w.toLowerCase().replace(/[^a-z0-9']/g, '');
}

/** Word positions covered by a hint tag phrase (case-insensitive, contiguous). */
export function keywordPositions(words: readonly string[], hintTags: readonly string[]): Set<number> {
  const norms = words.map(normWord);
  const out = new Set<number>();
  for (const tag of hintTags) {
    const phrase = splitWords(tag).map(normWord).filter(Boolean);
    if (phrase.length === 0) continue;
    for (let i = 0; i + phrase.length <= norms.length; i++) {
      let ok = true;
      for (let j = 0; j < phrase.length; j++) if (norms[i + j] !== phrase[j]) ok = false;
      if (ok) for (let j = 0; j < phrase.length; j++) out.add(i + j);
    }
  }
  return out;
}

function maskWord(word: string, keepFirst: boolean): string {
  const m = PUNCT_RE.exec(word);
  if (!m) return word;
  const [, pre, core, post] = m;
  if (!core) return word;
  // keepFirst is the recall mask (content maskInitials): blanks of the word's length, so "I" stays "I", never "I_"
  const body = keepFirst ? core[0] + '_'.repeat(core.length - 1) : '_'.repeat(Math.max(2, core.length));
  return `${pre}${body}${post}`;
}

/**
 * keyword: hint-tag words stay, every other word becomes blanks of its length.
 * initial: first letter of every word plus blanks. none/picture: no letters at all (caller shows picture or nothing).
 */
export function renderHintTokens(text: string, hintTags: readonly string[], hint: DialogHint): HintToken[] {
  const words = splitWords(text);
  const keys = keywordPositions(words, hintTags);
  return words.map((word, i) => {
    const key = keys.has(i);
    let shown = word;
    if (hint === 'keyword') shown = key ? word : maskWord(word, false);
    else if (hint === 'initial') shown = maskWord(word, true);
    else if (hint === 'picture' || hint === 'none') shown = '';
    return { word, shown, key, norm: normWord(word) };
  });
}

/** docs/04 4.8: the listen button hides once the hint level rises above full. */
export function listenAllowed(hint: DialogHint): boolean {
  return hint === 'full';
}

/** The item a sentence is about (cafe drink + modifier, trade good, furniture), for the preview and its 3D. */
export interface SentenceItem {
  itemKey: string;
  modifier?: string;
  nameKo: string;
  emoji: string;
}

/**
 * A thing of the town shop catalog the sentence names (R3227: "Can I have an axe, please?" shows the axe). The longest
 * label wins ("water bottle" is not the cafe's "water"); null when none is named as a whole word.
 */
function catalogItemIn(lower: string): (typeof SHOP_CATALOG)[number] | null {
  let best: (typeof SHOP_CATALOG)[number] | null = null;
  for (const g of SHOP_CATALOG) {
    if (best && g.label.length <= best.label.length) continue;
    if (new RegExp(`\\b${g.label}\\b`).test(lower)) best = g;
  }
  return best;
}

export function itemFor(text: string): SentenceItem | null {
  const lower = text.toLowerCase();
  const shop = catalogItemIn(lower);
  const drink0 = [...CAFE_MENU].sort((a, b) => b.label.length - a.label.length).find((d) => lower.includes(d.label));
  // a catalog thing whose name contains a drink's ("water bottle") is the thing, not the drink
  if (shop && (!drink0 || shop.label.length > drink0.label.length)) return { itemKey: shop.key, nameKo: shop.nameKo, emoji: shop.emoji };
  const drink = drink0;
  if (drink) {
    const mod = (Object.keys(CAFE_MODIFIER_INFO) as CafeModifier[]).find((m) => new RegExp(`\\b${m}\\b`).test(lower));
    return { itemKey: drink.key, ...(mod ? { modifier: mod } : {}), nameKo: mod ? `${CAFE_MODIFIER_INFO[mod].nameKo} ${drink.nameKo}` : drink.nameKo, emoji: drink.emoji };
  }
  const furniture = [...FURNITURE_SHOP_GOODS].sort((a, b) => b.label.length - a.label.length).find((g) => lower.includes(g.label));
  if (furniture) return { itemKey: furniture.key, nameKo: furniture.nameKo, emoji: furniture.emoji };
  const good = TRADE_SHOP_GOODS.find((g) => new RegExp(`\\b${g.label}\\b`).test(lower));
  if (good) return { itemKey: good.key, nameKo: good.nameKo, emoji: good.emoji };
  return null;
}

/** Pictures for the `picture` hint and the thought board: the item and its modifier. */
export function picturesFor(text: string): string[] {
  const lower = text.toLowerCase();
  const out: string[] = [];
  const drink = [...CAFE_MENU].sort((a, b) => b.label.length - a.label.length).find((d) => lower.includes(d.label));
  if (drink) {
    const mod = (Object.keys(CAFE_MODIFIER_INFO) as CafeModifier[]).find((m) => new RegExp(`\\b${m}\\b`).test(lower));
    if (mod) out.push(CAFE_MODIFIER_INFO[mod].emoji);
    out.push(drink.emoji);
  }
  const good = TRADE_SHOP_GOODS.find((g) => new RegExp(`\\b${g.label}\\b`).test(lower));
  if (good) out.push(good.emoji);
  const furniture = [...FURNITURE_SHOP_GOODS].sort((a, b) => b.label.length - a.label.length).find((g) => lower.includes(g.label));
  if (furniture) out.push(furniture.emoji);
  const shop = catalogItemIn(lower);
  if (shop && !out.includes(shop.emoji)) out.push(shop.emoji);
  if (/\bbecause\b|\bso that\b/.test(lower)) out.push('💬');
  return out.length > 0 ? out : ['💬'];
}

/** Offers for an NPC when the caller passed none (docs/19 3: "비면 뱅크에서 npc.ctx로 찾음"). */
export function bankOffersFor(npc: NpcRef, level: LangLevel, item?: string, modifier?: string): DialogOffer[] {
  const entry = lookupPhraseBank({ ctx: npc.ctx, level, item, modifiers: modifier ? [modifier] : undefined });
  if (!entry) return [];
  return entry.offers.map((o) => ({
    stars: o.stars,
    text: o.text,
    hintTags: entry.hintTags.filter((t) => keywordPositions(splitWords(o.text), [t]).size > 0),
    ...(o.price > 0 ? { price: o.price } : {})
  }));
}

/**
 * The shop owner's furniture lines for one kind of furniture (docs/03 D13): after the build screen says what the room lacks
 * (or the child read it aloud), the trade shop offers that kind instead of its default barter lines. The first good
 * of the kind is the one offered; the server prices it (and spends today's read-aloud discount on it).
 */
export function furnitureOffersFor(kind: 'light' | 'rest' | 'flat', level: LangLevel): DialogOffer[] {
  const good = FURNITURE_SHOP_GOODS.find((g) => g.role === kind);
  if (!good) return [];
  return bankOffersFor({ id: 'shop_owner', ctx: 'trade_shop', nameKo: '토비', nameEn: 'Toby' }, level, good.key, good.adj);
}

/** ECHO phrases (docs/04 4.1): in @lcw/content since the model voice prebuilds every echo piece (tts-lines.ts). */
export { chunkPhrases } from '@lcw/content';

/** Small deterministic PRNG so the word-card order is stable for one sentence (no Math.random in render). */
function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

export interface WordCard {
  id: string;
  word: string;
}

/**
 * Word cards for the no-microphone path (조합판): the target's words, shuffled, plus up to two distractors so the
 * child still has to think. Punctuation is dropped from cards and restored on submit by the scorer's tokenizer.
 */
export function buildWordCards(text: string, distractors: readonly string[] = []): WordCard[] {
  const words = splitWords(text).map((w) => w.replace(/[.,!?]+$/g, ''));
  const pool = [...words, ...distractors.slice(0, 2)];
  const rnd = seededRandom(text);
  const cards = pool.map((word, i) => ({ id: `${i}-${word}`, word }));
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [cards[i], cards[j]] = [cards[j]!, cards[i]!];
  }
  // Never hand out the cards already in the right order.
  if (cards.map((c) => c.word).join(' ') === words.join(' ') && cards.length > 1) cards.reverse();
  return cards;
}

/** Distractor words for the word cards: other modifiers/items of the same context. */
export function distractorsFor(text: string): string[] {
  const lower = text.toLowerCase();
  const mods = (Object.keys(CAFE_MODIFIER_INFO) as CafeModifier[]).filter((m) => !lower.includes(m));
  const fn = ['the', 'is'];
  return [mods[0] ?? fn[0]!, fn[1]!];
}

export interface MixedSpeech {
  raw: string;
  /** English shown under the raw transcript when Korean words were swapped (docs/04 4.4); null when unchanged. */
  converted: string | null;
}

export function convertMixedSpeech(raw: string): MixedSpeech {
  if (!/[가-힣]/.test(raw)) return { raw, converted: null };
  const n = normalizeMixedUtterance(raw);
  if (n.replacedCount === 0) return { raw, converted: null };
  const t = n.normalized.replace(/\bi\b/g, 'I');
  return { raw, converted: t.charAt(0).toUpperCase() + t.slice(1) };
}

/**
 * Which target words were heard (display colouring only — the reward is the server's).
 * Same tokenizer as the server so contractions line up.
 */
export function heardMask(target: string, transcript: string): boolean[] {
  const spoken = tokenizeForScoring(transcript);
  const pool = [...spoken];
  return splitWords(target).map((w) => {
    const toks = tokenizeForScoring(w);
    if (toks.length === 0) return true;
    // the server's word match (lenient for near words), so a word the server counted is not shown as missed
    const at = (t: string) => {
      const exact = pool.indexOf(t);
      return exact >= 0 ? exact : pool.findIndex((s) => wordsMatch(t, s));
    };
    const ok = toks.every((t) => at(t) >= 0);
    if (ok) for (const t of toks) pool.splice(at(t), 1);
    return ok;
  });
}

export function isCoreWord(w: string): boolean {
  const n = normWord(w);
  return CONNECTORS.includes(n as (typeof CONNECTORS)[number]) || !FUNCTION_WORDS.has(n);
}

/**
 * Which on-screen sentence did the child say? Children read the sentence they like without tapping it first
 * (KakaoTalk in-app run 2026-11-16: "Yes, I can help you." said while the 1-star "Okay, I can go." was selected
 * failed). Among the sentences the transcript passes, the closest one is scored; a tie goes to more stars (every word
 * of the longer sentence was said too). Nothing passes → the selected one (its misses get highlighted). The server scores the transcript
 * against the chosen sentence again (strict bank), so this never grants more than was said.
 */
export function spokenOffer(
  offers: readonly DialogOffer[],
  selected: 1 | 2 | 3,
  transcript: string,
  level: LangLevel,
  hint: DialogHint
): DialogOffer | undefined {
  const own = offers.find((o) => o.stars === selected) ?? offers[0];
  if (!own || !transcript.trim()) return own;
  let best: { offer: DialogOffer; score: number } | null = null;
  for (const o of offers) {
    const r = scoreUtterance({ targetText: o.text, spokenTranscript: transcript, level, hintLevel: hint });
    if (!r.pass) continue;
    if (!best || r.score > best.score + 1e-9 || (r.score > best.score - 1e-9 && o.stars > best.offer.stars)) best = { offer: o, score: r.score };
  }
  return best?.offer ?? own;
}
