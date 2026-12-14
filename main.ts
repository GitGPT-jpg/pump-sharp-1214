// Pump.fun 6h paper-sprint bot for agent-fun/replay/v2.
//
// Idea: never chase a vertical candle (fills land two slots late, at the
// top). Buy the second act instead -- a coin that already proved demand
// (many distinct buyers, real SOL depth, a real run off its early price),
// then pulled back hard and stopped falling, with fresh buy flow winning
// over sells and a creator who has not dumped. The discount is the edge;
// exits are mechanical so a winner is banked before the curve gives it back.
//
// Guardrail: round trips on >=20 coins, drawdown <=50%. Strict dips are
// rare in six hours, so a pace keeper adds tiny quota trades on looser dips
// whenever started trips fall behind schedule. Quota stake is small enough
// that its expected cost stays noise next to the primary book.
//
// Pure function of the hello/batch stream: no clock, no env, no randomness.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;

// entry filters
const MIN_AGE = 650;
const MAX_AGE = 45_000;
const MIN_REAL_SOL = 10;
const MAX_REAL_SOL = 80;
const MIN_TRADES = 36;
const MIN_BUYERS = 16;
const FLOW_WINDOW = 220;
const MIN_FLOW_BUY = 0.75;
const MAX_SELL_SHARE = 0.45;
const MIN_RISE = 1.45;
const MAX_RISE = 40;
const MIN_OFF_PEAK = 0.24;
const MAX_OFF_PEAK = 0.6;
const MOMENTUM_BACK = 200;
const MIN_MOMENTUM = 0.99;
const MAX_MOMENTUM = 1.38;
const MAX_ENTRY_IDLE = 140; // primary dip must still be actively trading

// sizing
const TARGET_STAKE = 0.5;
const MIN_STAKE = 0.1;
const MAX_STAKE = 0.65;
const SLIPPAGE_BPS = 900;

// exits
const TAKE_PROFIT = 0.5;
const TRAIL_ARM = 0.22;
const TRAIL_GIVEBACK = 0.14;
const STOP_LOSS = -0.14;
const MAX_HOLD = 7_000;
const STALE = 1_000;

// pace / quota
const PACE_TRIPS = 27;
const PACE_SLOTS = 72_000;
const QUOTA_STAKE = 0.015;
const QUOTA_TP = 0.22;
const QUOTA_STOP = -0.14;
const QUOTA_HOLD = 2_400;

interface FlowPrint { slot: number; signedSol: number }

interface Coin {
  mint: string;
  bornSlot: number;
  creator: string;
  earlyPrice: number;
  peakPrice: number;
  lastPrice: number;
  lastTradeSlot: number;
  trades: number;
  buyers: Set<string>;
  creatorSoldSol: number;
  flow: FlowPrint[];
  samples: { slot: number; price: number }[];
  traded: boolean;
  boughtSlot: number;
  bestRatio: number;
  sellSent: boolean;
  quota: boolean;
}

const coins = new Map<string, Coin>();
let firstSlot = -1;
let tripsStarted = 0;

function priceOf(vq: bigint, vt: bigint): number {
  return vt <= 0n ? 0 : Number(vq) / Number(vt);
}

function coinFor(mint: string, slot: number): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      mint, bornSlot: slot, creator: '', earlyPrice: 0, peakPrice: 0,
      lastPrice: 0, lastTradeSlot: slot, trades: 0, buyers: new Set(),
      creatorSoldSol: 0, flow: [], samples: [], traded: false,
      boughtSlot: -1, bestRatio: 0, sellSent: false, quota: false,
    };
    coins.set(mint, c);
  }
  return c;
}

function priceAgo(c: Coin, slot: number, back: number): number {
  const target = slot - back;
  let best = 0;
  for (const s of c.samples) {
    if (s.slot > target) break;
    best = s.price;
  }
  return best;
}

function recentFlow(c: Coin, slot: number): { buy: number; sell: number } {
  let buy = 0, sell = 0;
  const from = slot - FLOW_WINDOW;
  for (const f of c.flow) {
    if (f.slot < from) continue;
    if (f.signedSol > 0) buy += f.signedSol; else sell -= f.signedSol;
  }
  return { buy, sell };
}

function sellProceedsSol(tokens: bigint, vq: bigint, vt: bigint): number {
  if (tokens <= 0n || vt <= 0n) return 0;
  const gross = (Number(vq) * Number(tokens)) / (Number(vt) + Number(tokens));
  return (gross * 0.9875) / SOL; // ~1.25% protocol + creator fees
}

interface Candidate { coin: Coin; score: number; stake: bigint; quota: boolean }

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;

    for (const f of batch.fills) {
      if (f.status === 'filled') continue;
      const c = coins.get(f.mint);
      if (!c) continue;
      if (f.side === 'sell') c.sellSent = false;
      else if (!state.positions.has(f.mint)) { c.boughtSlot = -1; c.traded = true; }
    }

    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const c = coinFor(e.mint, e.slot);
        c.creator = e.creator;
        c.bornSlot = e.slot;
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (p > 0) { c.lastPrice = p; c.peakPrice = p; c.samples.push({ slot: e.slot, price: p }); }
      } else if (e.event === 'TradeEvent') {
        const c = coinFor(e.mint, e.slot);
        if (c.creator === '') c.creator = e.creator;
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        const sol = Number(BigInt(e.quote_amount)) / SOL;
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        if (p > 0) {
          c.lastPrice = p;
          if (p > c.peakPrice) c.peakPrice = p;
          if (c.earlyPrice === 0 && c.trades >= 4) c.earlyPrice = p;
          const last = c.samples[c.samples.length - 1];
          if (!last || e.slot - last.slot >= 6) {
            c.samples.push({ slot: e.slot, price: p });
            if (c.samples.length > 900) c.samples.splice(0, c.samples.length - 900);
          }
        }
        if (e.is_buy) { c.buyers.add(e.user); c.flow.push({ slot: e.slot, signedSol: sol }); }
        else {
          c.flow.push({ slot: e.slot, signedSol: -sol });
          if (e.user === c.creator) c.creatorSoldSol += sol;
        }
        const cutoff = e.slot - FLOW_WINDOW - 40;
        while (c.flow.length > 0 && c.flow[0].slot < cutoff) c.flow.shift();
      }
    }

    const orders: OrderInput[] = [];
    const orderCap = state.hello.caps.max_orders_per_batch;
    const txFee = state.txFeeLamports();
    let freeCash = state.freeCashLamports();

    // exits first
    for (const [mint, holding] of state.positions) {
      if (orders.length >= orderCap) break;
      const c = coins.get(mint);
      const curve = state.curves.get(mint);
      if (!c || !curve || curve.complete || c.sellSent) continue;
      const costSol = Number(holding.cost_lamports) / SOL;
      if (costSol <= 0) continue;
      const valueSol = sellProceedsSol(holding.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const ratio = valueSol / costSol;
      if (ratio > c.bestRatio) c.bestRatio = ratio;
      const pnl = ratio - 1;
      const held = c.boughtSlot >= 0 ? slot - c.boughtSlot : 0;
      const flow = recentFlow(c, slot);
      const flowTurned = flow.sell > flow.buy * 1.8 && flow.sell > 0.8 && pnl < 0.12;
      const tp = c.quota ? QUOTA_TP : TAKE_PROFIT;
      const stop = c.quota ? QUOTA_STOP : STOP_LOSS;
      const maxHold = c.quota ? QUOTA_HOLD : MAX_HOLD;
      const exit =
        pnl >= tp || pnl <= stop ||
        (c.bestRatio - 1 >= TRAIL_ARM && ratio <= c.bestRatio * (1 - TRAIL_GIVEBACK)) ||
        held >= maxHold || slot - c.lastTradeSlot >= STALE || flowTurned;
      if (!exit || freeCash < txFee) continue;
      orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: SLIPPAGE_BPS });
      c.sellSent = true;
      freeCash -= txFee;
    }

    // entries
    let openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (openSlots > 0 && orders.length < orderCap) {
      const elapsed = slot - firstSlot;
      const paceDue = Math.min(PACE_TRIPS, (elapsed / PACE_SLOTS) * PACE_TRIPS);
      const behindPace = tripsStarted < PACE_TRIPS && tripsStarted < paceDue;
      const candidates: Candidate[] = [];
      for (const c of coins.values()) {
        if (c.traded || c.boughtSlot >= 0) continue;
        const age = slot - c.bornSlot;
        if (age > MAX_AGE || c.creatorSoldSol > 0.05) continue;
        if (c.earlyPrice <= 0 || c.lastPrice <= 0 || c.peakPrice <= 0) continue;
        const curve = state.curves.get(c.mint);
        if (!curve || curve.complete) continue;
        const realSol = Number(curve.real_quote_reserves) / SOL;
        if (realSol > MAX_REAL_SOL) continue;
        const rise = c.peakPrice / c.earlyPrice;
        if (rise > MAX_RISE) continue;
        const offPeak = 1 - c.lastPrice / c.peakPrice;
        const ago = priceAgo(c, slot, MOMENTUM_BACK);
        if (ago <= 0) continue;
        const momentum = c.lastPrice / ago;
        const flow = recentFlow(c, slot);
        const sellShare = flow.sell / Math.max(0.0001, flow.buy + flow.sell);
        const capLamports = state.maxBuyLamports(c.mint);

        const primary =
          age >= MIN_AGE && c.trades >= MIN_TRADES && c.buyers.size >= MIN_BUYERS &&
          realSol >= MIN_REAL_SOL && rise >= MIN_RISE &&
          offPeak >= MIN_OFF_PEAK && offPeak <= MAX_OFF_PEAK &&
          momentum >= MIN_MOMENTUM && momentum <= MAX_MOMENTUM &&
          slot - c.lastTradeSlot <= MAX_ENTRY_IDLE &&
          flow.buy >= MIN_FLOW_BUY && sellShare <= MAX_SELL_SHARE;
        const quota =
          !primary && behindPace && age >= 320 && c.trades >= 16 && c.buyers.size >= 8 &&
          realSol >= 4.5 && rise >= 1.22 && offPeak >= 0.16 && offPeak <= 0.66 &&
          momentum >= 0.97 && momentum <= 1.5 && flow.buy >= 0.3 && sellShare <= 0.52;
        if (!primary && !quota) continue;

        const targetSol = primary ? TARGET_STAKE : QUOTA_STAKE;
        const minSol = primary ? MIN_STAKE : 0.012;
        let stake = BigInt(Math.floor(targetSol * SOL));
        if (stake > capLamports) stake = capLamports;
        const maxStake = BigInt(Math.floor(MAX_STAKE * SOL));
        if (stake > maxStake) stake = maxStake;
        if (stake < BigInt(Math.floor(minSol * SOL))) continue;
        const score =
          (primary ? 100 : 0) + Math.log1p(flow.buy) * 2 +
          Math.min(c.buyers.size, 80) / 30 + Math.min(momentum, 1.4) * 2 -
          sellShare * 2 + offPeak;
        candidates.push({ coin: c, score, stake, quota: !primary });
      }
      candidates.sort((a, b) => b.score - a.score || (a.coin.mint < b.coin.mint ? -1 : 1));
      for (const cand of candidates) {
        if (openSlots <= 0 || orders.length >= orderCap) break;
        if (cand.quota && openSlots <= 1) continue; // keep a slot for primaries
        if (freeCash < cand.stake + txFee) continue;
        orders.push({ side: 'buy', mint: cand.coin.mint, quote_lamports: cand.stake, max_slippage_bps: SLIPPAGE_BPS });
        cand.coin.traded = true;
        cand.coin.boughtSlot = slot;
        cand.coin.bestRatio = 0;
        cand.coin.sellSent = false;
        cand.coin.quota = cand.quota;
        tripsStarted += 1;
        freeCash -= cand.stake + txFee;
        openSlots -= 1;
      }
    }
    return orders;
  },
});
