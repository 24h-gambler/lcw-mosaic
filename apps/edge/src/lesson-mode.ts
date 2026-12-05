import { Hono } from 'hono';
import { z } from 'zod';
import {
  LESSON_DIRECTOR_EVENTS,
  LESSON_NPCS,
  LESSON_PLANS,
  LESSON_TRADES_MAX,
  TEACHER_SPEAKER_ID,
  tradeNotUnderstood,
  TEACHER_STOCK,
  UTTERANCE_CLIENT_ID_RE,
  bankTextKey,
  getLessonPlan,
  giftLineEn,
  normalizeTeacherName,
  teacherStockItem,
  tradeOffers,
  tradeReplyEn,
  type LessonPlan,
  type WorldSetup
} from '@lcw/content';
import { scoreUtterance } from '@lcw/converse';
import {
  computeLessonMetrics,
  extractBookmarkWindows,
  meaningfulExpression,
  type BookmarkTranscriptLine,
  type LessonMinuteInput,
  type UtteranceMetricInput
} from '@lcw/metrics';
import { LessonDO, runInTransaction, type DirectorEventKind, type EdgePlatformDb, type SqliteExecutor } from './storage.js';
import { markSeatUse } from './seats.js';
import { buildLessonParentFacts, mergeLessonParentFacts } from './parent-report.js';
import { createMemoryCard } from './review.js';
import { enqueueCard, enqueueLessonEnd, enqueueTestSessionCard, mountOpsCardRoutes, OPS_CARD_SOURCE, studentDailyCard } from './ops-cards.js';
import { isTestPlayerId } from './nickname.js';
import { starsOnce, type PassedBefore } from './lesson-stars.js';

/**
 * Lesson mode (docs/18): a real lesson without the 3D world. The teacher (operator token) starts a lesson and gets a
 * 6-digit join code; the student device trades the code for a token scoped to that one lesson and player; every
 * utterance is scored server-side and stored like any other utterance (session_kind 'lesson').
 */

/**
 * Teacher presence (Dan 11-16: "with one PC nobody knows whether the teacher is there"). The director console beats
 * POST /v1/admin/lessons/:id/presence every TEACHER_BEAT_MS while the lesson runs; the teacher is present while the
 * last beat is at most TEACHER_PRESENT_MS old. The child's state carries `teacher` and the world shows a teacher tag
 * or switches to "혼자 놀기"; each answer is stored with interlocutor 'teacher' (teacher there) or 'self' (alone).
 * Rollout: a lesson that has never had a beat (started by a console from before this change) counts as taught for its
 * whole life, as before. A console with this change says `presence: true` at start, which is the first beat.
 */
export const TEACHER_BEAT_MS = 15_000;
export const TEACHER_PRESENT_MS = 45_000;
/** The student device's one-time mic check result (talk lane, sessionStorage 'lcw.micStatus'). */
export const LESSON_MIC_STATUSES = ['ok', 'quiet', 'none', 'skipped'] as const;
/** 1PC panel lock: wrong numbers per lesson within PANEL_FAIL_WINDOW_MS before the unlock answers 429. */
export const PANEL_FAILS_MAX = 5;
export const PANEL_FAIL_WINDOW_MS = 10 * 60_000;
export interface TeacherPresence {
  present: boolean;
  name: string | null;
  since: number | null;
  /** false: no beat ever (an old console) — present by rule, not by heartbeat. */
  tracked: boolean;
  panel: 'open' | 'closed' | null;
}

export const JOIN_CODE_TTL_MS = 12 * 3_600_000;
export const STUDENT_TOKEN_TTL_MS = 12 * 3_600_000;
/**
 * Signed-in devices of a student (family.ts `devices`, student-account.ts): those see the teacher's lesson by
 * themselves (GET /v1/device/lesson), so the console puts the 6-digit code behind '다른 기기로 들어오기'.
 * The window equals family.ts DEVICE_TOKEN_TTL_MS (a test keeps them equal; no import, family.ts pulls lesson code).
 */
export const LINKED_DEVICE_TTL_MS = 365 * 86_400_000;
const LINKED_DEVICES_SQL = '(select count(*) from devices dv where dv.player_id = p.id and dv.revoked_at is null and dv.created_at > ?)';
/**
 * Last poll of the student's signed-in world (student-account.ts GET /v1/device/lesson, written at most every 10 s):
 * the console draws '접속 중' when now - world_seen_at < 20 s, else '접속 대기'. Null: never signed in on a device.
 */
const WORLD_SEEN_SQL = (playerCol: string) => `(select w.seen_at from student_world_seen w where w.player_id = ${playerCol})`;
/** Wrong codes one device (client IP) may try per hour; a typo-prone child never locks out other lessons. */
export const JOIN_FAILS_PER_HOUR = 10;
/** Wrong codes all devices together may try per hour (6-digit codes live 12 h: guessing stays far below 1%). */
export const JOIN_FAILS_PER_HOUR_ALL = 200;
export const COINS_PER_STAR = 10;
/** A student client that has not polled state for this long shows as disconnected on the director console. */
export const STUDENT_PRESENCE_TTL_MS = 10_000;
/** A client that asks without `since` (first poll, reload) still sees a line or event spoken this recently. */
export const LESSON_LIVE_FRESH_MS = 20_000;
/** A client back from a long pause is not flooded with old bubbles. */
export const LESSON_LIVE_MAX_BACKLOG_MS = 120_000;
export const LESSON_LIVE_MAX_ITEMS = 20;
/**
 * Speaking time estimates for the per-minute progress table until WP-306 voice activity lands: teacher lines are
 * typed (no audio), and a student utterance without a measured duration is costed by words. Children speak about
 * 2 words/s in early lessons; adult teacher speech about 2.5 words/s.
 */
export const TEACHER_MS_PER_WORD = 400;
export const STUDENT_MS_PER_WORD = 500;
export const LESSON_MINUTES_MAX = 240;
export const TYPED_INPUT_MAX_STARS = 2;
/** A resend claim with no stored answer after this long is a request that died midway: the resend is processed. */
export const UTTERANCE_CLAIM_STALE_MS = 60_000;
const TYPED_INPUT_SOURCES: ReadonlySet<string> = new Set(['keyboard', 'board']);

/**
 * Abandoned lessons (Oreo lesson 11-16: the child's screen and the console both went away at 17:03 and nobody pressed
 * '수업 끝', so the lesson stayed open with no summary, no progress table and no report). A lesson with no sign of the
 * teacher (console beat) or the child (state poll, answer) and no director action for LESSON_IDLE_CLOSE_MS is closed
 * by the cron sweep as 'left without ending' (end_reason 'auto_idle'): ended at its last sign of life, pin expressions
 * kept, the progress table and a report draft made, the join code and student tokens closed, hub cards queued. Nothing
 * goes to the guardian: the report is made and sent only when the teacher confirms it on the console (send: true),
 * because a report reaching a parent is a message to a person. A same-day lesson for the same student continues it
 * (lesson_continuations) and its report covers both parts.
 */
export const LESSON_IDLE_CLOSE_MS = 15 * 60_000;
/**
 * A lesson the child has not come to yet (no screen poll, no answer) stays open this long after its start while its
 * join code is still open: the teacher may start it and close the console before the child arrives (coordinator 11-16).
 */
export const LESSON_EMPTY_GRACE_MS = 60 * 60_000;
/** An auto-closed lesson whose last sign of life is older than this closes without hub cards (a stale card is noise). */
export const LESSON_AUTO_CARD_MAX_AGE_MS = 24 * 3_600_000;
/** The cron that runs the idle sweep (wrangler.toml); the hourly tasks keep '0 * * * *' (platform.ts scheduled). */
export const LESSON_SWEEP_CRON = '*/5 * * * *';
export const LESSON_END_AUTO_IDLE = 'auto_idle';
/**
 * Stages move on by themselves (Dan 11-16 R2625: "별도로 조종 안해도 됩니다" — the Oreo lesson stayed on stage 1 for
 * the whole lesson). The running stage goes to the next one when the first of these happens (docs/18 §9):
 *  - the child passed LESSON_AUTO_ADVANCE_PASSES of the sentences on screen (fewer if it shows fewer); free talk with
 *    no sentence does not count (a free stage moves on by its follow-ups or its minutes),
 *  - the stage NPC finished its follow-up questions and the child answered at least one of them (the child's dialog
 *    says so: POST /v1/lesson/stage-done; LESSON_FOLLOWUPS_MIN_ANSWERS passed answers in the stage),
 *  - the stage's planned minutes are over (checked on the child's poll, so only while the child is there).
 * The teacher's own move (console) always wins: the clock and the count start again from the stage the teacher chose.
 * The last stage never moves on (the lesson ends with the teacher's '수업 끝').
 */
export const LESSON_AUTO_ADVANCE_PASSES = 2;
/**
 * Auto-closes made from this moment on already end at the last real activity (PR 159 live 11-18 23:19 KST); only
 * the ones before it are pulled back by the sweep's reclamp.
 */
export const LESSON_RECLAMP_BEFORE_MS = Date.parse('2026-11-18T14:30:00Z');
/**
 * The stage's planned minutes count only the time the child's screen was there (its state poll every LESSON_POLL_MS,
 * 1.2 s; a retrying screen waits up to 15 s). A gap longer than this between two polls counts nothing: a child who joins
 * late does not skip the warm-up, and a child back from 20 minutes away does not skip a stage.
 */
export const LESSON_CHILD_GAP_MS = 30_000;
/**
 * 'free' (R2861①, Dan 11-23 "학생 회화가 다음 단계로 안 감 · 정해진 순서 대신 자유 회화"): own-words talk that matched no
 * sentence on screen (scoreFreeTalk passes, target_text '') counts toward the stage like a sentence does.
 * 'tries': a child who keeps talking moves on even when the words were short or the speech recognizer caught little
 * (LESSON_AUTO_ADVANCE_TRIES tries in the stage) — nobody is left stuck repeating one line.
 */
export type StageAdvanceWhy = 'passes' | 'followups' | 'free' | 'tries' | 'time';
/** R2861①: this many tries (scored or not) since the sentences came on screen move the stage on. */
export const LESSON_AUTO_ADVANCE_TRIES = 5;
/** The dialog's follow-ups "done" moves the stage only after this many passed answers in it (opening + one follow-up). */
export const LESSON_FOLLOWUPS_MIN_ANSWERS = 2;
/** R326 skip 남용: untried skips in one stage / in the whole lesson that turn the console's skip line red. */
export const LESSON_SKIP_HEAVY_STAGE = 3;
export const LESSON_SKIP_HEAVY_LESSON = 5;
/**
 * The teacher holds the stages while walking with the child in the world (Dan 11-19 R325: "선생과 함께 진행이 안 된다",
 * "'다음'을 누를 때마다 … 계속 진행된다"): while the teacher's 3D page (/world/?teach=, source 'world') beat within
 * TEACHER_PRESENT_MS, the stage does not move by itself. The server still says when it would have (`stage_hold.ready`),
 * and the teacher moves on with "다음 단계로". A console that is only open keeps the auto-advance (R2625: a lesson
 * must go on without anybody steering).
 */
export const TEACHER_WORLD_HOLD = true;

/** The site the hub card links to when neither the lesson's start nor the deploy (LCW_PUBLIC_ORIGIN) gave one. */
export const LCW_SITE_ORIGIN = 'https://lcw.worldwidesomething.com';
/** The console box lists auto-closed lessons whose last sign of life is this recent (an old lesson is not a to-do). */
export const LESSON_AUTO_BOX_MAX_AGE_MS = 14 * 86_400_000;
/** The talk lane's last mic error (sessionStorage 'lcw.micIssue' = "<issue>:<browser code>|<epoch ms>", PR 122). */
export const MIC_ISSUE_RE = /^([a-z_]{1,20}):([a-z0-9_-]{0,40})\|(\d{10,14})$/;
/**
 * Every mic turn's fate on the child's device (talk lane dialog/mic-status.ts 'lcw.micTurns', R2627):
 * "<started>.<sent>.<lost>|<cause>:<epoch ms>". A lost turn is one the mic opened for that never reached this server.
 */
export const MIC_TURNS_RE = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:\|([a-z_]{1,20}):(\d{10,14}))?$/;
export function parseMicTurns(v: string | null | undefined): { started: number; sent: number; lost: number; last_lost: { cause: string; at: number } | null } | null {
  const m = v ? MIC_TURNS_RE.exec(v) : null;
  if (!m) return null;
  return { started: Number(m[1]), sent: Number(m[2]), lost: Number(m[3]), last_lost: m[4] ? { cause: m[4], at: Number(m[5]) } : null };
}

export const LESSON_MODE_SCHEMA = `
create table if not exists lesson_joins (code text primary key, lesson_id text not null, player_id text not null, expires_at integer not null);
create table if not exists student_tokens (token_hash text primary key, lesson_id text not null, player_id text not null, expires_at integer not null);
create table if not exists lesson_state (lesson_id text primary key, plan_id text not null, stage_id text not null, targets text not null, updated_at integer not null);
create table if not exists join_failures (hour integer primary key, n integer not null);
create table if not exists join_failures_by_client (hour integer not null, client text not null, n integer not null, primary key (hour, client));
create table if not exists lesson_live (seq integer primary key autoincrement, id text not null unique, lesson_id text not null, at integer not null, type text not null, npc_id text, kind text, text text not null);
create index if not exists lesson_live_by_lesson on lesson_live (lesson_id, seq);
create index if not exists utterances_by_session on utterances (session_id, created_at);
create index if not exists utterances_by_player on utterances (player_id, created_at);
create index if not exists pins_by_lesson on pins (lesson_id, at_ms);
create table if not exists lesson_stage_log (id integer primary key autoincrement, lesson_id text not null, at integer not null, stage_id text not null);
create index if not exists lesson_stage_log_by_lesson on lesson_stage_log (lesson_id, at);
create table if not exists lesson_director (lesson_id text primary key, possessed_npc_id text, updated_at integer not null);
create table if not exists lesson_presence (lesson_id text primary key, last_seen_at integer not null, scene_id text, ui text);
create table if not exists lesson_repeats (utterance_id text primary key, lesson_id text not null, best integer not null);
create table if not exists lesson_utterance_clients (lesson_id text not null, client_id text not null, response text not null, at integer not null, primary key (lesson_id, client_id));
create table if not exists lesson_teacher (lesson_id text primary key, first_beat_at integer not null, last_beat_at integer not null, present_since integer not null, panel text not null default 'open', op_session text, name text, left_at integer, account_name text);
create table if not exists lesson_panel_lock (lesson_id text primary key, pin_hash text not null, set_at integer not null, fails integer not null default 0, fail_since integer);
create table if not exists lesson_auto_close (lesson_id text primary key, closed_at integer not null, last_activity_at integer not null, draft text not null, sent_at integer, folded_into text, empty integer not null default 0);
create table if not exists lesson_continuations (lesson_id text primary key, continues_from text not null, at integer not null);
create table if not exists lesson_origins (lesson_id text primary key, origin text not null);
create table if not exists lesson_test_marks (lesson_id text primary key, player_id text not null, test_player_id text not null, at integer not null, note text not null, moved text not null);
create table if not exists lesson_skips (lesson_id text not null, client_id text not null, at integer not null, stage_id text not null, kind text not null, tried integer not null default 0, question text not null default '', primary key (lesson_id, client_id));
create table if not exists lesson_trades (lesson_id text not null, client_id text not null, player_id text not null, at integer not null, kind text not null, get_key text, give_item_id text, give_key text, target_text text not null default '', transcript text not null default '', stars integer not null default 0, ok integer not null default 0, reason text, response text not null default '', window_id text, primary key (lesson_id, client_id))
`;

export interface LessonModeDeps {
  sql: SqliteExecutor;
  db: EdgePlatformDb;
  nowMs: () => number;
  randomBytes: (n: number) => Uint8Array;
  sha256Hex: (s: string) => Promise<string>;
  /** Runs the existing complete-and-send-report route so the report logic stays in one place. */
  completeLesson: (lessonId: string, body: Record<string, unknown>) => Promise<Response>;
  /**
   * The child's one coin ledger (home world, shared with solo orders). Lesson stars go in as stars × COINS_PER_STAR,
   * once per utterance; `coins_total` is its balance. Absent only in unit setups without worlds (then the old sum).
   */
  coins?: {
    credit: (playerId: string, delta: number, ref: string, nowMs: number) => number;
    balance: (playerId: string) => number;
  };
  /**
   * The child's things for a trade with the teacher (lesson-trade.ts, home world items): what can be handed over, and
   * one atomic move. Absent in unit setups without worlds: trades answer 503 there.
   */
  trades?: {
    owned: (playerId: string) => Array<{ item_id: string; item_key: string; location: string }>;
    apply: (p: { playerId: string; lessonId: string; tradeId: string; giveItemId: string | null; getKey: string | null; nowMs: number }) =>
      | { ok: true; got_item_id: string | null; got_location: 'bag' | 'chest' | null; gave_key: string | null }
      | { ok: false; reason: string };
  };
  /** The child's own world look (my-world.ts): the teacher's 3D page shows the child's world as the child sees it (R2588). */
  worldLook?: (playerId: string) => WorldSetup | null;
  /** Voice clips (voice.ts offerVoiceUpload): an upload token for a speech turn with voice_store on, else null. */
  offerVoiceUpload?: (p: { playerId: string; utteranceId: string; source: string; nowMs: number }) => Promise<VoiceUploadOfferLike | null>;
}

export interface VoiceUploadOfferLike {
  token: string;
  max_bytes: number;
  expires_at: number;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Resolves a student bearer token to its one lesson and player (also used by the solo /v1/converse/score path). */
export async function studentFromRequest(
  d: Pick<LessonModeDeps, 'sql' | 'sha256Hex' | 'nowMs'>,
  req: Request
): Promise<{ lesson_id: string; player_id: string } | null> {
  const h = req.headers.get('authorization') ?? '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (token.length < 32) return null;
  return (
    d.sql.get<{ lesson_id: string; player_id: string }>(
      'select lesson_id, player_id from student_tokens where token_hash = ? and expires_at > ?',
      [await d.sha256Hex(token), d.nowMs()]
    ) ?? null
  );
}

export function makeJoinCode(bytes: Uint8Array): string {
  // 6 digits from 4 random bytes (bias < 0.03%)
  const n = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
  return String(n % 1_000_000).padStart(6, '0');
}

const wordsOf = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

/** Free talk has no single right sentence: length is the signal (docs/07 free utterances). */
export function scoreFreeTalk(transcript: string): { pass: boolean; score: number; stars: 0 | 1 | 2 | 3 } {
  const w = wordsOf(transcript);
  if (w < 3) return { pass: false, score: Math.min(1, w / 12), stars: 0 };
  return { pass: true, score: Math.min(1, w / 12), stars: w >= 12 ? 3 : w >= 6 ? 2 : 1 };
}

type FeedbackInput = {
  pass: boolean;
  stars: number;
  chosen: number;
  capped: boolean;
  mode: string;
  coreMissed?: boolean;
  typedCapped?: boolean;
  /** This goal already passed in the stage with these stars: nothing new earned (lesson-stars.ts). */
  repeat?: boolean;
};
type FeedbackKey = 'repeat' | 'coreMissed' | 'retry' | 'typedCapped' | 'capped' | 'freeLong' | 'freeMore' | 'perfect' | 'passedTryUp' | 'passed';
function feedbackKey(r: FeedbackInput): FeedbackKey {
  if (!r.pass && r.coreMissed) return 'coreMissed';
  if (!r.pass) return 'retry';
  if (r.repeat) return 'repeat';
  if (r.typedCapped) return 'typedCapped';
  if (r.capped) return 'capped';
  if (r.mode === 'free') return r.stars >= 3 ? 'freeLong' : 'freeMore';
  if (r.stars >= 3) return 'perfect';
  return r.stars >= r.chosen ? 'passedTryUp' : 'passed';
}
/** The Korean line (the help line; the web join page and older clients show it). */
export const FEEDBACK_KO: Readonly<Record<FeedbackKey, string>> = {
  repeat: '그 말은 벌써 별을 받았어요! 이번엔 새로운 말을 해 볼까요?',
  coreMissed: '내용은 좋아요! so that · because 같은 연결어를 넣어서 한 번 더 말해 볼까요?',
  retry: '거의 다 왔어요! 화면의 문장을 보면서 한 번 더 천천히 말해 볼까요?',
  typedCapped: '좋아요! 다음엔 목소리로 말해 보면 별 3개까지 받을 수 있어요.',
  capped: '좋아요! so that · because 같은 연결어까지 넣으면 별 3개예요.',
  freeLong: '와, 길게 잘 말했어요! 별 3개!',
  freeMore: '잘했어요! 조금 더 길게 이어 말하면 별이 늘어나요.',
  perfect: '완벽해요! 별 3개!',
  passedTryUp: '통과! 다음엔 한 단계 위 문장에 도전해 볼까요?',
  passed: '통과했어요!'
};
/** The same line in the language the child learns (Dan 11-16: the world speaks it; Korean only as the help line). */
export const FEEDBACK_EN: Readonly<Record<FeedbackKey, string>> = {
  repeat: 'You already got stars for that! Now say something new.',
  coreMissed: 'Nice idea! Add "so that" or "because" and say it again.',
  retry: 'Almost! Look at the sentence and say it again slowly.',
  typedCapped: 'Good! Say it with your voice next time for 3 stars.',
  capped: 'Good! Add "so that" or "because" for 3 stars.',
  freeLong: 'Wow, a long answer! 3 stars!',
  freeMore: 'Nice! Say a little more to get more stars.',
  perfect: 'Perfect! 3 stars!',
  passedTryUp: 'You passed! Next time, try a harder sentence.',
  passed: 'You passed!'
};
export function feedbackKo(r: FeedbackInput): string {
  return FEEDBACK_KO[feedbackKey(r)];
}
export function feedbackEn(r: FeedbackInput): string {
  return FEEDBACK_EN[feedbackKey(r)];
}
/** Both lines of one answer from one key choice. */
function feedbackOf(r: FeedbackInput): { feedback_ko: string; feedback_en: string } {
  const k = feedbackKey(r);
  return { feedback_ko: FEEDBACK_KO[k], feedback_en: FEEDBACK_EN[k] };
}
/** An answer stored before feedback_en existed: the English line found from its Korean one (review #121). */
export function feedbackEnFromKo(ko: unknown): string | undefined {
  const k = (Object.keys(FEEDBACK_KO) as FeedbackKey[]).find((x) => FEEDBACK_KO[x] === ko);
  return k ? FEEDBACK_EN[k] : undefined;
}

const StartSchema = z
  .object({ player_id: z.string().min(1).max(64), plan_id: z.string().max(64).optional(), presence: z.boolean().optional() })
  .strict();
/**
 * source: 'console' = the /director heartbeat, 'panel' = the 1PC teacher panel on the child's screen. After "선생님 나가기"
 * (presence/leave, from the panel or the console) no beat counts until the teacher comes back on purpose: resume, sent
 * by the console's "다시 수업하기" or by the panel's first beat after its lock number. Otherwise whichever side was left
 * open on the same PC would undo the leave within 15 s. Only panel beats set the panel state; a console resume sets it
 * back to 'open' (no panel folded away any more).
 */
const PresenceSchema = z
  .object({
    panel: z.enum(['open', 'closed']).default('open'),
    // 'world' = the teacher's own 3D page in the lesson (/world/?teach=, TeacherBar): the teacher holds the stages then
    source: z.enum(['console', 'panel', 'world']).default('console'),
    resume: z.boolean().optional(),
    // The name alone ("김민지", no "선생님"), typed on the console; the child sees teacherLabel(name). Blank (or only the
    // title) clears it. Typed name > the signed-in account's name > "선생님" (review #80).
    name: z
      .string()
      .max(64)
      .refine((v) => isBlankTeacherName(v) || normalizeTeacherName(v) !== null, 'invalid_name')
      .optional()
  })
  .strict();
/** Blank, or only the title typed: clears the typed name (back to the account name or "선생님"). */
function isBlankTeacherName(v: string): boolean {
  return v.replace(/선생님/g, '').trim() === '';
}
const PanelPinSchema = z.object({ pin: z.string().regex(/^\d{4,6}$/) }).strict();
const StageSchema = z
  .object({
    stage_id: z.string().min(1).max(64),
    targets: z.array(z.string().min(1).max(200)).max(6),
    // the console's own-sentence push (Dan 11-19): change the sentences of the running stage only; when the stage has
    // moved on meanwhile (auto move, another tab) answer 409 stage_moved instead of sending the child back
    only_if_stage: z.boolean().optional()
  })
  .strict();
const StageDoneSchema = z.object({ stage_id: z.string().min(1).max(64) }).strict();
const PinSchema = z
  .object({
    kind: z.enum(['expression', 'coaching', 'highlight']),
    at_ms: z.number().int().min(0),
    note: z.string().max(300).default('')
  })
  .strict();
const EndSchema = z
  .object({
    teacher_comment: z.string().max(400).default(''),
    next_lesson_at: z.string().max(60).default(''),
    // An auto-closed lesson's report goes to the guardian only with this (the teacher confirmed it on the console).
    send: z.boolean().optional()
  })
  .strict();
const SweepSchema = z.object({ dry_run: z.boolean().default(false) }).strict();
const MarkTestSchema = z.object({ note: z.string().trim().min(1).max(200), dry_run: z.boolean().default(false) }).strict();
const NpcIdSchema = z.enum(LESSON_NPCS.map((n) => n.id) as [string, ...string[]]);
// 'teacher' = the teacher in person (the avatar in the child's world, R325): no possession, the line is the teacher's
const NpcSaySchema = z
  .object({ npc_id: z.union([NpcIdSchema, z.literal(TEACHER_SPEAKER_ID)]), text: z.string().trim().min(1).max(200) })
  .strict();
const STOCK_KEYS = TEACHER_STOCK.map((x) => x.key) as [string, ...string[]];
const SkipSchema = z
  .object({
    client_id: z.string().regex(UTTERANCE_CLIENT_ID_RE),
    stage_id: z.string().min(1).max(64),
    kind: z.enum(['follow_up', 'close']),
    question: z.string().max(300).default(''),
    tried: z.boolean().default(false)
  })
  .strict();
const GiveSchema = z.object({ item_key: z.enum(STOCK_KEYS), client_id: z.string().regex(UTTERANCE_CLIENT_ID_RE) }).strict();
const TradeSchema = z
  .object({
    client_id: z.string().regex(UTTERANCE_CLIENT_ID_RE),
    get_key: z.enum(STOCK_KEYS).nullable().default(null),
    give_item_id: z.string().min(1).max(200).nullable().default(null),
    // '' = the child's own words (R326 ⑫): the server finds the trade sentence they carry
    target_text: z.string().max(200).default(''),
    // the dialog window (one trade per window): saying it again for more stars in the same window moves nothing again
    window_id: z.string().regex(UTTERANCE_CLIENT_ID_RE).optional(),
    transcript: z.string().min(1).max(1000),
    chosen_stars: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
    hint_level: z.enum(['full', 'keyword', 'initial', 'picture', 'none']).default('full'),
    latency_ms: z.number().int().min(0).max(600_000).default(0),
    dur_ms: z.number().int().min(0).max(600_000).default(0),
    stt_source: z.enum(['browser', 'keyboard', 'board', 'device', 'workers_ai']).default('browser'),
    confidence: z.number().min(0).max(1).default(1)
  })
  .strict();
const PossessSchema = z.object({ npc_id: NpcIdSchema.nullable() }).strict();
const DIRECTOR_EVENT_KINDS = LESSON_DIRECTOR_EVENTS.map((e) => e.kind) as [DirectorEventKind, ...DirectorEventKind[]];
const EventSchema = z.object({ kind: z.enum(DIRECTOR_EVENT_KINDS), detail: z.string().max(200).default('') }).strict();
const JoinSchema = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();
const UtteranceSchema = z
  .object({
    target_text: z.string().max(200).default(''),
    transcript: z.string().min(1).max(1000),
    chosen_stars: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
    hint_level: z.enum(['full', 'keyword', 'initial', 'picture', 'none']).default('full'),
    latency_ms: z.number().int().min(0).max(600_000).default(0),
    dur_ms: z.number().int().min(0).max(600_000).default(0),
    stt_source: z.enum(['browser', 'keyboard', 'board', 'device', 'workers_ai']).default('browser'),
    confidence: z.number().min(0).max(1).default(1),
    // Disconnect recovery (packages/content lesson-outbox): one id per answer, so a resend is the same answer; the stage
    // the child answered in (an answer queued offline may arrive after the teacher moved on). It is stored at arrival
    // time: the console feed reads rows newer than its last look, and a back-dated row would never reach it.
    client_id: z.string().regex(UTTERANCE_CLIENT_ID_RE).optional(),
    stage_id: z.string().max(64).optional()
  })
  .strict();

function kstDay(ms: number): string {
  return new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10);
}
function kstDayStartMs(day: string): number {
  return Date.parse(`${day}T00:00:00+09:00`);
}

/**
 * Every minute from the start to now (or the end), silent minutes included, so the chart shows gaps. `complete`
 * says whether the last minute is over (a running lesson's current minute is not yet a silent minute).
 * Shared by the director feed and the operator CSV export (export-csv.ts).
 */
export function lessonMinutes(
  d: Pick<LessonModeDeps, 'sql' | 'db' | 'nowMs'>,
  id: string,
  endingAt?: number
): { minutes: LessonMinuteInput[]; complete: number } {
  const l = d.sql.get<{ started_at: number; ended_at: number | null }>('select started_at, ended_at from lessons where id = ?', [id]);
  if (!l) return { minutes: [], complete: 0 };
  const stored = new Map(d.db.listLessonMinutes(id).map((m) => [m.minute, m]));
  const stages = d.sql.all<{ at: number; stage_id: string }>(
    'select at, stage_id from lesson_stage_log where lesson_id = ? order by at, id',
    [id]
  );
  const endAt = l.ended_at ?? endingAt ?? d.nowMs();
  const elapsed = Math.max(0, endAt - l.started_at);
  const last = Math.min(LESSON_MINUTES_MAX - 1, Math.floor(elapsed / 60_000));
  const out: LessonMinuteInput[] = [];
  let si = 0;
  let stage =
    stages[0]?.stage_id ??
    d.sql.get<{ stage_id: string }>('select stage_id from lesson_state where lesson_id = ?', [id])?.stage_id ??
    'lesson';
  for (let m = 0; m <= last; m++) {
    const minuteEnd = l.started_at + (m + 1) * 60_000 - 1;
    while (si < stages.length && stages[si]!.at <= minuteEnd) stage = stages[si++]!.stage_id;
    out.push(stored.get(m) ?? { lesson_id: id, minute: m, student_ms: 0, teacher_ms: 0, exchanges: 0, activity: stage });
  }
  const complete = l.ended_at || endingAt ? out.length : Math.min(out.length, Math.floor(elapsed / 60_000));
  return { minutes: out, complete };
}

export function buildLessonModeApp(
  d: LessonModeDeps
): Hono & { sweepIdleLessons: (now: number, origin: string | null, dryRun?: boolean) => IdleSweepResult } {
  d.sql.exec(LESSON_MODE_SCHEMA);
  // lesson_presence predates the mic column: add it once on an existing database.
  if (!d.sql.all<{ name: string }>('pragma table_info(lesson_presence)').some((col) => col.name === 'mic')) {
    d.sql.exec('alter table lesson_presence add column mic text');
  }
  const teacherCols = d.sql.all<{ name: string }>('pragma table_info(lesson_teacher)').map((col) => col.name);
  if (!teacherCols.includes('left_at')) d.sql.exec('alter table lesson_teacher add column left_at integer');
  if (!teacherCols.includes('account_name')) d.sql.exec('alter table lesson_teacher add column account_name text');
  // Kept from PR 140 (a console's beat after the 1PC leave); no longer written: a console only open is not activity.
  if (!teacherCols.includes('console_seen_at')) d.sql.exec('alter table lesson_teacher add column console_seen_at integer');
  // The teacher's 3D page beat (source 'world', R325): while it is fresh the teacher holds the stages (TEACHER_WORLD_HOLD).
  if (!teacherCols.includes('world_at')) d.sql.exec('alter table lesson_teacher add column world_at integer');
  const presenceCols = d.sql.all<{ name: string }>('pragma table_info(lesson_presence)').map((col) => col.name);
  if (!presenceCols.includes('mic_issue')) d.sql.exec('alter table lesson_presence add column mic_issue text');
  if (!presenceCols.includes('mic_turns')) d.sql.exec('alter table lesson_presence add column mic_turns text');
  // Who moved the stage: null = the teacher (or the start), 'auto:<why>' = the auto-advance (StageAdvanceWhy).
  if (!d.sql.all<{ name: string }>('pragma table_info(lesson_stage_log)').some((col) => col.name === 'source')) {
    d.sql.exec('alter table lesson_stage_log add column source text');
  }
  // The child's time in the running stage (LESSON_CHILD_GAP_MS); a new stage row (insert or replace) starts at 0.
  const stateCols = d.sql.all<{ name: string }>('pragma table_info(lesson_state)').map((col) => col.name);
  if (!stateCols.includes('child_ms')) d.sql.exec('alter table lesson_state add column child_ms integer not null default 0');
  if (!stateCols.includes('child_beat_at')) d.sql.exec('alter table lesson_state add column child_beat_at integer');
  if (!d.sql.all<{ name: string }>('pragma table_info(lesson_auto_close)').some((col) => col.name === 'empty')) {
    d.sql.exec('alter table lesson_auto_close add column empty integer not null default 0');
  }
  const app = new Hono();
  // Hub cards for the teacher (after-lesson summary, student's daily record): an outbox the spine side pulls.
  mountOpsCardRoutes(app, d);

  const lessonRow = (id: string) =>
    d.sql.get<{ id: string; player_id: string; started_at: number; ended_at: number | null; plan: string }>(
      'select id, player_id, started_at, ended_at, plan from lessons where id = ?',
      [id]
    );
  /** The signed-in account's name alone (same join as the teacher sign-in, #87), or null: no session, no tables yet. */
  const sessionNameOf = (opSession: string | null): string | null => {
    if (!opSession) return null;
    try {
      // operator-login.ts: the session's label is the device ("Chrome on Windows"); the name is the Google account's.
      const r = d.sql.get<{ name: string | null }>(
        'select o.name as name from operator_sessions s join operators o on o.id = s.operator_id where s.id = ?',
        [opSession]
      );
      return normalizeTeacherName(r?.name);
    } catch {
      return null; /* no operator tables (a platform without Google sign-in) */
    }
  };
  /** panel null = keep the panel state (console beats); a beat always clears an earlier leave. */
  /** typedName undefined = this beat says nothing about the name (1PC panel, an older console): keep it; blank clears. */
  const beat = (lessonId: string, now: number, panel: 'open' | 'closed' | null, opSession: string | null, typedName?: string) => {
    const typed = typedName === undefined ? undefined : normalizeTeacherName(typedName);
    const prev = d.sql.get<{ last_beat_at: number; present_since: number }>(
      'select last_beat_at, present_since from lesson_teacher where lesson_id = ?',
      [lessonId]
    );
    // A gap longer than the present window starts a new stretch of presence.
    const since = prev && now - prev.last_beat_at <= TEACHER_PRESENT_MS ? prev.present_since : now;
    d.sql.run(
      `insert into lesson_teacher (lesson_id, first_beat_at, last_beat_at, present_since, panel, op_session, name, account_name, left_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, null)
       on conflict(lesson_id) do update set last_beat_at = excluded.last_beat_at, present_since = excluded.present_since,
         panel = coalesce(?, lesson_teacher.panel), op_session = coalesce(excluded.op_session, lesson_teacher.op_session),
         name = case when ? then excluded.name else lesson_teacher.name end,
         account_name = coalesce(excluded.account_name, lesson_teacher.account_name), left_at = null`,
      [lessonId, now, now, since, panel ?? 'open', opSession, typed ?? null, sessionNameOf(opSession), panel, typed === undefined ? 0 : 1]
    );
  };
  const teacherOf = (lessonId: string, now: number): TeacherPresence => {
    const l = lessonRow(lessonId);
    if (!l || l.ended_at) return { present: false, name: null, since: null, tracked: true, panel: null };
    const t = d.sql.get<{ last_beat_at: number; present_since: number; panel: string; name: string | null; account_name: string | null }>(
      'select last_beat_at, present_since, panel, name, account_name from lesson_teacher where lesson_id = ?',
      [lessonId]
    );
    // name is the name alone or null; the child's screen shows teacherLabel(name) ("선생님" for null).
    if (!t) return { present: true, name: null, since: l.started_at, tracked: false, panel: null };
    const present = now - t.last_beat_at <= TEACHER_PRESENT_MS;
    return {
      present,
      name: present ? (t.name ?? t.account_name ?? null) : null,
      since: present ? t.present_since : null,
      tracked: true,
      panel: present ? (t.panel === 'closed' ? 'closed' : 'open') : null
    };
  };
  /** The teacher's own 3D page beat within TEACHER_PRESENT_MS (and no leave since): the teacher walks with the child. */
  const teacherInWorld = (lessonId: string, now: number): boolean => {
    const t = d.sql.get<{ world_at: number | null; left_at: number | null }>('select world_at, left_at from lesson_teacher where lesson_id = ?', [lessonId]);
    return Boolean(t?.world_at && now - t.world_at <= TEACHER_PRESENT_MS && (t.left_at === null || t.left_at < t.world_at));
  };
  const stateOf = (id: string) => {
    const s = d.sql.get<{ plan_id: string; stage_id: string; targets: string }>(
      'select plan_id, stage_id, targets from lesson_state where lesson_id = ?',
      [id]
    );
    return s ? { plan_id: s.plan_id, stage_id: s.stage_id, targets: JSON.parse(s.targets) as string[] } : null;
  };
  /**
   * R326 ⑫: own words against the stage's sentences (those on screen first, then the plan's): the highest-star sentence
   * the words pass, scored with no hint (the child picked nothing). Null when none passes.
   */
  const missionMatch = (
    stage: LessonPlan['stages'][number],
    shown: readonly string[],
    transcript: string,
    level: 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6'
  ): { text: string; stars: number; score: number } | null => {
    const known = new Map(stage.targets.map((t) => [t.text, t] as const));
    const list = [...new Set([...shown, ...stage.targets.map((t) => t.text)])].map((text, i) => ({
      text,
      stars: (known.get(text)?.stars ?? Math.min(3, i + 1)) as 1 | 2 | 3,
      hintTags: known.get(text)?.hintTags
    }));
    list.sort((a, b) => b.stars - a.stars);
    for (const t of list) {
      const r = scoreUtterance({ targetText: t.text, spokenTranscript: transcript, level, hintLevel: 'none', stars: t.stars, hintTags: t.hintTags });
      if (r.pass) return { text: t.text, stars: Math.min(t.stars, r.starCap), score: r.score };
    }
    return null;
  };
  const planStage = (plan: LessonPlan, stageId: string) => plan.stages.find((s) => s.id === stageId);
  const possessedOf = (id: string) =>
    d.sql.get<{ possessed_npc_id: string | null }>('select possessed_npc_id from lesson_director where lesson_id = ?', [id])
      ?.possessed_npc_id ?? null;
  const setPossessed = (id: string, npcId: string | null) =>
    d.sql.run('insert or replace into lesson_director (lesson_id, possessed_npc_id, updated_at) values (?, ?, ?)', [
      id,
      npcId,
      d.nowMs()
    ]);
  const logStage = (id: string, stageId: string, at: number, source: string | null = null) =>
    d.sql.run('insert into lesson_stage_log (lesson_id, at, stage_id, source) values (?, ?, ?, ?)', [id, at, stageId, source]);
  /** When the running stage began (its newest log row), else the lesson's start. */
  const stageEnteredAt = (id: string, stageId: string, startedAt: number) =>
    d.sql.get<{ at: number }>('select at from lesson_stage_log where lesson_id = ? and stage_id = ? order by at desc, id desc limit 1', [
      id,
      stageId
    ])?.at ?? startedAt;
  /** The child's screen polled: its time in the running stage grows by the gap since the last poll (LESSON_CHILD_GAP_MS). */
  const childTick = (id: string, now: number) =>
    d.sql.run(
      `update lesson_state set child_ms = child_ms + case when child_beat_at is not null and ? - child_beat_at between 0 and ?
         then ? - child_beat_at else 0 end, child_beat_at = ? where lesson_id = ?`,
      [now, LESSON_CHILD_GAP_MS, now, now, id]
    );
  const childMsOf = (id: string) => Number(d.sql.get<{ ms: number }>('select child_ms as ms from lesson_state where lesson_id = ?', [id])?.ms ?? 0);
  /**
   * Move the running stage on when it is done (LESSON_AUTO_ADVANCE_PASSES). `done` is the child's dialog saying the
   * follow-ups are over for `doneStageId`; without it only the passes and the planned minutes count.
   */
  const autoAdvance = (id: string, now: number, done?: { stageId: string }): { from: string; to: string; why: StageAdvanceWhy } | null => {
    const r = stageReady(id, now, done);
    if (!r) return null;
    // the teacher walks with the child in the world: the planned minutes wait for the teacher (stage_hold.ready tells
    // the teacher it is time). What the child SAYS still moves the stage (R2861①, Dan 11-23: with Dan in the world the
    // child's talk never went on to the next stage — the hold swallowed every speech advance).
    if (TEACHER_WORLD_HOLD && r.why === 'time' && teacherInWorld(id, now)) return null;
    const targets = r.next.targets.map((t) => t.text);
    d.sql.run('update lesson_state set stage_id = ?, targets = ?, updated_at = ?, child_ms = 0 where lesson_id = ?', [
      r.next.id,
      JSON.stringify(targets),
      now,
      id
    ]);
    logStage(id, r.next.id, now, `auto:${r.why}`);
    return { from: r.from, to: r.next.id, why: r.why };
  };
  /** The child's tries in a stage since it began (R326: the planned minutes need one). */
  const spokeIn = (id: string, stageId: string, since: number) =>
    Number(d.sql.get<{ n: number }>('select count(*) as n from utterances where session_id = ? and ctx = ? and created_at >= ?', [id, stageId, since])?.n ?? 0);
  /** R326: what the child skipped in this lesson (follow-up skips, windows closed with nothing said), for the console. */
  const skipsOf = (id: string, stageId: string | null) => {
    const all = d.sql.all<{ at: number; stage_id: string; kind: string; tried: number; question: string }>(
      'select at, stage_id, kind, tried, question from lesson_skips where lesson_id = ? order by at desc',
      [id]
    );
    const untried = all.filter((r) => !r.tried).length;
    const here = stageId ? all.filter((r) => r.stage_id === stageId) : [];
    return {
      total: all.length,
      untried,
      stage: here.length,
      stage_untried: here.filter((r) => !r.tried).length,
      // R326 "skip 남용": three skips without a try in one stage, or five in the lesson
      heavy: here.filter((r) => !r.tried).length >= LESSON_SKIP_HEAVY_STAGE || untried >= LESSON_SKIP_HEAVY_LESSON,
      recent: all.slice(0, 8).map((r) => ({ at: r.at, stage_id: r.stage_id, kind: r.kind, tried: r.tried === 1, question: r.question }))
    };
  };
  /** Whether the running stage is done by the auto-advance rules (docs/18 §9), and the stage after it. Reads only. */
  const stageReady = (id: string, now: number, done?: { stageId: string }): { from: string; next: LessonPlan['stages'][number]; why: StageAdvanceWhy } | null => {
    void now;
    const l = lessonRow(id);
    const st = stateOf(id);
    if (!l || l.ended_at || !st) return null;
    const plan = getLessonPlan(st.plan_id);
    const i = plan.stages.findIndex((s) => s.id === st.stage_id);
    const stage = plan.stages[i];
    const next = plan.stages[i + 1];
    if (!stage || !next) return null;
    const entered = stageEnteredAt(id, stage.id, l.started_at);
    // the latest sentences on screen (start, auto move, the teacher's push): passes and follow-up answers count from here
    const shownAt = Number(d.sql.get<{ at: number }>('select updated_at as at from lesson_state where lesson_id = ?', [id])?.at ?? 0);
    let why: StageAdvanceWhy | null = null;
    // The dialog's "done" counts only when the child answered at least one follow-up: the opening line and one more
    // passed answer in this stage (skipping every follow-up also ends the dialog, PR 146 review).
    const answered = () =>
      Number(
        d.sql.get<{ n: number }>('select count(*) as n from utterances where session_id = ? and ctx = ? and stars > 0 and created_at >= ?', [
          id,
          stage.id,
          Math.max(entered, shownAt)
        ])?.n ?? 0
      );
    if (done && done.stageId === stage.id && answered() >= LESSON_FOLLOWUPS_MIN_ANSWERS) why = 'followups';
    else {
      // what the child can say now (the teacher may have pushed fewer sentences than the plan has)
      const offered = st.targets.length || stage.targets.length;
      const need = Math.max(1, Math.min(offered, LESSON_AUTO_ADVANCE_PASSES));
      // Passes count from the latest sentences on screen: lesson_state.updated_at moves on the start, an auto move and
      // the teacher's push. A teacher who puts their own sentence on the same stage (console 「학생 화면에 내 문장
      // 띄우기」, Dan 11-19) must not see it swept off by the child's passes from before it (one sentence → need 1).
      const passed = Number(
        d.sql.get<{ n: number }>(
          'select count(distinct target_text) as n from utterances where session_id = ? and ctx = ? and stars > 0 and length(target_text) > 0 and created_at >= ?',
          [id, stage.id, Math.max(entered, shownAt)]
        )?.n ?? 0
      );
      // R2861①: own-words talk (no sentence matched, target_text '') counts too; a free stage (nothing offered) needs
      // LESSON_AUTO_ADVANCE_PASSES of it.
      const freePassed = Number(
        d.sql.get<{ n: number }>(
          'select count(*) as n from utterances where session_id = ? and ctx = ? and stars > 0 and length(target_text) = 0 and created_at >= ?',
          [id, stage.id, Math.max(entered, shownAt)]
        )?.n ?? 0
      );
      const needAny = offered > 0 ? need : LESSON_AUTO_ADVANCE_PASSES;
      if (offered > 0 && passed >= need) why = 'passes';
      else if (freePassed > 0 && passed + freePassed >= needAny) why = 'free';
      else if (spokeIn(id, stage.id, Math.max(entered, shownAt)) >= LESSON_AUTO_ADVANCE_TRIES) why = 'tries';
      // R326 (Dan 11-19 "skip 만 눌러 넘어감"): the planned minutes move a stage on only when the child said something in
      // it (any try, scored or not). A child who only skips waits for the teacher's 다음 단계 (the console says so).
      else if (stage.minutes > 0 && childMsOf(id) >= stage.minutes * 60_000 && spokeIn(id, stage.id, entered) > 0) why = 'time';
    }
    if (!why) return null;
    return { from: stage.id, next, why };
  };
  const stageAt = (id: string, at: number) =>
    d.sql.get<{ stage_id: string }>(
      'select stage_id from lesson_stage_log where lesson_id = ? and at <= ? order by at desc, id desc limit 1',
      [id, at]
    )?.stage_id ??
    stateOf(id)?.stage_id ??
    'lesson';
  /** Targets as dialog offers (docs/19 §3): plan sentences keep their stars and core tags; a sentence the teacher
   * typed gets stars by its place in the list. */
  const offersOf = (plan: LessonPlan, targets: readonly string[]) =>
    targets.map((text, i) => {
      const t = plan.stages.flatMap((x) => x.targets).find((x) => x.text === text);
      return t
        ? { stars: t.stars, text: t.text, hintTags: t.hintTags }
        : { stars: Math.min(3, i + 1) as 1 | 2 | 3, text, hintTags: [] as string[] };
    });

  /**
   * Per-minute progress (WP-304 LessonDO.recordMinute): rebuilt from what is stored for that minute, so a retry or
   * an out-of-order write converges on the same row.
   */
  const recordMinuteAt = (id: string, at: number) => {
    const l = lessonRow(id);
    if (!l || at < l.started_at) return;
    const minute = Math.floor((at - l.started_at) / 60_000);
    if (minute >= LESSON_MINUTES_MAX) return;
    const from = l.started_at + minute * 60_000;
    const to = from + 60_000;
    const st = d.sql.get<{ n: number; ms: number }>(
      `select count(*) as n, coalesce(sum(case when dur_ms > 0 then dur_ms else words * ${STUDENT_MS_PER_WORD} end), 0) as ms
       from utterances where session_id = ? and created_at >= ? and created_at < ?`,
      [id, from, to]
    );
    const lines = d.sql.all<{ text: string }>(
      "select text from lesson_live where lesson_id = ? and type = 'line' and at >= ? and at < ?",
      [id, from, to]
    );
    const teacherMs = lines.reduce((a, x) => a + wordsOf(x.text) * TEACHER_MS_PER_WORD, 0);
    new LessonDO(id, d.db, l.player_id, 'lesson-mode', l.started_at).recordMinute({
      minute,
      studentMs: Number(st?.ms ?? 0),
      teacherMs,
      exchanges: Number(st?.n ?? 0),
      activity: stageAt(id, to - 1)
    });
  };

  /** Every minute of the lesson (see lessonMinutes; the CSV export reads the same table). */
  const minutesOf = (id: string, endingAt?: number) => lessonMinutes(d, id, endingAt);

  const lessonUtterances = (id: string): UtteranceMetricInput[] =>
    d.sql
      .all<Record<string, unknown>>('select * from utterances where session_id = ? order by created_at', [id])
      .map((u) => ({ ...u, lesson_id: id }) as unknown as UtteranceMetricInput);

  /** Talk balance of this lesson only (computeLessonMetrics over this lesson's finished minutes and utterances). */
  const progressOf = (id: string, mins = minutesOf(id)) => {
    const m = computeLessonMetrics(id, mins.minutes.slice(0, Math.max(mins.complete, 0)).concat(
      // the running minute still counts its talk, just not as silence
      mins.minutes.slice(mins.complete).filter((x) => x.student_ms > 0 || x.exchanges > 0)
    ), lessonUtterances(id));
    return {
      student_ms: m.student_ms,
      teacher_ms: m.teacher_ms,
      student_talk_ratio: m.student_talk_ratio,
      exchanges: m.exchanges,
      long_silence_minutes: m.long_silence_minutes,
      mode_breakdown: m.mode_breakdown
    };
  };

  /** The lesson plan's target sentences (with core-pattern tags): what a pinned fragment can grow into. */
  const planTargetsOf = (id: string) =>
    getLessonPlan(d.sql.get<{ plan: string }>('select plan from lessons where id = ?', [id])?.plan || undefined).stages.flatMap(
      (s) => s.targets
    );

  /** F1/F2 pin windows (docs/10 §2): 30 s either side of each pin over the student's and the teacher's lines. */
  const pinWindowsOf = (id: string) => {
    const l = lessonRow(id);
    if (!l) return [];
    const transcript: BookmarkTranscriptLine[] = [
      ...d.sql
        .all<{ at: number; text: string }>(
          'select created_at as at, final_text as text from utterances where session_id = ? order by created_at',
          [id]
        )
        .map((u) => ({ at_ms: u.at - l.started_at, speaker: 'student' as const, text: u.text })),
      ...d.sql
        .all<{ at: number; text: string }>("select at, text from lesson_live where lesson_id = ? and type = 'line' order by seq", [id])
        .map((x) => ({ at_ms: x.at - l.started_at, speaker: 'teacher' as const, text: x.text }))
    ];
    const pins = d.sql.all<{ id: string; kind: string; at_ms: number; note: string }>(
      'select id, kind, at_ms, note from pins where lesson_id = ? order by at_ms',
      [id]
    );
    const windows = extractBookmarkWindows(
      pins.map((p) => ({ kind: p.kind === 'expression' ? ('expression' as const) : ('coaching' as const), at_ms: p.at_ms })),
      transcript,
      undefined,
      planTargetsOf(id)
    );
    return pins.map((p, i) => {
      const w = windows[i]!;
      return {
        pin_id: p.id,
        kind: p.kind,
        note: p.note,
        at_ms: p.at_ms,
        window_start_ms: w.window_start_ms,
        window_end_ms: w.window_end_ms,
        lines: w.lines,
        candidate_expressions: w.candidate_expressions
      };
    });
  };

  type LiveRow = { seq: number; id: string; at: number; type: string; npc_id: string | null; kind: string | null; text: string };
  const splitLive = (rows: LiveRow[]) => ({
    npc_lines: rows.filter((r) => r.type === 'line').map((r) => ({ id: r.id, seq: r.seq, at: r.at, npc_id: r.npc_id ?? '', text: r.text })),
    events: rows.filter((r) => r.type === 'event').map((r) => ({ id: r.id, seq: r.seq, at: r.at, kind: r.kind ?? '', detail: r.text })),
    // things the teacher handed over (R325): the child's world puts each in hand once (the bag itself is the server's)
    gifts: rows.filter((r) => r.type === 'gift').map((r) => ({ id: r.id, seq: r.seq, at: r.at, item_key: r.kind ?? '', location: r.text || 'bag' }))
  });
  const maxSeq = (id: string) =>
    Number(d.sql.get<{ s: number | null }>('select max(seq) as s from lesson_live where lesson_id = ?', [id])?.s ?? 0);
  /**
   * NPC lines and events for a polling student (docs/19 §4). The cursor is the row sequence, never a clock, so two
   * rows written in the same millisecond are both delivered once. Without a cursor (first poll, reload) only lines of
   * the last 20 s are shown and no event is replayed; a client back from a long pause skips rows older than 2 min.
   */
  const liveForStudent = (id: string, rawCursor: string | undefined, now: number) => {
    const cursor = Number(rawCursor ?? '');
    if (!Number.isFinite(cursor) || rawCursor === undefined || rawCursor === '' || cursor < 0) {
      const rows = d.sql.all<LiveRow>(
        "select * from lesson_live where lesson_id = ? and type = 'line' and at > ? order by seq desc limit ?",
        [id, now - LESSON_LIVE_FRESH_MS, LESSON_LIVE_MAX_ITEMS]
      );
      return { ...splitLive(rows.reverse()), cursor: maxSeq(id) };
    }
    const rows = d.sql.all<LiveRow>('select * from lesson_live where lesson_id = ? and seq > ? order by seq limit ?', [
      id,
      cursor,
      LESSON_LIVE_MAX_ITEMS
    ]);
    const next = rows.length ? rows[rows.length - 1]!.seq : cursor;
    return { ...splitLive(rows.filter((r) => r.at >= now - LESSON_LIVE_MAX_BACKLOG_MS)), cursor: next };
  };
  const insertLive = (row: { id: string; lessonId: string; at: number; type: 'line' | 'event' | 'gift'; npcId?: string; kind?: string; text: string }) =>
    d.sql.run('insert into lesson_live (id, lesson_id, at, type, npc_id, kind, text) values (?, ?, ?, ?, ?, ?, ?)', [
      row.id,
      row.lessonId,
      row.at,
      row.type,
      row.npcId ?? null,
      row.kind ?? null,
      row.text
    ]);

  /* ---------- abandoned lessons (see LESSON_IDLE_CLOSE_MS) ---------- */

  /**
   * F2 pins become lesson-born expressions (WP-310 transfer tracking): the teacher's note, else the top candidate, as
   * a whole unit ("Can I have" -> the child's "Can I have a warm honey tea?"); fragments nothing explains are dropped.
   * Insert-or-ignore by pin id, so the auto-close and the teacher's later report never count one twice.
   */
  const registerPinExpressions = (id: string, playerId: string, pinWindows: ReturnType<typeof pinWindowsOf>) => {
    const targets = planTargetsOf(id);
    for (const w of pinWindows) {
      const note = /[A-Za-z]{2,}/.test(w.note) ? w.note.trim() : '';
      const said = w.lines.filter((x) => x.speaker === 'student').map((x) => x.text).reverse();
      // The lemma stays the pattern the teacher pinned ("can I have"): transfer tracking looks for it in solo play
      // (every lemma token must reappear), so a whole sentence would almost never count. A note that nothing in the
      // lesson explains (a remark, "for your") is not a pattern: the top candidate line stands in.
      const pattern = note && meaningfulExpression(note, { utterances: said, targets }) ? note : '';
      const lemma = w.kind === 'expression' ? (pattern || w.candidate_expressions[0] || '').slice(0, 120) : '';
      if (lemma) {
        d.db.registerLessonExpression({ id: `expr-${w.pin_id}`, playerId, lemmaKey: lemma, lessonId: id, nowMs: d.nowMs() });
      }
    }
  };

  /**
   * The last real activity of a running lesson: its start, the child's screen (poll) or answer, and the teacher's own
   * acts — a line or an event (lesson_live), a possession, a stage move, a pin. A console that is only open is not
   * activity: its beat (lesson_teacher) does not count (coordinator 11-18 — Oreo's console tab beat until 23:25 and
   * kept a 25-minute lesson "running" for 7 hours, its draft saying 422 minutes). The child's side after the 1PC
   * '선생님 나가기' still counts, as the child's.
   * One row of scalar subqueries, not a UNION: Cloudflare's SQLite refuses a compound SELECT of more than five terms
   * ("too many terms in compound SELECT", measured on workerd 11-16; the test SQLite allows it — see the invariant
   * test in lesson-autoclose.test.ts).
   */
  const lastActivityOf = (id: string, startedAt: number): number => {
    const r = d.sql.get<Record<string, number | null>>(
      `select (select max(last_seen_at) from lesson_presence where lesson_id = ?) as presence,
              (select max(at) from lesson_live where lesson_id = ?) as live,
              (select max(at) from lesson_stage_log where lesson_id = ?) as stage,
              (select max(updated_at) from lesson_director where lesson_id = ?) as director,
              (select max(created_at) from utterances where session_id = ?) as utterance,
              (select max(updated_at) from lesson_state where lesson_id = ?) as state,
              (select max(at_ms) from pins where lesson_id = ? and at_ms <= ?) as pin_ms`,
      [id, id, id, id, id, id, id, d.nowMs() - startedAt]
    );
    const { pin_ms: pinMs, ...at } = r ?? {};
    // lesson_state.updated_at: the start, the teacher's "show on the child's screen" for the same stage (no stage log row)
    // and the server's auto move; the child's poll never writes it (childTick keeps its own column).
    // A pin's at_ms counts from the lesson's start. A time past now cannot be real (an old row before the route cut it):
    // left out, so it never keeps a lesson open.
    const pinAt = pinMs == null ? 0 : startedAt + Number(pinMs);
    return Math.max(startedAt, ...Object.values(at).map((v) => Number(v ?? 0)), pinAt);
  };

  type AutoRow = { lesson_id: string; closed_at: number; last_activity_at: number; draft: string; sent_at: number | null; folded_into: string | null; empty: number };
  const autoOf = (id: string) => d.sql.get<AutoRow>('select * from lesson_auto_close where lesson_id = ?', [id]) ?? null;
  const continuesFromOf = (id: string) =>
    d.sql.get<{ continues_from: string }>('select continues_from from lesson_continuations where lesson_id = ?', [id])?.continues_from ?? null;
  /** The earlier parts this lesson's report also covers: auto-closed, not sent and not folded yet, oldest first. */
  const unsentPartsBefore = (id: string): string[] => {
    const out: string[] = [];
    const who = lessonRow(id)?.player_id;
    for (let cur = continuesFromOf(id); cur && out.length < 10 && !out.includes(cur); cur = continuesFromOf(cur)) {
      const a = autoOf(cur);
      if (!a || a.sent_at !== null || a.folded_into !== null) break;
      // a part marked as a test session (mark-test) belongs to a test id now: never in this child's report
      if (lessonRow(cur)?.player_id !== who) break;
      out.unshift(cur);
    }
    return out;
  };
  /** The parts one sent report covers: the earlier parts folded into it (same child), oldest first, then the lesson. */
  const reportParts = (id: string): string[] => {
    const who = lessonRow(id)?.player_id;
    const folded = d.sql
      .all<{ id: string; player_id: string }>(
        'select l.id, l.player_id from lesson_auto_close a join lessons l on l.id = a.lesson_id where a.folded_into = ? order by l.started_at',
        [id]
      )
      .filter((r) => r.player_id === who)
      .map((r) => r.id);
    return [...folded, id];
  };
  /** Talk balance over several parts of one lesson (each part's own minutes; the gap between parts is not counted). */
  const progressOfParts = (id: string, ids: readonly string[]) => {
    if (ids.length <= 1) return progressOf(id, minutesOf(id, d.nowMs()));
    const minutes = ids.flatMap((x) => minutesOf(x, d.nowMs()).minutes.map((m) => ({ ...m, lesson_id: id })));
    const m = computeLessonMetrics(id, minutes, ids.flatMap((x) => lessonUtterances(x).map((u) => ({ ...u, lesson_id: id }))));
    return {
      student_ms: m.student_ms,
      teacher_ms: m.teacher_ms,
      student_talk_ratio: m.student_talk_ratio,
      exchanges: m.exchanges,
      long_silence_minutes: m.long_silence_minutes,
      mode_breakdown: m.mode_breakdown
    };
  };
  const draftSummaryOf = (a: AutoRow | null): string | null => {
    if (!a) return null;
    try {
      const v = JSON.parse(a.draft) as { facts?: { summary_ko?: unknown } | null };
      return typeof v.facts?.summary_ko === 'string' ? v.facts.summary_ko : null;
    } catch {
      return null;
    }
  };

  /**
   * Close one abandoned lesson. Synchronous on purpose: the Durable Object runs it without a break, so a console's end
   * or a child's answer never lands halfway. Makes no report row and no delivery (nothing reaches the guardian).
   */
  const childCame = (id: string) =>
    Boolean(d.sql.get('select 1 from lesson_presence where lesson_id = ?', [id]) || d.sql.get('select 1 from utterances where session_id = ? limit 1', [id]));
  const autoCloseLesson = (id: string, lastActivity: number, now: number, fallbackOrigin: string | null): AutoCloseOutcome | null => {
    const l = lessonRow(id);
    if (!l || l.ended_at) return null;
    // The child never came (no screen poll, no answer): nothing to report, so no card and no box row (N2).
    const empty = !childCame(id);
    const endAt = Math.max(l.started_at, Math.min(lastActivity, now));
    d.sql.run('update lessons set ended_at = ? where id = ? and ended_at is null', [endAt, id]);
    registerPinExpressions(id, l.player_id, pinWindowsOf(id));
    // The draft the teacher sees before sending: the parent page's numbers as they would be now (the confirm rebuilds
    // them from the same rows, so a draft never drifts from what is sent).
    const draft = { facts: buildLessonParentFacts(d.sql, id, endAt), progress: progressOf(id, minutesOf(id, endAt)) };
    d.sql.run(
      'insert or replace into lesson_auto_close (lesson_id, closed_at, last_activity_at, draft, sent_at, folded_into, empty) values (?, ?, ?, ?, null, null, ?)',
      [id, now, lastActivity, JSON.stringify(draft), empty ? 1 : 0]
    );
    d.sql.run('update student_tokens set expires_at = min(expires_at, ?) where lesson_id = ?', [now, id]);
    d.sql.run('delete from lesson_joins where lesson_id = ?', [id]);
    // The deploy's LCW_PUBLIC_ORIGIN (or the operator's own request) first, then where the lesson was started, then the site.
    const origin =
      fallbackOrigin ?? d.sql.get<{ origin: string }>('select origin from lesson_origins where lesson_id = ?', [id])?.origin ?? LCW_SITE_ORIGIN;
    let card: AutoCloseOutcome['card'] = 'sent';
    if (empty) card = 'empty';
    else if (isTestPlayerId(l.player_id)) card = 'test';
    else if (now - endAt > LESSON_AUTO_CARD_MAX_AGE_MS) card = 'stale';
    else {
      try {
        enqueueLessonEnd(d.sql, id, now, origin);
      } catch (err) {
        // the teacher's confirm writes the cards again; the ops run says it failed (never a silent miss)
        card = `failed:${err instanceof Error ? err.message.slice(0, 80) : 'error'}`;
      }
    }
    return { lesson_id: id, card };
  };

  /**
   * Auto-closed lessons whose report is not sent yet, closed while a console beat still counted as activity: their end,
   * last activity and draft move back to the last real activity (lastActivityOf). Runs on every sweep; a row already
   * right is left alone, so it is safe to repeat.
   */
  /** Unsent auto-closes older than this are left as they are (the sweep runs every 5 minutes; the box shows a week). */
  const LESSON_RECLAMP_WINDOW_MS = 14 * 86_400_000;
  const reclampAutoClosed = (dryRun: boolean, now: number, fallbackOrigin: string | null): Array<{ lesson_id: string; ended_at: number; was: number }> => {
    // Only the closes the old rule made (before PR 159 went live) and only real students: each row costs a full
    // lastActivityOf (seven tables) every 5 minutes (prod 11-19: ~28 of the sweep's ~89 rows; the hourly :00 cron is
    // where ~100k rows an hour go, see ops_runs).
    const rows = d.sql.all<{ lesson_id: string; player_id: string; last_activity_at: number; started_at: number; ended_at: number }>(
      `select a.lesson_id, l.player_id, a.last_activity_at, l.started_at, l.ended_at from lesson_auto_close a join lessons l on l.id = a.lesson_id
       where a.sent_at is null and a.folded_into is null and l.ended_at is not null and a.closed_at >= ? and a.closed_at < ?`,
      [now - LESSON_RECLAMP_WINDOW_MS, LESSON_RECLAMP_BEFORE_MS]
    );
    const out: Array<{ lesson_id: string; ended_at: number; was: number }> = [];
    for (const row of rows) {
      if (isTestPlayerId(row.player_id)) continue;
      const last = lastActivityOf(row.lesson_id, row.started_at);
      const endAt = Math.max(row.started_at, Math.min(last, row.ended_at));
      if (endAt >= row.ended_at) continue;
      out.push({ lesson_id: row.lesson_id, ended_at: endAt, was: row.ended_at });
      if (dryRun) continue;
      d.sql.run('update lessons set ended_at = ? where id = ?', [endAt, row.lesson_id]);
      const draft = { facts: buildLessonParentFacts(d.sql, row.lesson_id, endAt), progress: progressOf(row.lesson_id, minutesOf(row.lesson_id, endAt)) };
      d.sql.run('update lesson_auto_close set last_activity_at = ?, draft = ? where lesson_id = ?', [last, JSON.stringify(draft), row.lesson_id]);
      // The hub card already sent says the old minutes ("422분"): send it again with the corrected end. Only a card that
      // went out before (test, empty and stale lessons never had one, and do not get one now).
      if (d.sql.get('select 1 from ops_card_outbox where ref = ?', [`${OPS_CARD_SOURCE}:lcw:lesson:${row.lesson_id}:summary`])) {
        const origin =
          fallbackOrigin ?? d.sql.get<{ origin: string }>('select origin from lesson_origins where lesson_id = ?', [row.lesson_id])?.origin ?? LCW_SITE_ORIGIN;
        try {
          enqueueLessonEnd(d.sql, row.lesson_id, now, origin);
        } catch {
          /* the box and the draft are right; the card is written again on the teacher's send */
        }
      }
    }
    return out;
  };

  /** The cron sweep (platform.ts /internal/cron) and the operator's on-demand run share this. */
  const sweepIdleLessons = (now: number, origin: string | null, dryRun = false) => {
    const reclamped = reclampAutoClosed(dryRun, now, origin);
    const open = d.sql.all<{ id: string; player_id: string; started_at: number }>(
      'select id, player_id, started_at from lessons where ended_at is null order by started_at limit 200'
    );
    const idle: Array<{ lesson_id: string; test: boolean; last_activity_at: number; idle_min: number }> = [];
    for (const l of open) {
      const last = lastActivityOf(l.id, l.started_at);
      if (now - last < LESSON_IDLE_CLOSE_MS) continue;
      // The child has not come yet and can still join: wait LESSON_EMPTY_GRACE_MS from the start.
      if (now - l.started_at < LESSON_EMPTY_GRACE_MS && !childCame(l.id) && d.sql.get('select 1 from lesson_joins where lesson_id = ? and expires_at > ?', [l.id, now])) {
        continue;
      }
      idle.push({ lesson_id: l.id, test: isTestPlayerId(l.player_id), last_activity_at: last, idle_min: Math.floor((now - last) / 60_000) });
    }
    const outcomes = dryRun ? [] : idle.map((x) => autoCloseLesson(x.lesson_id, x.last_activity_at, now, origin)).filter((x) => x !== null);
    return { open: open.length, idle, closed: outcomes.map((x) => x.lesson_id), cards: outcomes, reclamped, dry_run: dryRun };
  };

  app.post('/v1/admin/lessons/sweep-idle', async (c) => {
    const p = SweepSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    return c.json(sweepIdleLessons(d.nowMs(), new URL(c.req.url).origin, p.data.dry_run));
  });

  /* ---------- operator ---------- */

  app.get('/v1/admin/students', (c) => {
    const since = d.nowMs() - 7 * 86_400_000;
    const rows = d.sql.all<Record<string, unknown>>(
      `select p.id as player_id, p.nickname, p.level, p.birth_year, p.family_id,
              (select max(started_at) from lessons l where l.player_id = p.id) as last_lesson_at,
              (select count(*) from utterances u where u.player_id = p.id and u.created_at >= ?) as utterances_7d,
              ${LINKED_DEVICES_SQL} as linked_devices,
              ${WORLD_SEEN_SQL('p.id')} as world_seen_at
       from players p where p.id not like 'smoke-%' and p.id <> 'player-demo' order by p.nickname`,
      [since, d.nowMs() - LINKED_DEVICE_TTL_MS]
    );
    return c.json(rows);
  });

  app.post('/v1/admin/lessons/start', async (c) => {
    const p = StartSchema.safeParse(await c.req.json());
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    const player = d.sql.get<{ id: string }>('select id from players where id = ?', [p.data.player_id]);
    if (!player) return c.json({ error: 'player_not_found' }, 404);
    const now = d.nowMs();
    const plan = getLessonPlan(p.data.plan_id);
    const lessonId = `les-${kstDay(now).replace(/-/g, '')}-${hex(d.randomBytes(4))}`;
    new LessonDO(lessonId, d.db, p.data.player_id, 'lesson-mode', now);
    d.sql.run('update lessons set plan = ? where id = ?', [plan.id, lessonId]);
    let code = makeJoinCode(d.randomBytes(4));
    for (let i = 0; i < 5 && d.sql.get('select code from lesson_joins where code = ? and expires_at > ?', [code, now]); i++) {
      code = makeJoinCode(d.randomBytes(4));
    }
    d.sql.run('insert or replace into lesson_joins (code, lesson_id, player_id, expires_at) values (?, ?, ?, ?)', [
      code,
      lessonId,
      p.data.player_id,
      now + JOIN_CODE_TTL_MS
    ]);
    d.sql.run('insert or replace into lesson_origins (lesson_id, origin) values (?, ?)', [lessonId, new URL(c.req.url).origin]);
    const first = plan.stages[0]!;
    d.sql.run(
      'insert or replace into lesson_state (lesson_id, plan_id, stage_id, targets, updated_at) values (?, ?, ?, ?, ?)',
      [lessonId, plan.id, first.id, JSON.stringify(first.targets.map((t) => t.text)), now]
    );
    // Picking up a lesson the idle sweep closed today (LESSON_IDLE_CLOSE_MS): this lesson continues it, its report
    // covers both parts, and the same plan starts where the child left off.
    const prior = d.sql.get<{ lesson_id: string; plan: string | null }>(
      `select a.lesson_id, l.plan from lesson_auto_close a join lessons l on l.id = a.lesson_id
       where l.player_id = ? and l.started_at >= ? and a.sent_at is null and a.folded_into is null and a.empty = 0
         and not exists (select 1 from lesson_continuations c where c.continues_from = a.lesson_id)
       order by l.started_at desc limit 1`,
      [p.data.player_id, kstDayStartMs(kstDay(now))]
    );
    let startStage: { id: string; targets: string[] } = { id: first.id, targets: first.targets.map((t) => t.text) };
    if (prior) {
      d.sql.run('insert or replace into lesson_continuations (lesson_id, continues_from, at) values (?, ?, ?)', [lessonId, prior.lesson_id, now]);
      const was = stateOf(prior.lesson_id);
      if (was && was.plan_id === plan.id && planStage(plan, was.stage_id)) {
        startStage = { id: was.stage_id, targets: was.targets };
        d.sql.run('update lesson_state set stage_id = ?, targets = ? where lesson_id = ?', [was.stage_id, JSON.stringify(was.targets), lessonId]);
      }
    }
    logStage(lessonId, startStage.id, now);
    setPossessed(lessonId, null);
    // A console that beats says so at start: the start is the first beat (an old console never does: see above).
    if (p.data.presence) beat(lessonId, now, 'open', c.req.header('x-lcw-op-session') ?? null);
    const linked = d.sql.get<{ n: number }>(`select ${LINKED_DEVICES_SQL} as n from players p where p.id = ?`, [now - LINKED_DEVICE_TTL_MS, p.data.player_id])?.n;
    return c.json(
      {
        lesson_id: lessonId,
        join_code: code,
        expires_at: now + JOIN_CODE_TTL_MS,
        plan,
        linked_devices: Number(linked ?? 0),
        stage_id: startStage.id,
        continues_from: prior?.lesson_id ?? null
      },
      201
    );
  });

  /*
   * 1PC teacher panel lock. The panel opens over the child's own screen on the PC the teacher signed in on, so the
   * operator credentials are in that browser already; the lock number keeps the child from opening it. It is checked
   * here, never in the page, and a few wrong tries lock it for ten minutes.
   */
  app.post('/v1/admin/lessons/:id/panel-pin', async (c) => {
    const id = c.req.param('id');
    if (!lessonRow(id)) return c.json({ error: 'lesson_not_found' }, 404);
    const p = PanelPinSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    const hash = await d.sha256Hex(`panel:${id}:${p.data.pin}`);
    d.sql.run('insert or replace into lesson_panel_lock (lesson_id, pin_hash, set_at, fails, fail_since) values (?, ?, ?, 0, null)', [
      id,
      hash,
      d.nowMs()
    ]);
    return c.json({ ok: true });
  });
  app.get('/v1/admin/lessons/:id/panel-pin', (c) => {
    const r = d.sql.get<{ set_at: number }>('select set_at from lesson_panel_lock where lesson_id = ?', [c.req.param('id')]);
    return c.json({ set: Boolean(r), set_at: r?.set_at ?? null });
  });
  app.post('/v1/admin/lessons/:id/panel-unlock', async (c) => {
    const id = c.req.param('id');
    const p = PanelPinSchema.safeParse(await c.req.json().catch(() => ({})));
    const hash = p.success ? await d.sha256Hex(`panel:${id}:${p.data.pin}`) : '';
    const now = d.nowMs();
    const lock = d.sql.get<{ pin_hash: string; fails: number; fail_since: number | null }>(
      'select pin_hash, fails, fail_since from lesson_panel_lock where lesson_id = ?',
      [id]
    );
    if (!lock) return c.json({ error: 'no_pin' }, 409);
    const windowOpen = lock.fail_since !== null && now - lock.fail_since < PANEL_FAIL_WINDOW_MS;
    if (windowOpen && lock.fails >= PANEL_FAILS_MAX) return c.json({ error: 'too_many_attempts' }, 429);
    if (lock.pin_hash !== hash) {
      d.sql.run('update lesson_panel_lock set fails = ?, fail_since = ? where lesson_id = ?', [
        windowOpen ? lock.fails + 1 : 1,
        windowOpen ? lock.fail_since : now,
        id
      ]);
      return c.json({ error: 'wrong_pin' }, 403);
    }
    d.sql.run('update lesson_panel_lock set fails = 0, fail_since = null where lesson_id = ?', [id]);
    return c.json({ ok: true });
  });

  /** The teacher steps away on purpose (1PC panel "선생님 나가기"): alone at once, not 45 s later. */
  app.post('/v1/admin/lessons/:id/presence/leave', (c) => {
    const id = c.req.param('id');
    if (!lessonRow(id)) return c.json({ error: 'lesson_not_found' }, 404);
    const now = d.nowMs();
    const gone = now - TEACHER_PRESENT_MS - 1;
    d.sql.run(
      `insert into lesson_teacher (lesson_id, first_beat_at, last_beat_at, present_since, panel, left_at) values (?, ?, ?, ?, 'closed', ?)
       on conflict(lesson_id) do update set last_beat_at = excluded.last_beat_at, panel = 'closed', left_at = excluded.left_at`,
      [id, gone, gone, gone, now]
    );
    return c.json({ teacher: teacherOf(id, now), left: true });
  });

  app.post('/v1/admin/lessons/:id/presence', async (c) => {
    const id = c.req.param('id');
    const l = lessonRow(id);
    if (!l) return c.json({ error: 'lesson_not_found' }, 404);
    const p = PresenceSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    if (l.ended_at) return c.json({ error: 'lesson_ended' }, 409);
    const now = d.nowMs();
    const fromPanel = p.data.source === 'panel';
    const left = d.sql.get<{ left_at: number | null }>('select left_at from lesson_teacher where lesson_id = ?', [id])?.left_at ?? null;
    // The teacher left on purpose: a console or an unlocked panel still beating does not bring them back.
    if (left !== null && !p.data.resume) {
      return c.json({ teacher: teacherOf(id, now), left: true, beat_ms: TEACHER_BEAT_MS, present_ms: TEACHER_PRESENT_MS });
    }
    beat(id, now, fromPanel ? p.data.panel : p.data.resume ? 'open' : null, c.req.header('x-lcw-op-session') ?? null, p.data.name);
    if (p.data.source === 'world') d.sql.run('update lesson_teacher set world_at = ? where lesson_id = ?', [now, id]);
    return c.json({ teacher: teacherOf(id, now), left: false, beat_ms: TEACHER_BEAT_MS, present_ms: TEACHER_PRESENT_MS });
  });

  app.post('/v1/admin/lessons/:id/stage', async (c) => {
    const id = c.req.param('id');
    const l = lessonRow(id);
    if (!l) return c.json({ error: 'lesson_not_found' }, 404);
    const p = StageSchema.safeParse(await c.req.json());
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    if (p.data.only_if_stage) {
      if (l.ended_at) return c.json({ error: 'lesson_ended' }, 409);
      const cur = stateOf(id)?.stage_id ?? null;
      if (cur !== p.data.stage_id) return c.json({ error: 'stage_moved', stage_id: cur }, 409);
    }
    d.sql.run(
      'insert or replace into lesson_state (lesson_id, plan_id, stage_id, targets, updated_at) values (?, ?, ?, ?, ?)',
      [id, l.plan || 'first_lesson_v1', p.data.stage_id, JSON.stringify(p.data.targets), d.nowMs()]
    );
    const prev = d.sql.get<{ stage_id: string }>(
      'select stage_id from lesson_stage_log where lesson_id = ? order by at desc, id desc limit 1',
      [id]
    );
    if (prev?.stage_id !== p.data.stage_id) logStage(id, p.data.stage_id, d.nowMs());
    return c.json({ ok: true });
  });

  /* Possession and NPC lines (WP-305): the teacher speaks as an NPC; the student's world shows the bubble with a
     sparkle on that NPC only (docs/10 §2). Saying a line as an NPC also possesses it. */
  app.post('/v1/admin/lessons/:id/npc-say', async (c) => {
    const id = c.req.param('id');
    const l = lessonRow(id);
    if (!l) return c.json({ error: 'lesson_not_found' }, 404);
    if (l.ended_at) return c.json({ error: 'lesson_ended' }, 409);
    const p = NpcSaySchema.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    const at = d.nowMs();
    const lineId = `npc-${hex(d.randomBytes(6))}`;
    insertLive({ id: lineId, lessonId: id, at, type: 'line', npcId: p.data.npc_id, text: p.data.text });
    // the teacher in person speaks as themselves: no NPC is possessed (and one possessed before stays as it was)
    if (p.data.npc_id !== TEACHER_SPEAKER_ID) setPossessed(id, p.data.npc_id);
    recordMinuteAt(id, at);
    return c.json({ ok: true, id: lineId, at }, 201);
  });

  app.post('/v1/admin/lessons/:id/possess', async (c) => {
    const id = c.req.param('id');
    const l = lessonRow(id);
    if (!l) return c.json({ error: 'lesson_not_found' }, 404);
    if (l.ended_at) return c.json({ error: 'lesson_ended' }, 409);
    const p = PossessSchema.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    setPossessed(id, p.data.npc_id);
    return c.json({ ok: true, possessed_npc_id: p.data.npc_id });
  });

  /* Director events (WP-305, six kinds): stored with the lesson, played once on the student's screen. */
  app.post('/v1/admin/lessons/:id/event', async (c) => {
    const id = c.req.param('id');
    const l = lessonRow(id);
    if (!l) return c.json({ error: 'lesson_not_found' }, 404);
    if (l.ended_at) return c.json({ error: 'lesson_ended' }, 409);
    const p = EventSchema.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    const at = d.nowMs();
    const eventId = `evt-${hex(d.randomBytes(6))}`;
    insertLive({ id: eventId, lessonId: id, at, type: 'event', kind: p.data.kind, text: p.data.detail });
    return c.json({ ok: true, id: eventId, at }, 201);
  });

  /** Report draft material for the teacher only (T03): transcripts stay off the public report. */
  app.get('/v1/admin/lessons/:id/pin-windows', (c) => {
    const id = c.req.param('id');
    if (!lessonRow(id)) return c.json({ error: 'lesson_not_found' }, 404);
    return c.json(pinWindowsOf(id));
  });

  app.get('/v1/admin/lesson-plans', (c) => c.json(LESSON_PLANS));
  app.get('/v1/admin/lesson-npcs', (c) => c.json(LESSON_NPCS));
  app.get('/v1/admin/director-events', (c) => c.json(LESSON_DIRECTOR_EVENTS));

  /**
   * Lessons still running (no end, started within the join code's life), for a console opened on another device:
   * the code, the plan, the current stage and the time per stage come from the server, not the starting browser.
   */
  app.get('/v1/admin/lessons/live', (c) => {
    const now = d.nowMs();
    // `include_test=1` (operator smoke checks in production): smoke-/demo students too. Default leaves them out.
    const withTest = c.req.query('include_test') === '1';
    const rows = d.sql.all<{ lesson_id: string; player_id: string; nickname: string | null; plan: string | null; started_at: number; world_seen_at: number | null }>(
      `select l.id as lesson_id, l.player_id, p.nickname, l.plan, l.started_at, ${WORLD_SEEN_SQL('l.player_id')} as world_seen_at
       from lessons l left join players p on p.id = l.player_id
       where l.ended_at is null and l.started_at >= ?${withTest ? '' : ` and l.player_id not like 'smoke-%' and l.player_id <> 'player-demo'`}
       order by l.started_at desc limit 20`,
      [now - JOIN_CODE_TTL_MS]
    );
    const lessons = rows.flatMap((r) => {
      const join = d.sql.get<{ code: string; expires_at: number }>(
        'select code, expires_at from lesson_joins where lesson_id = ? and expires_at > ? order by expires_at desc limit 1',
        [r.lesson_id, now]
      );
      if (!join) return [];
      const st = stateOf(r.lesson_id);
      const log = d.sql.all<{ at: number; stage_id: string }>(
        'select at, stage_id from lesson_stage_log where lesson_id = ? order by at, id',
        [r.lesson_id]
      );
      const stageMs: Record<string, number> = {};
      for (let i = 0; i + 1 < log.length; i++) {
        const cur = log[i]!;
        stageMs[cur.stage_id] = (stageMs[cur.stage_id] ?? 0) + Math.max(0, log[i + 1]!.at - cur.at);
      }
      const last = log[log.length - 1];
      return [
        {
          lesson_id: r.lesson_id,
          join_code: join.code,
          expires_at: join.expires_at,
          plan_id: getLessonPlan(st?.plan_id ?? r.plan ?? undefined).id,
          player_id: r.player_id,
          nickname: r.nickname ?? r.player_id,
          started_at: r.started_at,
          stage_id: st?.stage_id ?? last?.stage_id ?? null,
          stage_started_at: last?.at ?? r.started_at,
          stage_ms: stageMs,
          world_seen_at: r.world_seen_at ?? null
        }
      ];
    });
    // Closed by the idle sweep, report not sent and not picked up again: the console's '자동 마무리된 수업' box.
    const auto_closed = d.sql
      .all<{ lesson_id: string; player_id: string; nickname: string | null; plan: string | null; started_at: number; ended_at: number; closed_at: number; draft: string; utterances: number; passes: number }>(
        `select l.id as lesson_id, l.player_id, p.nickname, l.plan, l.started_at, l.ended_at, a.closed_at, a.draft,
                (select count(*) from utterances u where u.session_id = l.id) as utterances,
                (select count(*) from utterances u where u.session_id = l.id and u.stars > 0) as passes
         from lesson_auto_close a join lessons l on l.id = a.lesson_id left join players p on p.id = l.player_id
         where a.sent_at is null and a.folded_into is null and a.empty = 0 and a.last_activity_at >= ?
           and not exists (select 1 from lesson_continuations c join lessons n on n.id = c.lesson_id
                           where c.continues_from = a.lesson_id and n.ended_at is null)${withTest ? '' : ` and l.player_id not like 'smoke-%' and l.player_id <> 'player-demo'`}
         order by l.started_at desc limit 20`,
        [now - LESSON_AUTO_BOX_MAX_AGE_MS]
      )
      .map(({ draft, ...r }) => ({
        ...r,
        nickname: r.nickname ?? r.player_id,
        plan_id: getLessonPlan(r.plan ?? undefined).id,
        stage_id: stateOf(r.lesson_id)?.stage_id ?? null,
        draft_summary_ko: draftSummaryOf({ draft } as AutoRow)
      }));
    return c.json({ lessons, auto_closed, server_now: now });
  });

  /** Lessons of one KST day for the hub (report check, send to parent). */
  app.get('/v1/admin/lessons', (c) => {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query('day') ?? '') ? c.req.query('day')! : kstDay(d.nowMs());
    const from = kstDayStartMs(day);
    const rows = d.sql.all<Record<string, unknown>>(
      `select l.id, l.player_id, p.nickname, l.plan, l.started_at, l.ended_at,
              (select share_token from reports r where r.ref_id = coalesce(a.folded_into, l.id) and r.kind = 'lesson' order by created_at desc limit 1) as share_token,
              case when a.lesson_id is null then null else '${LESSON_END_AUTO_IDLE}' end as end_reason,
              case when a.lesson_id is not null and a.sent_at is null and a.folded_into is null then 1 else 0 end as report_pending,
              (select count(*) from utterances u where u.session_id = l.id) as utterances,
              (select count(*) from utterances u where u.session_id = l.id and u.stars > 0) as passes
       from lessons l left join players p on p.id = l.player_id left join lesson_auto_close a on a.lesson_id = l.id
       where l.started_at >= ? and l.started_at < ? and l.player_id not like 'smoke-%' order by l.started_at`,
      [from, from + 86_400_000]
    );
    return c.json({
      day,
      lessons: rows.map(({ share_token, ...r }) => ({ ...r, report_path: share_token ? `/r/${String(share_token)}` : null }))
    });
  });

  app.post('/v1/admin/lessons/:id/pins', async (c) => {
    const id = c.req.param('id');
    const lesson = lessonRow(id);
    if (!lesson) return c.json({ error: 'lesson_not_found' }, 404);
    const p = PinSchema.safeParse(await c.req.json());
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    const pinId = `pin-${hex(d.randomBytes(6))}`;
    // The console sends the time since the start (lessonFlow.ts); a later time cannot have happened yet: cut at now, so
    // a wrong value never keeps the lesson open as 'activity' (review of PR 159).
    d.sql.run('insert into pins (id, lesson_id, at_ms, kind, note) values (?, ?, ?, ?, ?)', [
      pinId,
      id,
      Math.min(p.data.at_ms, Math.max(0, d.nowMs() - lesson.started_at)),
      p.data.kind,
      p.data.note
    ]);
    return c.json({ ok: true, id: pinId }, 201);
  });

  const tradesOf = (id: string, limit: number) =>
    d.sql
      .all<{ client_id: string; at: number; kind: string; get_key: string | null; give_key: string | null; target_text: string; transcript: string; stars: number; ok: number; reason: string | null }>(
        'select client_id, at, kind, get_key, give_key, target_text, transcript, stars, ok, reason from lesson_trades where lesson_id = ? order by at desc limit ?',
        [id, limit]
      )
      .map((t) => ({ ...t, ok: t.ok === 1 }));

  /**
   * The teacher hands one of the teacher's things to the child (R325, console or the teacher's 3D page): no sentence
   * needed. One client_id = one gift (a double tap or a resend gives one thing). The child's world puts it in hand
   * (state `gifts`) and the teacher's line says so.
   */
  app.post('/v1/admin/lessons/:id/give', async (c) => {
    const id = c.req.param('id');
    const l = lessonRow(id);
    if (!l) return c.json({ error: 'lesson_not_found' }, 404);
    const p = GiveSchema.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    if (l.ended_at) return c.json({ error: 'lesson_ended' }, 409);
    if (!d.trades) return c.json({ error: 'trades_unavailable' }, 503);
    const seen = d.sql.get<{ response: string }>('select response from lesson_trades where lesson_id = ? and client_id = ?', [id, p.data.client_id]);
    if (seen?.response) return c.json({ ...(JSON.parse(seen.response) as object), replayed: true });
    const now = d.nowMs();
    const r = d.trades.apply({ playerId: l.player_id, lessonId: id, tradeId: `${id}-${p.data.client_id}`, giveItemId: null, getKey: p.data.item_key, nowMs: now });
    if (!r.ok) return c.json({ error: r.reason }, 409);
    const line = giftLineEn(p.data.item_key);
    insertLive({ id: `npc-${hex(d.randomBytes(6))}`, lessonId: id, at: now, type: 'line', npcId: TEACHER_SPEAKER_ID, text: line });
    // text = where it landed (bag, or chest when the bag is full): the child's hand only takes a bag thing
    insertLive({ id: `gift-${hex(d.randomBytes(6))}`, lessonId: id, at: now, type: 'gift', kind: p.data.item_key, text: r.got_location ?? 'bag' });
    recordMinuteAt(id, now);
    const answer = { ok: true, item_key: p.data.item_key, item_id: r.got_item_id, location: r.got_location, line };
    d.sql.run(
      "insert into lesson_trades (lesson_id, client_id, player_id, at, kind, get_key, ok, response) values (?, ?, ?, ?, 'gift', ?, 1, ?)",
      [id, p.data.client_id, l.player_id, now, p.data.item_key, JSON.stringify(answer)]
    );
    return c.json(answer, 201);
  });

  app.get('/v1/admin/lessons/:id/feed', (c) => {
    const id = c.req.param('id');
    const l = lessonRow(id);
    if (!l) return c.json({ error: 'lesson_not_found' }, 404);
    const since = Number(c.req.query('since') ?? 0) || 0;
    const nick = d.sql.get<{ nickname: string }>('select nickname from players where id = ?', [l.player_id]);
    const st = stateOf(id);
    // A goal said again (R2627) is stored with 0 stars: the console still shows it as said right, marked as a repeat.
    const repeatIds = new Set(d.sql.all<{ utterance_id: string }>('select utterance_id from lesson_repeats where lesson_id = ?', [id]).map((r) => r.utterance_id));
    const utterances = d.sql
      .all<Record<string, unknown>>(
        `select id, created_at as at, target_text, final_text as transcript, stars, score, hint_level, mode
         from utterances where session_id = ? and created_at > ? order by created_at`,
        [id, since]
      )
      .map((u) => (repeatIds.has(String(u.id)) ? { ...u, pass: true, repeat: true } : { ...u, pass: Number(u.stars) > 0 }));
    const pins = d.sql.all('select id, kind, at_ms, note from pins where lesson_id = ? order by at_ms', [id]);
    const live = d.sql.get<Record<string, number>>(
      `select count(*) as utterances, coalesce(sum(case when stars > 0 then 1 else 0 end), 0) as passes,
              coalesce(sum(stars), 0) as stars_total, coalesce(sum(words), 0) as words_total,
              coalesce(sum(dur_ms), 0) as student_speaking_ms
       from utterances where session_id = ?`,
      [id]
    );
    const now = d.nowMs();
    const presence = d.sql.get<{
      last_seen_at: number;
      scene_id: string | null;
      ui: string | null;
      mic: string | null;
      mic_issue: string | null;
      mic_turns: string | null;
    }>(
      'select last_seen_at, scene_id, ui, mic, mic_issue, mic_turns from lesson_presence where lesson_id = ?',
      [id]
    );
    const micIssue = presence?.mic_issue ? MIC_ISSUE_RE.exec(presence.mic_issue) : null;
    const auto = autoOf(id);
    const lastUtt = d.sql.get<Record<string, unknown>>(
      `select created_at as at, target_text, final_text as transcript, stars from utterances
       where session_id = ? order by created_at desc limit 1`,
      [id]
    );
    const plan = getLessonPlan(st?.plan_id);
    const stage = st ? planStage(plan, st.stage_id) : undefined;
    const mins = minutesOf(id);
    // R331: the in-world teacher panel has no start response to keep, so the live join number comes with the feed
    // (operator only, like /lessons/live); null once the lesson ended or the number expired.
    const join = l.ended_at
      ? undefined
      : d.sql.get<{ code: string }>('select code from lesson_joins where lesson_id = ? and expires_at > ? order by expires_at desc limit 1', [id, now]);
    return c.json({
      lesson: {
        id,
        player_id: l.player_id,
        join_code: join?.code ?? null,
        nickname: nick?.nickname ?? l.player_id,
        started_at: l.started_at,
        ended_at: l.ended_at,
        stage_id: st?.stage_id ?? null,
        targets: st?.targets ?? [],
        plan_id: plan.id,
        possessed_npc_id: possessedOf(id),
        // null: running or ended by the teacher; 'auto_idle': closed by the idle sweep (LESSON_IDLE_CLOSE_MS).
        end_reason: auto ? LESSON_END_AUTO_IDLE : null,
        // The auto-closed lesson's report waits for the teacher's send.
        report_pending: Boolean(auto && auto.sent_at === null && auto.folded_into === null),
        draft_summary_ko: auto ? draftSummaryOf(auto) : null,
        continues_from: continuesFromOf(id)
      },
      utterances,
      pins,
      live,
      ...splitLive(
        d.sql.all<LiveRow>('select * from lesson_live where lesson_id = ? and seq > ? order by seq', [
          id,
          Math.max(0, Number(c.req.query('live_cursor') ?? 0) || 0)
        ])
      ),
      live_cursor: maxSeq(id),
      // source: null = the teacher (or the start), 'auto:passes' | 'auto:followups' | 'auto:time' = moved by itself.
      stage_log: d.sql.all('select at, stage_id, source from lesson_stage_log where lesson_id = ? order by at, id', [id]),
      minutes: mins.minutes.map(({ lesson_id: _l, ...m }) => m),
      progress: progressOf(id, mins),
      student_view: {
        connected: Boolean(presence && now - presence.last_seen_at <= STUDENT_PRESENCE_TTL_MS),
        last_seen_at: presence?.last_seen_at ?? null,
        scene_id: presence?.scene_id ?? null,
        ui: presence?.ui ?? null,
        // The child's one-time mic check on this device (talk lane): ok | quiet | none | skipped, null = not reported.
        mic: presence?.mic ?? null,
        // The last mic error on the child's device with the browser's own code (PR 122 'lcw.micIssue'), null = none.
        mic_issue: micIssue ? { issue: micIssue[1]!, raw: micIssue[2]!, at: Number(micIssue[3]) } : null,
        // Mic turns on the child's device: started / sent / lost and the last lost one's cause (R2627), null = none yet.
        mic_turns: parseMicTurns(presence?.mic_turns),
        expected_scene_id: stage?.sceneId ?? null,
        goal_ko: stage?.studentGoalKo ?? '',
        targets: st?.targets ?? [],
        last_utterance: lastUtt ? { ...lastUtt, pass: Number(lastUtt.stars) > 0 } : null
      },
      // What the child's world says about the teacher right now (the console's own heartbeat, read back).
      teacher: teacherOf(id, now),
      // R325: the teacher walks with the child (3D page beat) and holds the planned minutes (R2861①: the child's talk
      // still moves the stage); `ready` = the auto rules say the
      // running stage is done (passes, follow-ups, minutes): the teacher's cue for "다음 단계로".
      stage_hold: (() => {
        const held = TEACHER_WORLD_HOLD && !l.ended_at && teacherInWorld(id, now);
        const r = l.ended_at ? null : stageReady(id, now);
        const st = stateOf(id);
        // R326: the stage's minutes are up but the child has not said anything: only the teacher moves it on
        const quiet = (() => {
          if (l.ended_at || r || !st) return false;
          const stage = planStage(getLessonPlan(st.plan_id), st.stage_id);
          if (!stage || stage.minutes <= 0 || childMsOf(id) < stage.minutes * 60_000) return false;
          return spokeIn(id, stage.id, stageEnteredAt(id, stage.id, l.started_at)) === 0;
        })();
        return { held, ready: r ? r.why : null, next_stage_id: r ? r.next.id : null, quiet };
      })(),
      // R326: skips (follow-ups skipped, windows closed with nothing said), newest first; heavy = 남용 warning
      skips: skipsOf(id, stateOf(id)?.stage_id ?? null),
      // Trades with the teacher in this lesson, newest first (R325): what the child said and what moved.
      trades: tradesOf(id, 20),
      // The child's own world look (season, sky, animal friend) for the teacher's 3D page (R2588).
      world_look: d.worldLook ? d.worldLook(l.player_id) : null,
      server_now: now
    });
  });

  /** The one place a lesson report is written (the end, and the rebuild after a part is marked as a test). */
  const writeLessonReport = (
    id: string,
    playerId: string,
    parts: readonly string[],
    o: { token: string; teacherComment: string; nextLessonAt: string }
  ): Promise<Response> => {
    const guardian = d.sql.get<{ id: string }>(
      'select g.id from guardians g join players p on p.family_id = g.family_id where p.id = ? limit 1',
      [playerId]
    );
    const factsOfParts =
      parts.length > 1
        ? mergeLessonParentFacts(parts.flatMap((x) => buildLessonParentFacts(d.sql, x, d.nowMs()) ?? []))
        : buildLessonParentFacts(d.sql, id, d.nowMs());
    return d.completeLesson(id, {
      report_id: `rep-${id}`,
      player_id: playerId,
      guardian_id: guardian?.id ?? 'guardian-unknown',
      ref_id: id,
      draft_body: '',
      teacher_comment: o.teacherComment,
      next_lesson_at: o.nextLessonAt,
      share_token: o.token,
      share_url: `/r/${o.token}`,
      clips: [],
      // Numbers only on the public report (docs/18 §1, 07 §5); pin transcripts go back to the teacher below.
      lesson_extra: { progress: progressOfParts(id, [...parts]) },
      lesson_facts: factsOfParts ?? undefined
    });
  };

  app.post('/v1/admin/lessons/:id/end', async (c) => {
    const id = c.req.param('id');
    const l = lessonRow(id);
    if (!l) return c.json({ error: 'lesson_not_found' }, 404);
    const p = EndSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    // Ended already (another device, a double tap): hand back the report that exists. A new one would replace the
    // share token and the comment, and the link the teacher already sent to the parent would stop opening.
    const auto = autoOf(id);
    if (l.ended_at) {
      // A part folded into a later lesson's report: that report is this lesson's too.
      const reportOf = auto?.folded_into ?? id;
      const prev = d.sql.get<{ share_token: string; facts: string }>(
        `select share_token, facts from reports where ref_id = ? and kind = 'lesson' and share_token is not null order by created_at desc limit 1`,
        [reportOf]
      );
      if (prev) {
        let facts: unknown = null;
        try {
          facts = JSON.parse(prev.facts);
        } catch {
          facts = null;
        }
        return c.json({ report_path: `/r/${prev.share_token}`, share_token: prev.share_token, facts, pin_windows: pinWindowsOf(id), already_ended: true });
      }
      if (auto?.folded_into) return c.json({ error: 'auto_closed_folded', folded_into: auto.folded_into }, 409);
      // Closed by the idle sweep: the report reaches the guardian only when the teacher says so on the console. An
      // older console's '리포트 가져오기' (no send) gets the draft back instead of sending one.
      if (auto && p.data.send !== true) {
        return c.json({ error: 'auto_closed_unsent', draft_summary_ko: draftSummaryOf(auto), ended_at: l.ended_at }, 409);
      }
    }
    const token = hex(d.randomBytes(16));
    const pinWindows = pinWindowsOf(id);
    registerPinExpressions(id, l.player_id, pinWindows);
    // A continued lesson: the auto-closed parts before it that were never sent go out in this one report.
    const parts = [...unsentPartsBefore(id), id];
    const res = await writeLessonReport(id, l.player_id, parts, {
      token,
      teacherComment: p.data.teacher_comment,
      nextLessonAt: p.data.next_lesson_at || '다음 수업 때 알려 드려요'
    });
    const body = (await res.json()) as { facts?: unknown; error?: string };
    if (!res.ok) return c.json({ error: body.error ?? 'report_failed' }, 500);
    const now = d.nowMs();
    d.sql.run('update lessons set ended_at = coalesce(ended_at, ?) where id = ?', [now, id]);
    d.sql.run('update student_tokens set expires_at = min(expires_at, ?) where lesson_id = ?', [now + 10 * 60_000, id]);
    d.sql.run('delete from lesson_joins where lesson_id = ?', [id]);
    d.sql.run('update lesson_auto_close set sent_at = ? where lesson_id = ? and sent_at is null', [now, id]);
    for (const x of parts.slice(0, -1)) d.sql.run('update lesson_auto_close set folded_into = ? where lesson_id = ?', [id, x]);
    // The after-lesson summary and the student's daily record go to the card outbox (ops-cards.ts). A card failure
    // never fails the end: the report is out and the lesson is closed. Folded parts' cards say where their report went.
    try {
      for (const x of parts) enqueueLessonEnd(d.sql, x, now, new URL(c.req.url).origin);
    } catch {
      /* the next end or daily refresh writes the cards again */
    }
    return c.json({ report_path: `/r/${token}`, share_token: token, facts: body.facts, pin_windows: pinWindows });
  });

  /**
   * A session someone ran on a real child's id (11-19: les-20261119-517e4021 on Oreo, 15:55, no teacher, 9 of 11 lines
   * typed, a plan the child had finished) is marked as a test: its lesson, lines, lesson-born expressions and memory
   * cards move to a test id (`smoke-test-<lesson>`), so every place that leaves test students out (the console box, the
   * continuation, the hub cards and their hourly resend, the daily record, the 'previous lesson' of the next report, the
   * weekly numbers) leaves it out too. Voice clips stay with the child on purpose: a test id has no voice consent, and
   * the 03:00 retention would purge them (review of PR 184); they hang off the moved lines, so no report reads them.
   * Its coins come back off the child's balance (a reversal row per line, never a delete). A report it was folded into
   * is written again without it under the same share token, with its delivery, opened and created times as they were,
   * so a link the teacher already sent shows the right numbers on the same date. The session's hub card is rewritten
   * once as "marked as a test" (no keep). Nothing is deleted: lesson_test_marks keeps the child, every moved id, the
   * report as it was before, and how far the follow-up steps got; calling again finishes a step that failed.
   */
  type MarkRecord = {
    utterances: string[];
    expressions: string[];
    memory_cards: string[];
    voice_clips_kept: string[];
    coins: number;
    folded_into: string | null;
    report_before?: {
      facts: string;
      body: string;
      created_at: number;
      opened_at: number | null;
      delivery?: { status: unknown; sent_at: unknown; opened_at: unknown; reminder_sent_at: unknown } | null;
    } | null;
    report_done?: boolean;
    card_done?: boolean;
  };
  const markFollowUps = async (id: string, playerId: string, rec: MarkRecord, now: number, origin: string) => {
    // coins: a reversal row per line on the child's balance (home-world ledger; a ref is credited once, so a repeat is a no-op)
    const lines = rec.utterances.length
      ? d.sql.all<{ id: string; stars: number }>(`select id, stars from utterances where id in (${rec.utterances.map(() => '?').join(', ')})`, rec.utterances)
      : [];
    for (const u of lines) if (u.stars > 0) d.coins?.credit(playerId, -u.stars * COINS_PER_STAR, `test-lesson:${u.id}`, now);
    // the report it was folded into: the same share token, numbers without this part, the delivery and dates as they were
    let report: { rebuilt: string; report_path: string } | { error: string } | null = null;
    if (rec.folded_into && !rec.report_done) {
      const host = lessonRow(rec.folded_into);
      const repId = `rep-${rec.folded_into}`;
      const del = d.sql.get<Record<string, unknown> & { share_token: string; teacher_comment: string | null; next_lesson_at: string | null }>(
        'select * from report_deliveries where report_id = ?',
        [repId]
      );
      const before = rec.report_before ?? null;
      if (!host || !del || !before) report = { error: 'host_report_missing' };
      else {
        const res = await writeLessonReport(rec.folded_into, host.player_id, reportParts(rec.folded_into), {
          token: del.share_token,
          teacherComment: del.teacher_comment ?? '',
          nextLessonAt: del.next_lesson_at ?? ''
        });
        if (res.ok) {
          // the delivery as it was before the first rebuild (the record), else as read just before this one
          const was = before.delivery ?? del;
          d.sql.run('update report_deliveries set status = ?, sent_at = ?, opened_at = ?, reminder_sent_at = ? where report_id = ?', [
            was.status,
            was.sent_at,
            was.opened_at,
            was.reminder_sent_at,
            repId
          ]);
          d.sql.run('update reports set opened_at = ?, created_at = ? where id = ?', [before.opened_at, before.created_at, repId]);
          rec.report_done = true;
          report = { rebuilt: rec.folded_into, report_path: `/r/${del.share_token}` };
        } else report = { error: `report_rebuild_failed:${res.status}` };
      }
    }
    // the session's hub card said it was the child's lesson: rewrite it once (only a card that went out before)
    if (!rec.card_done) {
      try {
        enqueueTestSessionCard(d.sql, id, playerId, now, origin);
        rec.card_done = true;
      } catch {
        rec.card_done = false;
      }
    }
    // the child's daily record for the session's day, without the test lines (the cards leave test ids out)
    try {
      const day = kstDay(lessonRow(id)?.started_at ?? now);
      const daily = studentDailyCard(d.sql, playerId, day, origin);
      if (daily) enqueueCard(d.sql, daily, now);
    } catch {
      /* the hourly cron writes it again */
    }
    d.sql.run('update lesson_test_marks set moved = ? where lesson_id = ?', [JSON.stringify(rec), id]);
    return report;
  };

  app.post('/v1/admin/lessons/:id/mark-test', async (c) => {
    const id = c.req.param('id');
    const l = lessonRow(id);
    if (!l) return c.json({ error: 'lesson_not_found' }, 404);
    const p = MarkTestSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    const origin = d.sql.get<{ origin: string }>('select origin from lesson_origins where lesson_id = ?', [id])?.origin ?? LCW_SITE_ORIGIN;
    const done = d.sql.get<{ player_id: string; test_player_id: string; at: number; moved: string }>(
      'select player_id, test_player_id, at, moved from lesson_test_marks where lesson_id = ?',
      [id]
    );
    if (done) {
      // marked before: finish a follow-up step that did not get through (a failed report rebuild), else the same record
      const rec = JSON.parse(done.moved) as MarkRecord;
      const report = p.data.dry_run ? null : await markFollowUps(id, done.player_id, rec, d.nowMs(), origin);
      return c.json({ lesson_id: id, already: true, player_id: done.player_id, test_player_id: done.test_player_id, at: done.at, moved: rec, report });
    }
    if (isTestPlayerId(l.player_id)) return c.json({ error: 'already_test_student' }, 409);
    if (!l.ended_at) return c.json({ error: 'lesson_live' }, 409);
    // its own report went out to the guardian: that is not a test session to hide afterwards
    if (d.sql.get('select 1 from report_deliveries where report_id = ?', [`rep-${id}`])) return c.json({ error: 'report_sent' }, 409);
    const testId = `smoke-test-${id}`;
    const utts = d.sql.all<{ id: string; stars: number }>('select id, stars from utterances where session_id = ? and player_id = ?', [id, l.player_id]);
    const uttIds = utts.map((u) => u.id);
    const inUtts = (col: string) => (uttIds.length ? `${col} in (${uttIds.map(() => '?').join(', ')})` : '0');
    const idsOf = (q: string, args: unknown[]) => {
      try {
        return d.sql.all<{ id: string }>(q, args).map((r) => String(r.id));
      } catch {
        return []; // a table this deploy does not have
      }
    };
    const foldedInto = autoOf(id)?.folded_into ?? null;
    const reportRow = foldedInto
      ? (d.sql.get<{ facts: string; body: string; created_at: number; opened_at: number | null }>(
          'select facts, body, created_at, opened_at from reports where id = ?',
          [`rep-${foldedInto}`]
        ) ?? null)
      : null;
    const deliveryRow = foldedInto
      ? (d.sql.get<{ status: unknown; sent_at: unknown; opened_at: unknown; reminder_sent_at: unknown }>(
          'select status, sent_at, opened_at, reminder_sent_at from report_deliveries where report_id = ?',
          [`rep-${foldedInto}`]
        ) ?? null)
      : null;
    const before = reportRow ? { ...reportRow, delivery: deliveryRow } : null;
    const rec: MarkRecord = {
      utterances: uttIds,
      expressions: idsOf('select id from expressions where lesson_id = ? and player_id = ?', [id, l.player_id]),
      memory_cards: idsOf(`select id from memory_cards where player_id = ? and ${inUtts('utterance_id')}`, [l.player_id, ...uttIds]),
      voice_clips_kept: idsOf(`select id from voice_clips where player_id = ? and ${inUtts('utterance_id')}`, [l.player_id, ...uttIds]),
      coins: utts.reduce((n, u) => n + Math.max(0, Number(u.stars)) * COINS_PER_STAR, 0),
      folded_into: foldedInto,
      report_before: before
    };
    if (p.data.dry_run) {
      const { report_before: _b, ...show } = rec;
      return c.json({ lesson_id: id, player_id: l.player_id, test_player_id: testId, dry_run: true, moved: show, report_exists: Boolean(before) });
    }
    const now = d.nowMs();
    runInTransaction(d.sql, () => {
      d.sql.run('update lessons set player_id = ? where id = ?', [testId, id]);
      d.sql.run('update utterances set player_id = ? where session_id = ? and player_id = ?', [testId, id, l.player_id]);
      const move = (table: string, ids: string[]) => {
        if (ids.length) d.sql.run(`update ${table} set player_id = ? where id in (${ids.map(() => '?').join(', ')})`, [testId, ...ids]);
      };
      move('expressions', rec.expressions);
      move('memory_cards', rec.memory_cards);
      d.sql.run('update student_tokens set player_id = ?, expires_at = min(expires_at, ?) where lesson_id = ?', [testId, now, id]);
      d.sql.run('delete from lesson_joins where lesson_id = ?', [id]);
      // out of the report it was folded into (rewritten next); its own row stays as the record of the close
      if (foldedInto) d.sql.run('update lesson_auto_close set folded_into = null where lesson_id = ?', [id]);
      d.sql.run('insert into lesson_test_marks (lesson_id, player_id, test_player_id, at, note, moved) values (?, ?, ?, ?, ?, ?)', [
        id,
        l.player_id,
        testId,
        now,
        p.data.note,
        JSON.stringify(rec)
      ]);
    });
    const report = await markFollowUps(id, l.player_id, rec, now, origin);
    const { report_before: _b, ...show } = rec;
    return c.json({ lesson_id: id, player_id: l.player_id, test_player_id: testId, moved: show, report });
  });

  const dailyRows = (where: string, params: unknown[]) =>
    d.sql.all<Record<string, number | string>>(
      `select player_id, count(*) as utterances, coalesce(sum(case when stars > 0 then 1 else 0 end), 0) as passes,
              coalesce(sum(words), 0) as words, coalesce(sum(dur_ms), 0) as speaking_ms,
              count(distinct case when session_kind = 'lesson' then session_id end) as lessons, max(created_at) as last_at
       from utterances where ${where} group by player_id`,
      params
    );

  app.get('/v1/admin/students/:id/daily', (c) => {
    const id = c.req.param('id');
    const days = Math.min(90, Math.max(1, Number(c.req.query('days') ?? 14) || 14));
    const out = [];
    const today = kstDay(d.nowMs());
    for (let i = days - 1; i >= 0; i--) {
      const day = kstDay(kstDayStartMs(today) - i * 86_400_000 + 3_600_000);
      const from = kstDayStartMs(day);
      const r = dailyRows('player_id = ? and created_at >= ? and created_at < ?', [id, from, from + 86_400_000])[0];
      out.push({
        day,
        utterances: Number(r?.utterances ?? 0),
        passes: Number(r?.passes ?? 0),
        words: Number(r?.words ?? 0),
        speaking_ms: Number(r?.speaking_ms ?? 0),
        lessons: Number(r?.lessons ?? 0)
      });
    }
    return c.json(out);
  });

  app.get('/v1/admin/daily', (c) => {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query('day') ?? '') ? c.req.query('day')! : kstDay(d.nowMs());
    const from = kstDayStartMs(day);
    const rows = dailyRows("created_at >= ? and created_at < ? and player_id not like 'smoke-%'", [from, from + 86_400_000]);
    const nick = (id: string) => d.sql.get<{ nickname: string }>('select nickname from players where id = ?', [id])?.nickname ?? id;
    return c.json({ day, students: rows.map((r) => ({ ...r, nickname: nick(String(r.player_id)) })) });
  });

  /* ---------- student ---------- */

  app.post('/v1/join', async (c) => {
    const now = d.nowMs();
    const hour = Math.floor(now / 3_600_000);
    const client = (c.req.header('cf-connecting-ip') ?? 'local').slice(0, 64);
    const fails = d.sql.get<{ n: number }>('select n from join_failures where hour = ?', [hour])?.n ?? 0;
    const mine = d.sql.get<{ n: number }>('select n from join_failures_by_client where hour = ? and client = ?', [hour, client])?.n ?? 0;
    if (fails >= JOIN_FAILS_PER_HOUR_ALL || mine >= JOIN_FAILS_PER_HOUR) return c.json({ error: 'too_many_attempts' }, 429);
    const p = JoinSchema.safeParse(await c.req.json());
    const row = p.success
      ? d.sql.get<{ lesson_id: string; player_id: string }>(
          'select lesson_id, player_id from lesson_joins where code = ? and expires_at > ?',
          [p.data.code, now]
        )
      : undefined;
    if (!row) {
      d.sql.run('insert into join_failures (hour, n) values (?, 1) on conflict(hour) do update set n = n + 1', [hour]);
      d.sql.run(
        'insert into join_failures_by_client (hour, client, n) values (?, ?, 1) on conflict(hour, client) do update set n = n + 1',
        [hour, client]
      );
      d.sql.run('delete from join_failures_by_client where hour < ?', [hour - 1]);
      return c.json({ error: 'invalid_code' }, 404);
    }
    const token = hex(d.randomBytes(24));
    d.sql.run('insert into student_tokens (token_hash, lesson_id, player_id, expires_at) values (?, ?, ?, ?)', [
      await d.sha256Hex(token),
      row.lesson_id,
      row.player_id,
      now + STUDENT_TOKEN_TTL_MS
    ]);
    const pl = d.sql.get<{ nickname: string; level: string }>('select nickname, level from players where id = ?', [row.player_id]);
    return c.json({
      student_token: token,
      lesson_id: row.lesson_id,
      player_id: row.player_id,
      nickname: pl?.nickname ?? '',
      level: pl?.level ?? 'L1',
      // The device records a turn only when the guardian turned voice_store on (voice.ts); the server checks again.
      voice_store: d.db.hasActiveConsent(row.player_id, 'voice_store')
    });
  });

  const student = (req: Request) => studentFromRequest(d, req);
  const lessonStarsOf = (lessonId: string, playerId: string): number =>
    Number(
      d.sql.get<{ n: number | null }>("select coalesce(sum(stars), 0) as n from utterances where session_id = ? and player_id = ? and ctx <> 'trade'", [
        lessonId,
        playerId
      ])?.n ?? 0
    );

  /* Polled every 1.2 s by the student client (docs/19 §4). `since` is the previous `server_now`; `scene` and `ui`
     tell the director console what the student's screen shows right now. */
  app.get('/v1/lesson/state', async (c) => {
    const s = await student(c.req.raw);
    if (!s) return c.json({ error: 'student_only' }, 401);
    const now = d.nowMs();
    // A tutoring seat is in use once its child is in a lesson (seats.ts markSeatUse; refund ends at first use).
    markSeatUse(d.sql, s.player_id, now, 'lesson');
    // `away=adventure`: the child is on /adventure/ in this tab (docs/22): a sign of life that keeps the lesson open (the
    // idle sweep, LESSON_IDLE_CLOSE_MS) and shows the console where the child is, but the world stage's own minutes do
    // not run and the stage never moves on while the child is not in the world.
    const away = c.req.query('away') === 'adventure';
    // The stage's planned minutes of the child's own time are over: on to the next one (LESSON_CHILD_GAP_MS).
    if (!away) childTick(s.lesson_id, now);
    const advanced = away ? null : autoAdvance(s.lesson_id, now);
    const st = stateOf(s.lesson_id);
    const l = lessonRow(s.lesson_id);
    const plan = getLessonPlan(st?.plan_id);
    const stage = st ? planStage(plan, st.stage_id) : undefined;
    const scene = c.req.query('scene');
    const ui = c.req.query('ui');
    const mic = c.req.query('mic');
    const micIssue = c.req.query('mic_issue');
    const micTurns = c.req.query('mic_turns');
    d.sql.run(
      `insert into lesson_presence (lesson_id, last_seen_at, scene_id, ui, mic, mic_issue, mic_turns) values (?, ?, ?, ?, ?, ?, ?)
       on conflict(lesson_id) do update set last_seen_at = excluded.last_seen_at,
         scene_id = coalesce(excluded.scene_id, lesson_presence.scene_id), ui = coalesce(excluded.ui, lesson_presence.ui),
         mic = coalesce(excluded.mic, lesson_presence.mic), mic_issue = coalesce(excluded.mic_issue, lesson_presence.mic_issue),
         mic_turns = coalesce(excluded.mic_turns, lesson_presence.mic_turns)`,
      [
        s.lesson_id,
        now,
        away ? 'adventure' : scene && /^[a-z_]{1,32}$/.test(scene) ? scene : null,
        ui === '3d' || ui === 'cards' ? ui : null,
        mic && (LESSON_MIC_STATUSES as readonly string[]).includes(mic) ? mic : null,
        micIssue && MIC_ISSUE_RE.test(micIssue) ? micIssue : null,
        micTurns && MIC_TURNS_RE.test(micTurns) ? micTurns : null
      ]
    );
    const live = liveForStudent(s.lesson_id, c.req.query('cursor'), now);
    const stageStartedAt =
      d.sql.get<{ at: number | null }>('select max(at) as at from lesson_stage_log where lesson_id = ?', [s.lesson_id])?.at ?? null;
    const stageNpc = stage?.npcId ?? 'guide';
    return c.json({
      lesson_id: s.lesson_id,
      plan_id: plan.id,
      stage_id: st?.stage_id ?? null,
      stage_goal_ko: stage?.studentGoalKo ?? '',
      stage_goal_en: stage?.studentGoalEn ?? '',
      mode: stage?.mode ?? 'guided',
      scene_id: stage?.sceneId ?? 'plaza',
      npc_id: stage?.npcId ?? 'guide',
      hint: stage?.hint ?? 'full',
      targets: st?.targets ?? [],
      offers: offersOf(plan, st?.targets ?? []),
      possessed_npc_id: possessedOf(s.lesson_id),
      npc_lines: live.npc_lines,
      events: live.events,
      // things the teacher handed over since the cursor (R325): the world puts each in hand once
      gifts: live.gifts,
      cursor: live.cursor,
      ended: Boolean(l?.ended_at),
      // The child's one coin balance (home-world ledger), so the 3D HUD and /join show it from the first poll.
      coins_balance: d.coins ? d.coins.balance(s.player_id) : null,
      // Stars this child earned in this lesson (the HUD star chip during a lesson), and the stage NPC's opening line
      // for the dialog window (the stage's script, not the NPC's solo greeting).
      lesson_stars: lessonStarsOf(s.lesson_id, s.player_id),
      npc_line_en: stage?.teacherScriptEn ?? '',
      // The stage NPC's follow-up questions, in order (the dialog asks them after the script line; when they are
      // done it says so with POST /v1/lesson/stage-done and the stage moves on).
      follow_ups_en: stage?.followUpsEn ?? [],
      // The stage just moved on by itself on this poll (null otherwise): the world may cheer.
      auto_advanced: advanced,
      // When the current stage began (server clock, same as npc_lines.at): lines before it belong to the last stage.
      stage_started_at: stageStartedAt,
      // The teacher's newest line as the stage NPC in this stage, however old: after a reload the first poll only
      // carries the last 20 s of lines, and the dialog window must still open with the follow-up, not the script.
      // Whether a teacher is with the child now (console heartbeat): the world shows a teacher tag, or "혼자 놀기".
      teacher: (({ present, name, since }) => ({ present, name, since, in_world: teacherInWorld(s.lesson_id, now) }))(teacherOf(s.lesson_id, now)),
      stage_last_line_en:
        stageStartedAt === null
          ? null
          : (d.sql.get<{ text: string }>(
              "select text from lesson_live where lesson_id = ? and type = 'line' and npc_id = ? and at >= ? order by seq desc limit 1",
              [s.lesson_id, stageNpc, stageStartedAt]
            )?.text ?? null),
      server_now: now
    });
  });

  // The stage NPC asked all its follow-up questions (talk lane dialog, followUps): the stage is done. A stage that is
  // not the running one any more (the teacher moved it, a late resend) changes nothing.
  app.post('/v1/lesson/stage-done', async (c) => {
    const s = await student(c.req.raw);
    if (!s) return c.json({ error: 'student_only' }, 401);
    const p = StageDoneSchema.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    const advanced = autoAdvance(s.lesson_id, d.nowMs(), { stageId: p.data.stage_id });
    return c.json({ ok: true, auto_advanced: advanced, stage_id: stateOf(s.lesson_id)?.stage_id ?? null });
  });

  /**
   * R326: the child skipped a follow-up or closed the window with nothing said. Logged once per client_id for the
   * console; never moves a stage, never pays.
   */
  app.post('/v1/lesson/skip', async (c) => {
    const s = await student(c.req.raw);
    if (!s) return c.json({ error: 'student_only' }, 401);
    const p = SkipSchema.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    const l = lessonRow(s.lesson_id);
    if (!l || l.ended_at) return c.json({ error: 'lesson_ended' }, 409);
    d.sql.run('insert or ignore into lesson_skips (lesson_id, client_id, at, stage_id, kind, tried, question) values (?, ?, ?, ?, ?, ?, ?)', [
      s.lesson_id,
      p.data.client_id,
      d.nowMs(),
      p.data.stage_id,
      p.data.kind,
      p.data.tried ? 1 : 0,
      p.data.question
    ]);
    const n = Number(d.sql.get<{ n: number }>('select count(*) as n from lesson_skips where lesson_id = ?', [s.lesson_id])?.n ?? 0);
    return c.json({ ok: true, skips: n });
  });

  /**
   * What the child can trade with the teacher (R325): the teacher's things (content, never run out) and the child's own
   * things that can be handed over (home world). The trade window asks this when it opens.
   */
  app.get('/v1/lesson/trade', async (c) => {
    const s = await student(c.req.raw);
    if (!s) return c.json({ error: 'student_only' }, 401);
    const l = lessonRow(s.lesson_id);
    return c.json({ stock: TEACHER_STOCK, owned: d.trades ? d.trades.owned(s.player_id) : [], trades: tradesOf(s.lesson_id, 5), ended: Boolean(l?.ended_at) });
  });

  /**
   * A trade with the teacher (R325): the child says one of this trade's sentences (tradeOffers); the server scores it
   * like a lesson sentence and only a pass moves the things. One client_id = one trade (a lost answer or a resend never
   * moves things twice). Stored as a lesson utterance with ctx 'trade' (the lesson's talk, never a stage pass: the
   * auto-advance counts ctx = the stage id) and as a lesson_trades row the console lists.
   */
  app.post('/v1/lesson/trade', async (c) => {
    const s = await student(c.req.raw);
    if (!s) return c.json({ error: 'student_only' }, 401);
    const p = TradeSchema.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    const u = p.data;
    const l = lessonRow(s.lesson_id);
    if (!l || l.ended_at) return c.json({ error: 'lesson_ended' }, 409);
    if (!d.trades) return c.json({ error: 'trades_unavailable' }, 503);
    const seen = d.sql.get<{ response: string; ok: number }>('select response, ok from lesson_trades where lesson_id = ? and client_id = ?', [s.lesson_id, u.client_id]);
    if (seen?.response) return c.json({ ...(JSON.parse(seen.response) as object), replayed: true });
    // one trade per dialog window (review R326: "one more star" in the same window gave a second lantern)
    if (u.window_id) {
      const won = d.sql.get<{ response: string }>("select response from lesson_trades where lesson_id = ? and window_id = ? and kind = 'trade' and ok = 1", [s.lesson_id, u.window_id]);
      if (won?.response) return c.json({ ...(JSON.parse(won.response) as object), replayed: true });
    }
    const count = Number(d.sql.get<{ n: number }>("select count(*) as n from lesson_trades where lesson_id = ? and kind = 'trade' and ok = 1", [s.lesson_id])?.n ?? 0);
    if (count >= LESSON_TRADES_MAX) return c.json({ error: 'too_many_trades' }, 429);
    // tries are bounded too (each one is a stored talk row)
    const tries = Number(d.sql.get<{ n: number }>("select count(*) as n from lesson_trades where lesson_id = ? and kind = 'trade'", [s.lesson_id])?.n ?? 0);
    if (tries >= LESSON_TRADES_MAX * 4) return c.json({ error: 'too_many_trades' }, 429);
    // the thing the child offers must be the child's own, and the sentence one of this trade's
    let giveKey: string | null = null;
    if (u.give_item_id) {
      const own = d.trades.owned(s.player_id).find((x) => x.item_id === u.give_item_id);
      if (!own) return c.json({ error: 'item_not_owned' }, 409);
      giveKey = own.item_key;
    }
    if (!u.get_key && !giveKey) return c.json({ error: 'nothing_to_trade' }, 400);
    const level = (d.sql.get<{ level: string }>('select level from players where id = ?', [s.player_id])?.level ?? 'L1') as 'L1' | 'L2' | 'L3' | 'L4' | 'L5' | 'L6';
    const offers = tradeOffers({ getKey: u.get_key, giveKey, level });
    // R326 ⑫: own words (no sentence picked) count as the highest-star trade sentence they pass with no hint
    const own = !u.target_text
      ? [...offers]
          .sort((a, b) => b.stars - a.stars)
          .find((o) => scoreUtterance({ targetText: o.text, spokenTranscript: u.transcript, level, hintLevel: 'none', stars: o.stars, hintTags: o.hintTags }).pass)
      : undefined;
    const offer = own ?? offers.find((o) => o.text === u.target_text);
    if (!offer && u.target_text) return c.json({ error: 'not_a_trade_sentence', offers: offers.map((o) => o.text) }, 400);
    if (!offer) {
      // own words that carry no trade sentence: no trade, the teacher's answer says how (stored for a resend)
      const answer = {
        pass: false,
        score: 0,
        stars: 0,
        feedback_ko: tradeNotUnderstood(offers[0]!.text).ko,
        feedback_en: tradeNotUnderstood(offers[0]!.text).en,
        coins_total: d.coins ? d.coins.balance(s.player_id) : 0,
        lesson_stars: lessonStarsOf(s.lesson_id, s.player_id),
        trade: { done: false, get_key: u.get_key, give_key: giveKey, item_id: null, location: null, reason: 'not_understood' }
      };
      return c.json(answer);
    }
    const now = d.nowMs();
    const chosen = own ? own.stars : u.chosen_stars;
    const r = scoreUtterance({ targetText: offer.text, spokenTranscript: u.transcript, level, hintLevel: own ? 'none' : u.hint_level, stars: chosen, hintTags: offer.hintTags });
    let stars = r.pass ? Math.min(chosen, r.starCap) : 0;
    const typedCapped = TYPED_INPUT_SOURCES.has(u.stt_source) && stars > TYPED_INPUT_MAX_STARS;
    if (typedCapped) stars = TYPED_INPUT_MAX_STARS;
    const uttId = `utt-${s.lesson_id}-${now}-${hex(d.randomBytes(3))}`;
    d.db.logUtterance({
      id: uttId,
      player_id: s.player_id,
      world_id: 'lesson-mode',
      session_id: s.lesson_id,
      session_kind: 'lesson',
      ctx: 'trade',
      mode: 'guided',
      interlocutor: 'teacher',
      first_text: u.transcript,
      target_text: offer.text,
      final_text: u.transcript,
      words: wordsOf(u.transcript),
      l1_words: (u.transcript.match(/[가-힣]+/g) ?? []).length,
      dur_ms: u.dur_ms,
      latency_ms: u.latency_ms,
      stars,
      hint_level: u.hint_level,
      attempts: 1,
      score: r.score,
      confidence: u.confidence,
      source: u.stt_source,
      audio_first: null,
      audio_final: null,
      created_at: now
    });
    recordMinuteAt(s.lesson_id, now);
    let moved: { got_item_id: string | null; got_location: 'bag' | 'chest' | null } | null = null;
    let reason: string | null = null;
    if (r.pass) {
      const a = d.trades.apply({ playerId: s.player_id, lessonId: s.lesson_id, tradeId: `${s.lesson_id}-${u.client_id}`, giveItemId: u.give_item_id, getKey: u.get_key, nowMs: now });
      if (a.ok) moved = { got_item_id: a.got_item_id, got_location: a.got_location };
      else reason = a.reason;
    }
    const reply = moved ? tradeReplyEn({ getKey: u.get_key, giveKey }) : null;
    if (reply) insertLive({ id: `npc-${hex(d.randomBytes(6))}`, lessonId: s.lesson_id, at: now, type: 'line', npcId: TEACHER_SPEAKER_ID, text: reply });
    const fb = feedbackOf({ pass: r.pass, stars, chosen, capped: r.pass && r.starCap < chosen, mode: 'guided', coreMissed: r.coreTotal > 0 && r.coreMatchRate === 0, typedCapped, repeat: false });
    const answer = {
      pass: r.pass,
      score: Math.round(r.score * 1000) / 1000,
      stars,
      ...fb,
      ...(reply ? { feedback_en: reply } : {}),
      coins_total: d.coins ? d.coins.balance(s.player_id) : 0,
      lesson_stars: lessonStarsOf(s.lesson_id, s.player_id),
      trade: { done: Boolean(moved), get_key: moved ? u.get_key : null, give_key: moved ? giveKey : null, item_id: moved?.got_item_id ?? null, location: moved?.got_location ?? null, reason }
    };
    d.sql.run(
      `insert or replace into lesson_trades (lesson_id, client_id, player_id, at, kind, get_key, give_item_id, give_key, target_text, transcript, stars, ok, reason, response, window_id)
       values (?, ?, ?, ?, 'trade', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [s.lesson_id, u.client_id, s.player_id, now, u.get_key, u.give_item_id, giveKey, offer.text, u.transcript, stars, moved ? 1 : 0, reason, JSON.stringify(answer), u.window_id ?? null]
    );
    return c.json(answer);
  });

  app.post('/v1/lesson/utterance', async (c) => {
    const s = await student(c.req.raw);
    if (!s) return c.json({ error: 'student_only' }, 401);
    const p = UtteranceSchema.safeParse(await c.req.json());
    if (!p.success) return c.json({ error: 'invalid', issues: p.error.issues }, 400);
    const u = p.data;
    const now = d.nowMs();
    // A resend of an answer already stored (its response was lost, or it waited in the device outbox): the same
    // result again, never a second utterance or coin credit. The balance and star sum are today's.
    if (u.client_id) {
      const seen = d.sql.get<{ response: string; at: number }>(
        'select response, at from lesson_utterance_clients where lesson_id = ? and client_id = ?',
        [s.lesson_id, u.client_id]
      );
      // The first copy is still being stored (the voice upload offer awaits): this resend is not a second answer.
      if (seen && !seen.response && now - seen.at < UTTERANCE_CLAIM_STALE_MS) return c.json({ error: 'in_progress' }, 409);
      if (seen && seen.response) {
        const first = JSON.parse(seen.response) as Record<string, unknown>;
        const en = first.feedback_en ?? feedbackEnFromKo(first.feedback_ko);
        return c.json({
          ...first,
          ...(en ? { feedback_en: en } : {}),
          ...(d.coins ? { coins_total: d.coins.balance(s.player_id) } : {}),
          lesson_stars: lessonStarsOf(s.lesson_id, s.player_id),
          replayed: true
        });
      }
      // Claimed before anything awaits, so two copies arriving together are stored once.
      d.sql.run('insert or replace into lesson_utterance_clients (lesson_id, client_id, response, at) values (?, ?, ?, ?)', [
        s.lesson_id,
        u.client_id,
        '',
        now
      ]);
    }
    const st = stateOf(s.lesson_id);
    const plan = getLessonPlan(st?.plan_id);
    // The stage the child answered in, if the teacher really opened it in this lesson; else the current one.
    const answered =
      u.stage_id && u.stage_id !== st?.stage_id
        ? d.sql.get<{ n: number }>('select count(*) as n from lesson_stage_log where lesson_id = ? and stage_id = ?', [s.lesson_id, u.stage_id])
            ?.n
          ? planStage(plan, u.stage_id)
          : undefined
        : undefined;
    const stage = answered ?? (st ? planStage(plan, st.stage_id) : undefined);
    const mode = stage?.mode ?? 'guided';
    const level = (d.sql.get<{ level: string }>('select level from players where id = ?', [s.player_id])?.level ?? 'L1') as
      | 'L1'
      | 'L2'
      | 'L3'
      | 'L4'
      | 'L5'
      | 'L6';
    let pass: boolean;
    let score: number;
    let stars: number;
    let capped = false;
    let coreMissed = false;
    // R326 ⑫ (Dan 11-19 "억지 교육"): the child talks in their own words (no target picked). In a guided stage what
    // they said still does the stage's mission when it carries one of the stage's sentences (scored like that sentence, best stars first);
    // anything else is free talk, scored by how much was said. The row keeps the sentence it matched.
    const mission = !u.target_text && stage && mode !== 'free' ? missionMatch(stage, answered ? [] : (st?.targets ?? []), u.transcript, level) : null;
    const targetText = u.target_text || mission?.text || '';
    if (mission) {
      pass = true;
      score = mission.score;
      stars = mission.stars;
    } else if (mode === 'free' || !targetText) {
      const f = scoreFreeTalk(u.transcript);
      ({ pass, score, stars } = f);
    } else {
      const offer = plan.stages.flatMap((x) => x.targets).find((t) => t.text === u.target_text);
      const r = scoreUtterance({
        targetText: u.target_text,
        spokenTranscript: u.transcript,
        level,
        hintLevel: u.hint_level,
        stars: u.chosen_stars,
        hintTags: offer?.hintTags
      });
      pass = r.pass;
      score = r.score;
      stars = r.pass ? Math.min(u.chosen_stars, r.starCap) : 0;
      capped = r.pass && r.starCap < u.chosen_stars;
      coreMissed = r.coreTotal > 0 && r.coreMatchRate === 0;
    }
    // Typed or card-assembled sentences are not speech: two stars at most (docs/04 §4.1, same as /v1/converse/score).
    const typedCapped = TYPED_INPUT_SOURCES.has(u.stt_source) && stars > TYPED_INPUT_MAX_STARS;
    if (typedCapped) stars = TYPED_INPUT_MAX_STARS;
    // Stars once per goal (R2627): the stage's passes so far decide what this answer adds; the row keeps only that,
    // so the lesson's star sum, the coins and the stage's pass count never grow from saying the same thing again.
    const passedBefore = d.sql.all<PassedBefore>(
      'select target_text, final_text as transcript, stars from utterances where session_id = ? and player_id = ? and ctx = ? and stars > 0',
      [s.lesson_id, s.player_id, stage?.id ?? 'lesson']
    );
    const once = starsOnce(passedBefore, { pass, stars, targetText, transcript: u.transcript });
    const shownStars = once.repeat ? 0 : stars;
    // the sentence's own quality (a memory card is graded by how well it was said, not by what it added)
    const earnedStars = stars;
    stars = once.stars;
    const uttId = `utt-${s.lesson_id}-${now}-${hex(d.randomBytes(3))}`;
    d.db.logUtterance({
      id: uttId,
      player_id: s.player_id,
      world_id: 'lesson-mode',
      session_id: s.lesson_id,
      session_kind: 'lesson',
      ctx: stage?.id ?? 'lesson',
      // R2861①: own words with no sentence on screen are free talk in the growth metrics, whatever the stage's mode
      mode: targetText ? mode : 'free',
      // Fixed at arrival: with the teacher present (console heartbeat) 'teacher', the child alone 'self'.
      interlocutor: teacherOf(s.lesson_id, now).present ? 'teacher' : 'self',
      first_text: u.transcript,
      target_text: targetText,
      final_text: u.transcript,
      words: wordsOf(u.transcript),
      l1_words: (u.transcript.match(/[가-힣]+/g) ?? []).length,
      dur_ms: u.dur_ms,
      latency_ms: u.latency_ms,
      stars,
      hint_level: u.hint_level,
      attempts: 1,
      score,
      confidence: u.confidence,
      source: u.stt_source,
      audio_first: null,
      audio_final: null,
      created_at: now
    });
    recordMinuteAt(s.lesson_id, now);
    if (once.repeat) {
      d.sql.run('insert or replace into lesson_repeats (utterance_id, lesson_id, best) values (?, ?, ?)', [uttId, s.lesson_id, earnedStars]);
    }
    // One balance everywhere (coordinator 11-16): the ledger, credited once per utterance id.
    const coinsTotal = d.coins
      ? d.coins.credit(s.player_id, stars * COINS_PER_STAR, `lesson:${uttId}`, now)
      : Number(d.sql.get<{ s: number }>('select coalesce(sum(stars), 0) as s from utterances where player_id = ?', [s.player_id])?.s ?? 0) *
        COINS_PER_STAR;
    // WP-310: a lesson line passed with 2+ stars becomes a memory card (one per lesson and sentence), reviewed later
    // in solo play like any other card (dialog domain, review.ts).
    // a repeat adds nothing: the card keeps the utterance that earned it
    if (pass && targetText && !once.repeat) {
      createMemoryCard(d.db, {
        cardId: `mc-${s.lesson_id}-${bankTextKey(targetText).replace(/[^a-z0-9]+/g, '-').slice(0, 60)}`,
        playerId: s.player_id,
        utteranceId: uttId,
        itemId: `lesson-${uttId}|${stage?.id ?? 'lesson'}`,
        origin: 'lesson',
        stars: earnedStars,
        nowMs: now
      });
    }
    const from = kstDayStartMs(kstDay(now));
    const today = d.sql.get<{ n: number }>('select count(*) as n from utterances where player_id = ? and created_at >= ?', [
      s.player_id,
      from
    ]);
    const answer = {
      pass,
      score: Math.round(score * 1000) / 1000,
      // What this answer earned on screen: a top-up shows its own stars (the row keeps the difference), a repeat 0.
      stars: shownStars,
      ...(once.repeat ? { repeat: true } : {}),
      // R326 ⑫: own words that did the stage's mission (the sentence they matched)
      ...(mission ? { mission_text: mission.text } : {}),
      // The child's screen shows feedback_en (the Korean only as the help line); a resend of an answer stored before
      // feedback_en existed finds it from the Korean line (feedbackEnFromKo).
      ...feedbackOf({ pass, stars: shownStars, chosen: mission ? mission.stars as 1 | 2 | 3 : u.chosen_stars, capped, mode: targetText ? mode : 'free', coreMissed, typedCapped, repeat: once.repeat }),
      coins_total: coinsTotal,
      // This lesson's star sum right after this answer was stored: the HUD chip takes it as is (adding the answer's
      // stars to its own count could count one twice when a poll lands between the store and this answer).
      lesson_stars: lessonStarsOf(s.lesson_id, s.player_id),
      utterances_today: Number(today?.n ?? 0)
    };
    if (u.client_id) {
      // The stored answer for a resend (written before anything awaits, so the claim is never left empty by a failure
      // further down); the voice upload ticket is for this request only.
      d.sql.run('update lesson_utterance_clients set response = ? where lesson_id = ? and client_id = ?', [
        JSON.stringify(answer),
        s.lesson_id,
        u.client_id
      ]);
    }
    // Enough passes in the running stage: on to the next one. Not stored with the answer (a resend must not say it again).
    const advanced = pass ? autoAdvance(s.lesson_id, now) : null;
    const audioUpload = d.offerVoiceUpload
      ? await d.offerVoiceUpload({ playerId: s.player_id, utteranceId: uttId, source: u.stt_source, nowMs: now })
      : null;
    return c.json({ ...answer, ...(advanced ? { auto_advanced: advanced } : {}), ...(audioUpload ? { audio_upload: audioUpload } : {}) });
  });

  // The cron (platform.ts /internal/cron) runs the idle sweep through this, without an HTTP round trip.
  return Object.assign(app, { sweepIdleLessons });
}

/**
 * What happened to one auto-closed lesson's hub card: 'sent' (queued), 'empty' (the child never came), 'test' (smoke
 * student), 'stale' (last sign of life over LESSON_AUTO_CARD_MAX_AGE_MS), or 'failed:<why>'. The ops run keeps it.
 */
export type AutoCloseOutcome = { lesson_id: string; card: 'sent' | 'empty' | 'test' | 'stale' | `failed:${string}` };

export type IdleSweepResult = {
  open: number;
  idle: Array<{ lesson_id: string; test: boolean; last_activity_at: number; idle_min: number }>;
  closed: string[];
  cards: AutoCloseOutcome[];
  dry_run: boolean;
};
