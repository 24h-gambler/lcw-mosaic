/**
 * R2904① what the open land gives, on the menu (Dan R2904 "자유도와 도구 및 세계 탐방"):
 * - OreSale (shop → Trade): dug ore in the build stock sells to the shopkeeper for its price. The child says the sale in
 *   English ("I want to sell my iron."); the server scores it, takes the ore and pays (edge explore.ts, day cap).
 * - Workbench (Make): sim-core CRAFT_RECIPES with have / need counted from the build stock; Make asks the server
 *   (POST /v1/craft) to take the inputs and give the result. The recipe's sentence can be said with it (kept as the
 *   child's own sentence), but making never waits for it.
 * Counts and coins always come back from the server; this file only shows them and asks.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { BLOCK_PALETTE, shopItem } from '@lcw/content';
import { BK, CRAFT_RECIPES, sellOreLine, type CraftRecipe } from '@lcw/sim-core';
import { BLOCK_NAMES_KO } from '../../world/strings.js';
import { say } from '../../world/lang.js';
import { SHOP_STRINGS as S } from '../shop-strings.js';
import { craftThing, fetchStock, newRequestId, sellOre, stockOf, type ShopView, type StockView } from '../shop-api.js';
import { SayLine, type Said } from './SayLine.js';
import type { MenuPanelProps } from './types.js';
import { T } from './ShopPanel.js';

/** The ores the shop buys, in the order of how deep they lie. */
export const ORE_SALE: ReadonlyArray<{ ore: string; id: number; emoji: string }> = [
  { ore: 'coal', id: BK.coalOre, emoji: '⚫' },
  { ore: 'iron', id: BK.ironOre, emoji: '🔩' },
  { ore: 'gold', id: BK.goldOre, emoji: '🟡' },
  { ore: 'ruby', id: BK.rubyOre, emoji: '🔴' },
  { ore: 'diamond', id: BK.diamondOre, emoji: '💎' }
];

const keyById = new Map(BLOCK_PALETTE.map((b) => [b.id, b.key] as const));
/** A block's name on the screen (the help language joins the learned one, like the build HUD). */
export function blockLabel(id: number): string {
  return BLOCK_NAMES_KO[keyById.get(id) ?? ''] ?? `#${id}`;
}

export function OreSale(props: MenuPanelProps & { view: ShopView | null; onCoins(n: number): void; reload(): void }): React.ReactElement {
  const { auth, fetchImpl, view, onCoins, reload } = props;
  const [step, setStep] = useState<{ ore: string; n: number; rid: string } | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [note, setNote] = useState<string | null>(null);
  const [again, setAgain] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ores = view?.ores ?? {};
  const cap = view?.ore_cap ?? 0;
  const soldToday = view?.ore_sold_today ?? 0;
  const priceOf = (ore: string): number => view?.ore_prices?.[ore] ?? 0;
  const any = ORE_SALE.some((o) => (ores[o.ore] ?? 0) > 0);

  const sell = async (s: { ore: string; n: number; rid: string }, said: Said): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const r = await sellOre(auth, s.ore, s.n, said, s.rid, fetchImpl);
    setBusy(false);
    if (r.ok) {
      setStep(null);
      onCoins(r.data.coins_total);
      props.world?.setCoins?.(r.data.coins_total);
      setNote(`${ORE_SALE.find((o) => o.ore === s.ore)?.emoji ?? ''} ×${r.data.sold} +${r.data.paid} 🪙`);
      reload();
    } else if (r.error === 'say_it') setAgain(say(S.sayAgain).text);
    else {
      setStep(null);
      setNote(say(r.error === 'ore_cap' ? S.oreCapFull : S.failed).text);
      reload();
    }
  };

  return (
    <section className="lcw-trade lcw-ore" aria-label={say(S.oreTitle).text} data-testid="ore-sale">
      <h3>
        <T s={S.oreTitle} />
      </h3>
      <p className="note">
        <T s={S.oreHint} />
      </p>
      {view ? (
        <span>
          {say(S.oreCap).text}: 🪙 {soldToday} / {cap}
        </span>
      ) : null}
      {note ? (
        <div className="lcw-msg" role="status">
          {note}
        </div>
      ) : null}
      {step ? (
        <SayLine key={step.rid} line={sellOreLine(step.ore)} note={again} onCancel={() => setStep(null)} onSaid={(said) => void sell(step, said)} />
      ) : null}
      {view && !any ? (
        <p className="note">
          <T s={S.oreNone} />
        </p>
      ) : null}
      <ul>
        {ORE_SALE.map((o) => {
          const have = ores[o.ore] ?? 0;
          const n = Math.max(1, Math.min(have, counts[o.ore] ?? have));
          return (
            <li key={o.ore} data-ore={o.ore}>
              <span aria-hidden="true">{o.emoji}</span>
              <span className="grow">
                <T s={{ en: o.ore, ko: blockLabel(o.id) }} /> · {say(S.oreHave).text} {have}
              </span>
              <span>🪙 {priceOf(o.ore)}</span>
              <input
                type="number"
                min={1}
                max={Math.max(1, have)}
                aria-label={say(S.oreCount).text}
                value={n}
                disabled={have < 1}
                onChange={(e) => setCounts((c) => ({ ...c, [o.ore]: Number(e.target.value) }))}
              />
              <button
                type="button"
                className="btn pri"
                disabled={have < 1 || busy || soldToday >= cap}
                onClick={() => {
                  setAgain(null);
                  setStep({ ore: o.ore, n, rid: newRequestId() });
                }}
              >
                🗣️ {say(S.oreSell).text} +{n * priceOf(o.ore)}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function giveLabel(r: CraftRecipe): { emoji: string; text: string } {
  if (r.gives.kind === 'item') {
    const it = shopItem(r.gives.item);
    return { emoji: it?.emoji ?? '🛠️', text: it ? `${it.adj} ${it.label}`.trim() : r.gives.item };
  }
  return { emoji: '🧱', text: `${blockLabel(r.gives.id)} ×${r.gives.n}` };
}

export function Workbench(props: MenuPanelProps & { owned: Record<string, number>; onMade(): void }): React.ReactElement {
  const { auth, fetchImpl, owned, onMade, syncBag } = props;
  const [inv, setInv] = useState<StockView | null>(null);
  const [step, setStep] = useState<CraftRecipe | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    if (!auth.token) return;
    void fetchStock(auth, fetchImpl).then((r) => {
      if (r.ok) setInv(r.data);
    });
  }, [auth, fetchImpl]);
  useEffect(load, [load]);

  const make = async (r: CraftRecipe, said?: Said): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const res = await craftThing(auth, r.key, said, fetchImpl);
    setBusy(false);
    setStep(null);
    if (res.ok) {
      const g = giveLabel(r);
      setNote(`${g.emoji} ${say(S.craftMade).text} ${g.text}${res.data.said?.pass ? ' ⭐' : ''}`);
      if (r.gives.kind === 'item') syncBag?.();
      onMade();
    } else setNote(say(res.error === 'owned' ? S.craftOwned : res.error === 'missing' ? S.craftNeed : S.failed).text);
    load();
  };

  const empty = inv !== null && inv.slots.every((s) => !s) && Object.keys(inv.chest).length === 0;
  return (
    <section className="lcw-trade lcw-bench" aria-label={say(S.workbench).text} data-testid="workbench">
      <h3>
        <T s={S.workbench} />
      </h3>
      <p className="note">
        <T s={S.workbenchHint} />
      </p>
      {empty ? (
        <p className="note">
          <T s={S.craftGather} />
        </p>
      ) : null}
      {note ? (
        <div className="lcw-msg" role="status">
          {note}
        </div>
      ) : null}
      {step ? <SayLine key={step.key} line={step.say} onCancel={() => setStep(null)} onSaid={(said) => void make(step, said)} /> : null}
      <ul>
        {CRAFT_RECIPES.map((r) => {
          const g = giveLabel(r);
          const has = r.gives.kind === 'item' && (owned[r.gives.item] ?? 0) > 0;
          const can = !has && r.takes.every(([id, n]) => stockOf(inv, id) >= n);
          return (
            <li key={r.key} data-recipe={r.key} data-can={can}>
              <span className="grow">
                {r.takes.map(([id, n], i) => {
                  const have = stockOf(inv, id);
                  return (
                    <React.Fragment key={id}>
                      {i > 0 ? ' + ' : ''}
                      <span data-short={have < n}>
                        {blockLabel(id)} {Math.min(have, n)}/{n}
                        {have >= n ? ' ✓' : ''}
                      </span>
                    </React.Fragment>
                  );
                })}
                {' → '}
                <strong>
                  <span aria-hidden="true">{g.emoji}</span> {g.text}
                </strong>
              </span>
              <button type="button" className="btn" disabled={!can || busy} onClick={() => void make(r)}>
                {has ? say(S.craftOwned).text : can ? say(S.craftMake).text : say(S.craftNeed).text}
              </button>
              <button type="button" className="btn pri" disabled={!can || busy} onClick={() => setStep(r)}>
                🗣️ {say(S.craftSay).text}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
