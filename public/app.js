// app.js — frontend for the Solana DEX strategy backtester.
// All market data comes from this server's /api/* proxy, which reads the
// CoinGecko API. Attribution ("Data by CoinGecko") is shown on the page.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var candles = [], currentPool = null, currentPoolName = '';

  function fmtUsd(n) {
    return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  }
  function fmtDate(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }
  function setStatus(msg) { $('dataStatus').textContent = msg; }

  $('loadPoolsBtn').addEventListener('click', async function () {
    var token = $('tokenInput').value.trim();
    if (!token) return;
    setStatus('Loading pools…');
    try {
      var res = await fetch('/api/pools?token=' + encodeURIComponent(token));
      var data = await res.json();
      if (data.error) throw new Error(data.error);
      var sel = $('poolSelect');
      sel.innerHTML = '';
      data.pools.forEach(function (p) {
        var opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name + ' — reserve ' +
          (p.reserveUsd ? fmtUsd(p.reserveUsd) : 'n/a');
        sel.appendChild(opt);
      });
      if (!data.pools.length) { setStatus('No pools found for this token.'); return; }
      // Default to the SOL/USDC pool when present, else the top pool.
      var solUsdc = data.pools.find(function (p) { return p.name === 'SOL / USDC'; });
      if (solUsdc) sel.value = solUsdc.id;
      setStatus(data.pools.length + ' pools loaded (Data by CoinGecko).');
    } catch (e) {
      // Static-hosting fallback: no server proxy, so offer the cached
      // SOL/USDC pool (real CoinGecko candles, served as sample data).
      var sel = $('poolSelect');
      sel.innerHTML = '';
      var opt = document.createElement('option');
      opt.value = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
      opt.textContent = 'SOL / USDC — reserve $17,620,084 (sample)';
      sel.appendChild(opt);
      setStatus('Live API unavailable — sample pool loaded (Data by CoinGecko).');
    }
  });

  $('searchBtn').addEventListener('click', async function () {
    var q = $('searchInput').value.trim();
    if (!q) return;
    var box = $('searchResults');
    box.innerHTML = '<p class="note">Searching…</p>';
    try {
      var res = await fetch('/api/search?q=' + encodeURIComponent(q));
      var data = await res.json();
      box.innerHTML = '';
      (data.coins || []).forEach(function (c) {
        var div = document.createElement('div');
        div.className = 'coin-item';
        div.textContent = c.name + ' (' + c.symbol.toUpperCase() + ')';
        div.addEventListener('click', function () {
          box.innerHTML = '<p class="note">Picked ' + c.name +
            '. Paste its Solana mint address above to list its pools.</p>';
        });
        box.appendChild(div);
      });
      if (!(data.coins || []).length) box.innerHTML = '<p class="note">No coins found.</p>';
    } catch (e) { box.innerHTML = '<p class="note">Search failed: ' + e.message + '</p>'; }
  });

  $('loadDataBtn').addEventListener('click', async function () {
    var pool = $('poolSelect').value;
    if (!pool) { setStatus('Load pools first.'); return; }
    var days = $('daysSelect').value;
    currentPool = pool;
    currentPoolName = $('poolSelect').selectedOptions[0].textContent;
    setStatus('Loading candles…');
    try {
      var res = await fetch('/api/ohlcv?pool=' + encodeURIComponent(pool) + '&days=' + days);
      var data = await res.json();
      if (data.error) throw new Error(data.error);
      candles = data.candles || [];
      if (!candles.length) { setStatus('No candles returned.'); return; }
      $('runBtn').disabled = false;
      setStatus(candles.length + ' daily candles loaded for ' + currentPoolName +
        ' (' + fmtDate(candles[0].t) + ' → ' + fmtDate(candles[candles.length - 1].t) + ')' +
        (data.sample ? ' — SAMPLE data (live API unavailable)' : ' — Data by CoinGecko'));
    } catch (e) {
      // Static-hosting fallback: load the cached real SOL/USDC candles.
      try {
        var sres = await fetch('sample-data.json');
        var sdata = await sres.json();
        candles = sdata.candles || [];
        if (!candles.length) { setStatus('No candles returned.'); return; }
        $('runBtn').disabled = false;
        setStatus(candles.length + ' daily candles loaded for ' + currentPoolName +
          ' (' + fmtDate(candles[0].t) + ' → ' + fmtDate(candles[candles.length - 1].t) + ')' +
          ' — SAMPLE data (live API unavailable, Data by CoinGecko)');
      } catch (e2) { setStatus('Failed to load candles: ' + e.message); }
    }
  });

  // --- Run backtest + render results ---
  $('runBtn').addEventListener('click', function () {
    if (!candles.length) return;
    var opts = {
      capital: parseFloat($('capital').value) || 1000,
      feePct: parseFloat($('feePct').value) || 0,
      slippagePct: parseFloat($('slippagePct').value) || 0,
      fast: parseInt($('fastMA').value, 10) || 10,
      slow: parseInt($('slowMA').value, 10) || 30,
      useMA: $('useMA').checked,
      useRSI: $('useRSI').checked,
      rsiPeriod: parseInt($('rsiPeriod').value, 10) || 14,
      rsiBuy: parseFloat($('rsiBuy').value) || 30,
      rsiSell: parseFloat($('rsiSell').value) || 70
    };
    var r = Backtest.runBacktest(candles, opts);
    renderMetrics(r, opts);
    drawChart(r);
    renderTrades(r);
    $('results').hidden = false;
    $('results').scrollIntoView({ behavior: 'smooth' });
  });

  function metric(label, value, cls) {
    return '<div class="metric"><div class="label">' + label +
      '</div><div class="value ' + (cls || '') + '">' + value + '</div></div>';
  }
  function renderMetrics(r, opts) {
    var cls = r.totalReturnPct >= 0 ? 'pos' : 'neg';
    var bhCls = r.buyHoldReturnPct >= 0 ? 'pos' : 'neg';
    $('metrics').innerHTML =
      metric('Strategy return', r.totalReturnPct.toFixed(2) + '%', cls) +
      metric('Final equity', fmtUsd(r.finalEquity)) +
      metric('Buy & hold return', r.buyHoldReturnPct.toFixed(2) + '%', bhCls) +
      metric('Buy & hold equity', fmtUsd(r.buyHoldFinal)) +
      metric('Win rate', r.winRatePct.toFixed(1) + '% (' + r.wins + 'W / ' + r.losses + 'L)') +
      metric('Max drawdown', '-' + r.maxDrawdownPct.toFixed(2) + '%') +
      metric('Completed trades', String(r.numTrades)) +
      metric('Total fees paid', fmtUsd(r.totalFees)) +
      metric('Fee assumption', opts.feePct + '% / trade') +
      metric('Slippage assumption', opts.slippagePct + '% / trade');
  }

  function renderTrades(r) {
    if (!r.trades.length) {
      $('tradeList').innerHTML = '<p class="note">No trades — the signals never fired on this history.</p>';
      return;
    }
    var html = '<table><tr><th>Date</th><th>Side</th><th>Price</th><th>Fee</th><th>P&amp;L</th></tr>';
    r.trades.forEach(function (t) {
      html += '<tr><td>' + fmtDate(t.date) + '</td><td>' + t.type + '</td><td>' +
        fmtUsd(t.price) + '</td><td>' + fmtUsd(t.fee) + '</td><td>' +
        (t.pnl == null ? '—' : (t.pnl >= 0 ? '+' : '') + fmtUsd(t.pnl)) + '</td></tr>';
    });
    $('tradeList').innerHTML = html + '</table>';
  }

  // --- Equity-curve chart (plain canvas, no external library) ---
  function drawChart(r) {
    var cv = $('chart'), ctx = cv.getContext('2d');
    var W = cv.width, H = cv.height, pad = 40;
    ctx.clearRect(0, 0, W, H);
    var all = r.equity.concat(r.buyHoldEquity);
    var min = Math.min.apply(null, all.map(function (p) { return p.equity; }));
    var max = Math.max.apply(null, all.map(function (p) { return p.equity; }));
    if (max === min) max = min + 1;
    function x(i, n) { return pad + (i / (n - 1)) * (W - pad * 2); }
    function y(v) { return H - pad - ((v - min) / (max - min)) * (H - pad * 2); }
    ctx.strokeStyle = '#30363d'; ctx.fillStyle = '#8b949e'; ctx.font = '11px sans-serif';
    ctx.beginPath(); ctx.moveTo(pad, pad); ctx.lineTo(pad, H - pad); ctx.lineTo(W - pad, H - pad); ctx.stroke();
    ctx.fillText(fmtUsd(max), 4, pad + 4);
    ctx.fillText(fmtUsd(min), 4, H - pad);
    ctx.fillText(fmtDate(r.equity[0].t), pad, H - 22);
    ctx.fillText(fmtDate(r.equity[r.equity.length - 1].t), W - pad - 70, H - 22);
    function line(series, color) {
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
      series.forEach(function (p, i) {
        var px = x(i, series.length), py = y(p.equity);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.stroke();
    }
    line(r.buyHoldEquity, '#8b949e');
    line(r.equity, '#58a6ff');
  }

  // Auto-load SOL pools on page open so the first run is one click away.
  $('loadPoolsBtn').click();

  // ?demo=1 deep link: auto-load SOL/USDC candles and run the default
  // MA 10/30 backtest — handy for the demo video and screenshots.
  if (new URLSearchParams(location.search).get('demo') === '1') {
    var tries = 0;
    var demoTimer = setInterval(function () {
      tries++;
      if (tries > 40) { clearInterval(demoTimer); return; }
      if (!$('poolSelect').options.length) return;
      clearInterval(demoTimer);
      $('daysSelect').value = '180';
      $('loadDataBtn').click();
      var t2 = setInterval(function () {
        if ($('runBtn').disabled) return;
        clearInterval(t2);
        $('runBtn').click();
      }, 300);
    }, 300);
  }
})();
