import { FUNCTION_WORDS, TALK_LIMITS, isTalkPersonaCtx, type LangLevel, type TalkPersonaCtx } from '@lcw/content';
import { scoreUtterance, talkFallbackReply, talkOrderLine, talkStars, tokenizeForScoring, understandOrder, wordsMatch } from '@lcw/converse';
import { uploadClip } from '@lcw/audio';
import { noteSeatResponse } from '../world/seat.js';
import { audioUploadOf, readStudentToken, SubmitError } from './submit.js';
import type { DialogHint, DialogOffer, NpcRef, TalkIntent, TalkReply, TalkSession, TalkTurn } from './types.js';

/**
 * Free talk with a town NPC (R3227, Dan 12-05 "자유도 있게 회화하는 것이 key 목표", docs/04 4.1 CAPTURE → UNDERSTAND →
 * OFFER). The window shows the NPC's sentences as ideas, but what the child says is not limited to them:
 *
 *   one of the sentences on screen  → `read`  (server scores, prices and grants it: /v1/converse/score, unchanged)
 *   a thing this place has          → `order` (that thing's 1-3★ sentences replace the ideas; same server path)
 *   anything else                   → `chat`  (the NPC answers: /v1/converse/reply, the bank when the server cannot)
 *
 * Nothing here decides stars, coins or items; the order path and the reply path are both server-decided.
 */

type Fetch = typeof fetch;

export interface TalkPlayerRef {
  deviceToken?: string;
  level?: LangLevel;
}

/** The scoring npc and the voice/persona it talks as (the errand giver after her errand: scores as guide, talks as Mia). */
export interface TalkSessionOpts {
  /** The npc whose ctx the server scores (bank sentences, orders). */
  npc: NpcRef;
  /** Who answers a chat: the NPC's persona ctx (voiceCtx ?? ctx). Not a talking NPC → no session. */
  persona: string;
  level: LangLevel;
  player?: TalkPlayerRef;
  baseUrl?: string;
  fetchImpl?: Fetch;
}

const isIdea = (o: DialogOffer): boolean => o.idea === true;

/** Politeness and filler words: saying "please" does not make a sentence a try at the one on screen. */
const FILLER = new Set(['please', 'yes', 'okay', 'ok', 'hi', 'hello', 'hey', 'thanks', 'thank']);

/**
 * Did the child try one of the on-screen bank sentences? Said it (the scorer passes) or said most of its content words
 * (a misread or a mishearing is still a try: it is scored by the server and goes through REPEAT and ECHO, docs/04 4.1).
 * Anything else is the child's own talk. Ideas are never bank sentences.
 */
export function saidShownSentence(offers: readonly DialogOffer[], transcript: string, level: LangLevel, hint: DialogHint): boolean {
  const spoken = tokenizeForScoring(transcript);
  return offers.some((o) => {
    if (isIdea(o)) return false;
    if (scoreUtterance({ targetText: o.text, spokenTranscript: transcript, level, hintLevel: hint }).pass) return true;
    const content = tokenizeForScoring(o.text).filter((w) => !FUNCTION_WORDS.has(w) && !FILLER.has(w));
    if (content.length === 0) return false;
    const hit = content.filter((w) => spoken.some((t) => t === w || wordsMatch(w, t))).length;
    return hit >= 1 && hit / content.length >= 0.6;
  });
}

export function createTalkSession(opts: TalkSessionOpts): TalkSession | undefined {
  if (!isTalkPersonaCtx(opts.persona)) return undefined;
  const persona: TalkPersonaCtx = opts.persona;
  const f = opts.fetchImpl ?? fetch.bind(globalThis);
  const level = opts.level;

  const practiceReply = (t: TalkTurn): TalkReply => {
    const bank = talkFallbackReply({ ctx: persona, level, transcript: t.transcript, turn: t.history.filter((h) => h.who === 'child').length + 1 });
    const e = talkStars({ level, transcript: t.transcript, source: t.source });
    return {
      line: bank.line,
      ideas: bank.ideas.map((i) => ({ stars: i.stars, text: i.text, hintTags: i.hintTags, idea: true })),
      source: 'bank',
      stars: e.stars,
      pass: e.pass,
      turnsLeft: Math.max(0, TALK_LIMITS.maxTurns - (t.history.filter((h) => h.who === 'child').length + 1)),
      practice: true
    };
  };

  return {
    maxTurns: TALK_LIMITS.maxTurns,
    classify(transcript, offers, hint): TalkIntent {
      if (saidShownSentence(offers, transcript, level, hint)) return { kind: 'read' };
      const order = understandOrder({ ctx: opts.npc.ctx, level, transcript });
      if (order) {
        return {
          kind: 'order',
          itemKey: order.itemKey,
          npcLine: talkOrderLine(persona, order),
          offers: order.offers.map((o) => ({ stars: o.stars, text: o.text, hintTags: o.hintTags, ...(o.price > 0 ? { price: o.price } : {}) }))
        };
      }
      return { kind: 'chat' };
    },
    async reply(t): Promise<TalkReply> {
      const token = readStudentToken() || opts.player?.deviceToken || '';
      if (!token) return practiceReply(t);
      let res: Response;
      try {
        res = await f(`${opts.baseUrl ?? ''}/v1/converse/reply`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({
            dialog_id: t.dialogId,
            npc_ctx: persona,
            transcript: t.transcript,
            stt_source: t.source,
            confidence: t.confidence,
            dur_ms: Math.min(120_000, Math.max(0, Math.round(t.durMs))),
            latency_ms: Math.min(600_000, Math.max(0, Math.round(t.latencyMs))),
            history: t.history.slice(-8).map((h) => ({ who: h.who, text: h.text.slice(0, 200) }))
          })
        });
      } catch {
        return { ...practiceReply(t), practice: false };
      }
      if (res.status === 403 && (await noteSeatResponse(res))) throw new SubmitError('auth', 'seat_inactive');
      if (res.status === 401 || res.status === 403) throw new SubmitError('auth', `status ${res.status}`);
      if (!res.ok) return { ...practiceReply(t), practice: false };
      const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      if (!j || typeof j.line !== 'string') return { ...practiceReply(t), practice: false };
      const offer = audioUploadOf(j);
      if (offer && t.clip) void uploadClip(offer, t.clip, { baseUrl: opts.baseUrl, fetchImpl: f });
      const ideas = Array.isArray(j.ideas) ? j.ideas : [];
      return {
        line: j.line,
        ideas: ideas
          .filter((i): i is { stars: 1 | 2 | 3; text: string; hint_tags?: string[] } => !!i && typeof i === 'object' && typeof (i as { text?: unknown }).text === 'string')
          .map((i) => ({ stars: i.stars, text: i.text, hintTags: Array.isArray(i.hint_tags) ? i.hint_tags : [], idea: true })),
        source: j.source === 'ai' ? 'ai' : 'bank',
        stars: typeof j.stars === 'number' ? j.stars : 0,
        pass: j.pass === true,
        ...(typeof j.coins_earned === 'number' ? { coinsEarned: j.coins_earned } : {}),
        ...(typeof j.coins_total === 'number' ? { coinsTotal: j.coins_total } : {}),
        turnsLeft: typeof j.turns_left === 'number' ? j.turns_left : 0
      };
    }
  };
}
