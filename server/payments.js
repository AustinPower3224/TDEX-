import {
  createPublicClient, http, encodeFunctionData, parseAbi, decodeEventLog, getAddress,
} from 'viem';
import { base } from 'viem/chains';
import { Connection, PublicKey, Transaction, ComputeBudgetProgram } from '@solana/web3.js';
import {
  getAssociatedTokenAddressSync, createTransferInstruction, createAssociatedTokenAccountIdempotentInstruction, TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { config, USDC } from './config.js';
import { dbGet, dbAll, dbRun, now } from './db.js';
import { notifyOrder } from './telegram.js';

const ERC20_ABI = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

const baseClient = () => createPublicClient({ chain: base, transport: http(config.baseRpc) });
export const solConnection = () => new Connection(config.solanaRpc, 'confirmed');
// Primary RPC first, then free public fallbacks (public endpoints rate-limit/block cloud IPs at random; the launcher
// and payment verification walk this list instead of failing on a single provider).
export const solConnections = () => [...new Set([config.solanaRpc, ...config.solanaRpcFallbacks].filter(Boolean))]
  .map((url) => new Connection(url, 'confirmed'));

// Fetch a parsed Solana transaction across message versions. Mainnet now produces version 1 transactions
// (and will produce newer ones); web3.js v1 throws "Transaction version (N) is not supported" whenever the
// requested maxSupportedTransactionVersion is lower than the tx's version, so ask for the configured
// version and bump it automatically when the RPC tells us a newer one exists on-chain.
export async function getSolanaTx(conn, signature) {
  let version = config.solanaTxVersion;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await conn.getParsedTransaction(signature, { maxSupportedTransactionVersion: version, commitment: 'confirmed' });
    } catch (e) {
      const m = /Transaction version \((\d+)\) is not supported/i.exec(String(e?.message || e));
      if (m && Number(m[1]) > version) { version = Number(m[1]); continue; }
      throw e;
    }
  }
  return null;
}

/** Build the USDC payment transaction for an order. Server-side only (connected-wallet flow). */
export async function buildPayment(order, walletKind) {
  if (!config.paymentsEnabled) throw Object.assign(new Error('Payments are closed.'), { status: 503 });

  if (walletKind === 'evm') {
    if (!config.treasuryEvm) throw Object.assign(new Error('Treasury wallet is not configured.'), { status: 503 });
    const data = encodeFunctionData({
      abi: ERC20_ABI,
      functionName: 'transfer',
      args: [getAddress(config.treasuryEvm), BigInt(order.price_micros)],
    });
    return { chain: 'base', from: getAddress(order.wallet_address), to: USDC.base, data, value: '0x0' };
  }

  if (walletKind === 'solana') {
    if (!config.treasurySol) throw Object.assign(new Error('Treasury wallet is not configured.'), { status: 503 });
    const conn = solConnection();
    const from = new PublicKey(order.wallet_address);
    const treasury = new PublicKey(config.treasurySol);
    const mint = new PublicKey(USDC.solana);
    const source = getAssociatedTokenAddressSync(mint, from);
    const dest = getAssociatedTokenAddressSync(mint, treasury);
    const info = await conn.getAccountInfo(source);
    if (!info) throw Object.assign(new Error('Your wallet has no USDC account on Solana. Buy USDC first.'), { status: 400 });
    const { blockhash } = await conn.getLatestBlockhash();
    const tx = new Transaction({ feePayer: from, recentBlockhash: blockhash }).add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 80_000 }),
    );
    // first payment to a fresh treasury wallet: create its USDC token account (idempotent)
    if (!(await conn.getAccountInfo(dest))) {
      tx.add(createAssociatedTokenAccountIdempotentInstruction(from, dest, treasury, mint));
    }
    tx.add(createTransferInstruction(source, dest, from, BigInt(order.price_micros), [], TOKEN_PROGRAM_ID));
    const serialized = tx.serialize({ requireAllSignatures: false }).toString('base64');
    return { chain: 'solana', transaction: serialized };
  }

  throw Object.assign(new Error('Unsupported wallet.'), { status: 400 });
}

const effectiveChain = (order) =>
  order.payment_chain || (config.treasurySol ? 'solana' : config.treasuryEvm ? 'base' : '');

/** Confirm on-chain that `txHash` paid this order exactly. Throws on mismatch. */
export async function verifyPayment(order, txHash) {
  const chain = effectiveChain(order);
  if (chain === 'base') return verifyBase(order, txHash);
  if (chain === 'solana') return verifySolana(order, txHash);
  throw new Error('Unknown payment chain.');
}

async function verifyBase(order, txHash) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new Error('Invalid transaction hash.');
  if (!config.treasuryEvm) throw new Error('Treasury wallet is not configured.');
  const client = baseClient();
  let receipt;
  try {
    receipt = await client.getTransactionReceipt({ hash: txHash });
  } catch {
    throw new Error('Transaction not found yet. Wait a moment and reload.');
  }
  if (!receipt || receipt.status !== 'success') throw new Error('Transaction failed on-chain.');
  const treasury = getAddress(config.treasuryEvm).toLowerCase();
  let paid = 0n;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== USDC.base.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: ERC20_ABI, data: log.data, topics: log.topics });
      if (ev.eventName === 'Transfer' && ev.args.to.toLowerCase() === treasury) paid += ev.args.value;
    } catch { /* not a Transfer event */ }
  }
  if (paid !== BigInt(order.price_micros)) throw new Error('Payment amount does not match the order.');
  const tx = await client.getTransaction({ hash: txHash });
  return { chain: 'base', from: tx.from, paid: paid.toString() };
}

/** Sum SPL transfers into `destination` inside a parsed Solana transaction (top-level + inner instructions). */
export function parseSolanaTransfers(tx, destination) {
  let paid = 0n;
  const sources = new Set();
  let from = null;
  const scan = (list) => {
    for (const ix of list || []) {
      if (ix?.program === 'spl-token' && ix.parsed) {
        const { type, info } = ix.parsed;
        if ((type === 'transfer' || type === 'transferChecked') && info?.destination === destination) {
          const amt = info.amount ?? info.tokenAmount?.amount;
          if (amt !== undefined && amt !== null) {
            try { paid += BigInt(amt); } catch { /* ignore malformed amount */ }
          }
          if (typeof info.source === 'string') sources.add(info.source);
          if (!from) {
            if (typeof info.authority === 'string') from = info.authority;
            else if (typeof info.multisigAuthority === 'string') from = info.multisigAuthority;
          }
        }
      }
      if (Array.isArray(ix?.instructions)) scan(ix.instructions);
    }
  };
  const msg = tx?.transaction?.message;
  scan(msg?.instructions);
  for (const inner of tx?.meta?.innerInstructions || []) scan(inner.instructions);
  // Fallback: find the owner of the source token account in the token balance tables.
  if (!from && sources.size) {
    const keys = (msg?.accountKeys || []).map((k) => (typeof k === 'string' ? k : k?.pubkey));
    for (const b of [...(tx?.meta?.preTokenBalances || []), ...(tx?.meta?.postTokenBalances || [])]) {
      const key = keys[b.accountIndex];
      if (key && sources.has(key) && typeof b.owner === 'string') { from = b.owner; break; }
    }
  }
  if (!from) {
    const first = msg?.accountKeys?.[0];
    from = typeof first === 'string' ? first : first?.pubkey || null;
  }
  return { paid, from };
}

async function verifySolana(order, txHash) {
  if (!config.treasurySol) throw new Error('Treasury wallet is not configured.');
  if (!/^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(txHash)) throw new Error('Invalid transaction signature.');
  const conn = solConnection();
  let tx;
  try {
    tx = await getSolanaTx(conn, txHash);
  } catch (e) {
    const msg = String(e?.message || e);
    // RPC hiccup / timeout: the client retries; anything else is diagnosed by the node.
    if (/not found|could not find|invalid param/i.test(msg)) throw new Error('Transaction not found yet. Wait a moment and reload.');
    throw new Error('Solana RPC is temporarily unavailable. Try again in a moment.');
  }
  if (!tx) throw new Error('Transaction not found yet. Wait a moment and reload.');
  if (tx.meta?.err) throw new Error('Transaction failed on-chain.');
  const treasury = new PublicKey(config.treasurySol);
  const mint = new PublicKey(USDC.solana);
  const dest = getAssociatedTokenAddressSync(mint, treasury).toBase58();
  const { paid, from } = parseSolanaTransfers(tx, dest);
  if (paid !== BigInt(order.price_micros)) throw new Error('Payment amount does not match the order.');
  // A payment must be made for this order (small grace for clock skew), not an old transfer that happens to match.
  const blockMs = typeof tx.blockTime === 'number' ? tx.blockTime * 1000 : null;
  if (blockMs !== null && blockMs < order.created_at - 5 * 60_000) {
    throw new Error('That transaction was sent before this order was created. Pay this order and paste its transaction.');
  }
  return { chain: 'solana', from, paid: paid.toString() };
}

/** Mark an awaiting order as paid and apply auto-approval. Shared by manual verification and treasury scan. */
export async function creditOrder(order, txHash, from, chain) {
  const ts = now();
  const nextStatus = config.autoApprove ? 'approved' : 'planning';
  const note = config.autoApprove && !order.note ? 'Payment confirmed on-chain. Listing approved automatically.' : order.note;
  const boostExpires = order.kind === 'boost' ? ts + config.boostDays * 24 * 60 * 60 * 1000 : null;
  // Listings never expire (like DexScreener). Only boosts get an expires_at and leave the Promoted strip when it passes.
  // The NOT EXISTS guard makes the credit atomic: the same on-chain transaction can never pay two orders,
  // even if two verify calls race each other.
  const res = await dbRun(`UPDATE orders SET status = ?, payment_chain = ?, tx_hash = ?, tx_from = ?, paid_at = ?, expires_at = ?, note = ?, updated_at = ?
    WHERE id = ? AND status = 'awaiting_payment'
      AND NOT EXISTS (SELECT 1 FROM orders o2 WHERE o2.tx_hash = ? AND o2.id != ?)`,
  nextStatus, chain, txHash, from, ts, boostExpires, note, ts, order.id, txHash, order.id);
  const updated = await dbGet('SELECT * FROM orders WHERE id = ?', order.id);
  if (!res?.rowsAffected) {
    const other = await dbGet('SELECT id FROM orders WHERE tx_hash = ? AND id != ? LIMIT 1', txHash, order.id);
    if (other) throw Object.assign(new Error('That transaction was already used for another order.'), { status: 409 });
    if (updated && updated.tx_hash && updated.tx_hash !== txHash) {
      throw Object.assign(new Error('This order was already paid with a different transaction.'), { status: 409 });
    }
    return updated;
  }
  // Post the new paid listing / boost to the Telegram channel (fire and forget; never blocks crediting).
  if (updated && updated.status !== 'awaiting_payment') {
    notifyOrder(updated).catch(() => {});
  }
  return updated;
}

// ---------- wallet-less checkout: watch the Solana treasury for incoming USDC ----------
const SOL_SCAN_MIN_MS = 4000; // throttle RPC scans
const SOL_TX_BATCH = 12; // max new transactions parsed per scan
const sigMemo = new Map(); // signature -> { paid, from, blockMs } | null (ignored)
let lastSolScan = 0;
let solScanInFlight = null;

/** Scan the treasury USDC account for transfers matching pending orders and credit them. */
export function syncSolanaPayments() {
  if (!config.paymentsEnabled || !config.treasurySol) return Promise.resolve(0);
  if (solScanInFlight) return solScanInFlight;
  if (Date.now() - lastSolScan < SOL_SCAN_MIN_MS) return Promise.resolve(0);
  solScanInFlight = runSolanaSync()
    .finally(() => { solScanInFlight = null; lastSolScan = Date.now(); });
  return solScanInFlight;
}

async function runSolanaSync() {
  const pending = await dbAll(`SELECT * FROM orders WHERE status = 'awaiting_payment' AND tx_hash IS NULL`);
  const targets = pending.filter((o) => effectiveChain(o) === 'solana');
  if (!targets.length) return 0;
  const earliest = Math.min(...targets.map((o) => o.created_at));
  const conn = solConnection();
  const mint = new PublicKey(USDC.solana);
  const destAta = getAssociatedTokenAddressSync(mint, new PublicKey(config.treasurySol)).toBase58();
  // Paginate newest → oldest until we pass the oldest pending order (5 min grace), capped at 500 signatures,
  // so a burst of unrelated transfers cannot push a real payment out of the scan window.
  const ata = new PublicKey(destAta);
  const sigs = [];
  let before;
  for (let page = 0; page < 5; page++) {
    const batch = await conn.getSignaturesForAddress(ata, { limit: 100, commitment: 'confirmed', ...(before ? { before } : {}) });
    let reachedOld = false;
    for (const s of batch) {
      if (s.blockTime != null && s.blockTime * 1000 < earliest - 5 * 60_000) { reachedOld = true; continue; }
      sigs.push(s);
    }
    if (reachedOld || batch.length < 100) break;
    before = batch[batch.length - 1].signature;
  }

  let fetched = 0;
  let credited = 0;
  for (const s of sigs) {
    if (s.err) continue;
    const sigBlockMs = s.blockTime != null ? s.blockTime * 1000 : null;
    if (sigBlockMs !== null && sigBlockMs < earliest - 5 * 60_000) continue;

    let entry = sigMemo.get(s.signature);
    if (entry === undefined) {
      if (fetched >= SOL_TX_BATCH) continue;
      const used = await dbGet('SELECT id FROM orders WHERE tx_hash = ? LIMIT 1', s.signature);
      if (used) { sigMemo.set(s.signature, null); continue; }
      fetched++;
      let tx;
      try {
        tx = await getSolanaTx(conn, s.signature);
      } catch { continue; } // RPC hiccup: try again next scan
      if (!tx) continue; // not available yet
      if (tx.meta?.err) { sigMemo.set(s.signature, null); continue; }
      const t = parseSolanaTransfers(tx, destAta);
      const blockMs = sigBlockMs ?? (tx.blockTime != null ? tx.blockTime * 1000 : null);
      entry = t.paid > 0n ? { paid: t.paid.toString(), from: t.from, blockMs } : null;
      sigMemo.set(s.signature, entry);
      if (sigMemo.size > 600) {
        let n = 200;
        for (const k of sigMemo.keys()) { sigMemo.delete(k); if (--n <= 0) break; }
      }
    }
    if (!entry) continue;

    const match = targets.find((o) => !o._matched && String(o.price_micros) === entry.paid
      && (entry.blockMs === null || entry.blockMs >= o.created_at - 5 * 60_000));
    if (!match) continue;
    const already = await dbGet('SELECT id FROM orders WHERE tx_hash = ? AND id != ? LIMIT 1', s.signature, match.id);
    if (already) continue;
    try {
      await creditOrder(match, s.signature, entry.from, 'solana');
      match._matched = true;
      credited++;
    } catch { /* duplicate tx hash race or transient DB error: retry next scan */ }
  }
  return credited;
}
