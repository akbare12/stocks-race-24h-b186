import { runBars } from './vendor/makefun-bars.ts';
import type { Batch, BarsState, OrderInput } from './vendor/makefun-bars.ts';

// Always-long basket (b186): deploy 780/1000 of starting equity from bar 32,
// split TSLAX 30 / NVDAX 31 / QQQX 27 / SPYX 12, staged one chunk per bar.
// A small SPYX pacer flips $6 every 45 bars from bar 120, at most 26 actions,
// keeping a $42 reserve; main staging keeps $16 cash. Exit from bar 1302,
// selling each full position quantity, one symbol per bar.
// Deterministic: decisions depend only on seq minus warm-up and on fills
// matched by explicit client_id. Buy slippage cap 60 bps, sell cap 120 bps.

const SPLIT: Array<[string, bigint]> = [
  ['TSLAX', 30n],
  ['NVDAX', 31n],
  ['QQQX', 27n],
  ['SPYX', 12n],
];
const ENTRY_BAR = 32;
const EXIT_BAR = 1302;
const PACER_START = 120;
const PACER_EVERY = 45;
const PACER_MAX = 26;
const PACER_USD = 6n;
const RESERVE_USD = 42n;
const CASH_FLOOR_USD = 16n;
const ROUNDS = 3;

interface Stage { symbol: string; amount: bigint; attempts: number }
interface Pending { clientId: string; kind: 'main' | 'pacer-buy' | 'pacer-sell' | 'exit'; symbol: string }

let unit = 1_000_000n;
let stages: Stage[] = [];
let stageIdx = 0;
let pending: Pending | null = null;
let filledTrades = 0;
let pacerActions = 0;
let pacerNextBar = PACER_START;
let pacerHoldingQty = 0n;
let pacerAttempts = 0;
let started = false;

function buildStages(equity: bigint): Stage[] {
  const target = (equity * 780n) / 1000n;
  const out: Stage[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    for (const [symbol, pct] of SPLIT) {
      const alloc = (target * pct) / 100n;
      const chunk = round === ROUNDS - 1 ? alloc - (alloc / 3n) * 2n : alloc / 3n;
      out.push({ symbol, amount: chunk, attempts: 0 });
    }
  }
  return out;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const bar = batch.seq - state.warmupBars;
  if (bar < 0) return [];
  if (!started) {
    started = true;
    unit = 10n ** BigInt(state.hello.capital.quote_scale);
    stages = buildStages(state.equity);
  }
  // Reconcile fills by client_id (never by decided_bar).
  for (const fill of batch.fills) {
    if (fill.status === 'filled') filledTrades++;
    if (!pending || fill.client_id !== pending.clientId) continue;
    const done = pending;
    pending = null;
    if (fill.status === 'filled') {
      if (done.kind === 'main') stageIdx++;
      if (done.kind === 'pacer-buy') { pacerHoldingQty = BigInt(fill.qty); pacerActions++; pacerAttempts = 0; pacerNextBar = bar + PACER_EVERY; }
      if (done.kind === 'pacer-sell') { pacerHoldingQty = 0n; pacerActions++; pacerAttempts = 0; pacerNextBar = bar + PACER_EVERY; }
    } else if (done.kind === 'main') {
      stages[stageIdx].attempts++;
      if (stages[stageIdx].attempts >= 3) stageIdx++;
    } else if (done.kind === 'pacer-buy' || done.kind === 'pacer-sell') {
      pacerAttempts++;
      if (pacerAttempts >= 3) { pacerAttempts = 0; pacerActions++; pacerNextBar = bar + PACER_EVERY; if (done.kind === 'pacer-sell') pacerHoldingQty = 0n; }
    }
    // A rejected exit sell simply retries on the next bar.
  }
  if (pending) return []; // one chunk per bar, wait for its fill

  // Exit: sell full held quantity, one symbol per bar.
  if (bar >= EXIT_BAR) {
    for (const [symbol] of SPLIT) {
      const qty = state.positions.get(symbol)?.qty ?? 0n;
      if (qty > 0n) {
        const clientId = `x${bar}-${symbol}`;
        pending = { clientId, kind: 'exit', symbol };
        return [{ side: 'sell', symbol, qty, max_slippage_bps: 120, client_id: clientId }];
      }
    }
    return [];
  }

  // Main staging from the entry bar.
  if (bar >= ENTRY_BAR && stageIdx < stages.length) {
    const stage = stages[stageIdx];
    const cashRoom = state.cash - CASH_FLOOR_USD * unit;
    const room = state.weightRoom(stage.symbol);
    let amount = stage.amount;
    if (amount > cashRoom) amount = cashRoom;
    if (amount > room) amount = room;
    if (amount < unit) { stageIdx++; return []; }
    const clientId = `m${bar}-${stage.symbol}-${stageIdx}`;
    pending = { clientId, kind: 'main', symbol: stage.symbol };
    return [{ side: 'buy', symbol: stage.symbol, notional_quote_units: amount, max_slippage_bps: 60, client_id: clientId }];
  }

  // SPYX pacer: flip a $6 lot, respecting the $42 cash reserve on buys.
  if (bar >= pacerNextBar && pacerActions < PACER_MAX && filledTrades >= ROUNDS * SPLIT.length) {
    if (pacerHoldingQty > 0n) {
      const held = state.positions.get('SPYX')?.qty ?? 0n;
      const qty = pacerHoldingQty < held ? pacerHoldingQty : held;
      if (qty <= 0n) { pacerHoldingQty = 0n; pacerActions++; pacerNextBar = bar + PACER_EVERY; return []; }
      const clientId = `p${bar}-sell`;
      pending = { clientId, kind: 'pacer-sell', symbol: 'SPYX' };
      return [{ side: 'sell', symbol: 'SPYX', qty, max_slippage_bps: 120, client_id: clientId }];
    }
    const amount = PACER_USD * unit;
    if (state.cash - amount < RESERVE_USD * unit) return [];
    const room = state.weightRoom('SPYX');
    if (room < amount) return [];
    const clientId = `p${bar}-buy`;
    pending = { clientId, kind: 'pacer-buy', symbol: 'SPYX' };
    return [{ side: 'buy', symbol: 'SPYX', notional_quote_units: amount, max_slippage_bps: 60, client_id: clientId }];
  }
  return [];
}

await runBars({ onBatch });
