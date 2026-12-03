# Solana DEX Strategy Backtester

Test simple trading rules on **real Solana pool history** — including tokens and
pools that have since died (no survivorship bias) — with fees and slippage
applied to every trade and shown next to every result.

Built for the **Long Tail Hackathon** (CoinGecko × Superteam), **Trading &
Financial Markets** track. Built entirely from 1 December 2026 for this
hackathon; no pre-existing code was reused.

## What it does

1. Pick a Solana token (by mint address) and one of its top pools (ordered by
   reserve in USD).
2. Load real daily OHLCV candles for that pool from the CoinGecko API.
3. Run a backtest: moving-average crossover and/or RSI, long-only, one position
   at a time, enter on signal, exit on the opposite signal.
4. See the equity curve next to a **buy & hold baseline** (same fees, same
   slippage), plus total return, win rate, max drawdown, number of trades and
   **total fees paid** — the costs are assumptions you control, and they are
   visible in every result, not hidden in a footnote.

Because dead pools stay in the history, a strategy that only looks good on
survivors gets exposed: if it would have bought a token that later died, the
drawdown shows up in the curve.

## How to run it

```bash
cp .env.example .env
# Edit .env and set COINGECKO_API_KEY to your own CoinGecko API key.
# (Free Demo key works; Analyst unlocks higher limits.)
# Get one at https://www.coingecko.com/en/api/pricing
npm start
# Open http://localhost:3000
```

No dependencies to install — Node.js 18+ only, standard library. No build step.

Without a key the app still runs in **sample mode**: it serves 90 real cached
SOL/USDC candles and labels them clearly as SAMPLE data.

## How CoinGecko API is used

Every price in the app comes from the CoinGecko API — there is no other market
data source:

- `GET /onchain/networks/solana/tokens/{mint}/pools` — top pools for a token,
  ordered by reserve in USD (`/api/pools`).
- `GET /onchain/networks/solana/pools/{address}/ohlcv/day` — daily OHLCV
  candles that the backtest runs on (`/api/ohlcv`).
- `GET /search` — coin search by name or symbol (`/api/search`).

The server proxies these calls so the API key never reaches the browser, and
caches responses for 5 minutes to stay well inside the rate limit. All data is
attributed on the page: "Data by CoinGecko" / "Powered by CoinGecko API".

## How Solana is used

Everything the app tests is a Solana DEX pool: token mint addresses are Solana
addresses, pools are Solana DEX pools (Raydium, Orca, Pump.fun, …), and the
price history is the on-chain trading history of those pools. Fees (default
0.3%) and slippage (default 0.1%) model the real cost of swapping on a Solana
DEX. The backtest is a paper-trading simulation — no wallet, no real funds,
no on-chain transaction is ever sent.

## Project layout

```
server.js            Node stdlib server: static files + CoinGecko proxy + cache
backtest.js          Shared backtest engine (used by the server and the browser)
public/index.html    Single-page UI
public/app.js        Frontend: pool picker, run, canvas equity-curve chart
public/style.css     Dark UI
public/sample-data.json  90 real cached SOL/USDC candles (sample mode fallback)
```

## Screenshots

See `screenshots/` — the app running a MA 10/30 backtest on the SOL/USDC pool.

## Notes

- Not financial advice. Past pool performance does not predict future returns.
- Never commit a real API key: `.env` is git-ignored, `.env.example` ships empty.
- License: MIT.
