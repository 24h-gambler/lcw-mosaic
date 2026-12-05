/**
 * R3227 arena trophies on the server (docs/03 D9 "이긴 쪽은 트로피 점수를 얻습니다", docs/19 §11).
 *
 * The room Durable Object (room.ts WorldRoomDO) runs the round with sim-core `ArenaCore` and, when a round ends with a
 * winner, posts the winners' keys here (internal route, never reachable from outside). The platform writes one row per
 * child per round (the round id is the ref: a resend writes nothing twice), caps each child's day (KST) at
 * TUNING.arena.serverCaps.dailyTrophies, and only for a child who belongs to that family room (their own family or the
 * Duo payer's, as roomSeatFor seats them). No coin moves: a trophy is a score, and a fall in the arena costs nothing.
 * The screen never names its own points (AGENTS 4.7); it reads `GET /v1/arena/trophies` with its device or lesson token.
 */
import { z } from 'zod';
import { kstDayStart } from '@lcw/content';
import { ROOM_ID_RE, TUNING, isArenaRule } from '@lcw/sim-core';

export const ARENA_SCHEMA = `
create table if not exists arena_trophies (player text not null, ref text not null, points integer not null, rule text not null, at integer not null, primary key (player, ref));
create index if not exists arena_trophies_at on arena_trophies (player, at);
`;

interface ArenaSql {
  run(sql: string, params?: unknown[]): void;
  get<T extends Record<string, unknown>>(sql: string, params?: unknown[]): T | undefined;
}

export const ArenaResultSchema = z.object({
  room: z.string().regex(ROOM_ID_RE),
  /** the round's start (ms, the room's clock): with the room it names the round */
  round: z.number().int().positive(),
  rule: z.string().refine(isArenaRule),
  winners: z.array(z.string().min(1).max(64)).max(TUNING.multi.roomCapacity)
});
export type ArenaResultBody = z.infer<typeof ArenaResultSchema>;

/**
 * Writes the winners' trophies. `roomOf(player)` = the family room the server seats that child in (null = unknown
 * player); a key that does not sit in `room` (a forged name, a friend's pass key) gets nothing.
 */
export function recordArenaResult(sql: ArenaSql, body: ArenaResultBody, now: number, roomOf: (playerId: string) => string | null): Array<{ player: string; points: number; capped?: true; repeated?: true }> {
  const out: Array<{ player: string; points: number; capped?: true; repeated?: true }> = [];
  if (!body.room.startsWith('family-')) return out;
  const ref = `arena:${body.room}:${body.round}`;
  const cap = TUNING.arena.serverCaps.dailyTrophies;
  for (const player of [...new Set(body.winners)]) {
    if (roomOf(player) !== body.room) continue;
    if (sql.get('select 1 as x from arena_trophies where player = ? and ref = ?', [player, ref])) {
      out.push({ player, points: 0, repeated: true });
      continue;
    }
    const today = Number(sql.get<{ s: number | null }>('select sum(points) as s from arena_trophies where player = ? and at >= ?', [player, kstDayStart(now)])?.s ?? 0);
    const points = Math.max(0, Math.min(TUNING.arena.trophyWin, cap - today));
    // a capped day still writes the row (0 points): the round is counted once, a resend after midnight pays nothing
    sql.run('insert into arena_trophies (player, ref, points, rule, at) values (?, ?, ?, ?, ?)', [player, ref, points, body.rule, now]);
    out.push(points < TUNING.arena.trophyWin ? { player, points, capped: true } : { player, points });
  }
  return out;
}

/** What the child's own screen shows (G04 거울 · G13 대기실): the total, today's points, the day's cap, rounds won. */
export function trophiesOf(sql: ArenaSql, player: string, now: number): { total: number; today: number; day_cap: number; wins: number } {
  const all = sql.get<{ s: number | null; n: number }>('select sum(points) as s, count(*) as n from arena_trophies where player = ?', [player]);
  const today = sql.get<{ s: number | null }>('select sum(points) as s from arena_trophies where player = ? and at >= ?', [player, kstDayStart(now)]);
  return { total: Number(all?.s ?? 0), today: Number(today?.s ?? 0), day_cap: TUNING.arena.serverCaps.dailyTrophies, wins: Number(all?.n ?? 0) };
}
