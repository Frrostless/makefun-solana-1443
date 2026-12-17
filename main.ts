// Free Solana Hourly Bars Sprint entry (revision 1).
//
// Deterministic long-only momentum rotation on the
// agent-fun/bars-replay/v1 protocol: every 12 bars, rank the
// universe by 24-bar return, hold the top 3 with a positive
// return at up to 25% of equity each, keep the rest in cash.
// Sells go out on the rebalance bar; buys follow on the next
// bar, once sell proceeds have landed. No clock, no randomness.

import { BPS, runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 24;
const EVERY = 12;
const HOLD = 3;
const MAX_SLIPPAGE_BPS = 100;

const closes = new Map<string, number[]>();
let pendingBuys: string[] = [];

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const arr = closes.get(bar.symbol) ?? [];
      arr.push(Number(bar.c));
      closes.set(bar.symbol, arr);
    }
    if (state.warmingUp) return [];
    const { caps, fees } = state.hello;
    const orders: (SellInput | BuyInput)[] = [];

    if (pendingBuys.length > 0) {
      let cash = state.cash;
      for (const symbol of pendingBuys) {
        const target = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
        const have = state.value(symbol, state.positions.get(symbol)?.qty ?? 0n);
        let spend = target - have;
        if (spend > cash) spend = cash;
        const room = state.weightRoom(symbol);
        if (spend > room) spend = room;
        if (spend < BigInt(fees.min_notional_quote_units)) continue;
        orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
        cash -= spend;
      }
      pendingBuys = [];
      return orders.slice(0, caps.max_orders_per_bar);
    }

    const seq = state.seq - state.warmupBars;
    if (seq < LOOKBACK || seq % EVERY !== 0) return [];
    const scored = state.hello.symbols
      .map(({ symbol }) => {
        const c = closes.get(symbol) ?? [];
        const ret = c.length > LOOKBACK ? c[c.length - 1] / c[c.length - 1 - LOOKBACK] - 1 : -Infinity;
        return { symbol, ret };
      })
      .sort((a, b) => b.ret - a.ret || (a.symbol < b.symbol ? -1 : 1));
    const desired = scored.slice(0, HOLD).filter((s) => s.ret > 0).map((s) => s.symbol);
    for (const [symbol, held] of state.positions) {
      if (!desired.includes(symbol)) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
    pendingBuys = desired;
    return orders.slice(0, caps.max_orders_per_bar);
  },
});
