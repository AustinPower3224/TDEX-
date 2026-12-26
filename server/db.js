import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const dataDir = config.dataDir || path.join(dir, 'data');
fs.mkdirSync(dataDir, { recursive: true });

export const db = new Database(path.join(dataDir, 'tdex.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS nonces (
  nonce TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  address TEXT NOT NULL,
  message TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  address TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  ref TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,              -- info | boost
  chain TEXT NOT NULL,             -- listing chain
  token_address TEXT NOT NULL,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  wallet_kind TEXT NOT NULL,       -- solana | evm
  wallet_address TEXT NOT NULL,
  price_micros INTEGER NOT NULL,   -- USDC amount in 6 decimals
  ad_budget_micros INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'awaiting_payment',
  details TEXT NOT NULL DEFAULT '{}',
  payment_chain TEXT,
  tx_hash TEXT UNIQUE,
  tx_from TEXT,
  paid_at INTEGER,
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_wallet ON orders(wallet_kind, wallet_address);
CREATE INDEX IF NOT EXISTS idx_orders_token ON orders(chain, token_address);
`);

export const now = () => Date.now();
