/**
 * Free talk with a town NPC (R3227, Dan 12-05 "자유도 있게 회화하는 것이 key 목표"; docs/04 4.1, 4.4, 4.7, 4.10).
 *
 * `POST /v1/converse/reply` — the child said something that is neither a sentence of the bank nor an order the NPC's
 * place knows (the client decides that with the same pure `understandOrder`). The NPC answers:
 *
 *   child words → kid-safety check (guard) → model through the quota ladder (`runTalkAi` = platform.runAiCapped: seat
 *   id, daily cap, stage ladder) → validator (schema, plain English, length by level, vocabulary) → guard check of the
 *   answer → else the bank's answer for the topic (docs/04 4.4 "가장 가까운 뱅크 문장").
 *
 * The turn is the child's free speech: it is logged as a `free` utterance (mode free, no target) and pays coins by
 * D3 ("혼자 놀 때도 쌓인다": stars × 5, a sentence once a day, a daily cap) — decided here, never by the client. The model
 * request is built from `TalkModelInput` only: no id, no nickname, no world, no audio (AGENTS 4.6).
 */
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  TALK_BLOCKED_LINE,
  TALK_LIMITS,
  isTalkPersonaCtx,
  talkIdeas,
  talkTopicOf,
  talkWrapUpLine,
  type LangLevel
} from '@lcw/content';
import {
  buildTalkRequest,
  normalizeMixedUtterance,
  parseTalkModelOutput,
  scrubForLlm,
  talkFallbackReply,
  talkStars,
  type TalkLlmRequest,
  type ValidTalk
} from '@lcw/converse';
import { inspectChildTalk, inspectNpcTalk } from '@lcw/guard';
import {
  TalkReplyRequestSchema,
  TalkReplyResponseSchema,
  type TalkHistoryItem,
  type TalkIdea,
  type TalkModelInput,
  type VoiceUploadOffer
} from '@lcw/schemas';
import { creditSoloEarn } from './shop.js';
import type { EdgePlatformDb, WorldDO } from './storage.js';

export interface TalkDeps {
  db: EdgePlatformDb;
  worlds: Map<string, WorldDO>;
  nowMs: () => number;
  /**
   * One model call through the quota ladder (platform.runAiCapped). Null/undefined/throw = no budget or no model:
   * the bank answers. `seatId` is the meter's own key (never sent to the model).
   */
  runTalkAi?: (req: TalkLlmRequest, opts: { seatId: string }) => Promise<unknown>;
  offerVoiceUpload?: (p: { playerId: string; utteranceId: string; source: string; nowMs: number }) => Promise<VoiceUploadOffer | null>;
}

/** The body after the platform filled in who is talking (player, world, level come from the token, AGENTS 4.7). */
const TalkReplyServerRequestSchema = TalkReplyRequestSchema.extend({
  player_id: z.string().min(1),
  world_id: z.string().min(1),
  session_id: z.string().min(1),
  session_kind: z.enum(['solo', 'multi', 'lesson']).default('solo'),
  level: z.enum(['L1', 'L2', 'L3', 'L4', 'L5', 'L6']).default('L2')
}).strict();

const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;
const koWordCount = (s: string): number => (s.match(/[가-힣]+/g) ?? []).length;

/** The history the model may see: both sides pass the same kid-safety check and the nickname scrub; the last few only. */
function safeHistory(history: readonly TalkHistoryItem[], names: readonly string[]): TalkModelInput['history'] {
  const out: TalkModelInput['history'] = [];
  for (const h of history.slice(-TALK_LIMITS.historyItems)) {
    const text = scrubForLlm(h.text, names).slice(0, TALK_LIMITS.historyItemChars);
    if (!text || !inspectChildTalk(text).ok) continue;
    out.push({ who: h.who, text });
  }
  return out;
}

function ideasOf(list: ReadonlyArray<{ stars: 1 | 2 | 3; text: string; hintTags?: string[] }>): TalkIdea[] {
  return list.map((i) => ({ stars: i.stars, text: i.text, hint_tags: i.hintTags ?? [] }));
}

export function mountTalkRoutes(app: Hono, deps: TalkDeps): void {
  app.post('/v1/converse/reply', async (c) => {
    const raw = await c.req.json().catch(() => undefined);
    const parsed = TalkReplyServerRequestSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: 'invalid_reply_request', issues: parsed.error.issues }, 400);
    const req = parsed.data;
    if (!isTalkPersonaCtx(req.npc_ctx)) return c.json({ error: 'invalid_reply_request' }, 400);
    const ctx = req.npc_ctx;
    const level = req.level as LangLevel;
    const nowMs = deps.nowMs();

    // bounded turns per window: counted from what this window already logged (the client's count is not trusted)
    const prefix = `talk-${req.dialog_id}-`;
    const done = Number(
      deps.db.sql.get<{ n: number }>('select count(*) as n from utterances where player_id = ? and substr(id, 1, ?) = ?', [req.player_id, prefix.length, prefix])?.n ?? 0
    );
    const respond = (body: Record<string, unknown>) => c.json(TalkReplyResponseSchema.parse(body));
    if (done >= TALK_LIMITS.maxTurns) {
      return respond({
        line: talkWrapUpLine(ctx),
        ideas: [],
        source: 'bank',
        topic: 'bye',
        stars: 0,
        pass: false,
        turn: done,
        turns_left: 0
      });
    }
    const turn = done + 1;
    const turnsLeft = TALK_LIMITS.maxTurns - turn;
    const text = req.transcript.trim().slice(0, TALK_LIMITS.childChars * 2);

    // 1. the child's own words: nothing unkind or private goes on, and nothing of it is stored
    if (!inspectChildTalk(text).ok) {
      return respond({
        line: TALK_BLOCKED_LINE,
        ideas: ideasOf(talkIdeas('like', level)),
        source: 'bank',
        topic: 'unknown',
        stars: 0,
        pass: false,
        turn: done || 1,
        turns_left: TALK_LIMITS.maxTurns - done,
        blocked: true
      });
    }

    // 2. the model (quota ladder inside runTalkAi), validated; one retry on a bad answer, then the bank (docs/04 4.7)
    const nickname = deps.db.sql.get<{ nickname: string | null }>('select nickname from players where id = ?', [req.player_id])?.nickname ?? '';
    const names = nickname ? [nickname] : [];
    const modelInput: TalkModelInput = {
      npc_ctx: ctx,
      level,
      // Korean words are swapped for English (docs/04 4.4); a sentence already in English goes as the child said it
      transcript: scrubForLlm(koWordCount(text) > 0 ? normalizeMixedUtterance(text).normalized || text : text, names) || 'hello',
      history: safeHistory(req.history, names)
    };
    let talk: ValidTalk | null = null;
    if (deps.runTalkAi) {
      for (let attempt = 0; attempt < 2 && !talk; attempt++) {
        let answer: unknown = null;
        try {
          answer = await deps.runTalkAi(buildTalkRequest(modelInput), { seatId: req.player_id });
        } catch {
          answer = null;
        }
        if (answer === null || answer === undefined) break; // no budget / no model: retrying cannot help
        const valid = parseTalkModelOutput(answer, { level, ctx, childText: text });
        if (!valid || !inspectNpcTalk(valid.reply).ok) continue;
        talk = { reply: valid.reply, ideas: valid.ideas.filter((i) => inspectNpcTalk(i.text).ok) };
      }
    }
    const bank = talkFallbackReply({ ctx, level, transcript: text, turn });
    const line = talk?.reply ?? bank.line;
    const ideas = talk && talk.ideas.length > 0 ? talk.ideas.map((i) => ({ ...i, hintTags: [] as string[] })) : bank.ideas;
    const topic = talkTopicOf(modelInput.transcript);

    // 3. the sentence is free speech: stars by its length, logged as a `free` utterance, paid by the D3 rule
    const earned = talkStars({ level, transcript: text, source: req.stt_source });
    const uttId = `${prefix}${turn}-${crypto.randomUUID().slice(0, 8)}`;
    deps.db.logUtterance({
      id: uttId,
      player_id: req.player_id,
      world_id: req.world_id,
      session_id: req.session_id,
      session_kind: req.session_kind,
      ctx,
      mode: 'free',
      interlocutor: 'npc',
      first_text: text,
      target_text: '',
      final_text: text,
      words: wordCount(text),
      l1_words: koWordCount(text),
      dur_ms: req.dur_ms,
      latency_ms: req.latency_ms,
      stars: earned.stars,
      hint_level: 'none',
      attempts: 1,
      score: earned.pass ? earned.stars / 3 : 0,
      confidence: req.confidence,
      source: req.stt_source,
      audio_first: null,
      audio_final: null,
      created_at: nowMs
    });
    const audioUpload = deps.offerVoiceUpload
      ? await deps.offerVoiceUpload({ playerId: req.player_id, utteranceId: uttId, source: req.stt_source, nowMs })
      : null;

    const worldDo = deps.worlds.get(req.world_id);
    let coinsEarned = 0;
    if (earned.pass && req.session_kind !== 'lesson') {
      deps.db.recordSoloExpressionReuse(req.player_id, text, nowMs);
      if (worldDo) {
        coinsEarned = creditSoloEarn(worldDo, { playerId: req.player_id, dialogId: `${req.dialog_id}~t${turn}`, stars: earned.stars, nowMs, sentence: text });
      }
    }
    const coinsTotal = worldDo ? worldDo.getPlayerBalance(req.player_id) : undefined;

    return respond({
      line,
      ideas: ideasOf(ideas),
      source: talk ? 'ai' : 'bank',
      topic,
      stars: earned.stars,
      pass: earned.pass,
      ...(coinsEarned > 0 ? { coins_earned: coinsEarned } : {}),
      ...(coinsTotal !== undefined ? { coins_total: coinsTotal } : {}),
      turn,
      turns_left: turnsLeft,
      ...(audioUpload ? { audio_upload: audioUpload } : {})
    });
  });
}
