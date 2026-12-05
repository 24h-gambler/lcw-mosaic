/**
 * R3227 wear on the client (docs/03 D3 수리(비복습 내구도), D9; server apps/edge/src/wear.ts). The world reports each use
 * of the weapon or tool in hand (`WorldHandle.onWear`); sending one request per swing would spend the free request
 * budget, so this gathers them and sends one `POST /v1/items/wear {item_key, uses, request_id}` per key every
 * `flushUses` uses or `flushMs` (whichever first), when a thing just wore out, and when the window hides — at most
 * `usesPerRequest` uses a request (TUNING.wear). A request that fails on the way (no network, 429, 5xx) keeps its
 * request id and goes again later, so the server counts it once. Durability itself is the server's: this only
 * predicts "worn out" from the last server view minus the uses not yet answered, so the hand turns into a bare hand at
 * once and the HUD can say so.
 */
import { TUNING, isBroken, usesUntilBroken, wearKeyOf } from '@lcw/sim-core';

export interface WearBatch {
  item_key: string;
  uses: number;
  request_id: string;
}
/** What the server answered: `ok` with the carried things of that key, `retry` (send the same batch later) or `drop`. */
export type WearSendResult = { kind: 'ok'; items: Array<{ durability: number }> } | { kind: 'retry' } | { kind: 'drop' };

export interface WearThing {
  item_key: string;
  location: string;
  durability: number;
}

export interface WearBatcherOptions {
  send(batch: WearBatch, keepalive: boolean): Promise<WearSendResult>;
  newId(): string;
  /** a carried thing just wore out (predicted): the HUD line */
  onBroke?(itemKey: string): void;
  /** the broken set changed */
  onChange?(broken: ReadonlySet<string>): void;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(t: unknown): void;
  flushUses?: number;
  flushMs?: number;
  maxPerRequest?: number;
}

export class WearBatcher {
  /** uses left until every carried thing of the key is broken, from the last server view */
  private left = new Map<string, number>();
  private pending = new Map<string, number>();
  /** sent or waiting to be sent again (same request id) */
  private queue: WearBatch[] = [];
  private sending: Promise<void> | null = null;
  private timer: unknown = null;
  private brokenNow = new Set<string>();
  readonly sent: WearBatch[] = [];
  private readonly o: Required<Pick<WearBatcherOptions, 'flushUses' | 'flushMs' | 'maxPerRequest'>> & WearBatcherOptions;

  constructor(o: WearBatcherOptions) {
    this.o = {
      flushUses: TUNING.wear.client.flushUses,
      flushMs: TUNING.wear.client.flushMs,
      maxPerRequest: TUNING.wear.serverCaps.usesPerRequest,
      ...o
    };
  }

  /** The server's things (GET /v1/items): what is carried and how worn. */
  setView(things: ReadonlyArray<WearThing>): void {
    this.left.clear();
    for (const t of things) {
      const k = wearKeyOf(t.item_key);
      if (!k || t.location === 'chest') continue;
      this.left.set(k, (this.left.get(k) ?? 0) + (isBroken(t.durability) ? 0 : usesUntilBroken(t.durability, k)));
    }
    this.refresh(false);
  }

  /** Uses not yet answered by the server, by key. */
  unsent(key: string): number {
    let n = this.pending.get(key) ?? 0;
    for (const b of this.queue) if (b.item_key === key) n += b.uses;
    return n;
  }

  broken(key: string): boolean {
    return this.brokenNow.has(key);
  }

  brokenKeys(): ReadonlySet<string> {
    return this.brokenNow;
  }

  /** One use of the thing in hand. */
  use(itemKey: string): void {
    const k = wearKeyOf(itemKey);
    if (!k || !this.left.has(k) || this.brokenNow.has(k)) return;
    this.pending.set(k, (this.pending.get(k) ?? 0) + 1);
    const justBroke = this.refresh(true).includes(k);
    if (justBroke || (this.pending.get(k) ?? 0) >= this.o.flushUses) void this.flush();
    else this.arm();
  }

  /** Send what is gathered now (keepalive: the window is closing). Resolves when the queue is answered or parked. */
  flush(keepalive = false): Promise<void> {
    this.disarm();
    for (const [k, n] of this.pending) {
      let rest = n;
      while (rest > 0) {
        const uses = Math.min(rest, this.o.maxPerRequest);
        this.queue.push({ item_key: k, uses, request_id: this.o.newId() });
        rest -= uses;
      }
    }
    this.pending.clear();
    if (this.sending) return this.sending.then(() => (this.queue.length && !this.timer ? this.flush(keepalive) : undefined));
    if (this.queue.length === 0) return Promise.resolve();
    this.sending = this.drain(keepalive).finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  dispose(): void {
    this.disarm();
  }

  private async drain(keepalive: boolean): Promise<void> {
    while (this.queue.length > 0) {
      const b = this.queue[0]!;
      this.sent.push(b);
      const r = await this.o.send(b, keepalive).catch((): WearSendResult => ({ kind: 'retry' }));
      if (r.kind === 'retry') {
        this.arm(); // the same batch (same request id) goes again later
        return;
      }
      this.queue.shift();
      if (r.kind === 'ok') {
        this.left.set(
          b.item_key,
          r.items.reduce((a, t) => a + (isBroken(t.durability) ? 0 : usesUntilBroken(t.durability, b.item_key)), 0)
        );
        this.refresh(false);
      }
    }
  }

  /** Recomputes the broken set; returns the keys that just broke. */
  private refresh(announce: boolean): string[] {
    const now = new Set<string>();
    for (const [k, left] of this.left) if (left - this.unsent(k) <= 0) now.add(k);
    const broke = [...now].filter((k) => !this.brokenNow.has(k));
    const changed = broke.length > 0 || [...this.brokenNow].some((k) => !now.has(k));
    this.brokenNow = now;
    if (changed) this.o.onChange?.(now);
    if (announce) for (const k of broke) this.o.onBroke?.(k);
    return broke;
  }

  private arm(): void {
    if (this.timer !== null) return;
    const set = this.o.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    this.timer = set(() => {
      this.timer = null;
      void this.flush();
    }, this.o.flushMs);
  }

  private disarm(): void {
    if (this.timer === null) return;
    (this.o.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
  }
}
