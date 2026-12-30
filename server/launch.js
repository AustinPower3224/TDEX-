// Memecoin launcher on pump.fun.
// The creator's own Phantom wallet pays Solana's rent + network fee inside the pump.fun `create_v2` transaction,
// plus a launch fee (EUR -> lamports at the live SOL/EUR rate) sent to TREASURY_SOL. The fee is paid first in its
// own transaction (so the create transaction stays under Solana's 1232-byte limit even with a dev buy); the
// creation transaction is built server-side, pre-signed by a one-time mint keypair, signed by the user in Phantom
// and broadcast. TDEX never holds user funds or keys beyond the throwaway mint keypair, which is deleted on confirm.
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import bs58 from 'bs58';
import {
  Keypair, PublicKey, SystemProgram, Transaction, TransactionMessage, VersionedTransaction, ComputeBudgetProgram,
} from '@solana/web3.js';
import { config } from './config.js';
import { dbGet, dbAll, dbRun, now } from './db.js';
import { getSolanaTx, solConnections } from './payments.js';
import { sameWallet } from './auth.js';

// The pump SDK's ESM entry breaks on Node's CJS named-export detection (@coral-xyz/anchor); the CJS build loads fine.
const require = createRequire(import.meta.url);
const { PumpSdk, OnlinePumpSdk, getBuyTokenAmountFromSolAmount } = require('@pump-fun/pump-sdk');
const BN = require('bn.js');

const bad = (status, error) => Object.assign(new Error(error), { status });

const MIME = {
  'image/png': { ext: 'png', check: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  'image/jpeg': { ext: 'jpg', check: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: 'webp', check: (b) => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
};
const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024;
const SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{60,100}$/;
const DROP_AFTER_MS = 90_000;

// ---------- SOL/EUR rate ----------
let rateMemo = { rate: 0, at: 0 };
async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const positive = (...vals) => vals.map(Number).find((v) => Number.isFinite(v) && v > 0) || 0;
const cachePut = (key, value) => dbRun(`INSERT INTO market_cache (key, value, stored_at) VALUES (?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, stored_at = excluded.stored_at`, key, String(value), Date.now()).catch(() => {});
const cacheGet = async (key) => {
  try { const row = await dbGet('SELECT value FROM market_cache WHERE key = ?', key); return Number(row?.value) || 0; } catch { return 0; }
};

export async function solEurRate() {
  if (rateMemo.rate && Date.now() - rateMemo.at < 5 * 60_000) return rateMemo.rate;
  // Several independent sources in parallel; a blocked/rate-limited provider (common on cloud IPs) does not break pricing.
  const get = (url) => fetchJson(url).catch(() => null);
  const [cg, gt, fxDev, fxEr, fxApp, bn] = await Promise.all([
    get('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=eur'),
    get(`https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/${SOL_MINT}`),
    get('https://api.frankfurter.dev/v1/latest?from=EUR&to=USD'),
    get('https://open.er-api.com/v6/latest/EUR'),
    get('https://api.frankfurter.app/latest?from=EUR&to=USD'),
    get('https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT'),
  ]);
  const cgRate = positive(cg?.solana?.eur);
  const solUsd = positive(gt?.data?.attributes?.token_prices?.[SOL_MINT], bn?.price);
  const eurUsd = positive(fxDev?.rates?.USD, fxEr?.rates?.USD, fxApp?.rates?.USD);
  if (eurUsd > 0) cachePut('eur_usd', eurUsd);
  let rate = cgRate;
  if (!rate && solUsd && eurUsd) rate = solUsd / eurUsd;
  if (!rate && solUsd) {
    const cachedFx = await cacheGet('eur_usd');
    if (cachedFx > 0) rate = solUsd / cachedFx;
  }
  if (!rate) rate = await cacheGet('sol_eur');
  if (!rate) throw bad(503, 'The SOL price is unavailable right now. Try again in a moment.');
  rateMemo = { rate, at: Date.now() };
  cachePut('sol_eur', rate);
  return rate;
}
const feeLamports = (feeEur, solEur) => (feeEur > 0 ? Math.ceil((feeEur / solEur) * 1e9) : 0);

// ---------- input validation ----------
const cleanText = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max + 1);
function cleanUrl(v, label) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (s.length > 200) throw bad(400, `${label} is too long (max 200 characters).`);
  let u;
  try { u = new URL(s); } catch { throw bad(400, `${label} must be a full link starting with https://`); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw bad(400, `${label} must start with https://`);
  return u.toString();
}
function decodeImage(dataUrl) {
  if (!dataUrl) return null;
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl));
  if (!m) throw bad(400, 'Image must be PNG, JPEG or WebP.');
  const type = m[1].toLowerCase();
  const meta = MIME[type];
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length) throw bad(400, 'Empty image.');
  if (buf.length > MAX_IMAGE_BYTES) throw bad(413, 'Image is too large (max 1.5 MB).');
  if (!meta.check(buf)) throw bad(415, 'Image content does not match its type.');
  return { buf, type, ext: meta.ext };
}

// ---------- launch views ----------
const publicLaunch = (r) => ({
  id: r.id,
  status: r.status,
  mint: r.mint,
  name: r.name,
  symbol: r.symbol,
  description: r.description || '',
  image: r.image_name ? `/uploads/${r.image_name}` : null,
  website: r.website || '',
  twitter: r.twitter || '',
  telegram: r.telegram || '',
  devBuySol: (Number(r.dev_buy_lamports) || 0) / 1e9,
  devBuyLamports: Number(r.dev_buy_lamports) || 0,
  commissionLamports: Number(r.commission_lamports) || 0,
  commissionSol: (Number(r.commission_lamports) || 0) / 1e9,
  feeEur: Number(r.commission_eur) || 0,
  solEur: Number(r.sol_eur) || 0,
  payTx: r.pay_tx || null,
  createTx: r.create_tx || null,
  error: r.error || null,
  createdAt: r.created_at,
  paidAt: r.paid_at || null,
  confirmedAt: r.confirmed_at || null,
  metadataUrl: `${config.publicUrl}/m/${r.code}`,
  explorer: 'https://solscan.io',
  pumpUrl: `https://pump.fun/coin/${r.mint}`,
  dexscreenerUrl: `https://dexscreener.com/solana/${r.mint}`,
});

const metadataFor = (r) => {
  const image = r.image_name ? `${config.publicUrl}/uploads/${r.image_name}` : `${config.publicUrl}/og/default.png`;
  const meta = {
    name: r.name,
    symbol: r.symbol,
    description: r.description || '',
    image,
    external_url: `${config.publicUrl}/launch`,
    showName: true,
  };
  if (r.website) meta.website = r.website;
  if (r.twitter) meta.twitter = r.twitter;
  if (r.telegram) meta.telegram = r.telegram;
  return meta;
};

// ---------- on-chain helpers ----------
// Public Solana RPCs rate-limit cloud IPs at random, so every call walks the pool (configured SOLANA_RPC first,
// then free public fallbacks) and only fails when all of them do.
async function rpcAny(fn) {
  let lastErr = null;
  for (const conn of solConnections()) {
    try { return await fn(conn); } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('No Solana RPC configured');
}
const NOT_FOUND_RE = /not found|could not find|invalid param/i;
const isRpcTransportError = (e) => {
  const msg = String(e?.message || e);
  if (/simulation failed|transaction simulation|blockhash not found|block height exceeded|invalid transaction/i.test(msg)) return false;
  return /429|too many requests|503|502|504|fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|socket|timeout|aborted|network/i.test(msg);
};

async function getTxAny(signature) {
  let lastErr = null, sawNotFound = false;
  for (const conn of solConnections()) {
    try {
      const tx = await getSolanaTx(conn, signature);
      if (tx) return tx;
      sawNotFound = true;
    } catch (e) {
      if (NOT_FOUND_RE.test(String(e?.message || e))) { sawNotFound = true; continue; }
      lastErr = e;
    }
  }
  if (lastErr && !sawNotFound) throw lastErr;
  return null;
}

async function refreshSubmitted(row) {
  if (!row || row.status !== 'submitted' || !row.create_tx) return row;
  try {
    const res = await rpcAny((conn) => conn.getSignatureStatuses([row.create_tx], { searchTransactionHistory: true }));
    const st = res?.value?.[0];
    if (st) {
      if (st.err) {
        const err = `The creation transaction failed on-chain (${typeof st.err === 'string' ? st.err : JSON.stringify(st.err).slice(0, 160)}). Nothing was created — you can try again.`;
        await dbRun("UPDATE launches SET status = 'failed', error = ? WHERE id = ? AND status = 'submitted'", err, row.id);
      } else if (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') {
        await dbRun("UPDATE launches SET status = 'confirmed', confirmed_at = ?, error = NULL, mint_secret = NULL WHERE id = ? AND status = 'submitted'", now(), row.id);
      }
    } else if (Date.now() - (Number(row.submitted_at) || 0) > DROP_AFTER_MS) {
      await dbRun("UPDATE launches SET status = 'failed', create_tx = NULL, submitted_at = NULL, error = ? WHERE id = ? AND status = 'submitted'",
        'The transaction was not confirmed in time and was dropped by the network. You can create the coin again — your launch fee is already paid.', row.id);
    }
  } catch { /* RPC hiccup: keep the current state, the client polls again */ }
  return dbGet('SELECT * FROM launches WHERE id = ?', row.id);
}

async function verifyLaunchPayment(row, signature) {
  if (!config.treasurySol) throw bad(503, 'Treasury wallet is not configured.');
  let tx;
  try {
    tx = await getTxAny(signature);
  } catch {
    throw bad(503, 'Solana RPC is temporarily unavailable. Try again in a moment.');
  }
  if (!tx) throw bad(409, 'Payment not found yet. Wait a moment and try again.');
  if (tx.meta?.err) throw bad(400, 'That transaction failed on-chain.');
  const keys = tx.transaction?.message?.accountKeys || [];
  const first = keys[0];
  const feePayer = typeof first === 'string' ? first : first?.pubkey;
  if (feePayer !== row.wallet_address) throw bad(400, 'That payment was not sent from the wallet that created this launch.');
  let paid = 0n;
  const scan = (list) => {
    for (const ix of list || []) {
      if (ix?.program === 'system' && ix.parsed?.type === 'transfer'
        && ix.parsed.info?.source === row.wallet_address
        && ix.parsed.info?.destination === config.treasurySol) {
        try { paid += BigInt(ix.parsed.info.lamports || 0); } catch { /* malformed amount */ }
      }
      if (Array.isArray(ix?.instructions)) scan(ix.instructions);
    }
  };
  scan(tx.transaction?.message?.instructions);
  for (const inner of tx.meta?.innerInstructions || []) scan(inner.instructions);
  if (paid < BigInt(row.commission_lamports)) throw bad(400, 'That payment does not cover the launch fee.');
  const blockMs = typeof tx.blockTime === 'number' ? tx.blockTime * 1000 : null;
  if (blockMs !== null && blockMs < row.created_at - 5 * 60_000) {
    throw bad(400, 'That transaction was sent before this launch was created. Pay the launch fee and try again.');
  }
  // Atomic credit with a tx-reuse guard, same pattern as order payments.
  const ts = now();
  const res = await dbRun(`UPDATE launches SET status = 'paid', pay_tx = ?, paid_at = ?
    WHERE id = ? AND status = 'draft'
      AND NOT EXISTS (SELECT 1 FROM launches l2 WHERE l2.pay_tx = ? AND l2.id != ?)`, signature, ts, row.id, signature, row.id);
  const updated = await dbGet('SELECT * FROM launches WHERE id = ?', row.id);
  if (!res?.rowsAffected) {
    const other = await dbGet('SELECT id FROM launches WHERE pay_tx = ? AND id != ? LIMIT 1', signature, row.id);
    if (other) throw bad(409, 'That transaction was already used for another launch.');
    if (updated.status === 'paid' && updated.pay_tx === signature) return updated;
    if (updated.pay_tx) throw bad(409, 'This launch was already paid with a different transaction.');
    throw bad(409, 'This launch is not awaiting payment.');
  }
  return updated;
}

async function buildCreateTx(row) {
  if (!row.mint_secret) throw bad(409, 'This launch is already finished.');
  let global, blockhash, conn;
  try {
    ({ global, blockhash, conn } = await rpcAny(async (c) => ({
      global: await new OnlinePumpSdk(c).fetchGlobal(),
      blockhash: (await c.getLatestBlockhash('confirmed')).blockhash,
      conn: c,
    })));
  } catch {
    throw bad(503, 'Solana RPC is temporarily unavailable. Try again in a moment.');
  }
  const sdk = new PumpSdk(conn);
  const mintKp = Keypair.fromSecretKey(bs58.decode(row.mint_secret));
  const user = new PublicKey(row.wallet_address);
  const devBuy = BigInt(Number(row.dev_buy_lamports) || 0);
  // Short metadata URL on purpose: the create+buy transaction is close to Solana's 1232-byte limit.
  const uri = `${config.publicUrl}/m/${row.code}`;
  const pumpIxs = [];
  try {
    if (devBuy > 0n) {
      const solAmount = new BN(devBuy.toString());
      const amount = getBuyTokenAmountFromSolAmount({ global, bondingCurve: null, mintSupply: null, amount: solAmount });
      pumpIxs.push(...await sdk.createV2AndBuyInstructions({
        global, mint: mintKp.publicKey, name: row.name, symbol: row.symbol, uri, creator: user, user, amount, solAmount,
      }));
    } else {
      pumpIxs.push(await sdk.createV2Instruction({
        mint: mintKp.publicKey, name: row.name, symbol: row.symbol, uri, creator: user, user,
      }));
    }
  } catch (e) {
    throw bad(400, `Could not prepare the pump.fun creation: ${String(e?.message || e).slice(0, 220)}`);
  }
  const compile = (withPriority) => {
    const ixs = [ComputeBudgetProgram.setComputeUnitLimit({ units: devBuy > 0n ? 600_000 : 400_000 })];
    if (withPriority && config.launchPriorityFeeMicroLamports > 0) {
      ixs.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: config.launchPriorityFeeMicroLamports }));
    }
    ixs.push(...pumpIxs);
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: user, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message());
    // Pre-sign with the one-time mint keypair; the fee payer (user) still has to sign in Phantom.
    tx.sign([mintKp]);
    return Buffer.from(tx.serialize());
  };
  // Priority fee first; with a dev buy and a long name/ticker the tx can get too close to 1232 bytes, so drop it then.
  let raw = compile(true);
  if (raw.length > 1232) raw = compile(false);
  if (raw.length > 1232) throw bad(400, 'The launch transaction is too large. Shorten the name or ticker and try again.');
  return { transaction: raw.toString('base64'), mint: row.mint, blockhash };
}

// ---------- routes ----------
export function registerLaunch(app) {
  const requireSolana = (req) => {
    if (!req.user) throw bad(401, 'Connect Phantom first.');
    if (req.user.kind !== 'solana') throw bad(400, 'Use a Solana wallet (Phantom) to launch coins.');
    return req.user;
  };
  const owned = async (id, user) => {
    const row = await dbGet('SELECT * FROM launches WHERE id = ?', String(id || ''));
    if (!row) throw bad(404, 'Launch not found.');
    if (!sameWallet('solana', row.wallet_address, user)) throw bad(403, 'This launch belongs to another wallet.');
    return row;
  };

  app.get('/api/launch/quote', async () => {
    if (!config.launchEnabled) throw bad(503, 'Launches are closed.');
    const solEur = await solEurRate();
    const commissionLamports = feeLamports(config.launchFeeEur, solEur);
    return {
      enabled: true,
      feeEur: config.launchFeeEur,
      solEur,
      commissionLamports,
      commissionSol: commissionLamports / 1e9,
      estRentSol: config.launchEstRentSol,
      maxDevBuySol: config.launchMaxDevBuySol,
      treasury: config.treasurySol,
    };
  });

  app.get('/api/launches', async () => {
    const rows = await dbAll("SELECT * FROM launches WHERE status = 'confirmed' ORDER BY confirmed_at DESC LIMIT 24");
    return { launches: rows.map(publicLaunch) };
  });

  app.get('/api/launch/:id', async (req) => {
    let row = await dbGet('SELECT * FROM launches WHERE id = ?', String(req.params.id || ''));
    if (!row) throw bad(404, 'Launch not found.');
    if (row.status === 'submitted') row = await refreshSubmitted(row);
    const out = publicLaunch(row);
    out.owner = Boolean(req.user && sameWallet('solana', row.wallet_address, req.user));
    return out;
  });

  const sendMeta = (row, reply) => reply
    .header('content-type', 'application/json; charset=utf-8')
    .header('cache-control', 'public, max-age=300')
    .header('access-control-allow-origin', '*')
    .send(JSON.stringify(metadataFor(row)));

  app.get('/api/launch/:id/meta.json', async (req, reply) => {
    const row = await dbGet('SELECT * FROM launches WHERE id = ?', String(req.params.id || ''));
    if (!row) throw bad(404, 'Launch not found.');
    return sendMeta(row, reply);
  });

  // Short public metadata URL referenced on-chain (keeps the creation transaction under the size limit).
  app.get('/m/:code', async (req, reply) => {
    const row = await dbGet('SELECT * FROM launches WHERE code = ?', String(req.params.code || ''));
    if (!row) throw bad(404, 'Not found.');
    return sendMeta(row, reply);
  });

  app.post('/api/launch', { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    if (!config.launchEnabled) throw bad(503, 'Launches are closed.');
    const user = requireSolana(req);
    const body = req.body || {};
    const name = cleanText(body.name, 32);
    if (!name) throw bad(400, 'Give the coin a name.');
    if (name.length > 32) throw bad(400, 'The name can be at most 32 characters.');
    const symbol = cleanText(body.symbol, 11).replace(/^\$/, '').toUpperCase();
    if (!/^[A-Z0-9]{2,10}$/.test(symbol)) throw bad(400, 'Ticker must be 2–10 letters or numbers (A–Z, 0–9).');
    const description = String(body.description ?? '').trim();
    if (description.length > 500) throw bad(400, 'The description can be at most 500 characters.');
    const website = cleanUrl(body.website, 'Website');
    const twitter = cleanUrl(body.twitter, 'X / Twitter');
    const telegram = cleanUrl(body.telegram, 'Telegram');
    const devBuySol = Number(body.devBuySol || 0);
    if (!Number.isFinite(devBuySol) || devBuySol < 0) throw bad(400, 'Dev buy must be a positive SOL amount.');
    if (devBuySol > config.launchMaxDevBuySol) throw bad(400, `Dev buy can be at most ${config.launchMaxDevBuySol} SOL.`);
    const devBuyLamports = Math.round(devBuySol * 1e9);
    if (devBuyLamports > 0 && devBuyLamports < 1_000_000) throw bad(400, 'Dev buy must be at least 0.001 SOL (or leave it at 0).');
    const image = decodeImage(body.image);
    const solEur = await solEurRate();
    const commissionLamports = feeLamports(config.launchFeeEur, solEur);

    const id = crypto.randomBytes(8).toString('hex');
    const code = crypto.randomBytes(5).toString('hex');
    const mintKp = Keypair.generate();
    const imageName = image ? `launch-${id}.${image.ext}` : null;
    if (image) {
      await dbRun('INSERT INTO uploads (name, content_type, bytes, created_at) VALUES (?, ?, ?, ?)',
        imageName, image.type, new Uint8Array(image.buf), now());
    }
    await dbRun(`INSERT INTO launches (id, code, wallet_address, mint, mint_secret, name, symbol, description, image_name,
        website, twitter, telegram, dev_buy_lamports, commission_lamports, commission_eur, sol_eur, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
    id, code, user.address, mintKp.publicKey.toBase58(), bs58.encode(mintKp.secretKey), name, symbol, description, imageName,
    website, twitter, telegram, devBuyLamports, commissionLamports, config.launchFeeEur, solEur, now());
    const row = await dbGet('SELECT * FROM launches WHERE id = ?', id);
    return { ...publicLaunch(row), owner: true, metadataUrl: `${config.publicUrl}/m/${code}` };
  });

  // Step 1: unsigned SOL transfer of the launch fee to the treasury (signed + sent by Phantom in the browser).
  app.post('/api/launch/:id/pay-tx', async (req) => {
    const user = requireSolana(req);
    const row = await owned(req.params.id, user);
    if (row.status !== 'draft') throw bad(409, row.status === 'paid' || row.status === 'submitted' || row.status === 'confirmed' ? 'This launch fee is already paid.' : 'This launch cannot be paid right now.');
    if (!config.treasurySol) throw bad(503, 'Treasury wallet is not configured.');
    if (Number(row.commission_lamports) <= 0) {
      await dbRun("UPDATE launches SET status = 'paid', paid_at = ? WHERE id = ? AND status = 'draft'", now(), row.id);
      return { paid: true };
    }
    let blockhash;
    try { blockhash = await rpcAny(async (conn) => (await conn.getLatestBlockhash('confirmed')).blockhash); }
    catch { throw bad(503, 'Solana RPC is temporarily unavailable. Try again in a moment.'); }
    const from = new PublicKey(row.wallet_address);
    const tx = new Transaction({ feePayer: from, recentBlockhash: blockhash }).add(
      SystemProgram.transfer({ fromPubkey: from, toPubkey: new PublicKey(config.treasurySol), lamports: Number(row.commission_lamports) }),
    );
    return {
      paid: false,
      lamports: Number(row.commission_lamports),
      to: config.treasurySol,
      transaction: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64'),
    };
  });

  // Step 2: verify the fee transfer landed on-chain and credit the launch.
  app.post('/api/launch/:id/pay', async (req) => {
    const user = requireSolana(req);
    const row = await owned(req.params.id, user);
    if (row.status === 'paid' || row.status === 'submitted' || row.status === 'confirmed') return publicLaunch(row);
    if (row.status !== 'draft') throw bad(409, 'This launch cannot be paid right now.');
    const signature = String(req.body?.signature || '').trim();
    if (!SIG_RE.test(signature)) throw bad(400, 'Invalid transaction signature.');
    const updated = await verifyLaunchPayment(row, signature);
    return publicLaunch(updated);
  });

  // Step 3: build the pump.fun creation transaction (mint pre-signed, fee payer still has to sign in Phantom).
  app.post('/api/launch/:id/build', async (req) => {
    const user = requireSolana(req);
    let row = await owned(req.params.id, user);
    if (row.status === 'confirmed') throw bad(409, 'This coin is already live.');
    if (row.status === 'submitted') throw bad(409, 'The creation transaction is already on its way.');
    if (row.status === 'failed') {
      await dbRun("UPDATE launches SET status = 'paid', error = NULL, create_tx = NULL, submitted_at = NULL WHERE id = ? AND status = 'failed'", row.id);
      row = await dbGet('SELECT * FROM launches WHERE id = ?', row.id);
    }
    if (row.status !== 'paid') throw bad(402, 'Pay the launch fee first.');
    return buildCreateTx(row);
  });

  // Step 4: broadcast the signed creation transaction (or just record its signature if Phantom already sent it).
  app.post('/api/launch/:id/submit', async (req) => {
    const user = requireSolana(req);
    let row = await owned(req.params.id, user);
    if (row.status === 'confirmed' || row.status === 'submitted') return publicLaunch(await refreshSubmitted(row));
    if (row.status !== 'paid') throw bad(409, 'Pay the launch fee first.');
    const body = req.body || {};
    let signature;
    let raw = null;
    if (body.transaction) {
      try { raw = Buffer.from(String(body.transaction), 'base64'); } catch { throw bad(400, 'Invalid signed transaction.'); }
      if (!raw.length || raw.length > 2000) throw bad(400, 'Invalid signed transaction.');
      let tx;
      try { tx = VersionedTransaction.deserialize(raw); } catch { throw bad(400, 'Invalid signed transaction.'); }
      const keys = tx.message?.staticAccountKeys || [];
      if (keys[0]?.toBase58?.() !== row.wallet_address) throw bad(400, 'That transaction was not paid by the wallet that created this launch.');
      if (!keys.some((k) => k.toBase58() === row.mint)) throw bad(400, 'That transaction does not match this launch.');
      if (!tx.signatures?.[0] || tx.signatures[0].every((b) => b === 0)) throw bad(400, 'The transaction is not signed.');
      signature = bs58.encode(tx.signatures[0]);
    } else if (body.signature) {
      signature = String(body.signature).trim();
      if (!SIG_RE.test(signature)) throw bad(400, 'Invalid transaction signature.');
    } else {
      throw bad(400, 'Missing signed transaction.');
    }
    const used = await dbGet('SELECT id FROM launches WHERE create_tx = ? AND id != ?', signature, row.id);
    if (used) throw bad(409, 'That transaction was already used for another launch.');
    const res = await dbRun(`UPDATE launches SET create_tx = ?, status = 'submitted', submitted_at = ?, error = NULL
      WHERE id = ? AND status = 'paid' AND NOT EXISTS (SELECT 1 FROM launches l2 WHERE l2.create_tx = ? AND l2.id != ?)`,
    signature, now(), row.id, signature, row.id);
    if (!res?.rowsAffected) throw bad(409, 'Could not record this transaction. Try again.');
    if (raw) {
      let sent = false, sendErr = null;
      for (const conn of solConnections()) {
        try {
          await conn.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 3 });
          sent = true;
          break;
        } catch (e) {
          sendErr = e;
          if (!isRpcTransportError(e)) break;
        }
      }
      if (!sent) {
        // Not broadcast: roll back to 'paid' so the user can try again (nothing was created, no rent was spent).
        await dbRun("UPDATE launches SET status = 'paid', create_tx = NULL, submitted_at = NULL WHERE id = ? AND status = 'submitted'", row.id);
        const msg = String(sendErr?.message || sendErr || 'unknown error');
        req.log.warn({ err: sendErr, launch: row.id }, 'launch sendRawTransaction failed');
        if (/simulation failed|transaction simulation|blockhash not found|block height exceeded|invalid transaction|BlockhashNotFound/i.test(msg)) {
          throw bad(422, `The network rejected the creation transaction (${msg.replace(/\s+/g, ' ').slice(0, 200)}). Nothing was created — you can try again.`);
        }
        throw bad(503, 'Solana RPC is temporarily unavailable. Try again in a moment.');
      }
    }
    row = await dbGet('SELECT * FROM launches WHERE id = ?', row.id);
    return publicLaunch(await refreshSubmitted(row));
  });
}
