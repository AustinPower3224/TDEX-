import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { dbGet, dbAll, dbRun, now } from './db.js';
import { config, chainById, USDC } from './config.js';
import { checkToken } from './market.js';
import { sameWallet } from './auth.js';
import { buildPayment, verifyPayment, creditOrder, syncSolanaPayments } from './payments.js';

const bad = (status, error) => Object.assign(new Error(error), { status });
const orderId = () => crypto.randomUUID();
const refCode = () => crypto.randomBytes(4).toString('hex').toUpperCase();
const PUBLIC_STATUSES = ['planning', 'review', 'approved', 'started', 'live', 'done'];

/** Where to send USDC for this order (shown on the checkout page, no connected wallet needed). */
const payInfo = (o) => {
  const chain = o.payment_chain || (config.treasurySol ? 'solana' : config.treasuryEvm ? 'base' : '');
  if (chain === 'solana' && config.treasurySol) {
    return {
      chain: 'solana', network: 'Solana', coin: 'USDC', address: config.treasurySol, mint: USDC.solana,
      amount: o.price_micros / 1e6, amountMicros: o.price_micros, qr: `/api/orders/${o.id}/qr.svg`,
      explorer: 'https://solscan.io',
    };
  }
  if (chain === 'base' && config.treasuryEvm) {
    return {
      chain: 'base', network: 'Base', coin: 'USDC', address: config.treasuryEvm, token: USDC.base,
      amount: o.price_micros / 1e6, amountMicros: o.price_micros, explorer: 'https://basescan.org',
    };
  }
  return null;
};

const publicOrder = (o) => ({
  id: o.id, ref: o.ref, kind: o.kind, chain: o.chain, tokenAddress: o.token_address,
  symbol: o.symbol, name: o.name,
  wallet: o.wallet_kind === 'guest' ? 'guest' : `${o.wallet_kind}:${o.wallet_address}`,
  price: o.price_micros / 1e6, adBudget: o.ad_budget_micros / 1e6,
  status: o.status, details: JSON.parse(o.details || '{}'), paymentChain: o.payment_chain,
  txHash: o.tx_hash, paidAt: o.paid_at, expiresAt: o.expires_at || null, note: o.note, createdAt: o.created_at,
  impressions: Number(o.impressions) || 0, clicks: Number(o.clicks) || 0,
  pay: o.status === 'awaiting_payment' && !o.tx_hash ? payInfo(o) : null,
});

// Guest orders have no owner account: the unguessable order link is the capability.
const canManage = (o, user) => o.wallet_kind === 'guest' || sameWallet(o.wallet_kind, o.wallet_address, user);

const MIME = {
  'image/png': { ext: 'png', check: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  'image/jpeg': { ext: 'jpg', check: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: 'webp', check: (b) => b.length > 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
};

export function registerOrders(app) {
  const requireUser = (req) => {
    if (!req.user) throw bad(401, 'Log in with your wallet first.');
    return req.user;
  };

  app.post('/api/orders', async (req) => {
    // No login required: guests get a direct-to-treasury checkout. Logged-in wallets keep an account link.
    const user = req.user || null;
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

    // boosts are available for any coin that already has a paid listing (from any wallet or guest order)
    if (kind === 'boost') {
      const listed = await dbGet(`SELECT id FROM orders WHERE kind = 'info' AND chain = ? AND lower(token_address) = lower(?)
        AND paid_at IS NOT NULL AND status IN ('approved','started','live','done') LIMIT 1`,
      chain.id, check.pool.base.address);
      if (!listed) throw bad(400, 'Boosts are available for coins that already have a paid listing.');
    }

    let usd;
    if (kind === 'info') usd = config.prices.info;
    else {
      usd = Number(body.amount);
      if (!config.prices.boosts.includes(usd)) throw bad(400, 'Invalid boost size.');
    }

    const available = [
      ...(config.treasurySol ? ['solana'] : []),
      ...(config.treasuryEvm ? ['base'] : []),
    ];
    const reqNet = body.network === 'solana' || body.network === 'base' ? body.network : null;
    const payChain = reqNet && available.includes(reqNet) ? reqNet : available[0] || null;

    // random micro-USDC offset makes every payment amount unique (retry on collision with open orders)
    let priceMicros = 0;
    for (let i = 0; i < 20; i++) {
      const offset = crypto.randomInt(100, 9999);
      priceMicros = Math.round(usd * 1_000_000) + offset;
      const clash = await dbGet(`SELECT id FROM orders WHERE price_micros = ? AND status = 'awaiting_payment' LIMIT 1`, priceMicros);
      if (!clash) break;
    }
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
    const walletKind = user ? user.kind : 'guest';
    const walletAddress = user ? user.address : '';
    await dbRun(`INSERT INTO orders (id, ref, kind, chain, token_address, symbol, name, wallet_kind, wallet_address,
      price_micros, ad_budget_micros, status, details, payment_chain, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_payment', ?, ?, ?, ?)`,
    id, ref, kind, chain.id, check.pool.base.address || address, check.pool.base.symbol, check.pool.base.name,
    walletKind, walletAddress, priceMicros, adBudget, JSON.stringify(details), payChain, ts, ts);

    return publicOrder(await dbGet('SELECT * FROM orders WHERE id = ?', id));
  });

  app.get('/api/orders', async (req) => {
    const user = requireUser(req);
    const rows = await dbAll('SELECT * FROM orders WHERE wallet_kind = ? AND wallet_address = ? ORDER BY created_at DESC',
      user.kind, user.address);
    return rows.map(publicOrder);
  });

  app.get('/api/orders/:id', async (req) => {
    const o = await dbGet('SELECT * FROM orders WHERE id = ?', req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    return publicOrder(o);
  });

  // Polled by the checkout page: looks for an incoming USDC transfer matching this order.
  app.post('/api/orders/:id/check', async (req) => {
    const o = await dbGet('SELECT * FROM orders WHERE id = ?', req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    if (o.status === 'awaiting_payment' && !o.tx_hash) {
      try { await syncSolanaPayments(); }
      catch (e) { req.log.warn({ err: e }, 'Solana payment scan failed'); }
    }
    return publicOrder(await dbGet('SELECT * FROM orders WHERE id = ?', o.id));
  });

  // Solana Pay QR code for the exact amount due, so mobile wallets can scan and pay.
  app.get('/api/orders/:id/qr.svg', async (req, reply) => {
    const o = await dbGet('SELECT * FROM orders WHERE id = ?', req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    if (o.status !== 'awaiting_payment' || o.tx_hash || !config.treasurySol) throw bad(409, 'No payment address for this order.');
    const chain = o.payment_chain || 'solana';
    if (chain !== 'solana') throw bad(409, 'QR code is only available for Solana payments.');
    const amount = (o.price_micros / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
    const uri = `solana:${config.treasurySol}?amount=${amount}&spl-token=${USDC.solana}&label=${encodeURIComponent(config.siteName)}`;
    const svg = await QRCode.toString(uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, width: 240 });
    return reply
      .header('content-type', 'image/svg+xml; charset=utf-8')
      .header('cache-control', 'private, max-age=300')
      .send(svg);
  });

  app.post('/api/orders/:id/pay', async (req) => {
    const user = requireUser(req);
    const o = await dbGet('SELECT * FROM orders WHERE id = ?', req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    if (!sameWallet(o.wallet_kind, o.wallet_address, user)) throw bad(403, 'This order belongs to another wallet.');
    if (o.status !== 'awaiting_payment') throw bad(409, 'This order is not awaiting payment.');
    if (o.tx_hash) throw bad(409, 'Payment already sent for this order.');
    const tx = await buildPayment(o, o.wallet_kind);
    await dbRun('UPDATE orders SET payment_chain = ?, updated_at = ? WHERE id = ?', tx.chain, now(), o.id);
    return tx;
  });

  app.post('/api/orders/:id/sent', async (req, reply) => {
    const o = await dbGet('SELECT * FROM orders WHERE id = ?', req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    if (!canManage(o, req.user)) throw bad(403, 'This order belongs to another wallet.');
    if (o.status !== 'awaiting_payment') return publicOrder(o);
    const txHash = String(req.body?.tx || '').trim();
    if (!txHash) throw bad(400, 'Missing transaction ID.');
    const used = await dbGet('SELECT id FROM orders WHERE tx_hash = ? AND id != ?', txHash, o.id);
    if (used) throw bad(409, 'That transaction was already used for another order.');

    let verified;
    try {
      verified = await verifyPayment(o, txHash);
    } catch (e) {
      // "not found yet" / temporary RPC issues should be retried by the client; mismatches are final
      const retry = /not found yet|try again in a moment/i.test(e.message);
      return reply.code(retry ? 409 : 400).send({ error: e.message, retry });
    }

    const updated = await creditOrder(o, txHash, verified.from, verified.chain);
    return { ...publicOrder(updated), txHash };
  });

  app.post('/api/orders/:id/edit', async (req) => {
    const o = await dbGet('SELECT * FROM orders WHERE id = ?', req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    if (!canManage(o, req.user)) throw bad(403, 'Not your order.');
    if (o.kind !== 'info' || !PUBLIC_STATUSES.includes(o.status)) throw bad(409, 'This order cannot be edited.');
    const body = req.body || {};
    const next = {
      ...JSON.parse(o.details || '{}'),
      description: String(body.description ?? '').slice(0, 1000),
      website: String(body.website ?? '').slice(0, 300),
      twitter: String(body.twitter ?? '').slice(0, 300),
      telegram: String(body.telegram ?? '').slice(0, 300),
    };
    await dbRun('UPDATE orders SET details = ?, updated_at = ? WHERE id = ?', JSON.stringify(next), now(), o.id);
    return publicOrder(await dbGet('SELECT * FROM orders WHERE id = ?', o.id));
  });

  app.post('/api/orders/:id/images/:kind', { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
    const kind = req.params.kind;
    if (kind !== 'logo' && kind !== 'banner') throw bad(400, 'Unknown image kind.');
    const o = await dbGet('SELECT * FROM orders WHERE id = ?', req.params.id);
    if (!o) throw bad(404, 'Order not found.');
    if (!canManage(o, req.user)) throw bad(403, 'This order belongs to another wallet.');
    if (o.kind !== 'info') throw bad(400, 'Images are only for coin info orders.');
    if (o.status === 'rejected' || o.status === 'refunded') throw bad(409, 'This order is closed.');
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const mime = MIME[type];
    if (!mime) throw bad(415, 'Image must be PNG, JPEG or WebP.');
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) throw bad(400, 'Empty image.');
    if (buf.length > config.maxUploadBytes[kind]) throw bad(413, `Image is too large (max ${Math.round(config.maxUploadBytes[kind] / 1024 / 1024)} MB).`);
    if (!mime.check(buf)) throw bad(415, 'File content does not match its type.');

    const name = `${kind}-${crypto.randomBytes(10).toString('hex')}.${mime.ext}`;
    await dbRun('INSERT OR REPLACE INTO uploads (name, content_type, bytes, created_at) VALUES (?, ?, ?, ?)',
      name, type, new Uint8Array(buf), now());
    const details = JSON.parse(o.details || '{}');
    details[kind] = `/uploads/${name}`;
    await dbRun('UPDATE orders SET details = ?, updated_at = ? WHERE id = ?', JSON.stringify(details), now(), o.id);
    return { url: details[kind] };
  });

  app.get('/api/account', async (req) => {
    const user = requireUser(req);
    const rows = await dbAll('SELECT * FROM orders WHERE wallet_kind = ? AND wallet_address = ? ORDER BY created_at DESC',
      user.kind, user.address);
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
    const rows = await dbAll('SELECT * FROM orders ORDER BY created_at DESC LIMIT 200');
    return rows.map(publicOrder);
  });

  app.post('/api/admin/orders/:id/:action', async (req) => {
    requireAdmin(req);
    const { id, action } = req.params;
    const o = await dbGet('SELECT * FROM orders WHERE id = ?', id);
    if (!o) throw bad(404, 'Order not found.');
    const note = String(req.body?.note || '').slice(0, 300);
    // Boosts run for BOOST_DAYS and can be ended early from the admin. Listings themselves are never removed.
    if (action === 'endboost') {
      if (o.kind !== 'boost' || !o.paid_at) throw bad(409, 'Only paid boosts can be ended.');
      if (o.expires_at && o.expires_at <= now()) throw bad(409, 'This boost has already ended.');
      await dbRun('UPDATE orders SET expires_at = ?, note = ?, updated_at = ? WHERE id = ?', now(), note || o.note, now(), id);
      return publicOrder(await dbGet('SELECT * FROM orders WHERE id = ?', id));
    }
    const from = o.status;
    let next;
    if (action === 'approve') next = (from === 'planning' || from === 'review') ? 'approved' : null;
    else if (action === 'start') next = from === 'approved' ? 'live' : null;
    else if (action === 'finish') next = ['approved', 'started', 'live'].includes(from) ? 'done' : null;
    else if (action === 'reject') next = ['awaiting_payment', 'planning', 'review'].includes(from) ? 'rejected' : null;
    else if (action === 'refund') next = ['rejected', 'planning', 'review', 'approved'].includes(from) ? 'refunded' : null;
    else throw bad(400, 'Unknown action.');
    if (!next) throw bad(409, `Cannot ${action} an order in status ${from}.`);
    await dbRun('UPDATE orders SET status = ?, note = ?, updated_at = ? WHERE id = ?', next, note || o.note, now(), id);
    return publicOrder(await dbGet('SELECT * FROM orders WHERE id = ?', id));
  });
}

export function registerPublicApi(app) {
  app.get('/api/v1/paid/:chain/:addresses', async (req, reply) => {
    const chain = chainById(req.params.chain);
    if (!chain) return reply.code(400).send({ error: 'Unsupported chain.' });
    const list = String(req.params.addresses).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 30);
    const out = [];
    for (const addr of list) {
      const orders = await dbAll('SELECT * FROM orders WHERE chain = ? AND lower(token_address) = ?', chain.id, addr);
      const publicPaid = orders.filter((o) => PUBLIC_STATUSES.includes(o.status));
      const info = publicPaid.find((o) => o.kind === 'info');
      const ts = Date.now();
      const activeBoosts = publicPaid.filter((o) => o.kind === 'boost' && (!o.expires_at || o.expires_at > ts));
      out.push({
        chainId: chain.id,
        tokenAddress: addr,
        paid: Boolean(info),
        paidAt: info ? info.paid_at : null,
        permanent: Boolean(info),
        listingUpdatedAt: info ? info.updated_at : null,
        boosts: activeBoosts.reduce((s, o) => s + o.price_micros / 1e6, 0),
        orders: publicPaid.map((o) => ({
          type: o.kind === 'info' ? 'tokenInfo' : 'boost', status: o.status,
          amount: o.price_micros / 1e6, paymentTimestamp: o.paid_at, expiresAt: o.expires_at || null,
        })),
      });
    }
    return out;
  });
}
