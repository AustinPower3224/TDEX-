import { dbGet, dbRun } from './db.js';

// Top holders for a token: RugCheck (Solana) and GoPlus (EVM).
// Normalized to { address, amount, pct (0..100), ... } and cached in memory + DB like safety data,
// so every coin page does not re-hit the public risk APIs.

const TTL = 10 * 60_000;
const FAIL_TTL = 60_000;
const DB_STALE = 24 * 60 * 60_000;
const mem = new Map();
const inflight = new Map();

const GOPLUS_CHAIN = { ethereum: '1', base: '8453', bsc: '56', arbitrum: '42161', polygon: '137', avalanche: '43114' };
export const HOLDER_CHAINS = ['solana', ...Object.keys(GOPLUS_CHAIN)];

const bad = (status, error) => Object.assign(new Error(error), { status });
const round = (n, d = 4) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

const loadPersisted = async (key) => {
  try {
    const row = await dbGet('SELECT value, stored_at FROM market_cache WHERE key = ?', key);
    if (row && Date.now() - row.stored_at < DB_STALE) return JSON.parse(row.value);
  } catch { /* best effort */ }
  return null;
};
const persist = (key, value) => {
  dbRun(`INSERT INTO market_cache (key, value, stored_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, stored_at = excluded.stored_at`,
  key, JSON.stringify(value), Date.now()).catch(() => {});
};

const empty = (chain, address, source) => ({
  chain, address, source, holders: [], totalHolders: null, supply: null, top1Pct: null, top10Pct: null, updatedAt: Date.now(),
});
const summarize = (list) => ({
  top1Pct: list.length ? round(Number(list[0].pct) || 0, 4) : null,
  top10Pct: list.length ? round(list.slice(0, 10).reduce((s, h) => s + (Number(h.pct) || 0), 0), 4) : null,
});

async function fetchHolders(chain, address) {
  if (chain === 'solana') {
    const res = await fetch(`https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(address)}/report`, {
      headers: { accept: 'application/json', 'user-agent': 'tdex/0.2' },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404 || res.status === 400) return empty(chain, address, 'rugcheck');
    if (!res.ok) throw new Error(`rugcheck ${res.status}`);
    const j = await res.json();
    const known = j.knownAccounts || {};
    const holders = (Array.isArray(j.topHolders) ? j.topHolders : []).map((h) => {
      const owner = h.owner || h.address;
      const meta = known[owner] || known[h.address];
      return {
        address: owner,
        tokenAccount: h.address || null,
        amount: Number(h.uiAmount ?? 0),
        pct: round(Number(h.pct) || 0, 4),
        insider: Boolean(h.insider),
        label: meta?.name || '',
        kind: meta?.type || '',
        isContract: false,
      };
    }).filter((h) => h.address).sort((a, b) => b.pct - a.pct);
    const decimals = Number(j.token?.decimals);
    const rawSupply = Number(j.token?.supply);
    return {
      chain, address, source: 'rugcheck',
      totalHolders: j.totalHolders !== null && j.totalHolders !== undefined ? Number(j.totalHolders) : null,
      supply: Number.isFinite(rawSupply) ? rawSupply / 10 ** (Number.isFinite(decimals) ? decimals : 0) : null,
      ...summarize(holders), holders, updatedAt: Date.now(),
    };
  }
  const id = GOPLUS_CHAIN[chain];
  const res = await fetch(`https://api.gopluslabs.io/api/v1/token_security/${id}?contract_addresses=${encodeURIComponent(address)}`, {
    headers: { accept: 'application/json', 'user-agent': 'tdex/0.2' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`goplus ${res.status}`);
  const json = await res.json();
  const g = json?.result?.[String(address).toLowerCase()];
  if (json?.code !== 1 || !g) return empty(chain, address, 'goplus');
  const holders = (Array.isArray(g.holders) ? g.holders : []).map((h) => {
    const contract = h.is_contract === 1 || h.is_contract === '1';
    return {
      address: h.address,
      tokenAccount: null,
      amount: Number(h.balance) || 0,
      pct: round((Number(h.percent) || 0) * 100, 4),
      insider: false,
      label: h.tag || '',
      kind: contract ? 'Contract' : '',
      isContract: contract,
    };
  }).filter((h) => h.address).sort((a, b) => b.pct - a.pct);
  return {
    chain, address, source: 'goplus',
    totalHolders: g.holder_count ? Number(g.holder_count) : null,
    supply: Number(g.total_supply) || null,
    ...summarize(holders), holders, updatedAt: Date.now(),
  };
}

/** Normalized top holders for a token. Throws 400 for unsupported chains and 502 when no data is available. */
export async function holdersFor(chain, address) {
  const addr = String(address || '').trim();
  if (!addr) throw bad(400, 'Missing token address.');
  if (!HOLDER_CHAINS.includes(chain)) throw bad(400, 'Holder data is not available for this chain.');
  const key = `holders:${chain}:${addr.toLowerCase()}`;
  const hit = mem.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const value = await fetchHolders(chain, addr);
      mem.set(key, { value, expires: Date.now() + TTL });
      persist(key, value);
      return value;
    } catch {
      const stale = await loadPersisted(key);
      if (stale) {
        mem.set(key, { value: stale, expires: Date.now() + FAIL_TTL });
        return stale;
      }
      throw bad(502, 'Holder data is temporarily unavailable. Try again in a minute.');
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}
