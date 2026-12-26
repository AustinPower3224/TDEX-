import crypto from 'node:crypto';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { verifyMessage, getAddress } from 'viem';
import { db, now } from './db.js';
import { config } from './config.js';

const NONCE_TTL = 5 * 60_000;
const SESSION_TTL = 30 * 24 * 60 * 60_000;

const randomId = (bytes = 24) => crypto.randomBytes(bytes).toString('hex');

function cleanAddress(kind, address) {
  if (typeof address !== 'string' || !address.trim()) throw new Error('Missing wallet address.');
  const a = address.trim();
  if (kind === 'evm') {
    if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error('That is not an EVM address.');
    return getAddress(a);
  }
  if (kind === 'solana') {
    try {
      const bytes = bs58.decode(a);
      if (bytes.length !== 32) throw new Error();
      return a;
    } catch {
      throw new Error('That is not a Solana address.');
    }
  }
  throw new Error('Unknown wallet kind.');
}

function buildMessage(kind, address, nonce) {
  return [
    `${config.siteName} login`,
    '',
    `Wallet: ${address}`,
    `Network: ${kind === 'evm' ? 'Base / EVM' : 'Solana'}`,
    `Nonce: ${nonce}`,
    '',
    'Signing this message is free and moves no money.',
  ].join('\n');
}

function verifySignature(kind, address, message, signature) {
  const text = new TextEncoder().encode(message);
  if (kind === 'evm') {
    return verifyMessage({ address, message, signature });
  }
  try {
    const sig = Uint8Array.from(Buffer.from(signature, 'base64'));
    const pub = bs58.decode(address);
    return nacl.sign.detached.verify(text, sig, pub);
  } catch {
    return false;
  }
}

export function registerAuth(app) {
  app.post('/api/login/start', async (req, reply) => {
    const { kind, address } = req.body || {};
    let who;
    try {
      who = cleanAddress(kind, address);
    } catch (e) {
      return reply.code(400).send({ error: e.message });
    }
    const nonce = randomId(16);
    const message = buildMessage(kind, who, nonce);
    db.prepare('INSERT INTO nonces (nonce, kind, address, message, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(nonce, kind, who, message, now() + NONCE_TTL);
    return { nonce, message };
  });

  app.post('/api/login', async (req, reply) => {
    const { nonce, signature } = req.body || {};
    if (!nonce || !signature) return reply.code(400).send({ error: 'Missing nonce or signature.' });
    const row = db.prepare('SELECT * FROM nonces WHERE nonce = ?').get(nonce);
    if (!row || row.expires_at < now()) return reply.code(400).send({ error: 'Login expired. Try again.' });
    db.prepare('DELETE FROM nonces WHERE nonce = ?').run(nonce);
    let ok = false;
    try {
      ok = verifySignature(row.kind, row.address, row.message, signature);
    } catch {
      ok = false;
    }
    if (!ok) return reply.code(401).send({ error: 'Signature could not be verified.' });

    const sid = randomId(32);
    db.prepare('INSERT INTO sessions (sid, kind, address, created_at) VALUES (?, ?, ?, ?)')
      .run(sid, row.kind, row.address, now());
    reply.setCookie('sid', sid, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: SESSION_TTL / 1000,
    });
    return { me: { kind: row.kind, address: row.address } };
  });

  app.post('/api/logout', async (req, reply) => {
    const sid = req.cookies?.sid;
    if (sid) db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
    reply.clearCookie('sid', { path: '/' });
    return { ok: true };
  });

  app.get('/api/me', async (req) => ({ me: req.user ? pickMe(req.user) : null }));
}

export const pickMe = (u) => ({ kind: u.kind, address: u.address });

/** Fastify hook: attaches req.user when a valid session cookie is present. */
export async function attachUser(req) {
  const sid = req.cookies?.sid;
  if (!sid) return;
  const s = db.prepare('SELECT kind, address, created_at FROM sessions WHERE sid = ?').get(sid);
  if (!s || s.created_at + SESSION_TTL < now()) return;
  req.user = { kind: s.kind, address: s.address };
}

export const sameWallet = (walletKind, walletAddress, user) =>
  Boolean(user) && user.kind === walletKind && user.address.toLowerCase() === walletAddress?.toLowerCase();
