import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { TALK_BLOCKED_LINE, TALK_LIMITS } from '@lcw/content';
import { PlatformDO, type LcwEnv } from '../platform.js';
import { fakeDurableStorage } from './fake-do.js';

/**
 * R3227 (Dan 12-05 "자유도 있게 회화하는 것이 key 목표"): POST /v1/converse/reply — the NPC answers free talk.
 * The model goes only through runAiCapped (seat cap, ladder, daily cap); its answer is validated and guard-checked;
 * the bank answers when the quota is out, the model fails or its answer is refused; no id ever reaches the model.
 */

const TOKEN = 'op-token-0123456789abcdef';
const op = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };

const GOOD = { response: { reply: "I'm playing in the sun! What do you like to do?", ideas: [{ stars: 1, text: 'I play today.' }, { stars: 2, text: 'I play with my friend today.' }, { stars: 3, text: 'I play with my friend today because it is fun.' }] } };

async function setup(answer: () => unknown = () => GOOD, env: Partial<LcwEnv> = {}) {
  const calls: unknown[] = [];
  const ai = { run: async (_model: string, input: unknown) => { calls.push(input); return answer(); } };
  const p = new PlatformDO({ storage: fakeDurableStorage() }, { PLATFORM: undefined as never, LCW_OPERATOR_TOKEN: TOKEN, BUILD_SHA: 'test', AI: ai, ...env } as LcwEnv);
  const call = (path: string, init: RequestInit = {}) => p.fetch(new Request(`https://lcw.test${path}`, init));
  await call('/v1/admin/players', { method: 'POST', headers: op, body: JSON.stringify({ family_id: 'fam', guardian_id: 'g', player_id: 'kid', nickname: 'Jiho', level: 'L2' }) });
  const tok = 'q'.repeat(48);
  p.sql.run('insert into devices (id, player_id, family_id, token_hash, label, created_at, last_seen_at, revoked_at) values (?, ?, ?, ?, ?, ?, ?, null)', [
    'dev-1', 'kid', 'fam', createHash('sha256').update(tok).digest('hex'), 'tablet', Date.now(), Date.now()
  ]);
  const reply = async (body: Record<string, unknown>, token = tok) => {
    const res = await call('/v1/converse/reply', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ dialog_id: 'dlg-1', npc_ctx: 'errand', ...body }) });
    return { status: res.status, j: (await res.json()) as Record<string, any> };
  };
  const rows = () => p.sql.all<Record<string, any>>("select * from utterances where player_id = 'kid' order by created_at");
  return { p, call, tok, reply, calls, rows };
}

describe('POST /v1/converse/reply', () => {
  it('the model answers: schema-validated line + say-it-better ideas, logged as a free utterance, paid by D3', async () => {
    const { reply, rows, calls } = await setup();
    const { status, j } = await reply({ transcript: "Hi Mia! What are you doing today?", stt_source: 'browser' });
    expect(status).toBe(200);
    expect(j.source).toBe('ai');
    expect(j.line).toContain('playing in the sun');
    expect(j.ideas.map((i: { stars: number }) => i.stars)).toEqual([1, 2, 3]);
    expect(j).toMatchObject({ pass: true, turn: 1, turns_left: TALK_LIMITS.maxTurns - 1 });
    expect(j.stars).toBeGreaterThanOrEqual(2);
    expect(j.coins_earned).toBe(j.stars * 5);
    expect(calls).toHaveLength(1);
    const r = rows();
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ mode: 'free', ctx: 'errand', target_text: '', session_kind: 'solo', interlocutor: 'npc' });
    expect(r[0]!.final_text).toBe('Hi Mia! What are you doing today?');
    expect(r[0]!.stars).toBe(j.stars);
  });

  it('the model input has no id, nickname or world: persona, level and the lines only (AGENTS 4.6)', async () => {
    const { reply, calls } = await setup();
    await reply({ transcript: 'Hi, my name is Jiho and I like cats', history: [{ who: 'npc', text: 'Hi there!' }, { who: 'child', text: 'Jiho is here' }] });
    const sent = JSON.stringify(calls[0]);
    expect(sent).not.toMatch(/Jiho|"kid"|fam-|dev-1|dlg-1|home-kid|player_id|world_id|device_id/);
    expect(sent).toContain('I like cats');
    expect(sent).toContain('Mia');
  });

  it('quota out (daily neurons 0): the bank answers, no model call, the turn is still logged and paid', async () => {
    const { p, call, reply, calls, rows } = await setup();
    const set = await call('/v1/admin/quota', { method: 'POST', headers: op, body: JSON.stringify({ daily_neurons: 0 }) });
    expect(set.status).toBe(200);
    const { j } = await reply({ transcript: 'What is your name?' });
    expect(j.source).toBe('bank');
    expect(j.line).toContain('Mia');
    expect(j.ideas).toHaveLength(3);
    expect(calls).toHaveLength(0);
    expect(rows()).toHaveLength(1);
    expect(p.quota).toBeDefined();
  });

  it('invalid model JSON twice → bank (one retry, docs/04 4.7); wrong shape and Korean too', async () => {
    for (const bad of ['not json', { response: { reply: '안녕하세요!' } }, { response: { oops: 1 } }]) {
      const { reply, calls } = await setup(() => ({ response: bad }));
      const { j } = await reply({ transcript: 'How are you today my friend' });
      expect(j.source, JSON.stringify(bad)).toBe('bank');
      expect(calls).toHaveLength(2);
      expect(j.line).toMatch(/[a-z]/);
    }
  });

  it('a model that throws → bank, nothing breaks', async () => {
    const { reply } = await setup(() => { throw new Error('boom'); });
    const { status, j } = await reply({ transcript: 'Hello there Mia' });
    expect(status).toBe(200);
    expect(j.source).toBe('bank');
  });

  it('guard refuses an unsafe model answer (link, "I am an AI", unsafe word) → bank', async () => {
    for (const reply of ['Visit www.example.com for fun!', "I'm an AI so I do not play.", 'Let us drink some beer!']) {
      const { reply: ask, calls } = await setup(() => ({ response: { reply } }));
      const { j } = await ask({ transcript: 'What do you like to do' });
      expect(j.source, reply).toBe('bank');
      expect(calls.length).toBeGreaterThan(0);
    }
  });

  it('the child words are checked first: private data or unkind words never reach the model and are not stored', async () => {
    const { reply, calls, rows } = await setup();
    const a = await reply({ transcript: 'my phone is 010-1234-5678' });
    expect(a.j).toMatchObject({ blocked: true, source: 'bank', line: TALK_BLOCKED_LINE, pass: false });
    const b = await reply({ transcript: 'you are stupid' });
    expect(b.j.blocked).toBe(true);
    expect(calls).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  it('turns are bounded per window by the server count; then the NPC wraps up without a model call', async () => {
    const { reply, calls, rows } = await setup();
    for (let i = 1; i <= TALK_LIMITS.maxTurns; i++) {
      const { j } = await reply({ transcript: `Hello Mia number ${i} nice day` });
      expect(j.turn).toBe(i);
    }
    const last = await reply({ transcript: 'one more thing please' });
    expect(last.j).toMatchObject({ turns_left: 0, ideas: [], source: 'bank', stars: 0, pass: false });
    expect(calls).toHaveLength(TALK_LIMITS.maxTurns);
    expect(rows()).toHaveLength(TALK_LIMITS.maxTurns);
    // a new window (dialog id) starts again
    expect((await reply({ transcript: 'Hello again Mia', dialog_id: 'dlg-2' })).j.turn).toBe(1);
  });

  it('per-seat fair use (creative AI 60/day, docs/01 5): the 61st model call of a child is answered by the bank', async () => {
    const { reply, calls } = await setup();
    let bank = 0;
    for (let i = 0; i < 64; i++) {
      const { j } = await reply({ transcript: `Hello Mia talk number ${i} today`, dialog_id: `d-${i}` });
      if (j.source === 'bank') bank++;
    }
    expect(calls).toHaveLength(60);
    expect(bank).toBe(4);
  });

  it('typed input earns at most two stars; a one-word hello at L2 still counts (2 words needed, so it does not)', async () => {
    const { reply } = await setup();
    const typed = await reply({ transcript: 'I like this town because it is very fun and nice', stt_source: 'keyboard' });
    expect(typed.j.stars).toBe(2);
    const short = await reply({ transcript: 'Hi', dialog_id: 'dlg-s' });
    expect(short.j).toMatchObject({ pass: false, stars: 0 });
    expect(short.j.coins_earned).toBeUndefined();
  });

  it('the same sentence pays once a day; other sentences keep paying until the daily cap', async () => {
    const { reply } = await setup();
    const first = await reply({ transcript: 'I like this town very much', dialog_id: 'a' });
    const again = await reply({ transcript: 'I like this town very much', dialog_id: 'b' });
    expect(first.j.coins_earned).toBeGreaterThan(0);
    expect(again.j.coins_earned).toBeUndefined();
    expect(again.j.pass).toBe(true);
  });

  it('only a child token may talk (operator route needs the explicit player); no token → 401; bad body → 400', async () => {
    const { call, reply, tok } = await setup();
    const none = await call('/v1/converse/reply', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dialog_id: 'x', npc_ctx: 'cafe', transcript: 'hello' }) });
    expect(none.status).toBe(401);
    expect((await reply({ transcript: '' })).status).toBe(400);
    expect((await reply({ transcript: 'hello', npc_ctx: 'exchange' })).status).toBe(400);
    // the child cannot choose who they are: extra keys are refused by the strict schema
    const forged = await call('/v1/converse/reply', { method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify({ dialog_id: 'x', npc_ctx: 'cafe', transcript: 'hello', stars: 3 }) });
    expect(forged.status).toBe(400);
  });
});
