import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient } from '@libsql/client';
import { config } from './config.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const dataDir = config.dataDir || path.join(dir, 'data');

// Production: Turso (remote libSQL). Local dev: a SQLite file in ./data.
const remoteUrl = process.env.TURSO_DATABASE_URL || '';
export const usingTurso = Boolean(remoteUrl);
let url;
if (remoteUrl) {
  url = remoteUrl;
} else {
  fs.mkdirSync(dataDir, { recursive: true });
  url = pathToFileURL(path.join(dataDir, 'tdex.db')).href;
}

export const db = createClient({ url, authToken: process.env.TURSO_AUTH_TOKEN || undefined });

const toObj = (columns, row) => {
  const o = {};
  for (let i = 0; i < columns.length; i++) o[columns[i]] = row[i];
  return o;
};

export async function dbGet(sql, ...args) {
  const res = await db.execute({ sql, args });
  return res.rows.length ? toObj(res.columns, res.rows[0]) : null;
}

export async function dbAll(sql, ...args) {
  const res = await db.execute({ sql, args });
  return res.rows.map((r) => toObj(res.columns, r));
}

export async function dbRun(sql, ...args) {
  return db.execute({ sql, args });
}

export const now = () => Date.now();

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS nonces (
    nonce TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    address TEXT NOT NULL,
    message TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    address TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    ref TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    chain TEXT NOT NULL,
    token_address TEXT NOT NULL,
    symbol TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    wallet_kind TEXT NOT NULL,
    wallet_address TEXT NOT NULL,
    price_micros INTEGER NOT NULL,
    ad_budget_micros INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'awaiting_payment',
    details TEXT NOT NULL DEFAULT '{}',
    payment_chain TEXT,
    tx_hash TEXT UNIQUE,
    tx_from TEXT,
    paid_at INTEGER,
    note TEXT,
    impressions INTEGER NOT NULL DEFAULT 0,
    clicks INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_orders_wallet ON orders(wallet_kind, wallet_address)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_token ON orders(chain, token_address)`,
  `CREATE TABLE IF NOT EXISTS community_requests (
    id TEXT PRIMARY KEY,
    chain TEXT NOT NULL,
    token_address TEXT NOT NULL,
    symbol TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'takeover',
    status TEXT NOT NULL DEFAULT 'pending',
    details TEXT NOT NULL DEFAULT '{}',
    note TEXT,
    ip_hash TEXT,
    created_at INTEGER NOT NULL,
    reviewed_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_community_token ON community_requests(chain, token_address)`,
  `CREATE TABLE IF NOT EXISTS uploads (
    name TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    bytes BLOB NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS market_cache (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    stored_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS launch_batches (
    id TEXT PRIMARY KEY,
    wallet_address TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft',
    fee_eur REAL NOT NULL,
    fee_eur_total REAL NOT NULL,
    sol_eur REAL NOT NULL,
    commission_lamports INTEGER NOT NULL,
    pay_tx TEXT UNIQUE,
    created_at INTEGER NOT NULL,
    paid_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS launches (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    wallet_address TEXT NOT NULL,
    mint TEXT NOT NULL UNIQUE,
    mint_secret TEXT,
    name TEXT NOT NULL,
    symbol TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    image_name TEXT,
    website TEXT NOT NULL DEFAULT '',
    twitter TEXT NOT NULL DEFAULT '',
    telegram TEXT NOT NULL DEFAULT '',
    dev_buy_lamports INTEGER NOT NULL DEFAULT 0,
    commission_lamports INTEGER NOT NULL,
    commission_eur REAL NOT NULL,
    sol_eur REAL NOT NULL,
    pay_tx TEXT UNIQUE,
    create_tx TEXT UNIQUE,
    batch_id TEXT,
    batch_index INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'draft',
    error TEXT,
    created_at INTEGER NOT NULL,
    paid_at INTEGER,
    submitted_at INTEGER,
    confirmed_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_launches_status ON launches(status, created_at)`,
];

// Columns added after the first release; safe to run on every boot (errors ignored when they already exist).
const BOOST_MS = (Number(config.boostDays) || 7) * 24 * 60 * 60 * 1000;
const MIGRATIONS = [
  `ALTER TABLE orders ADD COLUMN impressions INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN clicks INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE orders ADD COLUMN expires_at INTEGER`,
  // boosts paid before expiry existed: they run for BOOST_DAYS from the payment date, then leave the Promoted strip
  `UPDATE orders SET expires_at = paid_at + ${BOOST_MS} WHERE kind = 'boost' AND paid_at IS NOT NULL AND expires_at IS NULL`,
  // batch launches (several coins paid with one commission transfer, created one by one)
  `ALTER TABLE launches ADD COLUMN batch_id TEXT`,
  `ALTER TABLE launches ADD COLUMN batch_index INTEGER NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS idx_launches_batch ON launches(batch_id, batch_index)`,
];

export async function initDb() {
  for (const sql of SCHEMA) await db.execute(sql);
  for (const sql of MIGRATIONS) {
    try { await db.execute(sql); } catch { /* column already exists */ }
  }
}
