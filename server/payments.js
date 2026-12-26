import {
  createPublicClient, http, encodeFunctionData, parseAbi, decodeEventLog, getAddress,
} from 'viem';
import { base } from 'viem/chains';
import { Connection, PublicKey, Transaction, ComputeBudgetProgram } from '@solana/web3.js';
import {
  getAssociatedTokenAddressSync, createTransferInstruction, createAssociatedTokenAccountIdempotentInstruction, TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { config, USDC } from './config.js';

const ERC20_ABI = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

const baseClient = () => createPublicClient({ chain: base, transport: http(config.baseRpc) });
const solConnection = () => new Connection(config.solanaRpc, 'confirmed');

/** Build the USDC payment transaction for an order. Server-side only. */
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

/** Confirm on-chain that `txHash` paid this order exactly. Throws on mismatch. */
export async function verifyPayment(order, txHash) {
  if (order.payment_chain === 'base') return verifyBase(order, txHash);
  if (order.payment_chain === 'solana') return verifySolana(order, txHash);
  throw new Error('Unknown payment chain.');
}

async function verifyBase(order, txHash) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new Error('Invalid transaction hash.');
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
  if (tx.from.toLowerCase() !== order.wallet_address.toLowerCase()) throw new Error('Payment came from another wallet.');
  return { chain: 'base', from: tx.from, paid: paid.toString() };
}

async function verifySolana(order, txHash) {
  const conn = solConnection();
  let tx;
  try {
    tx = await conn.getParsedTransaction(txHash, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
  } catch {
    throw new Error('Transaction not found yet. Wait a moment and reload.');
  }
  if (!tx) throw new Error('Transaction not found yet. Wait a moment and reload.');
  if (tx.meta?.err) throw new Error('Transaction failed on-chain.');
  const treasury = new PublicKey(config.treasurySol);
  const mint = new PublicKey(USDC.solana);
  const dest = getAssociatedTokenAddressSync(mint, treasury).toBase58();
  const source = getAssociatedTokenAddressSync(mint, new PublicKey(order.wallet_address)).toBase58();

  let paid = 0n;
  for (const ix of tx.transaction.message.instructions) {
    if (ix.program !== 'spl-token' || !ix.parsed) continue;
    const { type, info } = ix.parsed;
    if ((type === 'transfer' || type === 'transferChecked')
      && info.destination === dest && info.source === source) {
      paid += BigInt(info.amount ?? info.tokenAmount?.amount ?? 0);
    }
  }
  if (paid !== BigInt(order.price_micros)) throw new Error('Payment amount does not match the order.');
  return { chain: 'solana', from: order.wallet_address, paid: paid.toString() };
}
