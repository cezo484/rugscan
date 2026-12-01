// Live test harness for RugScan (Long Tail edition). Runs the REAL app
// code (app.js) against live APIs and prints full scan reports. No mocked
// data. Market source: CoinGecko when COINGECKO_API_KEY is set in the
// environment, DexScreener otherwise; the source is printed per scan.
//
// Usage: node scripts/live-test.js
// Run from the project root.

const {
  fetchOnchain,
  fetchMarketUnified,
  fetchWeek2,
  scoreReport,
  getCoinGeckoKey,
} = require("../app.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
// Tokens verified live in earlier RugCanary tests (see eternal TESTED.md).
const SHRIMP = "HotWn4D2ahG4oQ9QFDmpNbeyYUBK6Sz2kT3m8KoxrDQn";
const RWASH = "FzjDzFNwCHW9nnQymbfqYpxVYGCeBdo91ra7UcEXpump";

async function fullScan(mint, label) {
  console.log(`\n===== ${label} | ${mint} =====`);
  try {
    const onchain = await fetchOnchain(mint);
    await sleep(800);
    const market = await fetchMarketUnified(mint).catch((e) => {
      console.log("Market fetch failed:", e.message);
      return null;
    });
    const report = scoreReport(mint, onchain, market);
    console.log(
      `SCORE ${report.score}/100 — ${report.verdict} | holder source: ${onchain.holderSource} | market source: ${market ? market.source : "none"}`
    );
    console.log(
      `mintAuth=${onchain.mintAuthority ? "ACTIVE" : "revoked"} freezeAuth=${onchain.freezeAuthority ? "ACTIVE" : "revoked"} supply=${onchain.supplyUi} decimals=${onchain.decimals}`
    );
    console.log(
      `top10=${onchain.top10Pct !== null ? onchain.top10Pct.toFixed(2) + "%" : "n/a"} largest=${onchain.largestPct !== null ? onchain.largestPct.toFixed(2) + "%" : "n/a"}`
    );
    if (market) {
      console.log(
        `market: ${market.name} (${market.symbol}) price=${market.priceUsd} change24h=${market.priceChange24h !== null && market.priceChange24h !== undefined ? market.priceChange24h.toFixed(2) + "%" : "n/a"} mcap=${market.mcap} liq=$${market.liqUsd} vol24h=$${market.vol24h} dex=${market.dex} pools=${market.pairCount} firstPair=${market.pairCreatedAt ? new Date(market.pairCreatedAt).toISOString() : "n/a"}`
      );
      for (const p of market.pools || []) {
        console.log(
          `  pool: ${p.dex} ${p.pair} liq=${p.liqUsd !== null && p.liqUsd !== undefined ? "$" + p.liqUsd : "n/a"} vol24h=${p.vol24h !== null && p.vol24h !== undefined ? "$" + p.vol24h : "n/a"}`
        );
      }
    } else {
      console.log("market: no pool data");
    }
    for (const c of report.checks) {
      console.log(`  [${c.status.toUpperCase()}] ${c.label} (+${c.points}): ${c.detail}`);
    }
    const week2 = await fetchWeek2(mint, onchain, market).catch((e) => {
      console.log("Creator/funding lookup failed:", e.message);
      return null;
    });
    if (week2) {
      const cs = week2.creatorSignals;
      console.log(
        `CREATOR creator=${week2.creator || "unknown"} src=${week2.creatorSource || "n/a"} launch=${week2.launchTime ? new Date(week2.launchTime).toISOString() : "unknown"} (${week2.launchSource || "n/a"}) launchpad=${week2.launchpad || "unknown"}`
      );
      console.log(
        `CREATOR signals: sol=${cs ? cs.solBalance : "n/a"} tokenPct=${cs && cs.tokenPct !== null ? cs.tokenPct.toFixed(2) + "%" : "n/a"} firstSeen=${cs && cs.firstSeen ? new Date(cs.firstSeen).toISOString() : "bounded-window"} recentTx=${cs ? cs.recentTxCount : "n/a"} isTopHolder=${cs ? cs.isTopHolder : "n/a"}`
      );
      console.log(
        `CREATOR priorCoins=${week2.priorCoins ? JSON.stringify(week2.priorCoins) : "not verified from free sources"} insidersDetected=${week2.insidersDetected}`
      );
      for (const g of week2.graph) {
        console.log(
          `GRAPH: ${g.funder || "unknown"} -> ${g.owner} (${g.pct.toFixed(2)}%) ${g.relation}${g.note ? " (" + g.note + ")" : ""}`
        );
      }
    }
    return { mint, label, onchain, market, report, week2 };
  } catch (e) {
    console.log(`SCAN FAILED: ${e.message}`);
    return { mint, label, error: e.message };
  }
}

(async () => {
  console.log(
    `CoinGecko key configured: ${getCoinGeckoKey() ? "yes" : "no (DexScreener fallback)"}`
  );
  await fullScan(USDC, "USDC (major, safe example)");
  await sleep(1500);
  await fullScan(BONK, "BONK (major memecoin)");
  await sleep(1500);
  await fullScan(SHRIMP, "SHRIMP (risky example)");
  await sleep(1500);
  await fullScan(RWASH, "RWASH (risky example 2)");
  await sleep(1500);
  // Two fresh tokens, picked live from DexScreener's latest profiles.
  try {
    const res = await fetch("https://api.dexscreener.com/token-profiles/latest/v1");
    const j = await res.json();
    const fresh = j.filter((t) => t.chainId === "solana").slice(0, 2);
    for (const t of fresh) {
      await fullScan(t.tokenAddress, "FRESH (live DexScreener profile)");
      await sleep(1500);
    }
  } catch (e) {
    console.log("fresh pick failed:", e.message);
  }
  console.log("\nDone.");
})();
