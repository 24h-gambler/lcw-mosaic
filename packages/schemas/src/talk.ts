import { z } from 'zod';
import { LevelSchema, VoiceUploadOfferSchema } from './converse.js';

/**
 * Free talk with a town NPC (R3227, docs/04 4.1 CAPTURE → UNDERSTAND → OFFER, 4.5, 4.7). `POST /v1/converse/reply`:
 * the child said something that is not a sentence of the bank and not an order the NPC's shop knows; the NPC answers.
 * The client never sends who it is (the token says), and nothing here is ever passed to the model except the
 * sanitized fields of `TalkModelInput` (AGENTS 4.6).
 */
export const TalkPersonaCtxSchema = z.enum(['guide', 'cafe', 'trade_shop', 'errand', 'ranger']);
export type TalkPersonaCtxName = z.infer<typeof TalkPersonaCtxSchema>;

export const TalkHistoryItemSchema = z
  .object({
    who: z.enum(['npc', 'child']),
    text: z.string().min(1).max(200)
  })
  .strict();
export type TalkHistoryItem = z.infer<typeof TalkHistoryItemSchema>;

export const TalkReplyRequestSchema = z
  .object({
    dialog_id: z.string().min(1).max(64),
    npc_ctx: TalkPersonaCtxSchema,
    transcript: z.string().min(1).max(600),
    stt_source: z.enum(['device', 'workers_ai', 'browser', 'keyboard', 'board']).default('browser'),
    confidence: z.number().finite().min(0).max(1).default(0.95),
    dur_ms: z.number().int().min(0).max(120_000).default(3000),
    latency_ms: z.number().int().min(0).max(600_000).default(1500),
    /** The last lines of this window, oldest first (the client keeps them; the server only reads them as context). */
    history: z.array(TalkHistoryItemSchema).max(8).default([])
  })
  .strict();
export type TalkReplyRequest = z.infer<typeof TalkReplyRequestSchema>;

export const TalkIdeaSchema = z
  .object({
    stars: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    text: z.string().min(1).max(200),
    hint_tags: z.array(z.string().min(1).max(48)).max(4).default([])
  })
  .strict();
export type TalkIdea = z.infer<typeof TalkIdeaSchema>;

/** What the model must return (schema-forced JSON, docs/04 4.7): one short English line and up to 3 "say it better" ideas. */
export const TalkModelOutputSchema = z
  .object({
    reply: z.string().min(1).max(400),
    ideas: z
      .array(z.object({ stars: z.union([z.literal(1), z.literal(2), z.literal(3)]), text: z.string().min(1).max(200) }).strict())
      .max(3)
      .default([])
  })
  .strict();
export type TalkModelOutput = z.infer<typeof TalkModelOutputSchema>;

export const TalkReplyResponseSchema = z
  .object({
    /** The NPC's answer (English). */
    line: z.string().min(1).max(400),
    /** 1-3★ sentences the child can say next / "say it better" (never granted anything: ideas, not bank sentences). */
    ideas: z.array(TalkIdeaSchema).max(3),
    /** `ai`: the model's answer passed the validator; `bank`: the bank's (quota out, model failed, filter). */
    source: z.enum(['ai', 'bank']),
    topic: z.string().min(1).max(24),
    /** Stars this free sentence earned by its length (docs/04 4.10; typed input counts at most ★★). 0 = too short. */
    stars: z.number().int().min(0).max(3),
    pass: z.boolean(),
    coins_earned: z.number().int().min(0).optional(),
    coins_total: z.number().int().optional(),
    turn: z.number().int().min(1),
    turns_left: z.number().int().min(0),
    /** The child's words were not sent on (unkind or private): the NPC steered the talk. */
    blocked: z.boolean().optional(),
    /** Voice clip upload (docs/19 3, edge voice.ts): only for a child whose guardian turned voice_store on. */
    audio_upload: VoiceUploadOfferSchema.optional()
  })
  .strict();
export type TalkReplyResponse = z.infer<typeof TalkReplyResponseSchema>;

/** The only thing a model request carries about a child's talk: no id, nickname, world or audio (AGENTS 4.6). */
export const TalkModelInputSchema = z
  .object({
    npc_ctx: TalkPersonaCtxSchema,
    level: LevelSchema,
    transcript: z.string().min(1).max(300),
    history: z.array(TalkHistoryItemSchema).max(6)
  })
  .strict();
export type TalkModelInput = z.infer<typeof TalkModelInputSchema>;
