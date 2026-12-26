import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, dataDir, now } from './db.js';
import { config, chainById } from './config.js';
import { checkToken } from './market.js';
import { sameWallet } from './auth.js';
import { buildPayment, verifyPayment } from './payments.js';

const bad = (status, error) => Object.assign(new Error(error), { status });
const orderId = () => crypto.randomUUID();
const refCode = () => crypto.randomBytes(4).toString('hex').toUpperCase();
const PUBLIC_STATUSES = ['planning', 'review', 'approved', 'started', 'live', 'done'];

const publicOrder = (o) => ({
  id: o.id, ref: o.ref, kind: o.kind, chain: o.chain, tokenAddress: o.token_address,
  symbol: o.symbol, name: o.name, wallet: `${o.wallet_kind}:${o.wallet_address}`,
  price: o.price_micros / 1e6, adBudget: o.ad_budget_micros / 1e6,
  status: o.status, details: JSON.parse(o.details || '{}'), paymentChain: o.payment_chain,
  txHash: o.tx_hash, paidAt: o.paid_at, note: o.note, createdAt: o.created_at,
});

export function registerOrders(app) {
  const requireUser = (req) => {
    if (!req.user) throw bad(401, 'Log in with your wallet first.');
    return req.user;
  };

  app.post('/api/orders', async (req) => {
    const user = requireUser(req);
    const body = req.body || {};
    const kind = body.kind === 'boost' ? 'boost' : body.kind === 'info' ? 'info' : null;
    if (!kind) throw bad(400, 'Unknown order kind.');
    const chain = chainById(body.chain);
    if (!chain) throw bad(400, 'Unsupported chain.');
    const address = String(body.address || '').trim();
    if (!address) throw bad(400, 'Missing coin address.');

    const check = await checkToken(chain.id, address);
    if (!check.ok) throw bad(400, check.reason);
    if (body.telegram && !/^https:\/\/t\.me\/[a-zA-Z0-9_+/]+$/.test(body.telegram)) {
      throw bad(400, 'Telegram link must start with https://t.me/.');
    }

    // boosts only for coins that already have a paid listing by this wallet
    if (kind === 'boost') {
      const listed = db.prepare(`SELECT 1 FROM orders WHERE kind = 'info' AND wallet_kind = ? AND wallet_address = ?
        AND chain = ? AND lower(token_address) = lower(?) AND status NOT IN ('awaiting_payment','rejected','refunded','refund_requested') LIMIT 1`)
        .get(user.kind, user.address, chain.id, address);
      if (!listed) throw bad(400, 'Boosts are for coins that already paid for a listing.');
    }

    let usd;
    if (kind === 'info') usd = config.prices.info;
    else {
      usd = Number(body.amount);
      if (!config.prices.boosts.includes(usd)) throw bad(400, 'Invalid boost size.');
    }

    // random micro-USDC offset makes every payment amount unique
    const offset = crypto.randomInt(100, 9999);
    const priceMicros = usd * 1_000_000 + offset;
    const adBudget = Math.floor(priceMicros * (100 - config.cutPercent) / 100);

    const details = kind === 'info'
      ? {
          description: String(body.description || '').slice(0, 1000),
          website: String(body.website || '').slice(0, 300),
          twitter: String(body.twitter || '').slice(0, 300),
          telegram: String(body.telegram || '').slice(0, 300),
        }
      : { telegram: String(body.telegram || '') };

    const id = orderId(), ref = refCode(), ts = now();
    db.prepare(`INSERT INTO orders (id, ref, kind, chain, token_address, symbol, name, wallet_kind, wallet_address,
      price_micros, ad_budget_micros, status, details, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_payment', ?, ?, ?)`)
      .run(id, ref, kind, chain.id, check.pool.base.address || address, check.pool.base.symbol, check.pool.base.name,
        user.kind, user.address, priceMicros, adBudget, JSON.stringify(details), ts, ts);

    return publicOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
  });

  app.get('/api/orders', async (req) => {
    const user = requireUser(req);
    const rows = db.prepare('SELECT * FROM orders WHERE wallet_kind = ? AND wallet_address = ? ORDER BY created_at DESC')
      .all(user.kind, user.address);
    return rows.map(publicOrder);
  });

  app.get('/api/orders/:id', async (req) => {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    return publicOrder(o);
  });

  app.post('/api/orders/:id/pay', async (req) => {
    const user = requireUser(req);
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    if (!sameWallet(o.wallet_kind, o.wallet_address, user)) throw bad(403, 'This order belongs to another wallet.');
    if (o.status !== 'awaiting_payment') throw bad(409, 'This order is not awaiting payment.');
    if (o.tx_hash) throw bad(409, 'Payment already sent for this order.');
    const tx = await buildPayment(o, o.wallet_kind);
    db.prepare('UPDATE orders SET payment_chain = ?, updated_at = ? WHERE id = ?').run(tx.chain, now(), o.id);
    return tx;
  });

  app.post('/api/orders/:id/sent', async (req, reply) => {
    const user = requireUser(req);
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    if (!sameWallet(o.wallet_kind, o.wallet_address, user)) throw bad(403, 'This order belongs to another wallet.');
    if (o.status !== 'awaiting_payment') return publicOrder(o);
    const txHash = String(req.body?.tx || '').trim();
    if (!txHash) throw bad(400, 'Missing transaction ID.');
    const used = db.prepare('SELECT id FROM orders WHERE tx_hash = ? AND id != ?').get(txHash, o.id);
    if (used) throw bad(409, 'That transaction was already used for another order.');

    let verified;
    try {
      verified = await verifyPayment(o, txHash);
    } catch (e) {
      // "not found yet" should be retried by the client; mismatches are final
      const retry = /not found yet/i.test(e.message);
      return reply.code(retry ? 409 : 400).send({ error: e.message, retry });
    }

    const ts = now();
    db.prepare(`UPDATE orders SET status = 'planning', tx_hash = ?, tx_from = ?, paid_at = ?, updated_at = ? WHERE id = ?`)
      .run(txHash, verified.from, ts, ts, o.id);
    return { ...publicOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id)), txHash };
  });

  app.post('/api/orders/:id/edit', async (req) => {
    const user = requireUser(req);
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!o || !sameWallet(o.wallet_kind, o.wallet_address, user)) throw bad(403, 'Not your order.');
    if (o.kind !== 'info' || !PUBLIC_STATUSES.includes(o.status)) throw bad(409, 'This order cannot be edited.');
    const body = req.body || {};
    const next = {
      ...JSON.parse(o.details || '{}'),
      description: String(body.description ?? '').slice(0, 1000),
      website: String(body.website ?? '').slice(0, 300),
      twitter: String(body.twitter ?? '').slice(0, 300),
      telegram: String(body.telegram ?? '').slice(0, 300),
    };
    db.prepare('UPDATE orders SET details = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), now(), o.id);
    return publicOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id));
  });

  const uploadsDir = path.join(dataDir, 'uploads');
  const MAGIC = {
    'image/png': (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
    'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    'image/webp': (b) => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP',
  };
  const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

  app.post('/api/orders/:id/images/:kind', { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const user = requireUser(req);
    const kind = req.params.kind;
    if (kind !== 'logo' && kind !== 'banner') throw bad(400, 'Unknown image kind.');
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    if (!sameWallet(o.wallet_kind, o.wallet_address, user)) throw bad(403, 'This order belongs to another wallet.');
    if (o.kind !== 'info') throw bad(400, 'Images are only for coin info orders.');
    if (o.status === 'rejected' || o.status === 'refunded') throw bad(409, 'This order is closed.');
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const check = MAGIC[type];
    if (!check) throw bad(415, 'Image must be PNG, JPEG or WebP.');
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad(400, 'Empty image.');
    if (buf.length > config.maxUploadBytes[kind]) throw bad(413, `Image is too large (max ${Math.round(config.maxUploadBytes[kind] / 1024 / 1024)} MB).`);
    if (!check(buf)) throw bad(415, 'File content does not match its type.');
    fs.mkdirSync(uploadsDir, { recursive: true });
    const name = `${kind}-${crypto.randomBytes(10).toString('hex')}.${EXT[type]}`;
    fs.writeFileSync(path.join(uploadsDir, name), buf);
    const details = JSON.parse(o.details || '{}');
    details[kind] = `/uploads/${name}`;
    db.prepare('UPDATE orders SET details = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(details), now(), o.id);
    return { url: details[kind] };
  });

  app.get('/api/account', async (req) => {
    const user = requireUser(req);
    const rows = db.prepare('SELECT * FROM orders WHERE wallet_kind = ? AND wallet_address = ? ORDER BY created_at DESC')
      .all(user.kind, user.address);
    return rows.map(publicOrder);
  });
}

export function registerAdmin(app) {
  const requireAdmin = (req) => {
    const key = req.headers['x-admin-key'];
    if (!config.adminKey || key !== config.adminKey) throw bad(403, 'Admin key required.');
  };

  app.get('/api/admin/orders', async (req) => {
    requireAdmin(req);
    const rows = db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 200').all();
    return rows.map(publicOrder);
  });

  app.post('/api/admin/orders/:id/:action', async (req) => {
    requireAdmin(req);
    const { id, action } = req.params;
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    if (!o) throw bad(404, 'Order not found.');
    const note = String(req.body?.note || '').slice(0, 300);
    const from = o.status;
    let next;
    if (action === 'approve') next = (from === 'planning' || from === 'review') ? 'approved' : null;
    else if (action === 'start') next = from === 'approved' ? 'live' : null;
    else if (action === 'finish') next = ['approved', 'started', 'live'].includes(from) ? 'done' : null;
    else if (action === 'reject') next = ['awaiting_payment', 'planning', 'review'].includes(from) ? 'rejected' : null;
    else if (action === 'refund') next = ['rejected', 'planning', 'review', 'approved'].includes(from) ? 'refunded' : null;
    else throw bad(400, 'Unknown action.');
    if (!next) throw bad(409, `Cannot ${action} an order in status ${from}.`);
    db.prepare('UPDATE orders SET status = ?, note = ?, updated_at = ? WHERE id = ?').run(next, note || o.note, now(), id);
    return publicOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
  });
}

export function registerPublicApi(app) {
  app.get('/api/v1/paid/:chain/:addresses', async (req, reply) => {
    const chain = chainById(req.params.chain);
    if (!chain) return reply.code(400).send({ error: 'Unsupported chain.' });
    const list = String(req.params.addresses).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 30);
    return list.map((addr) => {
      const orders = db.prepare(`SELECT * FROM orders WHERE chain = ? AND lower(token_address) = ?`).all(chain.id, addr);
      const paid = orders.filter((o) => o.paid_at && !['rejected', 'refunded'].includes(o.status));
      const publicPaid = orders.filter((o) => PUBLIC_STATUSES.includes(o.status));
      const info = publicPaid.find((o) => o.kind === 'info');
      return {
        chainId: chain.id,
        tokenAddress: addr,
        paid: Boolean(info),
        paidAt: info ? info.paid_at : null,
        boosts: publicPaid.filter((o) => o.kind === 'boost').reduce((s, o) => s + o.price_micros / 1e6, 0),
        orders: publicPaid.map((o) => ({
          type: o.kind === 'info' ? 'tokenInfo' : 'boost', status: o.status,
          amount: o.price_micros / 1e6, paymentTimestamp: o.paid_at,
        })),
      };
    });
  });
}
