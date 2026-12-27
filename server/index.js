import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, chains } from './config.js';
import { registerAuth, attachUser } from './auth.js';
import { registerOrders, registerAdmin, registerPublicApi } from './orders.js';
import { syncSolanaPayments } from './payments.js';
import { searchPools, poolByAddress, poolForToken, poolsForToken, trades, tokenInfo, checkToken, networkOf, boards } from './market.js';
import { dbGet, dbAll, initDb, usingTurso } from './db.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, trustProxy: true });

await app.register(fastifyCookie);
app.addContentTypeParser(['image/png', 'image/jpeg', 'image/webp'], { parseAs: 'buffer' }, (req, body, done) => done(null, body));
await app.register(fastifyRateLimit, {
  max: 300,
  timeWindow: '1 minute',
  allowList: (req) => req.url.startsWith('/api/v1/paid/'),
});

const CSP = [
  "default-src 'self'",
  "img-src 'self' https: data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  'frame-src https://dexscreener.com',
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

app.addHook('onSend', async (req, reply, payload) => {
  reply.header('content-security-policy', CSP);
  reply.header('x-content-type-options', 'nosniff');
  reply.header('referrer-policy', 'strict-origin-when-cross-origin');
  return payload;
});
app.addHook('preHandler', attachUser);

app.setErrorHandler((err, req, reply) => {
  const status = err.statusCode || err.status || 500;
  if (status >= 500) req.log.error(err);
  reply.code(status >= 400 && status < 600 ? status : 500).send({ error: err.message || 'Something went wrong' });
});

// ---------- config ----------
app.get('/api/config', async () => ({
  site: config.siteName,
  chains: chains.map((c) => ({ id: c.id, name: c.name, pay: c.pay })),
  infoPrice: config.prices.info,
  boosts: config.prices.boosts,
  cut: config.cutPercent,
  paymentsEnabled: config.paymentsEnabled && (Boolean(config.treasuryEvm) || Boolean(config.treasurySol)),
  payNetworks: [
    ...(config.treasurySol ? ['solana'] : []),
    ...(config.treasuryEvm ? ['base'] : []),
  ],
  wallets: {
    evm: Boolean(config.treasuryEvm),
    solana: Boolean(config.treasurySol),
  },
  autoApprove: config.autoApprove,
}));

// ---------- market ----------
app.get('/api/search', async (req) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return { pools: [] };
  return { pools: await searchPools(q) };
});

app.get('/api/boards/:chain', async (req) => {
  const tab = ['trending', 'new', 'gainers', 'losers'].includes(req.query.tab) ? req.query.tab : 'trending';
  return { chain: req.params.chain, tab, pools: await boards(req.params.chain, tab) };
});

app.get('/api/promoted', async () => {
  const rows = await dbAll(`SELECT * FROM orders WHERE kind = 'info' AND paid_at IS NOT NULL
    AND status IN ('approved','started','live','done') ORDER BY created_at DESC LIMIT 12`);
  return rows.map((o) => {
    const d = JSON.parse(o.details || '{}');
    return {
      chain: o.chain, tokenAddress: o.token_address, symbol: o.symbol, name: o.name,
      logo: d.logo || null, description: d.description || '',
      pool: null,
    };
  });
});

app.get('/api/stats', async () => {
  const rows = await dbAll(`SELECT kind, price_micros, ad_budget_micros FROM orders
    WHERE paid_at IS NOT NULL AND status NOT IN ('rejected','refunded')`);
  const total = rows.reduce((s, o) => s + o.price_micros, 0) / 1e6;
  const ads = rows.reduce((s, o) => s + o.ad_budget_micros, 0) / 1e6;
  return {
    listings: rows.filter((o) => o.kind === 'info').length,
    boosts: rows.filter((o) => o.kind === 'boost').length,
    totalVolume: Math.round(total * 100) / 100,
    adBudget: Math.round(ads * 100) / 100,
    chains: chains.length,
    infoPrice: config.prices.info,
    cut: config.cutPercent,
  };
});

app.get('/api/tokens/:chain/:address', async (req) => {
  networkOf(req.params.chain);
  const [pools, info] = await Promise.all([
    poolsForToken(req.params.chain, req.params.address),
    tokenInfo(req.params.chain, req.params.address).catch(() => null),
  ]);
  if (!pools.length) throw Object.assign(new Error('Coin not found on this chain.'), { status: 404 });
  const paidOrders = await dbAll(`SELECT * FROM orders WHERE chain = ? AND lower(token_address) = lower(?)
    AND paid_at IS NOT NULL AND status NOT IN ('rejected','refunded','awaiting_payment') ORDER BY created_at DESC`,
  req.params.chain, req.params.address);
  const listing = paidOrders.find((o) => o.kind === 'info');
  return {
    pools, info,
    listing: listing ? { details: JSON.parse(listing.details || '{}'), boosts: paidOrders.filter((o) => o.kind === 'boost').length } : null,
  };
});

app.get('/api/pool/:chain/:address', async (req) => {
  networkOf(req.params.chain);
  const pool = await poolByAddress(req.params.chain, req.params.address)
    || await poolForToken(req.params.chain, req.params.address);
  if (!pool) throw Object.assign(new Error('Coin not found on this chain.'), { status: 404 });
  const info = await tokenInfo(req.params.chain, pool.base.address).catch(() => null);
  const paidOrders = await dbAll(`SELECT * FROM orders WHERE chain = ? AND lower(token_address) = lower(?)
    AND paid_at IS NOT NULL AND status NOT IN ('rejected','refunded','awaiting_payment') ORDER BY created_at DESC`,
  req.params.chain, pool.base.address);
  const listing = paidOrders.find((o) => o.kind === 'info');
  return {
    pool,
    info,
    listing: listing ? { details: JSON.parse(listing.details || '{}'), campaign: null, boosts: paidOrders.filter((o) => o.kind === 'boost').length } : null,
  };
});

app.get('/api/trades/:chain/:address', async (req) => {
  networkOf(req.params.chain);
  return { trades: await trades(req.params.chain, req.params.address) };
});

app.get('/api/check', async (req) => {
  const { chain, address } = req.query;
  const r = await checkToken(String(chain || ''), String(address || ''));
  if (!r.ok) return { status: 'bad', message: r.reason, address };
  return {
    status: 'ok',
    address,
    message: `${r.pool.base.symbol} is eligible on ${r.pool.chain}.`,
    pool: { address: r.pool.address, symbol: r.pool.base.symbol, name: r.pool.base.name, price: r.pool.price, liquidity: r.pool.liquidity },
  };
});

// ---------- auth / orders / admin / public api ----------
registerAuth(app);
registerOrders(app);
registerAdmin(app);
registerPublicApi(app);

// uploaded coin images are stored in the database (works on ephemeral hosts like Render free)
app.get('/uploads/:name', async (req, reply) => {
  const row = await dbGet('SELECT content_type, bytes FROM uploads WHERE name = ?', req.params.name);
  if (!row) return reply.code(404).send({ error: 'Not found' });
  return reply
    .header('content-type', row.content_type)
    .header('cache-control', 'public, max-age=2592000, immutable')
    .send(Buffer.from(row.bytes));
});

// ---------- web ----------
await initDb();
await app.register(fastifyStatic, { root: path.join(root, 'web'), prefix: '/' });
app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
  return reply.header('cache-control', 'no-cache').sendFile('index.html');
});

if (process.env.NODE_ENV !== 'test') {
  await app.listen({ port: config.port, host: config.host });
  app.log.info(`${config.siteName} listening on http://localhost:${config.port} (db: ${usingTurso ? 'Turso' : 'local SQLite file'})`);
  // Background watcher for wallet-less Solana checkout: credits orders as USDC lands in the treasury.
  if (config.paymentsEnabled && config.treasurySol) {
    setInterval(() => {
      syncSolanaPayments().catch((err) => app.log.warn({ err }, 'Solana payment scan failed'));
    }, 20_000).unref?.();
  }
}

export { app };
