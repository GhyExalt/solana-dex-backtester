// server.js — Solana DEX strategy backtester (Long Tail hackathon).
// Node stdlib only. Serves the frontend and proxies CoinGecko API calls.
// The CoinGecko API key is read ONLY from COINGECKO_API_KEY (local .env,
// never committed). The frontend never sees the key.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { runBacktest } = require('./backtest.js');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const PORT = parseInt(process.env.PORT || '3000', 10);

// --- Load .env (simple KEY=VALUE parser, no dependency) ---
(function loadEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
})();
const API_KEY = process.env.COINGECKO_API_KEY || '';
const CG_BASE = 'https://pro-api.coingecko.com/api/v3';

// --- 5-minute in-memory cache ---
const cache = new Map();
function cacheGet(key) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.data;
  cache.delete(key);
  return null;
}
function cacheSet(key, data) { cache.set(key, { at: Date.now(), data }); }

// --- CoinGecko fetch (Pro API, key in header only, never logged) ---
async function cgFetch(urlPath) {
  const res = await fetch(CG_BASE + urlPath, {
    headers: { 'x-cg-pro-api-key': API_KEY, 'Accept': 'application/json' },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error('CoinGecko ' + res.status + ': ' + body.slice(0, 200));
  }
  return res.json();
}

// --- Local-dev fallback: the CoinGecko connector helper (coingecko.py) ---
// Used ONLY when no COINGECKO_API_KEY is set and the helper exists on this
// machine. The helper carries the credential via the secure connector, so the
// key is never read, printed or stored here. On a judge's machine this file
// does not exist and the server falls back to sample data instead.
const HELPER = path.join(ROOT, '..', 'custom-connectors', 'custom.coingecko', 'bin', 'coingecko.py');
const { execFile } = require('child_process');
function helperAvailable() { return !API_KEY && fs.existsSync(HELPER); }
function helperCall(args) {
  return new Promise(function (resolve, reject) {
    execFile('python3', [HELPER].concat(args), { timeout: 25000 },
      function (err, stdout) {
        if (err) return reject(err);
        try { resolve(JSON.parse(stdout)); }
        catch (e) { reject(new Error('helper returned non-JSON output')); }
      });
  });
}

// --- Sample fallback data (real SOL/USDC candles, cached at build time) ---
function sampleCandles() {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'sample-data.json'), 'utf8'));
    return raw.candles;
  } catch (e) { return []; }
}
function normCandles(ohlcvList) {
  // API returns newest-first; engine wants oldest-first.
  const arr = (ohlcvList || []).slice().reverse().map(function (c) {
    return { t: c[0] * 1000, o: c[1], h: c[2], l: c[3], c: c[4], v: c[5] };
  });
  return arr;
}

// --- API handlers ---
async function handlePools(token) {
  const key = 'pools:' + token;
  const hit = cacheGet(key);
  if (hit) return hit;
  const json = helperAvailable()
    ? await helperCall(['pools', token])
    : await cgFetch('/onchain/networks/solana/tokens/' +
      encodeURIComponent(token) + '/pools?page=1');
  const pools = (json.data || []).slice(0, 20).map(function (p) {
    return {
      id: p.id.replace(/^solana_/, ''),
      name: p.attributes.name,
      reserveUsd: p.attributes.reserve_in_usd,
      volume24h: p.attributes.volume_usd ? p.attributes.volume_usd.h24 : null,
      priceUsd: p.attributes.base_token_price_usd
    };
  });
  const out = { pools: pools, source: 'coingecko' };
  cacheSet(key, out);
  return out;
}

async function handleOhlcv(pool, days) {
  const key = 'ohlcv:' + pool + ':' + days;
  const hit = cacheGet(key);
  if (hit) return hit;
  const json = helperAvailable()
    ? await helperCall(['ohlcv', pool, String(days), '1'])
    : await cgFetch('/onchain/networks/solana/pools/' +
      encodeURIComponent(pool) + '/ohlcv/day?aggregate=1&limit=' + days);
  const candles = normCandles(
    (json.data && json.data.attributes && json.data.attributes.ohlcv_list) || []);
  const out = { pool: pool, candles: candles, source: 'coingecko', sample: false };
  cacheSet(key, out);
  return out;
}

async function handleSearch(q) {
  const key = 'search:' + q.toLowerCase();
  const hit = cacheGet(key);
  if (hit) return hit;
  const json = helperAvailable()
    ? await helperCall(['search', q])
    : await cgFetch('/search?query=' + encodeURIComponent(q));
  const coins = (json.coins || []).slice(0, 10).map(function (c) {
    return { id: c.id, name: c.name, symbol: c.symbol, thumb: c.thumb };
  });
  const out = { coins: coins, source: 'coingecko' };
  cacheSet(key, out);
  return out;
}

// --- Static files ---
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml'
};
function serveStatic(req, res) {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const file = path.normalize(path.join(PUBLIC, urlPath));
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

// --- HTTP server ---
const server = http.createServer(async function (req, res) {
  try {
    const u = new URL(req.url, 'http://localhost');
    if (u.pathname === '/api/pools') {
      const token = (u.searchParams.get('token') || '').trim();
      if (!token) return json(res, 400, { error: 'token required' });
      return json(res, 200, await handlePools(token));
    }
    if (u.pathname === '/api/ohlcv') {
      const pool = (u.searchParams.get('pool') || '').trim();
      const days = Math.min(Math.max(parseInt(u.searchParams.get('days') || '365', 10) || 365, 30), 1000);
      if (!pool) return json(res, 400, { error: 'pool required' });
      if (!API_KEY && !helperAvailable()) {
        // No key configured: serve cached real sample data, flagged as sample.
        return json(res, 200, { pool: pool, candles: sampleCandles(), source: 'sample', sample: true });
      }
      try {
        return json(res, 200, await handleOhlcv(pool, days));
      } catch (e) {
        const s = sampleCandles();
        if (s.length) return json(res, 200, { pool: pool, candles: s, source: 'sample', sample: true, apiError: String(e.message).slice(0, 120) });
        throw e;
      }
    }
    if (u.pathname === '/api/search') {
      const q = (u.searchParams.get('q') || '').trim();
      if (!q) return json(res, 400, { error: 'q required' });
      return json(res, 200, await handleSearch(q));
    }
    if (u.pathname === '/api/backtest') {
      // Server-side sanity check: fetch OHLCV, run the engine, return metrics.
      const pool = (u.searchParams.get('pool') || '').trim();
      const days = Math.min(Math.max(parseInt(u.searchParams.get('days') || '365', 10) || 365, 30), 1000);
      if (!pool) return json(res, 400, { error: 'pool required' });
      let data;
      try { data = await handleOhlcv(pool, days); }
      catch (e) { data = { pool: pool, candles: sampleCandles(), sample: true }; }
      const opts = {
        capital: parseFloat(u.searchParams.get('capital') || '1000'),
        feePct: parseFloat(u.searchParams.get('fee') || '0.3'),
        slippagePct: parseFloat(u.searchParams.get('slippage') || '0.1'),
        fast: parseInt(u.searchParams.get('fast') || '10', 10),
        slow: parseInt(u.searchParams.get('slow') || '30', 10),
        useMA: u.searchParams.get('ma') !== '0',
        useRSI: u.searchParams.get('rsi') === '1',
        rsiPeriod: parseInt(u.searchParams.get('rsiPeriod') || '14', 10),
        rsiBuy: parseFloat(u.searchParams.get('rsiBuy') || '30'),
        rsiSell: parseFloat(u.searchParams.get('rsiSell') || '70')
      };
      const result = runBacktest(data.candles, opts);
      return json(res, 200, { pool: pool, sample: !!data.sample, opts: opts, result: result });
    }
    if (u.pathname === '/api/status') {
      return json(res, 200, { keyConfigured: !!API_KEY, cacheEntries: cache.size });
    }
    serveStatic(req, res);
  } catch (e) {
    json(res, 500, { error: String(e.message || e).slice(0, 200) });
  }
});

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

server.listen(PORT, function () {
  console.log('Backtester listening on http://localhost:' + PORT +
    ' (CoinGecko key ' + (API_KEY ? 'configured' : 'NOT configured — sample data mode') + ')');
});
