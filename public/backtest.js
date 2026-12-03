// backtest.js — shared long-only backtest engine (Node + browser).
// Candles: [{t, o, h, l, c, v}] sorted oldest-first.
// Strategy: MA crossover (fast/slow) and/or RSI; one position at a time.
// Fees + slippage are charged on every trade and reported next to results.
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.Backtest = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function sma(values, period) {
    var out = new Array(values.length).fill(null);
    var sum = 0;
    for (var i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  // RSI with Wilder smoothing, clean implementation.
  function rsiWilder(closes, period) {
    var out = new Array(closes.length).fill(null);
    if (closes.length <= period) return out;
    var g = 0, l = 0;
    for (var i = 1; i <= period; i++) {
      var d = closes[i] - closes[i - 1];
      if (d > 0) g += d; else l -= d;
    }
    var ag = g / period, al = l / period;
    out[period] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    for (var i = period + 1; i < closes.length; i++) {
      var dd = closes[i] - closes[i - 1];
      var gg = dd > 0 ? dd : 0, ll = dd < 0 ? -dd : 0;
      ag = (ag * (period - 1) + gg) / period;
      al = (al * (period - 1) + ll) / period;
      out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
    return out;
  }

  function runBacktest(candles, opts) {
    var capital = opts.capital || 1000;
    var feePct = (opts.feePct == null ? 0.3 : opts.feePct) / 100;
    var slipPct = (opts.slippagePct == null ? 0.1 : opts.slippagePct) / 100;
    var fast = opts.fast || 10, slow = opts.slow || 30;
    var useMA = opts.useMA !== false;
    var useRSI = !!opts.useRSI;
    var rsiPeriod = opts.rsiPeriod || 14;
    var rsiBuy = opts.rsiBuy == null ? 30 : opts.rsiBuy;
    var rsiSell = opts.rsiSell == null ? 70 : opts.rsiSell;

    var closes = candles.map(function (c) { return c.c; });
    var maFast = useMA ? sma(closes, fast) : null;
    var maSlow = useMA ? sma(closes, slow) : null;
    var rsiArr = useRSI ? rsiWilder(closes, rsiPeriod) : null;

    var cash = capital, holding = 0, inPos = false;
    var equity = [], trades = [], totalFees = 0;
    var startIdx = Math.max(useMA ? slow : 0, useRSI ? rsiPeriod : 0);
    var peak = capital, maxDD = 0, wins = 0, losses = 0;

    function signal(i) {
      var buy = false, sell = false;
      if (useMA && maFast[i] != null && maSlow[i] != null &&
          maFast[i - 1] != null && maSlow[i - 1] != null) {
        if (maFast[i - 1] <= maSlow[i - 1] && maFast[i] > maSlow[i]) buy = true;
        if (maFast[i - 1] >= maSlow[i - 1] && maFast[i] < maSlow[i]) sell = true;
      }
      if (useRSI && rsiArr[i] != null) {
        if (rsiArr[i] < rsiBuy) buy = true;
        if (rsiArr[i] > rsiSell) sell = true;
      }
      return { buy: buy, sell: sell };
    }

    for (var i = 0; i < candles.length; i++) {
      var price = candles[i].c;
      if (i >= startIdx) {
        var s = signal(i);
        if (!inPos && s.buy) {
          var buyPrice = price * (1 + slipPct);
          var fee = cash * feePct;
          totalFees += fee;
          holding = (cash - fee) / buyPrice;
          cash = 0; inPos = true;
          trades.push({ type: 'BUY', date: candles[i].t, price: buyPrice,
            fee: fee, qty: holding, index: i });
        } else if (inPos && s.sell) {
          var sellPrice = price * (1 - slipPct);
          var proceeds = holding * sellPrice;
          var sfee = proceeds * feePct;
          totalFees += sfee;
          var entry = trades[trades.length - 1];
          var pnl = proceeds - sfee - (entry ? entry.qty * entry.price : 0);
          if (pnl > 0) wins++; else losses++;
          cash = proceeds - sfee; holding = 0; inPos = false;
          trades.push({ type: 'SELL', date: candles[i].t, price: sellPrice,
            fee: sfee, pnl: pnl, index: i });
        }
      }
      var eq = cash + holding * price;
      equity.push({ t: candles[i].t, equity: eq });
      if (eq > peak) peak = eq;
      var dd = peak > 0 ? (peak - eq) / peak : 0;
      if (dd > maxDD) maxDD = dd;
    }

    // Close any open position at the last close.
    if (inPos) {
      var last = candles[candles.length - 1];
      var lp = last.c * (1 - slipPct);
      var proc = holding * lp, f = proc * feePct;
      totalFees += f;
      var ent = trades[trades.length - 1];
      var pnl2 = proc - f - (ent ? ent.qty * ent.price : 0);
      if (pnl2 > 0) wins++; else losses++;
      cash = proc - f; holding = 0;
      trades.push({ type: 'SELL (close)', date: last.t, price: lp, fee: f, pnl: pnl2, index: candles.length - 1 });
      equity[equity.length - 1].equity = cash;
    }

    // Buy & hold baseline (same fees/slippage once in, once out).
    var bhFee = capital * feePct;
    var bhQty = (capital - bhFee) / (candles[0].c * (1 + slipPct));
    var bhOut = bhQty * candles[candles.length - 1].c * (1 - slipPct);
    var bhFeeOut = bhOut * feePct;
    var bhFinal = bhOut - bhFeeOut;
    var bhEquity = candles.map(function (c) {
      return { t: c.t, equity: bhQty * c.c };
    });

    var finalEq = equity.length ? equity[equity.length - 1].equity : capital;
    var completed = trades.filter(function (t) { return t.type.indexOf('SELL') === 0; }).length;
    return {
      finalEquity: finalEq,
      totalReturnPct: (finalEq / capital - 1) * 100,
      buyHoldFinal: bhFinal,
      buyHoldReturnPct: (bhFinal / capital - 1) * 100,
      maxDrawdownPct: maxDD * 100,
      trades: trades,
      numTrades: completed,
      wins: wins, losses: losses,
      winRatePct: completed ? (wins / completed) * 100 : 0,
      totalFees: totalFees,
      equity: equity,
      buyHoldEquity: bhEquity
    };
  }

  return { runBacktest: runBacktest, sma: sma, rsi: rsiWilder };
});
