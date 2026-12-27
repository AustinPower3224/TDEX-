import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from '@solana/spl-token';
import { config } from './config.js';

// Read-only Solana portfolio: paste any wallet address, no signature, no connection.
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const DEX = 'https://api.dexscreener.com';
const TTL = 30_000;
const cache = new Map();

const rpc = () => new Connection(config.solanaRpc, {
  commitment: 'confirmed',
  fetch: (url, opts) => fetch(url, { ...opts, signal: AbortSignal.timeout(12_000) }),
});

const bad = (status, error) => Object.assign(new Error(error), { status });

/** Price + 24h change + deepest-pool liquidity for a list of mints, via DexScreener batched lookups. */
async function dexPrices(mints) {
  const out = new Map();
  const list = [...new Set(mints)].slice(0, 90);
  for (let i = 0; i < list.length; i += 25) {
    const batch = list.slice(i, i + 25);
    let json;
    try {
      const res = await fetch(`${DEX}/latest/dex/tokens/${batch.map(encodeURIComponent).join(',')}`, {
        headers: { accept: 'application/json', 'user-agent': 'tdex/0.2' },
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) continue;
      json = await res.json();
    } catch { continue; }
    for (const pair of json?.pairs || []) {
      const base = pair?.baseToken?.address;
      const price = Number(pair?.priceUsd);
      const liq = Number(pair?.liquidity?.usd) || 0;
      if (!base || !Number.isFinite(price) || price <= 0) continue;
      const cur = out.get(base);
      if (!cur || liq > cur.liquidity) {
        out.set(base, {
          price,
          change24h: Number.isFinite(Number(pair?.priceChange?.h24)) ? Number(pair.priceChange.h24) : null,
          liquidity: liq,
          symbol: pair?.baseToken?.symbol || '',
          name: pair?.baseToken?.name || '',
        });
      }
    }
  }
  return out;
}

async function buildSolana(address) {
  let owner;
  try { owner = new PublicKey(address); } catch { throw bad(400, 'That is not a valid Solana wallet address.'); }
  const conn = rpc();
  const [lamports, legacy, token2022] = await Promise.all([
    conn.getBalance(owner),
    conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_PROGRAM_ID }),
    conn.getParsedTokenAccountsByOwner(owner, { programId: TOKEN_2022_PROGRAM_ID }).catch(() => ({ value: [] })),
  ]);

  const byMint = new Map();
  for (const acc of [...(legacy?.value || []), ...(token2022?.value || [])]) {
    const info = acc?.account?.data?.parsed?.info;
    const mint = info?.mint;
    const amount = Number(info?.tokenAmount?.uiAmount ?? 0);
    if (!mint || !(amount > 0)) continue;
    const cur = byMint.get(mint);
    if (cur) cur.balance += amount;
    else byMint.set(mint, {
      mint,
      balance: amount,
      decimals: info?.tokenAmount?.decimals ?? 0,
      ata: typeof acc.pubkey === 'string' ? acc.pubkey : acc.pubkey?.toBase58?.() || null,
    });
  }

  const entries = [...byMint.values()].sort((a, b) => b.balance - a.balance).slice(0, 80);
  const solAmount = lamports / LAMPORTS_PER_SOL;
  const prices = await dexPrices([SOL_MINT, ...entries.map((t) => t.mint)]);
  const solPrice = prices.get(SOL_MINT) || { price: null, change24h: null };

  const tokens = entries.map((t) => {
    const p = prices.get(t.mint);
    const value = p ? t.balance * p.price : 0;
    return {
      mint: t.mint,
      balance: t.balance,
      decimals: t.decimals,
      price: p ? p.price : null,
      change24h: p ? p.change24h : null,
      liquidity: p ? p.liquidity : null,
      symbol: p?.symbol || '',
      name: p?.name || '',
      value,
      ata: t.ata,
    };
  }).sort((a, b) => (b.value - a.value) || (b.balance - a.balance));

  const tokensValue = tokens.reduce((s, t) => s + t.value, 0);
  const solValue = solPrice.price !== null ? solAmount * solPrice.price : 0;
  const round = (n) => Math.round(n * 100) / 100;

  return {
    chain: 'solana',
    address: owner.toBase58(),
    total: round(solValue + tokensValue),
    sol: {
      amount: solAmount,
      price: solPrice.price,
      change24h: solPrice.change24h ?? null,
      value: round(solValue),
    },
    tokens: tokens.map((t) => ({ ...t, value: round(t.value) })),
    priced: tokens.filter((t) => t.price !== null).length,
    updatedAt: Date.now(),
  };
}

export async function solanaPortfolio(address) {
  const key = String(address || '').trim();
  if (!key) throw bad(400, 'Paste a Solana wallet address.');
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  let value;
  try {
    value = await buildSolana(key);
  } catch (e) {
    if (e.status) throw e;
    throw bad(502, 'Could not read that wallet from Solana right now. Try again in a moment.');
  }
  cache.set(key, { value, expires: Date.now() + TTL });
  if (cache.size > 300) { for (const [k, v] of cache) if (v.expires < Date.now()) cache.delete(k); }
  return value;
}
