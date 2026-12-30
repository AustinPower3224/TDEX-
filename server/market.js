import { chainById, chainByGecko } from './config.js';
import { dbGet, dbRun } from './db.js';

const GECKO = 'https://api.geckoterminal.com/api/v2';
const DEX = 'https://api.dexscreener.com';
// Jupiter's keyless API is the last line of defence for Solana when GeckoTerminal and DexScreener rate-limit us.
const JUP = 'https://lite-api.jup.ag';
const JUP_GAP = 2_100; // keyless limit is 30 requests/minute and 0.5/second; queue requests to stay under it
const cache = new Map();
const inflight = new Map();
const TTL = 45_000;
const STALE_FOR = 10 * 60_000;
// last good values are kept in the database so a cold start (Render free spins down)
// can still show data when the upstream API is rate limiting us
const DB_STALE = 12 * 60 * 60_000;
const BOARDS_TTL = 60_000;

const loadPersisted = async (key) => {
  try {
    const row = await dbGet('SELECT value, stored_at FROM market_cache WHERE key = ?', key);
    if (row && Date.now() - row.stored_at < DB_STALE) return JSON.parse(row.value);
  } catch { /* the cache is best effort */ }
  return null;
};

const persist = (key, value) => {
  dbRun(`INSERT INTO market_cache (key, value, stored_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, stored_at = excluded.stored_at`,
  key, JSON.stringify(value), Date.now()).catch(() => {});
};

function refresh(key, ttl, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const value = await fn();
    cache.set(key, { value, expires: Date.now() + ttl });
    persist(key, value);
    if (cache.size > 500) {
      for (const [k, v] of cache) if (v.expires + STALE_FOR < Date.now()) cache.delete(k);
    }
    return value;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit) {
    if (hit.expires > Date.now()) return hit.value;
    // expired but still in memory: serve it now and refresh in the background
    refresh(key, ttl, fn).catch(() => {});
    return hit.value;
  }
  try {
    return await refresh(key, ttl, fn);
  } catch (e) {
    const stale = await loadPersisted(key);
    if (stale !== null) return stale;
    throw e;
  }
}

async function gecko(path) {
  let res;
  try {
    res = await fetch(GECKO + path, {
      headers: { accept: 'application/json;version=20230302', 'user-agent': 'tdex/0.1' },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw Object.assign(new Error('Market data is temporarily unavailable. Try again shortly.'), { status: 503 });
  }
  if (res.status === 404) return null;
  if (!res.ok) {
    throw Object.assign(new Error(res.status === 429
      ? 'Market data is rate-limited right now. Try again in a minute.'
      : `Market data error (${res.status}).`), { status: res.status === 429 ? 503 : 502 });
  }
  return res.json();
}

// DexScreener's public API is the backup source when GeckoTerminal is rate-limiting us
async function dex(path) {
  const res = await fetch(DEX + path, {
    headers: { accept: 'application/json', 'user-agent': 'tdex/0.1' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`DexScreener ${res.status}`);
  return res.json();
}

// Jupiter's keyless API allows 30 requests/minute (0.5/s). Every call goes through one queue so we never burst it.
let jupQueue = Promise.resolve();
let jupNextAt = 0;
function jupSlot() {
  const p = jupQueue.then(async () => {
    const wait = jupNextAt - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    jupNextAt = Date.now() + JUP_GAP;
  });
  jupQueue = p.catch(() => {});
  return p;
}

async function jup(path, { notFoundOk = false } = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    await jupSlot();
    let res;
    try {
      res = await fetch(JUP + path, {
        headers: { accept: 'application/json', 'user-agent': 'tdex/0.1' },
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      lastErr = new Error('Jupiter is unreachable.');
      continue;
    }
    if (res.ok) return res.json();
    if (res.status === 404 && notFoundOk) return null;
    lastErr = new Error(`Jupiter error (${res.status}).`);
    if (res.status !== 429) break;
    jupNextAt = Date.now() + 4000; // back off harder when rate-limited
  }
  throw lastErr || new Error('Jupiter is unavailable.');
}

const WSOL = 'So11111111111111111111111111111111111111112';
function jupPool(t) {
  if (!t || !t.id) return null;
  const s = t.stats24h || {};
  const buyVol = num(s.buyVolume) ?? 0;
  const sellVol = num(s.sellVolume) ?? 0;
  const vol = buyVol + sellVol;
  return {
    chain: 'solana',
    // Use the token mint as the address: it resolves on Jupiter (poolForToken) and on DexScreener, and keeps coin URLs canonical.
    address: t.id,
    name: `${t.symbol || ''} / SOL`,
    base: { address: t.id, symbol: t.symbol || '', name: t.name || '' },
    quote: { address: WSOL, symbol: 'SOL', name: 'Wrapped SOL' },
    dex: t.launchpad || 'jupiter',
    price: num(t.usdPrice),
    priceQuote: null,
    liquidity: num(t.liquidity),
    fdv: num(t.fdv),
    mcap: num(t.mcap),
    volume: { h24: vol > 0 ? vol : null },
    change: { h24: num(s.priceChange) },
    txns: { h24: { buys: num(s.numBuys) ?? 0, sells: num(s.numSells) ?? 0 } },
    createdAt: t.firstPool?.createdAt || t.createdAt || null,
  };
}

/** Cached Jupiter token category: toptrending, toptraded, toporganicscore or recent. */
function jupTokens(cat, limit = 50) {
  const key = `jup:${cat}:${limit}`;
  return cached(key, 60_000, async () => {
    const path = cat === 'recent' ? '/tokens/v2/recent' : `/tokens/v2/${cat}/24h?limit=${limit}`;
    const data = await jup(path, { notFoundOk: true });
    if (!Array.isArray(data)) throw new Error('Jupiter returned no tokens.');
    return data.map(jupPool).filter(Boolean);
  });
}

async function jupSearch(q) {
  const data = await jup(`/tokens/v2/search?query=${encodeURIComponent(q)}`, { notFoundOk: true });
  const list = Array.isArray(data) ? data : (Array.isArray(data?.tokens) ? data.tokens : []);
  return list.map(jupPool).filter(Boolean);
}

async function jupPoolsForToken(tokenAddress) {
  const wanted = String(tokenAddress).toLowerCase();
  const data = await jup(`/tokens/v2/search?query=${encodeURIComponent(tokenAddress)}`, { notFoundOk: true });
  const list = Array.isArray(data) ? data : [];
  const t = list.find((x) => String(x?.id || '').toLowerCase() === wanted);
  return t ? [jupPool(t)].filter(Boolean) : [];
}

function dedupePools(list) {
  const seen = new Set();
  return list.filter((p) => {
    if (!p || !p.base?.address) return false;
    const k = `${p.chain}:${String(p.base.address).toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function jupBoard(tab) {
  if (tab === 'trending') return dedupePools(await jupTokens('toptrending', 20)).slice(0, 20);
  if (tab === 'new') {
    const recent = dedupePools(await jupTokens('recent', 30));
    return recent.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)).slice(0, 20);
  }
  const pools = dedupePools(await jupTokens('toptraded', 50))
    .filter((p) => p.change.h24 !== null && (p.liquidity ?? 0) >= 1000);
  pools.sort((a, b) => (tab === 'losers' ? a.change.h24 - b.change.h24 : b.change.h24 - a.change.h24));
  return pools.slice(0, 20);
}

async function jupScreener(mode) {
  const cats = mode === 'new' ? ['recent', 'toptraded'] : ['toptraded', 'toptrending', 'toporganicscore'];
  const lists = await Promise.allSettled(cats.map((c) => jupTokens(c, c === 'recent' ? 30 : 50)));
  const ok = lists.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length) throw lists[0].reason || new Error('Jupiter returned no tokens.');
  return dedupePools(ok.flat()).slice(0, 48);
}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

export function networkOf(chainId) {
  const chain = chainById(chainId);
  if (!chain) throw Object.assign(new Error(`Unsupported chain: ${chainId}`), { status: 400 });
  return chain;
}

function poolSummary(pool) {
  const a = pool.attributes || {};
  const base = pool.relationships?.base_token?.data?.id?.split('_').slice(1).join('_') || '';
  const quote = pool.relationships?.quote_token?.data?.id?.split('_').slice(1).join('_') || '';
  const [baseSym, quoteSym] = String(a.name || '').split(' / ');
  return {
    chain: chainByGecko(String(pool.id || '').split('_')[0])?.id || '',
    address: a.address,
    name: a.name,
    base: { address: base, symbol: baseSym || '', name: a.base_token_name || '' },
    quote: { address: quote, symbol: quoteSym || '', name: a.quote_token_name || '' },
    dex: a.dex_id || '',
    price: num(a.base_token_price_usd),
    priceQuote: num(a.base_token_price_quote_token),
    liquidity: num(a.reserve_in_usd),
    fdv: num(a.fdv_usd),
    mcap: num(a.market_cap_usd),
    volume: { h24: num(a.volume_usd?.h24) },
    change: { h24: num(a.price_change_percentage?.h24) },
    txns: { h24: { buys: a.transactions?.h24?.buys ?? 0, sells: a.transactions?.h24?.sells ?? 0 } },
    createdAt: a.pool_created_at,
  };
}

function dexPool(pair) {
  if (!pair || !pair.pairAddress) return null;
  const chain = chainById(pair.chainId);
  if (!chain) return null;
  return {
    chain: chain.id,
    address: pair.pairAddress,
    name: `${pair.baseToken?.symbol || ''} / ${pair.quoteToken?.symbol || ''}`,
    base: { address: pair.baseToken?.address || '', symbol: pair.baseToken?.symbol || '', name: pair.baseToken?.name || '' },
    quote: { address: pair.quoteToken?.address || '', symbol: pair.quoteToken?.symbol || '', name: pair.quoteToken?.name || '' },
    dex: pair.dexId || '',
    price: num(pair.priceUsd),
    priceQuote: num(pair.priceNative),
    liquidity: num(pair.liquidity?.usd),
    fdv: num(pair.fdv),
    mcap: num(pair.marketCap),
    volume: { h24: num(pair.volume?.h24) },
    change: { h24: num(pair.priceChange?.h24) },
    txns: { h24: { buys: pair.txns?.h24?.buys ?? 0, sells: pair.txns?.h24?.sells ?? 0 } },
    createdAt: pair.pairCreatedAt ? new Date(pair.pairCreatedAt).toISOString() : null,
  };
}

async function dexPoolsForToken(chain, tokenAddress) {
  const json = await dex(`/latest/dex/tokens/${encodeURIComponent(tokenAddress)}`);
  return (json?.pairs || []).map(dexPool).filter((p) => p && p.chain === chain.id);
}

/** All pools for a token on a chain, normalizing the token to the base side, deepest first. */
export async function poolsForToken(chainId, tokenAddress) {
  const chain = networkOf(chainId);
  const key = `pools:${chainId}:${tokenAddress.toLowerCase()}`;
  return cached(key, TTL, async () => {
    let pools;
    try {
      const json = await gecko(`/networks/${chain.gecko}/tokens/${encodeURIComponent(tokenAddress)}/pools?page=1`);
      pools = (json?.data || []).map(poolSummary).filter((p) => p.address);
    } catch (e) {
      let fallback = null;
      try { fallback = await dexPoolsForToken(chain, tokenAddress); } catch { /* try Jupiter next */ }
      if ((!fallback || !fallback.length) && chain.id === 'solana') {
        try { fallback = await jupPoolsForToken(tokenAddress); } catch { /* keep original error */ }
      }
      if (!fallback) throw e;
      pools = fallback;
    }
    const wanted = tokenAddress.toLowerCase();
    for (const p of pools) {
      if (p.base.address.toLowerCase() !== wanted && p.quote.address.toLowerCase() === wanted) {
        [p.base, p.quote] = [p.quote, p.base];
        [p.price, p.priceQuote] = [p.priceQuote, p.price];
      }
    }
    const matching = pools.filter((p) => p.base.address.toLowerCase() === wanted);
    const candidates = matching.length ? matching : pools;
    candidates.sort((a, b) => (b.liquidity ?? 0) - (a.liquidity ?? 0));
    return candidates;
  });
}

/** Resolve a token address to its top pool on a chain. */
export async function poolForToken(chainId, tokenAddress) {
  const pools = await poolsForToken(chainId, tokenAddress);
  return pools[0] || null;
}

async function dexBoard(chain, tab) {
  const [boosts, profiles] = await Promise.allSettled([
    dex('/token-boosts/latest/v1'),
    dex('/token-profiles/latest/v1'),
  ]);
  const addrs = [], seen = new Set();
  for (const r of [boosts, profiles]) {
    if (r.status !== 'fulfilled' || !Array.isArray(r.value)) continue;
    for (const t of r.value) {
      if (t?.chainId === chain.id && t?.tokenAddress && !seen.has(t.tokenAddress)) {
        seen.add(t.tokenAddress);
        addrs.push(t.tokenAddress);
      }
    }
  }
  if (!addrs.length) throw new Error('No fallback tokens');
  const json = await dex(`/latest/dex/tokens/${addrs.slice(0, 30).map(encodeURIComponent).join(',')}`);
  const pools = (json?.pairs || []).map(dexPool).filter((p) => p && p.chain === chain.id);
  // keep only the deepest pool per token so one project does not fill the board
  const best = new Map();
  for (const p of pools) {
    const k = p.base.address.toLowerCase();
    const cur = best.get(k);
    if (!cur || (p.liquidity ?? 0) > (cur.liquidity ?? 0)) best.set(k, p);
  }
  const list = [...best.values()];
  if (tab === 'new') {
    return list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)).slice(0, 20);
  }
  if (tab === 'gainers' || tab === 'losers') {
    const tradeable = list.filter((p) => p.change.h24 !== null && (p.liquidity ?? 0) >= 1000);
    tradeable.sort((a, b) => (tab === 'losers' ? a.change.h24 - b.change.h24 : b.change.h24 - a.change.h24));
    return tradeable.slice(0, 20);
  }
  return list.sort((a, b) => (b.volume.h24 ?? 0) - (a.volume.h24 ?? 0)).slice(0, 20);
}

/** Home boards: trending, new, gainers, losers for a chain. */
export async function boards(chainId, tab) {
  const chain = networkOf(chainId);
  const key = `board:${chainId}:${tab}`;
  return cached(key, BOARDS_TTL, async () => {
    try {
      if (tab === 'trending') {
        const json = await gecko(`/networks/${chain.gecko}/trending_pools?duration=24h&page=1`);
        return (json?.data || []).slice(0, 20).map(poolSummary);
      }
      if (tab === 'new') {
        const json = await gecko(`/networks/${chain.gecko}/new_pools?page=1`);
        return (json?.data || []).slice(0, 20).map(poolSummary);
      }
      // gainers / losers: take the top pools by volume and sort locally by 24h change
      const p1 = await gecko(`/networks/${chain.gecko}/pools?sort=h24_volume_usd_desc&page=1`);
      const pools = (p1?.data || []).map(poolSummary)
        .filter((p) => p.change.h24 !== null && p.liquidity && p.liquidity >= 1000);
      pools.sort((a, b) => (tab === 'losers' ? a.change.h24 - b.change.h24 : b.change.h24 - a.change.h24));
      return pools.slice(0, 20);
    } catch (e) {
      // Jupiter is the most reliable keyless source for Solana; DexScreener stays as the last resort.
      if (chain.id === 'solana') {
        try { return await jupBoard(tab); } catch { /* fall through */ }
      }
      try { return await dexBoard(chain, tab); } catch { throw e; }
    }
  });
}

export async function poolByAddress(chainId, poolAddress) {
  const chain = networkOf(chainId);
  const key = `pooladdr:${chainId}:${poolAddress.toLowerCase()}`;
  return cached(key, TTL, async () => {
    try {
      const json = await gecko(`/networks/${chain.gecko}/pools/${encodeURIComponent(poolAddress)}`);
      return json?.data ? poolSummary(json.data) : null;
    } catch (e) {
      try {
        const json = await dex(`/latest/dex/pairs/${chain.id}/${encodeURIComponent(poolAddress)}`);
        const list = json?.pairs || (json?.pair ? [json.pair] : []);
        const found = list.map(dexPool).find(Boolean) || null;
        if (found) return found;
      } catch { /* try Jupiter */ }
      if (chain.id === 'solana') {
        try {
          const list = await jupPoolsForToken(poolAddress);
          if (list[0]) return list[0];
        } catch { /* keep the original error */ }
      }
      throw e;
    }
  });
}

export async function searchPools(q) {
  const key = `search:${q.toLowerCase()}`;
  return cached(key, 60_000, async () => {
    try {
      const json = await gecko(`/search/pools?query=${encodeURIComponent(q)}&page=1`);
      return (json?.data || []).slice(0, 20).map(poolSummary).filter((p) => p.chain);
    } catch (e) {
      const [d, j] = await Promise.allSettled([
        dex(`/latest/dex/search?q=${encodeURIComponent(q)}`).then((json) => (json?.pairs || []).map(dexPool).filter((p) => p && p.chain)),
        jupSearch(q),
      ]);
      const dexList = d.status === 'fulfilled' ? d.value : [];
      const jupList = j.status === 'fulfilled' ? j.value : [];
      const out = dedupePools([...dexList, ...jupList]).slice(0, 20);
      if (!out.length) throw e;
      return out;
    }
  });
}

export async function trades(chainId, poolAddress) {
  const chain = networkOf(chainId);
  const key = `trades:${chainId}:${poolAddress.toLowerCase()}`;
  return cached(key, 20_000, async () => {
    const json = await gecko(`/networks/${chain.gecko}/pools/${encodeURIComponent(poolAddress)}/trades?trade_volume_in_usd_greater_than=0`);
    return (json?.data || []).slice(0, 30).map((t) => {
      const a = t.attributes || {};
      const kind = String(a.kind || '').toLowerCase() === 'buy' ? 'buy' : 'sell';
      const usd = num(a.volume_in_usd);
      // base-token amount: on a buy the base token is the destination, on a sell it is the source
      const amount = num(kind === 'buy' ? a.to_token_amount : a.from_token_amount) ?? num(a.from_token_amount ?? a.to_token_amount);
      const price = usd !== null && amount ? usd / amount : num(kind === 'buy' ? a.price_to_in_usd : a.price_from_in_usd);
      return {
        at: a.block_timestamp,
        kind,
        usd,
        amount,
        price,
        tx: a.tx_hash,
        wallet: a.tx_from_address,
      };
    });
  });
}

/** has-socials flags for a list of token addresses, using DexScreener's batched pairs response. */
async function socialsFor(chain, addresses) {
  const out = {};
  const list = [...new Set(addresses.map((a) => String(a || '').toLowerCase()).filter(Boolean))];
  for (let i = 0; i < list.length; i += 25) {
    const batch = list.slice(i, i + 25);
    try {
      const json = await dex(`/latest/dex/tokens/${batch.map(encodeURIComponent).join(',')}`);
      for (const pair of json?.pairs || []) {
        if (pair.chainId !== chain.id) continue;
        const base = pair.baseToken?.address?.toLowerCase();
        if (!base) continue;
        out[base] = Boolean(out[base] || pair.info?.socials?.length || pair.info?.websites?.length);
      }
    } catch { /* enrichment is optional */ }
  }
  return out;
}

/** New-pairs screener: a wider pool of pairs (new + top volume) with extra fields for client-side filters. */
export async function screener(chainId, tab = 'new') {
  const chain = networkOf(chainId);
  const mode = tab === 'top' ? 'top' : 'new';
  const key = `screener:${chainId}:${mode}`;
  return cached(key, 60_000, async () => {
    let pools = [];
    try {
      if (mode === 'new') {
        const [fresh, top] = await Promise.allSettled([
          gecko(`/networks/${chain.gecko}/new_pools?page=1`),
          gecko(`/networks/${chain.gecko}/pools?sort=h24_volume_usd_desc&page=1`),
        ]);
        const a = fresh.status === 'fulfilled' ? (fresh.value?.data || []).map(poolSummary) : [];
        const b = top.status === 'fulfilled' ? (top.value?.data || []).map(poolSummary) : [];
        if (fresh.status === 'rejected' && top.status === 'rejected') throw fresh.reason;
        pools = [...a, ...b];
      } else {
        const pages = await Promise.allSettled([
          gecko(`/networks/${chain.gecko}/pools?sort=h24_volume_usd_desc&page=1`),
          gecko(`/networks/${chain.gecko}/pools?sort=h24_volume_usd_desc&page=2`),
          gecko(`/networks/${chain.gecko}/new_pools?page=1`),
        ]);
        if (pages.every((p) => p.status === 'rejected')) throw pages[0].reason;
        pools = pages.flatMap((p) => (p.status === 'fulfilled' ? (p.value?.data || []).map(poolSummary) : []));
      }
    } catch (e) {
      if (chain.id === 'solana') {
        try { pools = await jupScreener(mode); } catch { /* fall through */ }
      }
      if (!pools.length) {
        try {
          pools = await dexBoard(chain, mode === 'new' ? 'new' : 'trending');
        } catch { throw e; }
      }
    }
    const seen = new Set();
    pools = pools.filter((p) => {
      const k = String(p.address || '').toLowerCase();
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    }).slice(0, 48);
    if (!pools.length) throw new Error('No pairs on this chain right now.');
    const socials = await socialsFor(chain, pools.map((p) => p.base.address));
    return pools.map((p) => ({
      ...p,
      socials: Boolean(socials[String(p.base.address).toLowerCase()]),
      buys: p.txns?.h24?.buys ?? 0,
      sells: p.txns?.h24?.sells ?? 0,
    }));
  });
}

export async function tokenInfo(chainId, tokenAddress) {
  const chain = networkOf(chainId);
  const key = `info:${chainId}:${tokenAddress.toLowerCase()}`;
  return cached(key, 300_000, async () => {
    try {
      const json = await gecko(`/networks/${chain.gecko}/tokens/${encodeURIComponent(tokenAddress)}/info`);
      const a = json?.data?.attributes;
      if (a) {
        return {
          description: a.description || '',
          websites: (a.websites || []).filter(Boolean),
          twitter: a.twitter || '',
          telegram: a.telegram || '',
          image: a.image_url || '',
        };
      }
    } catch { /* fall back to DexScreener */ }
    try {
      const json = await dex(`/latest/dex/tokens/${encodeURIComponent(tokenAddress)}`);
      const pairs = (json?.pairs || []).filter((p) => p?.baseToken?.address?.toLowerCase() === tokenAddress.toLowerCase());
      const info = pairs.map((p) => p.info).find((i) => i && (i.description || i.websites?.length || i.socials?.length || i.imageUrl));
      if (!info) return null;
      const social = (type) => (info.socials || []).find((s) => String(s.type || '').toLowerCase() === type)?.url || '';
      return {
        description: info.description || '',
        websites: (info.websites || []).map((w) => w?.url).filter(Boolean),
        twitter: social('twitter'),
        telegram: social('telegram'),
        image: info.imageUrl || '',
      };
    } catch {
      return null;
    }
  });
}

/** Check a CA is a real, liquid token on the chain. Returns { ok, pool?, reason? }. */
export async function checkToken(chainId, tokenAddress) {
  if (!chainId || !tokenAddress) return { ok: false, reason: 'Missing chain or address.' };
  try {
    networkOf(chainId);
  } catch (e) {
    return { ok: false, reason: e.message };
  }
  try {
    const pool = await poolForToken(chainId, tokenAddress.trim());
    if (!pool) return { ok: false, reason: 'No trading pool found for this coin on this chain.' };
    if (!pool.liquidity || pool.liquidity < 1) return { ok: false, reason: 'This coin has no liquidity.' };
    return { ok: true, pool };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}
