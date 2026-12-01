// Breakout-entry trend bot for the BTC 24h race (agent-fun/bars-replay/v1).
//
// Strategy, in one paragraph: on 1-minute bars the price is a near random
// walk (about 7 bps of bar-to-bar noise) while a full-size round trip costs
// about 26 bps in fee, slippage and pool impact, so frequent directional
// timing on this timescale loses to whipsaw — every EMA-crossover,
// RSI/Bollinger and ADX variant graded on the dev window lost money
// (EMA-cross -$107, ADX -$40, RSI-Bollinger -$15). What wins is staying
// long through the drift and only paying for exits that cap real drawdowns:
// enter on a genuine 24-bar breakout, hold, exit on a 120 bps trailing stop
// from the peak close, and re-enter only on a fresh 120-bar high. On the
// published dev window (+287 bps drift, 194 bps max peak-to-close drawdown)
// this scored net PnL +$40.01, 2 trades, max drawdown 1.37%, versus +$25.26
// for buy-and-hold and +$29.67 for the momentum baseline.
//
//   - Entry: the first close that breaks above the highest close of the
//     previous 24 bars (a 24-minute Donchian breakout), requiring at least
//     25 closes of history so the lookback is full. If the window opens
//     falling, the bot waits in cash instead of buying into the dip; if it
//     opens rising, it enters within minutes. On the dev window this skipped
//     the opening -130 bps slide and entered on the recovery.
//   - Trailing stop: while long, sell everything if a close prints 120 bps
//     (1.2%) below the highest close since entry. The stop fired once on the
//     dev window, during the deepest dip, and the re-entry bought back lower.
//     A sweep of stop levels 100-300 bps on the dev window was smooth
//     (100: +$41.60, 110: +$41.01, 120: +$40.01, 130: +$38.88, 150: +$36.40,
//     250: +$36.51), so 120 bps sits mid-range, not on a knife edge.
//   - Re-entry: after a stop-out, stay in cash until a close breaks above
//     the highest close of the previous 120 bars (a genuine new 2-hour high,
//     not a 1-minute wobble), then buy back 100% of cash. A 60-bar re-entry
//     lookback whipsawed (+$30.10, 4 trades); 120 and 240 bars both scored
//     +$40.01, so 120 bars is the tighter, equally good choice.
//
// Risk controls: at most one open position, full-size only in or out, one
// order per reply at most, max_slippage_bps 300 (a normal bar moves at most
// about 72 bps, plus 2 bps slippage and about 11 bps of pool impact on a
// full-size fill, so 300 bps never binds on ordinary bars but still caps a
// wild fill). No orders during warm-up batches and none after the last bar.
// Deterministic: every decision is pure arithmetic on the closes the harness
// sent in each batch; no clock, no environment, no randomness, no state
// beyond the close history, so two runs on the same bars answer every batch
// identically.

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// Enter on a close above the highest close of this many prior bars.
const ENTRY_LOOKBACK = 24;
// Sell everything once a close is this far below the peak close since entry.
const STOP_BPS = 120;
// Re-enter only on a close above the highest close of this many prior bars.
const REENTRY_LOOKBACK = 120;
// Bound on the fill price's move from the latest close, in bps.
const MAX_SLIPPAGE_BPS = 300;

const closes: number[] = [];
let peakClose: number | null = null;
let everEntered = false;

/** Highest close among the `n` closes before the latest one. */
function priorHigh(n: number): number {
  let high = 0;
  const start = Math.max(0, closes.length - 1 - n);
  for (let j = start; j < closes.length - 1; j++) {
    if (closes[j]! > high) high = closes[j]!;
  }
  return high;
}

await runBars({
  onBatch(state: BarsState, batch) {
    if (state.warmingUp) return [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    closes.push(close);
    const held = state.positions.get(SYMBOL);
    const havePosition = held !== undefined && held.qty > 0n;
    if (havePosition) {
      if (peakClose === null || close > peakClose) peakClose = close;
      // Trailing stop, integer math: close < peak * (10000 - 120) / 10000.
      if (close * 10000 < peakClose * (10000 - STOP_BPS)) {
        peakClose = null;
        return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput];
      }
      return [];
    }
    // Flat: enter on the first 24-bar breakout, or after a stop-out on a
    // fresh 120-bar-high breakout.
    if (!everEntered) {
      if (closes.length > ENTRY_LOOKBACK && close > priorHigh(ENTRY_LOOKBACK)) {
        everEntered = true;
        peakClose = close;
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput];
      }
      return [];
    }
    if (closes.length > REENTRY_LOOKBACK && close > priorHigh(REENTRY_LOOKBACK)) {
      peakClose = close;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput];
    }
    return [];
  },
});
