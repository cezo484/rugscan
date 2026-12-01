# Live test results — 1 Dec 2026

Command: `node scripts/live-test.js` (exit 0). The harness runs the real
`app.js` code against live APIs. No mocked data.

**CoinGecko key: configured for the keyed run below.** The first run in
this file used the DexScreener fallback because the free Analyst key had
not arrived yet. A later keyed run used the CoinGecko Pro onchain API
through Muse's Secure Vault surrogate flow. The real key was not
printed or stored in the project. The original DexScreener scores are
kept first as the baseline, followed by the keyed CoinGecko results.

## Scores

| Token | Score | Verdict | Notes |
| --- | --- | --- | --- |
| USDC `EPjF…Dt1v` | 5 | Low risk | Authorities active but shown as info (Circle issuer). Holder data unavailable this run (+5): RPC `getTokenLargestAccounts` returned 403 and the RugCheck fallback returned no holder list for USDC. Price $0.9975, −0.3% 24h, best pool $2.35M (PancakeSwap), 23 pools. |
| BONK `DezX…B263` | 10 | Low risk | Authorities revoked. Top 10 holders 36.3% (+10, pool accounts included). Price +4.3% 24h, best pool $217K (Orca), 30 pools. |
| SHRIMP `HotW…DQn` | 45 | Medium risk | No pool data returned (its DexScreener pair is gone, same as the 1 Dec RugCanary Week 2 run): +15 no pair. Top 10 holders 99.9% (+30), largest account 96.9% labelled as the Pump Fun AMM account in the funding graph. |
| RWASH `FzjD…pump` | 60 | High risk | Micro-cap $2.1K (+10), liquidity not measurable on the bonding curve (+15), 24h volume $2 (+5), top 10 holders 100% (+30, largest is the Pump Fun account). Creator found via RPC creation transaction; creator wallet first seen 24 Nov 2026, holds 0%. |
| HOHOHO `Bm51…pump` (fresh, picked live) | 30 | Medium risk | First pair 1h 3m before the scan (+5 age), micro-cap $3.9K (+10), liquidity not measurable (+15). Top 10 holders 18.8%. Price +79.8% 24h shown as information, no points. |
| RoundHead `pump…rrt7` (fresh, picked live) | 30 | Medium risk | First pair 10m before the scan (+5 age), micro-cap $3.3K (+10), liquidity not measurable (+15). Top 10 holders 12.7%. Price −17.3% 24h. RugCheck reported 25 insider-graph detections for this token. |

## Keyed CoinGecko run — 1 Dec 2026

The keyed run called the same CoinGecko onchain endpoints used by
`fetchCoinGeckoMarket`: `token_price` with 24h price change and token
`pools`. Responses were captured through the Muse CoinGecko connector
helper, then the real `app.js` parser and scorer ran against those
responses with live Solana RPC on-chain data. No mock market data was
used.

| Token | Score | Verdict | Keyed CoinGecko notes |
| --- | --- | --- | --- |
| USDC `EPjF…Dt1v` | 5 | Low risk | Price $0.999322, −0.0784% 24h. CoinGecko returned 20 quote-side pools and no base-side USDC pool on the first page. The ranked top pool was SOL / USDC on Orca, reserve $18.37M, 24h volume $93.62M, FDV $8.34B. Holder data was still unavailable (+5). |
| BONK `DezX…B263` | 10 | Low risk | Price $0.0000021878, +4.922% 24h. Fifteen base-side pools were used. Top pool Bonk / SOL on Orca, reserve $217.8K, 24h volume $269.5K, market cap $192.15M. |
| SHRIMP `HotW…DQn` | 55 | Medium risk | Price endpoint $0.000001859, 0% 24h. Two base-side pools were used. Top pool SHRIMP / SOL on pump-fun, reserve $5,864, 24h volume $0, FDV $25,807. Score rose from the DexScreener baseline because CoinGecko supplied measurable liquidity and FDV while holder concentration and zero volume still penalised the token. |
| RWASH `FzjD…pump` | 60 | High risk | Price $0.0000020848, +3.120% 24h. One base-side pool, RWASH / SOL on pump-fun, reserve $1,665, 24h volume $2.44, FDV $2,085. |

The keyed run found and fixed a pool-side parsing bug. CoinGecko token
pools can place the queried token on either side of a pair. The old
parser always read `base_token_price_usd`, took the first pool name as
the token symbol, and preferred `market_cap_usd`. For USDC that
mislabelled the report as MONERO with a $69.39B market cap and an
$8.09B best pool. The parser now reads the base and quote token
relationships, uses `token_price_usd` for the queried token, takes the
symbol from the queried side, uses `fdv_usd` for quote-side pools, and
prefers base-side pools when they exist. Quote-only results are ranked
by 24h volume before reserve so a high-reserve but low-activity CLMM
pool does not automatically become the headline pool.

## What worked

- Price, 24h change, market cap, liquidity, volume and the top-5 pool
  list rendered for every token with a live pair, with the data source
  printed on each scan.
- The CoinGecko keyed path returned live price, 24h change and pool
  data for USDC, BONK, SHRIMP and RWASH. The app labelled the source as
  CoinGecko API and kept the same 0–100 scoring model.
- The new 24h price-move check appears in every report (informational,
  no points), including the +79.8% fresh-token move.
- Scoring matches the RugCanary baseline on the shared tokens (BONK 10,
  SHRIMP 45, RWASH 60 — same as the 1 Dec Week 2 run).
- Creator lookup and the funding graph ran for all six tokens; pool and
  locker accounts were labelled as such instead of being treated as
  trader wallets.

## Honest limits

- **CoinGecko pool pages are partial.** The pools endpoint returned 20
  pools for USDC and BONK in the keyed run. USDC had no base-side pool
  on that first page, so the report used quote-side pools with
  side-aware parsing. `pairCount` therefore means pools used from the
  returned page, not every pool that exists for the token.
- **CoinGecko fields can disagree inside one token.** For SHRIMP, the
  price endpoint returned $0.000001859 while the top base-side pool
  carried `token_price_usd` $0.00002658 and FDV $25,807. The report uses
  the price endpoint for price and the top pool FDV for market size, so
  that inconsistency remains visible in the inputs.
- **Holder data is fragile on the public RPC.** `getTokenLargestAccounts`
  returned 403/429 in this run; the RugCheck fallback covered 5 of 6
  tokens. USDC got no holder list from either source and scored +5 for
  unknown holders. The report states the source either way.
- **Bonding-curve liquidity depends on the source.** DexScreener returns
  no USD liquidity for Pump Fun curve pairs, so fresh launches take the
  +15 unknown-liquidity penalty on the fallback path. In the keyed run,
  CoinGecko `reserve_in_usd` filled the gap for SHRIMP and RWASH. CLMM
  reserve values can still be much larger than traded depth, so the
  report treats reserve as CoinGecko-reported pool reserve, not as a
  guaranteed exit amount.
- **Creator history is bounded.** Wallets with 1,000+ transactions hit
  the lookup window and report "funder unknown" / "bounded-window"
  (BONK's top holders, several fresh-token wallets). Previous coins by a
  creator could not be verified from free sources for any token in this
  run, so none are claimed.
- One creation-transaction fetch failed with a transaction-version error
  (v1 transactions); the launch time fell back to the first pool time and
  was labelled as such.
- Scores are a scan-time snapshot. A low score means no major red flags
  were found, not that a token is safe.
