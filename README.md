# RugScan — Solana token risk scanner (Long Tail edition)

Paste a Solana mint address, get a plain-English risk report in seconds:
price and 24h change, liquidity pools, mint and freeze authority,
top-holder concentration, creator history, and a 0–100 risk score with
every point explained.

Built for the **Long Tail** hackathon (CoinGecko API + Superteam,
1–15 Dec 2026), Trading / Analytics track. It extends RugCanary, an
earlier Solana risk scanner by the same author, with CoinGecko onchain
market data. Free, open source, read-only. No wallet connection, no
sign-up, no backend, nothing stored. It runs entirely in the browser.

## Run it

No build step, no dependencies. Open `index.html` in a browser, or serve
the folder with any static server. GitHub Pages ready: push and enable
Pages.

### CoinGecko key (optional, recommended)

With a CoinGecko API key, market data (price, 24h change, pools,
liquidity, volume) comes from the CoinGecko onchain API. Long Tail
builders get a free Analyst key through the hackathon access form.

1. Copy `config.example.js` to `config.js`.
2. Paste your key into `config.js`.

`config.js` is in `.gitignore` — never commit a real key. Without a key
the app still works: market data falls back to the public DexScreener
API. Either way the report labels which source supplied the numbers, and
shows "Data by CoinGecko API" when CoinGecko data is on screen.

## What it checks

| Check | Source |
| --- | --- |
| Price and 24h price change | CoinGecko onchain API (key) or DexScreener |
| Liquidity pools (top pools, liquidity, 24h volume) | CoinGecko onchain API (key) or DexScreener |
| Market cap, token age (first pool) | CoinGecko onchain API (key) or DexScreener |
| Mint authority (revoked or active) | Solana RPC `getAccountInfo` |
| Freeze authority (revoked or active) | Solana RPC `getAccountInfo` |
| Supply and decimals | Solana RPC `getAccountInfo` |
| Top 10 holders' share of supply | Solana RPC `getTokenLargestAccounts`, RugCheck fallback |
| Creator wallet + launchpad | RugCheck report, cross-checked with the Solana RPC creation transaction |
| Launch time | Solana RPC creation transaction, first pool as labelled fallback |
| Creator activity (wallet first seen, still holding, in top holders) | Solana RPC |
| Holder funding graph (who funded the top wallets) | Solana RPC oldest-transaction lookup, RugCheck known-account labels for pools |

History walks are bounded (6 pages of 1,000 mint signatures; 1,000
signatures per wallet; oldest 5 transactions per funding lookup). When a
bound is hit the report says "unknown" instead of guessing. Previous
coins by the creator are only shown when a public source lists them;
when none does, the report says so and shows the verifiable creator
activity signals instead. The creator and funding sections are
informational and do not change the risk score.

## Risk score

The score starts at 0 (higher = riskier) and adds a penalty for each red
flag, capped at 100. Verdicts: **0–29 Low risk, 30–59 Medium risk, 60–100
High risk.**

| Signal | Points |
| --- | --- |
| Mint authority active | +30 |
| Freeze authority active | +20 |
| Top 10 holders own > 50% of supply | +20 |
| Top 10 holders own 30–50% | +10 |
| Largest single holder > 20% | +10 |
| Liquidity below $10,000 | +15 |
| Liquidity $10,000–$50,000 | +5 |
| Liquidity cannot be measured | +15 |
| No trading pair found | +15 |
| Market cap below $10,000 | +10 |
| Market cap $10,000–$100,000 | +5 |
| 24h volume below $1,000 | +5 |
| Token younger than 24h | +5 |
| Holder data unavailable | +5 |

The 24h price move is shown as information (a warning flag above ±100%)
but adds no points: big moves cut both ways, and this tool scores
structural risk, not momentum.

## Data notes

- **Source labelling.** Every report states whether market data came
  from the CoinGecko API or DexScreener. No mock data is ever presented
  as real.
- **Holder data fallback.** `getTokenLargestAccounts` is heavily
  rate-limited on the public Solana RPC, so when it fails the scanner
  falls back to the free RugCheck report API (no key) for the top-holder
  list only. Authority and supply data always come from the RPC. The
  report shows which source the holder data came from.
- **Known issuers.** USDC and USDT have active mint/freeze authorities
  by design (Circle and Tether mint and redeem). On those two mints the
  authorities are shown as information, not penalised. The authority
  state is still displayed truthfully.
- **Burned tokens** (sent to `1111…1111`) are excluded from
  concentration math. Top accounts can include liquidity pool and
  exchange wallets; the report says so, and when one account holds over
  50% it notes that this is usually the launchpad bonding curve or the
  pool for a new token.
- A low score means no major red flags were found at scan time. It is
  not a guarantee, and not financial advice.

## Track fit

Trading / Analytics: a pre-trade risk check for the long tail of Solana
tokens — exactly the tokens that have no CoinGecko listing page, no
analyst coverage, and no safety signal beyond what onchain data shows.
RugScan turns CoinGecko onchain data plus Solana RPC reads into one
verdict a trader can act on in seconds.

## Files

- `index.html` — the page (markup + styles).
- `app.js` — all logic: fetching, scoring, rendering. Zero
  dependencies. Also exports its pure functions for Node
  (`require("./app.js")`).
- `config.example.js` — copy to `config.js` and add your CoinGecko key
  (never commit the real key).
- `env.example` — the same key as an environment variable, for the Node
  test script.
- `scripts/live-test.js` — runs the real app code against live APIs and
  prints full scan reports. No mocked data. Run:
  `node scripts/live-test.js`.
- `TESTED.md` — live test results.
- `demo-script.md` — 60–90 second demo narration script.

## License

MIT. See `LICENSE`.
