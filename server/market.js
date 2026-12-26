import { chainById, chainByGecko } from './config.js';

const GECKO = 'https://api.geckoterminal.com/api/v2';
const cache = new Map();
const TTL = 45_000;
const STALE_FOR = 30 * 60_000;

async function cached(key, ttl, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  try {
    const value = await fn();
    cache.set(key, { value, expires: Date.now() + ttl, staleUntil: Date.now() + STALE_FOR });
    if (cache.size > 500) {
      for (const [k, v] of cache) if ((v.staleUntil || 0) < Date.now()) cache.delete(k);
    }
    return value;
  } catch (e) {
    // upstream rate limit or outage: serve the last known value if we have one
    if (hit && (hit.staleUntil || 0) > Date.now()) return hit.value;
    throw e;
  }
}

async function gecko(path) {
  const res = await fetch(GECKO + path, {
    headers: { accept: 'application/json;version=20230302', 'user-agent': 'tdex/0.1' },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw Object.assign(new Error(res.status === 429 ? 'Market data is rate-limited right now. Try again in a minute.' : `GeckoTerminal ${res.status}`), { status: res.status === 429 ? 503 : 502 });
  return res.json();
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

/** All pools for a token on a chain, normalizing the token to the base side, deepest first. */
export async function poolsForToken(chainId, tokenAddress) {
  const chain = networkOf(chainId);
  const key = `pools:${chainId}:${tokenAddress.toLowerCase()}`;
  return cached(key, TTL, async () => {
    const json = await gecko(`/networks/${chain.gecko}/tokens/${encodeURIComponent(tokenAddress)}/pools?page=1`);
    const pools = (json?.data || []).map(poolSummary).filter((p) => p.address);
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

const BOARDS_TTL = 60_000;

/** Home boards: trending, new, gainers, losers for a chain. */
export async function boards(chainId, tab) {
  const chain = networkOf(chainId);
  const key = `board:${chainId}:${tab}`;
  return cached(key, BOARDS_TTL, async () => {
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
  });
}

export async function poolByAddress(chainId, poolAddress) {
  const chain = networkOf(chainId);
  const key = `pooladdr:${chainId}:${poolAddress.toLowerCase()}`;
  return cached(key, TTL, async () => {
    const json = await gecko(`/networks/${chain.gecko}/pools/${encodeURIComponent(poolAddress)}`);
    return json?.data ? poolSummary(json.data) : null;
  });
}

export async function searchPools(q) {
  const key = `search:${q.toLowerCase()}`;
  return cached(key, 60_000, async () => {
    const json = await gecko(`/search/pools?query=${encodeURIComponent(q)}&page=1`);
    return (json?.data || []).slice(0, 20).map(poolSummary).filter((p) => p.chain);
  });
}

export async function trades(chainId, poolAddress) {
  const chain = networkOf(chainId);
  const key = `trades:${chainId}:${poolAddress.toLowerCase()}`;
  return cached(key, 15_000, async () => {
    const json = await gecko(`/networks/${chain.gecko}/pools/${encodeURIComponent(poolAddress)}/trades?trade_volume_in_usd_greater_than=0`);
    return (json?.data || []).slice(0, 40).map((t) => {
      const a = t.attributes || {};
      return {
        at: a.block_timestamp,
        kind: a.kind,
        usd: num(a.volume_in_usd),
        amount: num(a.from_token_amount ?? a.to_token_amount),
        price: num(a.price_to_in_usd ?? a.price_from_in_usd),
        tx: a.tx_hash,
        wallet: a.tx_from_address,
      };
    });
  });
}

export async function tokenInfo(chainId, tokenAddress) {
  const chain = networkOf(chainId);
  const key = `info:${chainId}:${tokenAddress.toLowerCase()}`;
  return cached(key, 300_000, async () => {
    const json = await gecko(`/networks/${chain.gecko}/tokens/${encodeURIComponent(tokenAddress)}/info`);
    const a = json?.data?.attributes;
    if (!a) return null;
    return {
      description: a.description || '',
      websites: (a.websites || []).filter(Boolean),
      twitter: a.twitter || '',
      telegram: a.telegram || '',
      image: a.image_url || '',
    };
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
