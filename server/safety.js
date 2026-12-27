import { dbGet, dbRun } from './db.js';

// Token safety checks: RugCheck for Solana, GoPlus for EVM chains.
// Results are cached in memory and persisted in the DB so cold starts on free hosts don't re-fetch everything.

const TTL = 10 * 60_000;
const FAIL_TTL = 60_000;
const DB_STALE = 24 * 60 * 60_000;
const mem = new Map();
const inflight = new Map();

const GOPLUS_CHAIN = { ethereum: '1', base: '8453', bsc: '56', arbitrum: '42161', polygon: '137', avalanche: '43114' };
const UNKNOWN = (source) => ({ level: 'unknown', score: null, flags: [], source: source || null });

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

const clamp = (n) => Math.max(0, Math.min(100, Math.round(n)));
const levelFor = (score) => (score >= 75 ? 'low' : score >= 50 ? 'medium' : 'high');
const order = { danger: 0, warn: 1, ok: 2, info: 3 };

function analyzeSolana(j) {
  const flags = [];
  let score = 100;
  let fatal = false;
  const add = (level, text, pts = 0) => {
    flags.push({ level, text });
    score -= pts;
    if (level === 'danger' && pts >= 60) fatal = true;
  };
  if (j.rugged) { add('danger', 'Token is flagged as rugged', 100); fatal = true; }
  if (j.mintAuthority) add('danger', 'Mint authority is still active', 35);
  else if (j.token?.mintAuthority) add('danger', 'Mint authority is still active', 35);
  else add('ok', 'Mint authority renounced');
  if (j.freezeAuthority) add('danger', 'Freeze authority is still active', 25);
  else if (j.token?.freezeAuthority) add('danger', 'Freeze authority is still active', 25);
  else add('ok', 'Freeze authority renounced');

  for (const r of j.risks || []) {
    const name = String(r.name || r.description || '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    if (r.level === 'danger') add('danger', name, 30);
    else if (r.level === 'warn') add('warn', name, 8);
    else add('info', name, 0);
  }

  const holders = Array.isArray(j.topHolders) ? j.topHolders : [];
  const top10 = holders.slice(0, 10).reduce((s, h) => s + (Number(h.pct) || 0), 0);
  if (top10 > 0) {
    if (top10 > 50) add('danger', `Top 10 holders own ${top10.toFixed(1)}% of supply`, 22);
    else if (top10 > 25) add('warn', `Top 10 holders own ${top10.toFixed(1)}% of supply`, 8);
    else add('ok', `Top 10 holders own ${top10.toFixed(1)}% of supply`);
  }

  // liquidity locked: USD-weighted across markets that actually hold liquidity
  const locked = (j.markets || [])
    .map((m) => ({ usd: (Number(m?.lp?.baseUSD) || 0) + (Number(m?.lp?.quoteUSD) || 0), pct: Number(m?.lp?.lpLockedPct) }))
    .filter((m) => m.usd > 1000 && Number.isFinite(m.pct));
  if (locked.length) {
    const usd = locked.reduce((s, m) => s + m.usd, 0);
    const avg = locked.reduce((s, m) => s + m.usd * m.pct, 0) / usd;
    if (avg < 50) add('warn', `Liquidity is only ${avg.toFixed(0)}% locked`, 12);
    else if (avg >= 90) add('ok', `Liquidity ${avg.toFixed(0)}% locked`);
    else add('info', `Liquidity ${avg.toFixed(0)}% locked`);
  }

  score = clamp(score);
  flags.sort((a, b) => order[a.level] - order[b.level]);
  return {
    level: fatal ? 'high' : levelFor(score),
    score,
    flags: flags.slice(0, 8),
    source: 'rugcheck',
    holders: holders.length ? Math.round(Number(j.totalHolders) || 0) : null,
  };
}

function analyzeEvm(g) {
  const flags = [];
  let score = 100;
  let fatal = false;
  const add = (level, text, pts = 0) => {
    flags.push({ level, text });
    score -= pts;
    if (level === 'danger' && pts >= 50) fatal = true;
  };
  const on = (v) => String(v) === '1';
  const tax = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const pctStr = (n) => `${(n * 100).toFixed(n * 100 >= 10 ? 0 : 1)}%`;

  if (on(g.is_honeypot)) add('danger', 'Honeypot: the token cannot be sold', 100);
  if (on(g.hidden_owner)) add('danger', 'Hidden contract owner', 35);
  if (on(g.can_take_back_ownership)) add('danger', 'Ownership can be taken back', 30);
  if (String(g.is_open_source) === '0') add('danger', 'Contract source is not verified', 25);
  if (on(g.transfer_pausable)) add('warn', 'Transfers can be paused', 12);
  if (on(g.is_mintable)) add('warn', 'Supply is mintable', 10);
  if (on(g.trading_cooldown)) add('warn', 'Trading cooldown can be enabled', 8);
  if (on(g.personal_slippage_modifiable)) add('warn', 'Sell tax can be changed per wallet', 10);
  if (on(g.is_proxy)) add('warn', 'Proxy contract', 5);

  const buy = tax(g.buy_tax), sell = tax(g.sell_tax);
  if (buy > 0.1 || sell > 0.1) add('danger', `High tax: ${pctStr(buy)} buy / ${pctStr(sell)} sell`, 35);
  else if (buy > 0.05 || sell > 0.05) add('warn', `Tax: ${pctStr(buy)} buy / ${pctStr(sell)} sell`, 12);
  else if (buy > 0 || sell > 0) add('info', `Tax: ${pctStr(buy)} buy / ${pctStr(sell)} sell`);
  else add('ok', '0% buy and sell tax');

  const ownerAddr = String(g.owner_address || '').toLowerCase();
  const ownerPct = Number(g.owner_percent) || 0;
  if (ownerAddr && !/^0x0{40}$/.test(ownerAddr) && ownerPct > 0.05) {
    add('danger', `Owner holds ${(ownerPct * 100).toFixed(1)}% of supply`, 30);
  } else if (ownerAddr && !/^0x0{40}$/.test(ownerAddr) && ownerPct > 0.01) {
    add('warn', `Owner holds ${(ownerPct * 100).toFixed(1)}% of supply`, 8);
  } else if (!ownerAddr || /^0x0{40}$/.test(ownerAddr)) {
    add('ok', 'No active owner');
  }
  if (String(g.is_open_source) === '1') add('ok', 'Contract source verified');
  if (!on(g.is_honeypot) && g.is_honeypot !== undefined && g.is_honeypot !== null) add('ok', 'Not a honeypot');

  score = clamp(score);
  flags.sort((a, b) => order[a.level] - order[b.level]);
  return {
    level: fatal ? 'high' : levelFor(score),
    score,
    flags: flags.slice(0, 8),
    source: 'goplus',
    holders: g.holder_count ? Number(g.holder_count) : null,
  };
}

async function fetchSafety(chain, address) {
  if (chain === 'solana') {
    const res = await fetch(`https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(address)}/report`, {
      headers: { accept: 'application/json', 'user-agent': 'tdex/0.2' },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404 || res.status === 400) return { ...UNKNOWN('rugcheck'), level: 'unknown', notFound: true };
    if (!res.ok) throw new Error(`rugcheck ${res.status}`);
    return analyzeSolana(await res.json());
  }
  const id = GOPLUS_CHAIN[chain];
  if (!id) return null;
  const res = await fetch(`https://api.gopluslabs.io/api/v1/token_security/${id}?contract_addresses=${encodeURIComponent(address)}`, {
    headers: { accept: 'application/json', 'user-agent': 'tdex/0.2' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`goplus ${res.status}`);
  const json = await res.json();
  const g = json?.result?.[String(address).toLowerCase()];
  if (json?.code !== 1 || !g) return { ...UNKNOWN('goplus'), notFound: true };
  return analyzeEvm(g);
}

/** Safety summary for one token. Never throws: returns { level: 'unknown' } when the data source fails. */
export async function safetyFor(chain, address) {
  const addr = String(address || '').trim();
  if (!addr) return UNKNOWN();
  const supported = chain === 'solana' || Boolean(GOPLUS_CHAIN[chain]);
  if (!supported) return UNKNOWN();
  const key = `safety:${chain}:${addr.toLowerCase()}`;
  const hit = mem.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const value = await fetchSafety(chain, addr);
      if (!value) return UNKNOWN();
      if (!value.notFound) {
        mem.set(key, { value, expires: Date.now() + TTL });
        persist(key, value);
      } else {
        mem.set(key, { value: UNKNOWN(value.source), expires: Date.now() + TTL });
      }
      return value.notFound ? UNKNOWN(value.source) : value;
    } catch {
      const stale = await loadPersisted(key);
      if (stale) {
        mem.set(key, { value: stale, expires: Date.now() + FAIL_TTL });
        return stale;
      }
      mem.set(key, { value: UNKNOWN(), expires: Date.now() + FAIL_TTL });
      return UNKNOWN();
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

/** Batch safety lookup, returns { [addressLower]: safety }. */
export async function safetyBatch(chain, addresses) {
  const list = [...new Set(addresses.map((a) => String(a || '').trim()).filter(Boolean))].slice(0, 30);
  const out = {};
  // small concurrency window so public risk APIs (RugCheck) don't rate-limit a whole board
  for (let i = 0; i < list.length; i += 6) {
    await Promise.all(list.slice(i, i + 6).map(async (a) => { out[a.toLowerCase()] = await safetyFor(chain, a); }));
  }
  return out;
}

export const SAFETY_CHAINS = ['solana', ...Object.keys(GOPLUS_CHAIN)];
