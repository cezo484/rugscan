// RugScan (Long Tail edition) — client-side Solana token risk scanner.
// Built for the Long Tail hackathon (CoinGecko API + Superteam, Dec 2026),
// extending the RugCanary scanner. Zero dependencies.
//
// Market data: CoinGecko onchain API when a key is configured (see
// config.example.js — the key is never committed), otherwise the public
// DexScreener API. The report always labels which source supplied the
// market data, and shows "Data by CoinGecko API" when CoinGecko data is
// on screen. On-chain data: public Solana RPC. No wallet connection, no
// backend, nothing is sent anywhere except the read-only APIs below.
//
// Holder data: getTokenLargestAccounts on the public RPC is heavily
// rate-limited, so when it fails the scanner falls back to the free
// RugCheck report API (api.rugcheck.xyz, no key) for the top-holder list
// only. Mint/freeze authority and supply always come from the Solana RPC.
// The holder-data source is shown in the report.

"use strict";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const RPC_ENDPOINTS = [
  "https://api.mainnet-beta.solana.com",
  "https://solana-rpc.publicnode.com",
];

const DEXSCREENER_API = "https://api.dexscreener.com/latest/dex/tokens/";

// CoinGecko Pro onchain API (Long Tail hackathon: registered builders get
// a free Analyst key). The key comes from config.js in the browser
// (window.RUGSCAN_CONFIG.COINGECKO_API_KEY) or the COINGECKO_API_KEY
// environment variable under Node. It is never hardcoded here.
const COINGECKO_API = "https://pro-api.coingecko.com/api/v3";

function getCoinGeckoKey() {
  if (typeof window !== "undefined" && window.RUGSCAN_CONFIG) {
    return window.RUGSCAN_CONFIG.COINGECKO_API_KEY || "";
  }
  if (typeof process !== "undefined" && process.env) {
    return process.env.COINGECKO_API_KEY || "";
  }
  return "";
}

// The well-known burn address (the system program id). Tokens sent here are
// gone for good, so it is excluded from holder-concentration math.
const BURN_ADDRESSES = new Set(["11111111111111111111111111111111"]);

// Regulated stablecoin issuers. Their mint/freeze authorities are active by
// design (Circle mints and redeems USDC; Tether does the same for USDT), so
// an active authority on these mints is reported as information, not as a
// risk penalty. The authority state is still shown truthfully.
const KNOWN_ISSUERS = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: "Circle (USDC issuer)",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "Tether (USDT issuer)",
};

// Example mints shown under the search box. The risky one was verified live
// on 2026-11-24 (see TESTED.md).
const EXAMPLES = [
  { label: "USDC (safe)", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  { label: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { label: "Risky example", mint: "HotWn4D2ahG4oQ9QFDmpNbeyYUBK6Sz2kT3m8KoxrDQn" },
];

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------
//
// Risk score 0-100. Higher is riskier. Penalties are added up and capped
// at 100. Verdicts: 0-29 Low risk, 30-59 Medium risk, 60-100 High risk.
//
//   Mint authority active .......... +30  (more supply can be printed)
//   Freeze authority active ........ +20  (balances can be frozen)
//   Top 10 holders own > 50% ....... +20
//   Top 10 holders own 30-50% ...... +10
//   Largest single holder > 20% .... +10
//   Liquidity below $10,000 ........ +15
//   Liquidity $10,000-$50,000 ...... +5
//   Liquidity cannot be measured ... +15  (no figure for the best pair)
//   No trading pair found .......... +15  (market cannot be verified)
//   Market cap below $10,000 ....... +10  (micro-cap)
//   Market cap $10,000-$100,000 .... +5
//   24h volume below $1,000 ........ +5
//   Token younger than 24h ......... +5
//   Holder data unavailable ........ +5
//
// Thresholds follow the screens of the author's Solana paper desk
// (mint/freeze must be revoked, top-10 share and liquidity floors).

const PENALTIES = {
  MINT_AUTHORITY: 30,
  FREEZE_AUTHORITY: 20,
  TOP10_HIGH: 20,
  TOP10_MID: 10,
  LARGEST_HIGH: 10,
  LIQ_LOW: 15,
  LIQ_MID: 5,
  LIQ_UNKNOWN: 15,
  NO_PAIR: 15,
  MCAP_MICRO: 10,
  MCAP_SMALL: 5,
  VOL_LOW: 5,
  AGE_FRESH: 5,
  HOLDERS_UNKNOWN: 5,
};

function verdictFor(score) {
  if (score >= 60) return "High risk";
  if (score >= 30) return "Medium risk";
  return "Low risk";
}

// Pure scoring: takes fetched data, returns { score, verdict, checks }.
// Each check: { id, label, status, detail, points } where status is one of
// "pass" | "warn" | "fail" | "info" | "unknown".
function scoreReport(mint, onchain, market) {
  const checks = [];
  let score = 0;
  const add = (check, points) => {
    check.points = points || 0;
    score += check.points;
    checks.push(check);
  };
  const knownIssuer = KNOWN_ISSUERS[mint] || null;

  // --- Mint authority ---
  if (onchain.mintAuthority === null) {
    add({
      id: "mint",
      label: "Mint authority",
      status: "pass",
      detail: "Revoked. No one can print more tokens.",
    });
  } else if (onchain.mintAuthority) {
    if (knownIssuer) {
      add({
        id: "mint",
        label: "Mint authority",
        status: "info",
        detail: `Active, held by ${knownIssuer}. Expected for a regulated stablecoin.`,
      });
    } else {
      add(
        {
          id: "mint",
          label: "Mint authority",
          status: "fail",
          detail: `Active (${shortAddr(onchain.mintAuthority)}). The owner can print more supply at any time.`,
        },
        PENALTIES.MINT_AUTHORITY
      );
    }
  } else {
    add({
      id: "mint",
      label: "Mint authority",
      status: "unknown",
      detail: "Could not be read from the chain.",
    });
  }

  // --- Freeze authority ---
  if (onchain.freezeAuthority === null) {
    add({
      id: "freeze",
      label: "Freeze authority",
      status: "pass",
      detail: "Revoked. No one can freeze your balance.",
    });
  } else if (onchain.freezeAuthority) {
    if (knownIssuer) {
      add({
        id: "freeze",
        label: "Freeze authority",
        status: "info",
        detail: `Active, held by ${knownIssuer}. Expected for a regulated stablecoin.`,
      });
    } else {
      add(
        {
          id: "freeze",
          label: "Freeze authority",
          status: "fail",
          detail: `Active (${shortAddr(onchain.freezeAuthority)}). The owner can freeze any wallet holding this token.`,
        },
        PENALTIES.FREEZE_AUTHORITY
      );
    }
  } else {
    add({
      id: "freeze",
      label: "Freeze authority",
      status: "unknown",
      detail: "Could not be read from the chain.",
    });
  }

  // --- Supply / decimals (informational) ---
  add({
    id: "supply",
    label: "Supply",
    status: "info",
    detail: `${formatNumber(onchain.supplyUi)} tokens, ${onchain.decimals} decimals.`,
  });

  // --- Holder concentration ---
  if (onchain.top10Pct !== null) {
    const top10 = onchain.top10Pct;
    const largest = onchain.largestPct;
    let status = "pass";
    let points = 0;
    let detail = `Top 10 holders own ${top10.toFixed(1)}% of supply.`;
    if (top10 > 50) {
      status = "fail";
      points += PENALTIES.TOP10_HIGH;
      detail += " A small group controls most of the supply.";
    } else if (top10 > 30) {
      status = "warn";
      points += PENALTIES.TOP10_MID;
      detail += " Ownership is fairly concentrated.";
    } else {
      detail += " Ownership is spread out.";
    }
    if (largest !== null && largest > 20) {
      status = "fail";
      points += PENALTIES.LARGEST_HIGH;
      if (largest > 50) {
        detail += ` One account alone holds ${largest.toFixed(1)}% — for a new token this is usually the launchpad bonding curve or the liquidity pool, not a single trader.`;
      } else {
        detail += ` One wallet alone holds ${largest.toFixed(1)}%.`;
      }
    }
    detail += " (Pool accounts count as holders; see note below.)";
    add({ id: "holders", label: "Top holders", status, detail }, points);
  } else {
    add(
      {
        id: "holders",
        label: "Top holders",
        status: "unknown",
        detail: "Holder data could not be loaded.",
      },
      PENALTIES.HOLDERS_UNKNOWN
    );
  }

  // --- Liquidity / market ---
  if (!market) {
    add(
      {
        id: "liquidity",
        label: "Liquidity",
        status: "fail",
        detail: "No trading pair found. The market cannot be verified.",
      },
      PENALTIES.NO_PAIR
    );
  } else {
    const liq = market.liqUsd;
    if (liq === null || liq === undefined) {
      add(
        {
          id: "liquidity",
          label: "Liquidity",
          status: "fail",
          detail:
            "Liquidity could not be measured for the best pair (common for bonding-curve tokens). There is no confirmed market depth.",
        },
        PENALTIES.LIQ_UNKNOWN
      );
    } else if (liq < 10000) {
      add(
        {
          id: "liquidity",
          label: "Liquidity",
          status: "fail",
          detail: `Only ${formatUsd(liq)} in the best pool. A small sell can crash the price.`,
        },
        PENALTIES.LIQ_LOW
      );
    } else if (liq < 50000) {
      add(
        {
          id: "liquidity",
          label: "Liquidity",
          status: "warn",
          detail: `${formatUsd(liq)} in the best pool. Thin for larger trades.`,
        },
        PENALTIES.LIQ_MID
      );
    } else {
      add({
        id: "liquidity",
        label: "Liquidity",
        status: "pass",
        detail: `${formatUsd(liq)} in the best pool (${market.dex}).`,
      });
    }

    if (market.mcap !== null && market.mcap !== undefined) {
      if (market.mcap < 10000) {
        add(
          {
            id: "mcap",
            label: "Market cap",
            status: "fail",
            detail: `Micro-cap at ${formatUsd(market.mcap)}. Tiny markets can be moved by a single trade.`,
          },
          PENALTIES.MCAP_MICRO
        );
      } else if (market.mcap < 100000) {
        add(
          {
            id: "mcap",
            label: "Market cap",
            status: "warn",
            detail: `Small market at ${formatUsd(market.mcap)}. Expect sharp price swings.`,
          },
          PENALTIES.MCAP_SMALL
        );
      } else {
        add({
          id: "mcap",
          label: "Market cap",
          status: "pass",
          detail: `${formatUsd(market.mcap)}.`,
        });
      }
    }

    if (market.vol24h !== null && market.vol24h !== undefined) {
      if (market.vol24h < 1000) {
        add(
          {
            id: "volume",
            label: "24h volume",
            status: "warn",
            detail: `Only ${formatUsd(market.vol24h)} traded in 24h. Almost no one is trading it.`,
          },
          PENALTIES.VOL_LOW
        );
      } else {
        add({
          id: "volume",
          label: "24h volume",
          status: "pass",
          detail: `${formatUsd(market.vol24h)} traded in 24h.`,
        });
      }
    }

    if (
      market.priceChange24h !== null &&
      market.priceChange24h !== undefined &&
      !Number.isNaN(market.priceChange24h)
    ) {
      const chg = market.priceChange24h;
      const sign = chg >= 0 ? "+" : "";
      if (Math.abs(chg) >= 100) {
        add({
          id: "pricemove",
          label: "24h price move",
          status: "warn",
          detail: `${sign}${chg.toFixed(1)}% in 24h (${market.source}). Moves this large usually mean a thin or manipulated market. Informational only, no score points.`,
        });
      } else {
        add({
          id: "pricemove",
          label: "24h price move",
          status: "info",
          detail: `${sign}${chg.toFixed(1)}% in 24h (${market.source}).`,
        });
      }
    }

    if (market.pairCreatedAt) {
      const ageMs = Date.now() - market.pairCreatedAt;
      const ageHours = ageMs / 3600000;
      if (ageHours < 24) {
        add(
          {
            id: "age",
            label: "Token age",
            status: "warn",
            detail: `First pair appeared ${formatAge(ageMs)} ago. Very new tokens have no track record.`,
          },
          PENALTIES.AGE_FRESH
        );
      } else {
        add({
          id: "age",
          label: "Token age",
          status: "pass",
          detail: `First pair appeared ${formatAge(ageMs)} ago.`,
        });
      }
    }
  }

  score = Math.min(100, score);
  return { score, verdict: verdictFor(score), checks };
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

async function rpcCall(method, params) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  let lastError = null;
  for (const url of RPC_ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.error) throw new Error(json.error.message || "RPC error");
      return json.result;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("RPC request failed");
}

async function fetchOnchain(mint) {
  const info = await rpcCall("getAccountInfo", [
    mint,
    { encoding: "jsonParsed" },
  ]);
  const dataObj = info && info.value && info.value.data;
  const parsed = dataObj && dataObj.parsed;
  if (
    !dataObj ||
    !parsed ||
    parsed.type !== "mint" ||
    (dataObj.program !== "spl-token" && dataObj.program !== "spl-token-2022")
  ) {
    throw new Error("Address is not an SPL token mint.");
  }
  const data = parsed.info;
  const supply = BigInt(data.supply);
  const decimals = data.decimals;

  // Holder list: RPC first, RugCheck report as fallback.
  let holders = null;
  let holderSource = null;
  try {
    const largest = await rpcCall("getTokenLargestAccounts", [mint]);
    holders = (largest && largest.value ? largest.value : [])
      .filter((a) => !BURN_ADDRESSES.has(a.address))
      .slice(0, 10)
      .map((a) => ({
        address: a.address,
        amount: a.amount,
        pct:
          supply > 0n ? Number((BigInt(a.amount) * 10000n) / supply) / 100 : 0,
      }));
    holderSource = "Solana RPC";
  } catch (err) {
    console.warn("getTokenLargestAccounts failed, trying RugCheck:", err);
    holders = await fetchHoldersFromRugCheck(mint);
    if (holders) holderSource = "RugCheck";
  }

  const top10Pct =
    holders && holders.length > 0
      ? holders.reduce((sum, h) => sum + h.pct, 0)
      : null;
  return {
    supply: data.supply,
    supplyUi: supply > 0n ? Number(supply) / 10 ** decimals : 0,
    decimals,
    mintAuthority: data.mintAuthority === undefined ? null : data.mintAuthority,
    freezeAuthority:
      data.freezeAuthority === undefined ? null : data.freezeAuthority,
    holders,
    holderSource,
    top10Pct,
    largestPct: holders && holders.length > 0 ? holders[0].pct : null,
  };
}

// Fallback for the top-holder list when the public RPC rate-limits
// getTokenLargestAccounts. Free, no key. Returns null on any failure.
// The full RugCheck report is cached per mint because Week 2 also uses it
// for the creator wallet and known-account labels.
const rugCheckCache = new Map();

async function fetchRugCheckReport(mint) {
  if (rugCheckCache.has(mint)) return rugCheckCache.get(mint);
  let report = null;
  try {
    const res = await fetch(
      `https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(mint)}/report`
    );
    if (res.ok) report = await res.json();
  } catch (err) {
    console.warn("RugCheck report failed:", err);
  }
  rugCheckCache.set(mint, report);
  return report;
}

async function fetchHoldersFromRugCheck(mint) {
  try {
    const json = await fetchRugCheckReport(mint);
    if (!json) return null;
    const top = (json.topHolders || []).slice(0, 10);
    if (top.length === 0) return null;
    return top
      .filter((h) => !BURN_ADDRESSES.has(h.address))
      .map((h) => ({
        address: h.address,
        amount: null,
        pct: h.pct,
        owner: h.owner || null,
      }));
  } catch (err) {
    console.warn("RugCheck fallback failed:", err);
    return null;
  }
}

async function fetchMarket(mint) {
  const res = await fetch(DEXSCREENER_API + encodeURIComponent(mint));
  if (!res.ok) throw new Error(`DexScreener HTTP ${res.status}`);
  const json = await res.json();
  // Only pairs where this token is the BASE token. DexScreener also returns
  // pairs where the token is the quote side (e.g. every USDC pair), which
  // would attach another token's price and liquidity to this mint.
  const pairs = (json.pairs || []).filter(
    (p) => p.chainId === "solana" && p.baseToken.address === mint
  );
  if (pairs.length === 0) return null;
  pairs.sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0));
  const p = pairs[0];
  return {
    source: "DexScreener",
    name: p.baseToken.name,
    symbol: p.baseToken.symbol,
    priceUsd: p.priceUsd ? parseFloat(p.priceUsd) : null,
    priceChange24h:
      p.priceChange && typeof p.priceChange.h24 === "number"
        ? p.priceChange.h24
        : null,
    mcap: p.marketCap || p.fdv || null,
    liqUsd: p.liquidity ? p.liquidity.usd : null,
    vol24h: p.volume ? p.volume.h24 : null,
    dex: p.dexId,
    pairCreatedAt: p.pairCreatedAt || null,
    url: p.url,
    pairCount: pairs.length,
    pools: pairs.slice(0, 5).map((x) => ({
      dex: x.dexId,
      pair: `${x.baseToken.symbol}/${x.quoteToken.symbol}`,
      liqUsd: x.liquidity ? x.liquidity.usd : null,
      vol24h: x.volume ? x.volume.h24 : null,
      url: x.url,
    })),
  };
}

// CoinGecko onchain market data (needs a key). Returns the same shape as
// fetchMarket, plus the pool list, or null when CoinGecko has no pool data
// for the mint. Throws on HTTP errors so the caller can fall back.
async function fetchCoinGeckoMarket(mint) {
  const key = getCoinGeckoKey();
  if (!key) return null;
  const headers = { "x-cg-pro-api-key": key, accept: "application/json" };
  const enc = encodeURIComponent(mint);

  const priceRes = await fetch(
    `${COINGECKO_API}/onchain/simple/networks/solana/token_price/${enc}?include_24hr_price_change=true`,
    { headers }
  );
  if (!priceRes.ok) throw new Error(`CoinGecko HTTP ${priceRes.status}`);
  const priceJson = await priceRes.json();
  const attrs =
    priceJson &&
    priceJson.data &&
    priceJson.data.attributes
      ? priceJson.data.attributes
      : {};
  const priceMap = attrs.token_prices || {};
  const changeMap = attrs.h24_price_change_percentage || {};
  const priceUsd = priceMap[mint] ? parseFloat(priceMap[mint]) : null;
  const priceChange24h =
    changeMap[mint] !== undefined && changeMap[mint] !== null
      ? parseFloat(changeMap[mint])
      : null;

  const poolsRes = await fetch(
    `${COINGECKO_API}/onchain/networks/solana/tokens/${enc}/pools`,
    { headers }
  );
  if (!poolsRes.ok) throw new Error(`CoinGecko HTTP ${poolsRes.status}`);
  const poolsJson = await poolsRes.json();
  const poolRows = Array.isArray(poolsJson.data) ? poolsJson.data : [];
  if (poolRows.length === 0 && priceUsd === null) return null;

  const pools = poolRows.map((row) => {
    const a = row.attributes || {};
    const rel = row.relationships || {};
    const dexId =
      rel.dex && rel.dex.data ? rel.dex.data.id : "unknown dex";
    const relMint = (key) =>
      rel[key] && rel[key].data && rel[key].data.id
        ? String(rel[key].data.id).replace(/^solana_/, "")
        : "";
    const side =
      relMint("base_token") === mint
        ? "base"
        : relMint("quote_token") === mint
          ? "quote"
          : null;
    const pairParts = String(a.name || "").split(" / ");
    const rawSymbol =
      side === "quote" ? pairParts[1] : pairParts[0];
    const symbol = String(rawSymbol || "")
      .replace(/\s+\d+(?:\.\d+)?%$/, "")
      .trim();
    const poolPrice =
      a.token_price_usd !== undefined && a.token_price_usd !== null
        ? parseFloat(a.token_price_usd)
        : side === "quote" &&
            a.quote_token_price_usd !== undefined &&
            a.quote_token_price_usd !== null
          ? parseFloat(a.quote_token_price_usd)
          : a.base_token_price_usd !== undefined &&
              a.base_token_price_usd !== null
            ? parseFloat(a.base_token_price_usd)
            : null;
    const fdv =
      a.fdv_usd !== undefined && a.fdv_usd !== null
        ? parseFloat(a.fdv_usd)
        : null;
    const marketCap =
      a.market_cap_usd !== undefined && a.market_cap_usd !== null
        ? parseFloat(a.market_cap_usd)
        : null;
    return {
      dex: dexId,
      pair: a.name || mint,
      symbol,
      side,
      liqUsd:
        a.reserve_in_usd !== undefined && a.reserve_in_usd !== null
          ? parseFloat(a.reserve_in_usd)
          : null,
      vol24h:
        a.volume_usd && a.volume_usd.h24 !== undefined
          ? parseFloat(a.volume_usd.h24)
          : null,
      priceUsd: poolPrice,
      // In live token-pool responses, fdv_usd tracks the queried token.
      // market_cap_usd is only safe to use when the queried token is the
      // pool base token. Quote-side pools can carry another token's cap.
      mcap: side === "quote" ? fdv : marketCap !== null ? marketCap : fdv,
      createdAt: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
    };
  });

  const basePools = pools.filter((x) => x.side === "base");
  const rankedPools = (basePools.length > 0 ? basePools : pools).sort(
    (x, y) =>
      basePools.length > 0
        ? (y.liqUsd || 0) - (x.liqUsd || 0)
        : (y.vol24h || 0) - (x.vol24h || 0) ||
          (y.liqUsd || 0) - (x.liqUsd || 0)
  );

  const top = rankedPools[0] || null;
  const firstCreated = rankedPools
    .map((x) => x.createdAt)
    .filter((t) => t)
    .sort((a, b) => a - b)[0];
  return {
    source: "CoinGecko API",
    name: top && top.symbol ? top.symbol : mint,
    symbol: top ? top.symbol : "",
    priceUsd: priceUsd !== null ? priceUsd : top ? top.priceUsd : null,
    priceChange24h,
    mcap: top ? top.mcap : null,
    liqUsd: top ? top.liqUsd : null,
    vol24h: top ? top.vol24h : null,
    dex: top ? top.dex : null,
    pairCreatedAt: firstCreated || null,
    url: null,
    pairCount: rankedPools.length,
    pools: rankedPools.slice(0, 5).map((x) => ({
      dex: x.dex,
      pair: x.pair,
      liqUsd: x.liqUsd,
      vol24h: x.vol24h,
      url: null,
    })),
  };
}

// Market data entry point: CoinGecko when a key is configured, DexScreener
// otherwise (and as fallback if CoinGecko errors or has no data). The
// returned object's `source` field says which API supplied the numbers.
async function fetchMarketUnified(mint) {
  if (getCoinGeckoKey()) {
    try {
      const cg = await fetchCoinGeckoMarket(mint);
      if (cg) return cg;
    } catch (err) {
      console.warn("CoinGecko market fetch failed, falling back:", err);
    }
  }
  return fetchMarket(mint);
}

// ---------------------------------------------------------------------------
// Week 2: creator history + holder funding graph
// ---------------------------------------------------------------------------
//
// Sources: Solana RPC (mint creation transaction, wallet signatures,
// balances) and the RugCheck report (creator wallet, known-account labels).
// All history walks are bounded: at most 6 pages of 1,000 signatures for
// the mint, at most 1,000 signatures per wallet, at most 5 transactions
// inspected per funding lookup. When a bound is hit the result is
// "unknown", never a guess. Prior-coin history is only shown when the
// RugCheck report actually lists creator tokens; in live tests it was
// null for every sampled token, so the UI says prior coins could not be
// verified from free sources and shows verifiable creator activity
// signals instead.

const MAX_MINT_SIG_PAGES = 6;
const MAX_WALLET_SIGS = 1000;
const MAX_FUNDING_TXS = 5;
const MAX_GRAPH_HOLDERS = 5;

async function getSignatures(address, limit, before) {
  const opts = { limit };
  if (before) opts.before = before;
  const res = await rpcCall("getSignaturesForAddress", [address, opts]);
  return Array.isArray(res) ? res : [];
}

async function getTx(signature) {
  return rpcCall("getTransaction", [
    signature,
    { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 },
  ]);
}

function txInstructions(tx) {
  const main =
    (tx && tx.transaction && tx.transaction.message && tx.transaction.message.instructions) || [];
  const inner = ((tx && tx.meta && tx.meta.innerInstructions) || []).flatMap(
    (x) => x.instructions || []
  );
  return [...main, ...inner];
}

function feePayerOf(tx) {
  const keys =
    (tx && tx.transaction && tx.transaction.message && tx.transaction.message.accountKeys) || [];
  const first = keys[0];
  return first ? first.pubkey || first : null;
}

// Find the mint creation transaction by paging signatures back to the
// oldest one (bounded). Returns { creator, launchTime, signature } or
// null when the creation transaction is beyond the bounded window.
async function fetchCreationFromRpc(mint) {
  let before = null;
  let all = [];
  let reachedEnd = false;
  for (let page = 0; page < MAX_MINT_SIG_PAGES; page++) {
    const sigs = await getSignatures(mint, 1000, before);
    if (sigs.length === 0) {
      reachedEnd = true;
      break;
    }
    all = all.concat(sigs);
    before = sigs[sigs.length - 1].signature;
    if (sigs.length < 1000) {
      reachedEnd = true;
      break;
    }
  }
  if (!reachedEnd || all.length === 0) return null;
  const oldestSuccessful = all
    .slice(-40)
    .filter((s) => !s.err)
    .slice(0, 8);
  for (const sig of oldestSuccessful) {
    try {
      const tx = await getTx(sig.signature);
      if (!tx) continue;
      const createsMint = txInstructions(tx).some((ix) => {
        const info = (ix.parsed && ix.parsed.info) || {};
        return (
          (ix.parsed &&
            (ix.parsed.type === "initializeMint" ||
              ix.parsed.type === "initializeMint2") &&
            info.mint === mint) ||
          (ix.parsed &&
            ix.parsed.type === "createAccount" &&
            info.newAccount === mint)
        );
      });
      if (createsMint) {
        return {
          creator: feePayerOf(tx),
          launchTime: tx.blockTime ? tx.blockTime * 1000 : null,
          signature: sig.signature,
        };
      }
    } catch (err) {
      console.warn("creation tx fetch failed:", err);
    }
  }
  return null;
}

// Who first funded this wallet? Scan its oldest transactions (bounded)
// for a system transfer or account creation paying into it.
async function fetchFunder(owner) {
  const sigs = await getSignatures(owner, MAX_WALLET_SIGS);
  if (sigs.length >= MAX_WALLET_SIGS) {
    return { funder: null, note: "wallet history longer than the bounded window" };
  }
  if (sigs.length === 0) return { funder: null, note: "no wallet history found" };
  const oldest = sigs.slice(-MAX_FUNDING_TXS).filter((s) => !s.err);
  for (const sig of oldest) {
    try {
      const tx = await getTx(sig.signature);
      if (!tx) continue;
      for (const ix of txInstructions(tx)) {
        const info = (ix.parsed && ix.parsed.info) || {};
        if (ix.program === "system" && ix.parsed && ix.parsed.type === "transfer" && info.destination === owner) {
          return { funder: info.source, signature: sig.signature };
        }
        if (ix.parsed && ix.parsed.type === "createAccount" && info.newAccount === owner) {
          return { funder: info.source, signature: sig.signature };
        }
      }
    } catch (err) {
      console.warn("funding tx fetch failed:", err);
    }
  }
  return { funder: null, note: "no funding transfer in the oldest transactions" };
}

async function fetchWeek2(mint, onchain, market) {
  const report = await fetchRugCheckReport(mint).catch(() => null);
  const knownAccounts = (report && report.knownAccounts) || {};

  // Creator: RugCheck first (it indexes creation), RPC creation
  // transaction as cross-check / fallback.
  let creator = (report && report.creator) || null;
  let creatorSource = creator ? "RugCheck" : null;
  let launchTime = null;
  let launchSource = null;
  try {
    const creation = await fetchCreationFromRpc(mint);
    if (creation) {
      launchTime = creation.launchTime;
      launchSource = "Solana RPC creation transaction";
      if (!creator && creation.creator) {
        creator = creation.creator;
        creatorSource = "Solana RPC creation transaction";
      }
    }
  } catch (err) {
    console.warn("creation lookup failed:", err);
  }
  if (!launchTime && market && market.pairCreatedAt) {
    launchTime = market.pairCreatedAt;
    launchSource = `${market.source || "market API"} first pair`;
  }

  // Holder owners + labels.
  const holders = (onchain.holders || []).slice(0, 10);
  const holderOwners = [];
  for (const h of holders) {
    let owner = h.owner || null;
    if (!owner) {
      try {
        const info = await rpcCall("getAccountInfo", [
          h.address,
          { encoding: "jsonParsed" },
        ]);
        owner =
          (info && info.value && info.value.data && info.value.data.parsed && info.value.data.parsed.info && info.value.data.parsed.info.owner) ||
          null;
      } catch (err) {
        console.warn("holder owner lookup failed:", err);
      }
    }
    const known = owner ? knownAccounts[owner] : null;
    holderOwners.push({
      account: h.address,
      owner,
      pct: h.pct,
      label: known ? known.name : null,
      labelType: known ? known.type : null,
    });
  }

  // Creator activity signals (all verifiable, none invented).
  let creatorSignals = null;
  if (creator) {
    creatorSignals = {
      solBalance: null,
      tokenBalanceUi: null,
      tokenPct: null,
      firstSeen: null,
      recentTxCount: null,
      isTopHolder: holderOwners.some((h) => h.owner === creator),
    };
    try {
      const bal = await rpcCall("getBalance", [creator]);
      if (bal && typeof bal.value === "number") {
        creatorSignals.solBalance = bal.value / 1e9;
      }
    } catch (err) {
      console.warn("creator balance failed:", err);
    }
    try {
      const accts = await rpcCall("getTokenAccountsByOwner", [
        creator,
        { mint },
        { encoding: "jsonParsed" },
      ]);
      const values = (accts && accts.value) || [];
      let ui = 0;
      for (const v of values) {
        const amt =
          v.account && v.account.data && v.account.data.parsed && v.account.data.parsed.info && v.account.data.parsed.info.tokenAmount;
        if (amt) ui += amt.uiAmount || 0;
      }
      creatorSignals.tokenBalanceUi = ui;
      creatorSignals.tokenPct =
        onchain.supplyUi > 0 ? (ui / onchain.supplyUi) * 100 : null;
    } catch (err) {
      console.warn("creator token balance failed:", err);
    }
    try {
      const sigs = await getSignatures(creator, MAX_WALLET_SIGS);
      creatorSignals.recentTxCount = sigs.length;
      if (sigs.length > 0 && sigs.length < MAX_WALLET_SIGS) {
        const oldest = sigs[sigs.length - 1];
        creatorSignals.firstSeen = oldest.blockTime ? oldest.blockTime * 1000 : null;
      }
    } catch (err) {
      console.warn("creator signatures failed:", err);
    }
  }

  // Prior coins: only when the RugCheck report actually lists them.
  let priorCoins = null;
  if (report && Array.isArray(report.creatorTokens) && report.creatorTokens.length > 0) {
    priorCoins = report.creatorTokens.slice(0, 10).map((t) => ({
      mint: t.mint || t.address || null,
      name: t.name || null,
      rugged: t.rugged === true,
    }));
  }

  // Funding graph for the top non-pool holder wallets.
  const graph = [];
  const graphTargets = holderOwners
    .filter((h) => h.owner)
    .slice(0, MAX_GRAPH_HOLDERS);
  for (const h of graphTargets) {
    if (h.labelType === "AMM" || h.labelType === "LOCKER") {
      graph.push({
        owner: h.owner,
        pct: h.pct,
        funder: null,
        relation: `${h.label || "pool"} account (launchpad/pool, not a trader wallet)`,
      });
      continue;
    }
    if (creator && h.owner === creator) {
      graph.push({ owner: h.owner, pct: h.pct, funder: null, relation: "creator wallet" });
      continue;
    }
    try {
      const f = await fetchFunder(h.owner);
      let relation = "funder unknown";
      if (f.funder) {
        if (creator && f.funder === creator) relation = "funded by the creator wallet";
        else if (holderOwners.some((x) => x.owner === f.funder)) relation = "funded by another top holder";
        else relation = "funded by an outside wallet";
      }
      graph.push({
        owner: h.owner,
        pct: h.pct,
        funder: f.funder,
        relation,
        note: f.note || null,
      });
    } catch (err) {
      console.warn("funding lookup failed:", err);
      graph.push({ owner: h.owner, pct: h.pct, funder: null, relation: "funder unknown" });
    }
  }

  return {
    creator,
    creatorSource,
    launchTime,
    launchSource,
    launchpad: (report && report.launchpad && report.launchpad.name) || null,
    creatorSignals,
    priorCoins,
    holderOwners,
    graph,
    insidersDetected:
      report && typeof report.graphInsidersDetected === "number"
        ? report.graphInsidersDetected
        : null,
  };
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function shortAddr(addr) {
  return addr ? addr.slice(0, 4) + "..." + addr.slice(-4) : "";
}

function formatNumber(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "-";
  if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return (n / 1e3).toFixed(2) + "K";
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function formatUsd(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "-";
  if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
  if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
  if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
  if (n >= 1) return "$" + n.toFixed(0);
  return "$" + n.toFixed(4);
}

function formatPrice(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "-";
  if (n >= 1) return "$" + n.toFixed(4);
  if (n >= 0.0001) return "$" + n.toFixed(6);
  return "$" + n.toExponential(2);
}

function formatAge(ms) {
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60}m`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ${hours % 24}h`;
  const months = Math.floor(days / 30);
  return `${months}mo ${days % 30}d`;
}

function isPlausibleMint(s) {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s);
}

// ---------------------------------------------------------------------------
// UI (browser only)
// ---------------------------------------------------------------------------

const STATUS_META = {
  pass: { icon: "✓", label: "PASS", cls: "pass" },
  warn: { icon: "!", label: "WARN", cls: "warn" },
  fail: { icon: "✕", label: "FAIL", cls: "fail" },
  info: { icon: "i", label: "INFO", cls: "info" },
  unknown: { icon: "?", label: "UNKNOWN", cls: "unknown" },
};

function el(id) {
  return document.getElementById(id);
}

function renderExamples() {
  const box = el("examples");
  box.innerHTML = "";
  EXAMPLES.forEach((ex) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "example-btn";
    b.textContent = ex.label;
    b.addEventListener("click", () => {
      el("mint-input").value = ex.mint;
      runScan(ex.mint);
    });
    box.appendChild(b);
  });
}

function setStatus(text, kind) {
  const s = el("status");
  s.textContent = text;
  s.className = "status " + (kind || "");
  s.hidden = !text;
}

function renderWeek2(week2) {
  if (!week2) {
    return `<h3>Creator history</h3>
    <p class="note">Creator and funding data could not be loaded for this mint.</p>`;
  }
  const cs = week2.creatorSignals;
  const creatorHtml = week2.creator
    ? `<div class="facts">
        <div class="fact"><span>Creator wallet</span><strong class="mono">${shortAddr(week2.creator)}</strong></div>
        <div class="fact"><span>Launched</span><strong>${week2.launchTime ? formatAge(Date.now() - week2.launchTime) + " ago" : "unknown"}</strong></div>
        <div class="fact"><span>Launchpad</span><strong>${week2.launchpad ? escapeHtml(week2.launchpad) : "unknown"}</strong></div>
        <div class="fact"><span>Creator still holds</span><strong>${cs && cs.tokenPct !== null && cs.tokenPct !== undefined ? cs.tokenPct.toFixed(2) + "% of supply" : "unknown"}</strong></div>
        <div class="fact"><span>Creator wallet first seen</span><strong>${cs && cs.firstSeen ? formatAge(Date.now() - cs.firstSeen) + " ago" : "older than bounded window"}</strong></div>
        <div class="fact"><span>Creator in top holders</span><strong>${cs ? (cs.isTopHolder ? "yes" : "no") : "unknown"}</strong></div>
      </div>
      <p class="note">Creator source: ${week2.creatorSource || "unknown"}${week2.launchSource ? ` · launch time: ${week2.launchSource}` : ""}.</p>`
    : `<p class="note">Creator wallet could not be verified from the public sources used here.</p>`;

  const priorHtml = week2.priorCoins
    ? `<ul class="prior-coins">${week2.priorCoins
        .map(
          (c) =>
            `<li>${c.name ? escapeHtml(c.name) : "Unnamed token"} <span class="mono muted">${c.mint ? shortAddr(c.mint) : ""}</span>${c.rugged ? " — flagged rugged by RugCheck" : ""}</li>`
        )
        .join("")}</ul>`
    : `<p class="note">Previous coins by this creator could not be verified from free public sources, so none are claimed here. The creator activity signals above are what can be checked on-chain.</p>`;

  const graphHtml =
    week2.graph && week2.graph.length > 0
      ? `<ul class="graph">${week2.graph
          .map(
            (g) =>
              `<li><span class="mono">${g.funder ? shortAddr(g.funder) : "unknown"}</span> → <span class="mono">${shortAddr(g.owner)}</span> (${g.pct.toFixed(2)}%) — ${escapeHtml(g.relation)}${g.note ? ` <span class="muted">(${escapeHtml(g.note)})</span>` : ""}</li>`
          )
          .join("")}</ul>
        <p class="note">Funding links come from each wallet's oldest on-chain transactions (bounded lookup). "Unknown" means no funding transfer was found within that bound, not that the wallet is clean.${week2.insidersDetected !== null ? ` RugCheck insider-graph detections for this token: ${week2.insidersDetected}.` : ""}</p>`
      : `<p class="note">No holder wallets available for a funding graph.</p>`;

  return `<h3>Creator history</h3>
    ${creatorHtml}
    <h3>Creator's previous coins</h3>
    ${priorHtml}
    <h3>Holder funding graph</h3>
    ${graphHtml}`;
}

function renderPools(market) {
  if (!market || !market.pools || market.pools.length === 0) {
    return `<h3>Liquidity pools</h3>
    <p class="note">No pool data available for this mint.</p>`;
  }
  const rows = market.pools
    .map(
      (p) => `<tr>
        <td>${escapeHtml(p.dex || "-")}</td>
        <td>${escapeHtml(p.pair || "-")}</td>
        <td>${p.liqUsd !== null && p.liqUsd !== undefined ? formatUsd(p.liqUsd) : "-"}</td>
        <td>${p.vol24h !== null && p.vol24h !== undefined ? formatUsd(p.vol24h) : "-"}</td>
      </tr>`
    )
    .join("");
  return `<h3>Liquidity pools</h3>
    <table class="holders">
      <thead><tr><th>DEX</th><th>Pair</th><th>Liquidity</th><th>24h volume</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="note">Top ${market.pools.length} of ${market.pairCount || market.pools.length} pool(s), source: ${market.source}.${market.source === "CoinGecko API" ? " Data by CoinGecko API." : ""} The risk score uses the deepest pool.</p>`;
}

function renderReport(mint, onchain, market, report, week2) {
  const out = el("results");
  const title = market
    ? `${market.name} (${market.symbol})`
    : "Unknown token";
  const verdictCls =
    report.verdict === "High risk"
      ? "fail"
      : report.verdict === "Medium risk"
        ? "warn"
        : "pass";

  const checksHtml = report.checks
    .map((c) => {
      const m = STATUS_META[c.status];
      const pts = c.points > 0 ? `<span class="pts">+${c.points} risk</span>` : "";
      return `<div class="check ${m.cls}">
        <span class="check-badge">${m.icon}</span>
        <div class="check-body">
          <div class="check-head"><span class="check-label">${c.label}</span>${pts}</div>
          <div class="check-detail">${c.detail}</div>
        </div>
      </div>`;
    })
    .join("");

  const holdersHtml =
    onchain.holders && onchain.holders.length > 0
      ? `<table class="holders">
          <thead><tr><th>#</th><th>Account</th><th>Share</th><th></th></tr></thead>
          <tbody>
          ${onchain.holders
            .map(
              (h, i) => `<tr>
                <td>${i + 1}</td>
                <td class="mono">${shortAddr(h.address)}</td>
                <td>${h.pct.toFixed(2)}%</td>
                <td><div class="bar"><div class="bar-fill" style="width:${Math.min(100, h.pct * 2)}%"></div></div></td>
              </tr>`
            )
            .join("")}
          </tbody>
        </table>
        <p class="note">Top accounts can include liquidity pool and exchange
        wallets. A large pool holding is normal; a large unknown wallet is not.
        Burned tokens (sent to 1111…1111) are excluded. Holder data source:
        ${onchain.holderSource || "unavailable"}.</p>`
      : `<p class="note">No holder data available for this mint.</p>`;

  out.innerHTML = `
    <div class="report-head">
      <div>
        <h2>${escapeHtml(title)}</h2>
        <p class="mono muted">${mint}</p>
      </div>
      <div class="score-box ${verdictCls}">
        <div class="score-num">${report.score}<span>/100</span></div>
        <div class="score-verdict">${report.verdict}</div>
        <div class="score-sub">risk score</div>
      </div>
    </div>

    <div class="facts">
      <div class="fact"><span>Price</span><strong>${market ? formatPrice(market.priceUsd) : "-"}</strong></div>
      <div class="fact"><span>24h change</span><strong>${market && market.priceChange24h !== null && market.priceChange24h !== undefined ? (market.priceChange24h >= 0 ? "+" : "") + market.priceChange24h.toFixed(1) + "%" : "-"}</strong></div>
      <div class="fact"><span>Market cap</span><strong>${market && market.mcap ? formatUsd(market.mcap) : "-"}</strong></div>
      <div class="fact"><span>Liquidity</span><strong>${market && market.liqUsd !== null ? formatUsd(market.liqUsd) : "-"}</strong></div>
      <div class="fact"><span>24h volume</span><strong>${market && market.vol24h !== null ? formatUsd(market.vol24h) : "-"}</strong></div>
      <div class="fact"><span>Supply</span><strong>${formatNumber(onchain.supplyUi)}</strong></div>
      <div class="fact"><span>Decimals</span><strong>${onchain.decimals}</strong></div>
    </div>
    <p class="note">${market ? `Market data: ${market.source}.` : "Market data unavailable."}${market && market.source === "CoinGecko API" ? " Data by CoinGecko API." : ""} On-chain data: Solana RPC${onchain.holderSource ? ` (holders: ${onchain.holderSource})` : ""}.</p>

    ${renderPools(market)}

    <h3>Checks</h3>
    <div class="checks">${checksHtml}</div>

    <h3>Top holders</h3>
    ${holdersHtml}

    ${renderWeek2(week2)}

    <p class="links">
      ${market && market.url ? `<a href="${market.url}" target="_blank" rel="noopener">${market.source} ↗</a>` : ""}
      <a href="https://solscan.io/token/${mint}" target="_blank" rel="noopener">Solscan ↗</a>
    </p>`;
  out.hidden = false;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let scanning = false;

async function runScan(mint) {
  mint = (mint || "").trim();
  if (!isPlausibleMint(mint)) {
    setStatus("That does not look like a Solana mint address (base58, 32-44 characters).", "error");
    el("results").hidden = true;
    return;
  }
  if (scanning) return;
  scanning = true;
  el("scan-btn").disabled = true;
  el("scan-btn").textContent = "Scanning…";
  el("results").hidden = true;
  setStatus(
    getCoinGeckoKey()
      ? "Reading mint data from Solana RPC and market data from CoinGecko…"
      : "Reading mint data from Solana RPC and market data from DexScreener…",
    "loading"
  );

  try {
    const [onchain, market] = await Promise.all([
      fetchOnchain(mint),
      fetchMarketUnified(mint).catch((err) => {
        console.warn("Market fetch failed:", err);
        return null;
      }),
    ]);
    const report = scoreReport(mint, onchain, market);
    setStatus("Checking creator history and holder funding…", "loading");
    const week2 = await fetchWeek2(mint, onchain, market).catch((err) => {
      console.warn("Week 2 lookup failed:", err);
      return null;
    });
    renderReport(mint, onchain, market, report, week2);
    setStatus("", "");
    if (market === null) {
      setStatus("Market data unavailable (no pool data returned). On-chain checks still ran.", "warn");
    }
    try {
      history.replaceState(null, "", "#" + mint);
    } catch (_) {
      /* ignore */
    }
  } catch (err) {
    console.error(err);
    setStatus(
      "Scan failed: " + err.message + " Check the address and try again.",
      "error"
    );
  } finally {
    scanning = false;
    el("scan-btn").disabled = false;
    el("scan-btn").textContent = "Scan";
  }
}

function init() {
  renderExamples();
  el("scan-form").addEventListener("submit", (e) => {
    e.preventDefault();
    runScan(el("mint-input").value);
  });
  const hash = (location.hash || "").replace(/^#/, "").trim();
  if (isPlausibleMint(hash)) {
    el("mint-input").value = hash;
    runScan(hash);
  }
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", init);
}

// Node export for the live test harness (scripts/live-test.mjs).
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    scoreReport,
    verdictFor,
    fetchOnchain,
    fetchMarket,
    fetchCoinGeckoMarket,
    fetchMarketUnified,
    getCoinGeckoKey,
    fetchWeek2,
    EXAMPLES,
    KNOWN_ISSUERS,
    PENALTIES,
  };
}
