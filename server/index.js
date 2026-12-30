import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, chains, publicSocials, publicContact } from './config.js';
import { registerAuth, attachUser } from './auth.js';
import { registerOrders, registerAdmin, registerPublicApi } from './orders.js';
import { registerCommunity } from './community.js';
import { registerLaunch } from './launch.js';
import { registerLaunchAi } from './launch-ai.js';
import { syncSolanaPayments } from './payments.js';
import { searchPools, poolByAddress, poolForToken, poolsForToken, trades, tokenInfo, checkToken, networkOf, boards, screener } from './market.js';
import { safetyFor, safetyBatch } from './safety.js';
import { holdersFor } from './holders.js';
import { solanaPortfolio } from './portfolio.js';
import {
  metaForPath, injectHtml, readTemplate, ogDefaultPng, ogPng, badgeSvg, robotsTxt, sitemapXml,
} from './og.js';
import { dbGet, dbAll, dbRun, initDb, usingTurso } from './db.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, trustProxy: true, routerOptions: { maxParamLength: 4096 } });

await app.register(fastifyCookie);
app.addContentTypeParser(['image/png', 'image/jpeg', 'image/webp'], { parseAs: 'buffer' }, (req, body, done) => done(null, body));
await app.register(fastifyRateLimit, {
  max: 600,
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
  boostDays: config.boostDays,
  solanaTxVersion: config.solanaTxVersion,
  github: publicSocials.find((s) => s.id === 'github')?.url || 'https://github.com/AustinPower3224/TDEX-',
  contactEmail: publicContact.email,
  socials: publicSocials,
  launch: {
    enabled: config.launchEnabled,
    feeEur: config.launchFeeEur,
    estRentSol: config.launchEstRentSol,
    maxDevBuySol: config.launchMaxDevBuySol,
    maxBatch: config.launchMaxBatch,
    ai: config.aiEnabled,
  },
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

// New-pairs screener: wider pool of pairs, filters (liquidity, age, mcap, buy ratio, socials, safety) are applied client-side.
app.get('/api/screener/:chain', async (req) => {
  const tab = req.query.tab === 'top' ? 'top' : 'new';
  return { chain: req.params.chain, tab, pools: await screener(req.params.chain, tab) };
});

// Token safety: RugCheck (Solana) / GoPlus (EVM). Accepts one or many comma-separated addresses.
app.get('/api/safety/:chain/:addresses', async (req) => {
  const chain = networkOf(req.params.chain);
  const list = String(req.params.addresses).split(',').map((s) => s.trim()).filter(Boolean).slice(0, 30);
  if (!list.length) return { chain: chain.id, results: {} };
  return { chain: chain.id, results: await safetyBatch(chain.id, list) };
});

// Top holders + supply concentration: RugCheck (Solana) / GoPlus (EVM), cached 10 min + stale fallback in DB.
app.get('/api/holders/:chain/:address', async (req) => {
  networkOf(req.params.chain);
  return holdersFor(req.params.chain, req.params.address);
});

app.get('/api/promoted', async () => {
  const rows = await dbAll(`SELECT * FROM orders WHERE kind = 'info' AND paid_at IS NOT NULL
    AND status IN ('approved','started','live','done') ORDER BY created_at DESC LIMIT 60`);
  // Listings are permanent (like DexScreener): once paid they never leave. Boosts only count while their expires_at is in the future.
  const nowMs = Date.now();
  const boosts = await dbAll(`SELECT id, chain, token_address, price_micros FROM orders WHERE kind = 'boost' AND paid_at IS NOT NULL
    AND status IN ('approved','started','live','done') AND (expires_at IS NULL OR expires_at > ?)`, nowMs);
  const bmap = new Map();
  for (const b of boosts) {
    const k = `${b.chain}:${String(b.token_address).toLowerCase()}`;
    const cur = bmap.get(k) || { total: 0, ids: [] };
    cur.total += b.price_micros;
    cur.ids.push(b.id);
    bmap.set(k, cur);
  }
  const seen = new Set();
  const items = [];
  for (const o of rows) {
    const k = `${o.chain}:${String(o.token_address).toLowerCase()}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const d = JSON.parse(o.details || '{}');
    const b = bmap.get(k);
    items.push({
      orderId: o.id,
      orderIds: [o.id, ...(b?.ids || [])],
      chain: o.chain, tokenAddress: o.token_address, symbol: o.symbol, name: o.name,
      logo: d.logo || null, description: d.description || '',
      boosted: Boolean(b), boostCount: b?.ids.length || 0, boostTotal: (b?.total || 0) / 1e6,
    });
  }
  // boosted coins first (by total boost), then newest listings (Array.sort is stable)
  items.sort((a, b) => Number(b.boosted) - Number(a.boosted) || b.boostTotal - a.boostTotal);
  return items.slice(0, 12);
});

// ---------- ad tracking (impressions + clicks on promoted listings / boosts) ----------
const trackColumn = { impression: 'impressions', click: 'clicks' };
for (const [route, col] of Object.entries(trackColumn)) {
  app.post(`/api/track/${route}`, async (req) => {
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.filter((x) => typeof x === 'string' && x.length >= 8 && x.length <= 64))].slice(0, 24) : [];
    const ua = String(req.headers['user-agent'] || '');
    if (/bot|crawler|spider|preview|facebookexternalhit/i.test(ua)) return { ok: true, counted: 0 };
    let counted = 0;
    for (const id of ids) {
      const res = await dbRun(`UPDATE orders SET ${col} = ${col} + 1 WHERE id = ? AND paid_at IS NOT NULL`, id);
      counted += Number(res?.rowsAffected) || 0;
    }
    return { ok: true, counted };
  });
}

// External click-through link for an order (e.g. from the Telegram post): counts the click, then opens the coin page.
app.get('/go/:orderId', async (req, reply) => {
  const o = await dbGet('SELECT * FROM orders WHERE id = ?', req.params.orderId);
  if (!o) return reply.code(404).send({ error: 'Not found' });
  if (o.paid_at && !/bot|crawler|spider|facebookexternalhit/i.test(String(req.headers['user-agent'] || ''))) {
    await dbRun('UPDATE orders SET clicks = clicks + 1 WHERE id = ?', o.id).catch(() => {});
  }
  return reply.redirect(`/${o.chain}/${encodeURIComponent(o.token_address)}`, 302);
});

app.get('/api/stats', async () => {
  const rows = await dbAll(`SELECT kind, price_micros, ad_budget_micros, impressions, clicks FROM orders
    WHERE paid_at IS NOT NULL AND status NOT IN ('rejected','refunded')`);
  const total = rows.reduce((s, o) => s + o.price_micros, 0) / 1e6;
  const ads = rows.reduce((s, o) => s + o.ad_budget_micros, 0) / 1e6;
  return {
    listings: rows.filter((o) => o.kind === 'info').length,
    boosts: rows.filter((o) => o.kind === 'boost').length,
    totalVolume: Math.round(total * 100) / 100,
    adBudget: Math.round(ads * 100) / 100,
    impressions: rows.reduce((s, o) => s + (Number(o.impressions) || 0), 0),
    clicks: rows.reduce((s, o) => s + (Number(o.clicks) || 0), 0),
    chains: chains.length,
    infoPrice: config.prices.info,
    cut: config.cutPercent,
  };
});

// Read-only portfolio: paste a Solana wallet address, no connection or signature.
app.get('/api/portfolio/solana/:address', async (req) => solanaPortfolio(req.params.address));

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
  const ts = Date.now();
  const activeBoosts = paidOrders.filter((o) => o.kind === 'boost' && (!o.expires_at || o.expires_at > ts));
  return {
    pools, info,
    listing: listing ? { details: JSON.parse(listing.details || '{}'), boosts: activeBoosts.length } : null,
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
  const ts = Date.now();
  const activeBoosts = paidOrders.filter((o) => o.kind === 'boost' && (!o.expires_at || o.expires_at > ts));
  return {
    pool,
    info,
    listing: listing ? {
      details: JSON.parse(listing.details || '{}'),
      campaign: null,
      boosts: activeBoosts.length,
      boostTotal: activeBoosts.reduce((s, o) => s + o.price_micros / 1e6, 0),
    } : null,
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
registerCommunity(app);
registerLaunch(app);
registerLaunchAi(app);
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

// ---------- SEO / social previews / embeddable badge ----------
app.get('/robots.txt', async (req, reply) => reply.type('text/plain; charset=utf-8').header('cache-control', 'public, max-age=3600').send(robotsTxt()));
app.get('/sitemap.xml', async (req, reply) => reply.type('application/xml; charset=utf-8').header('cache-control', 'public, max-age=1800').send(await sitemapXml()));

app.get('/og/default.png', async (req, reply) => reply
  .header('content-type', 'image/png')
  .header('cache-control', 'public, max-age=3600')
  .send(await ogDefaultPng()));

app.get('/og/:chain/:file', async (req, reply) => {
  if (!/\.png$/i.test(req.params.file)) return reply.code(404).send({ error: 'Not found' });
  const address = req.params.file.replace(/\.png$/i, '');
  const png = await ogPng(req.params.chain, address);
  return reply
    .header('content-type', 'image/png')
    .header('cache-control', 'public, max-age=600, stale-while-revalidate=3600')
    .send(png);
});

app.get('/badge/:chain/:file', async (req, reply) => {
  if (!/\.svg$/i.test(req.params.file)) return reply.code(404).send({ error: 'Not found' });
  const chain = networkOf(req.params.chain);
  const address = req.params.file.replace(/\.svg$/i, '');
  let pool = null, paid = false;
  try { pool = await poolByAddress(chain.id, address) || await poolForToken(chain.id, address); } catch { /* generic badge */ }
  if (pool) {
    try {
      const row = await dbGet(`SELECT id FROM orders WHERE kind = 'info' AND chain = ? AND lower(token_address) = lower(?)
        AND paid_at IS NOT NULL AND status IN ('approved','started','live','done') LIMIT 1`, chain.id, pool.base.address);
      paid = Boolean(row);
    } catch { /* generic badge */ }
  }
  return reply
    .header('content-type', 'image/svg+xml; charset=utf-8')
    .header('cache-control', 'public, max-age=600')
    .send(badgeSvg(pool?.base?.symbol || 'COIN', paid));
});

// ---------- web ----------
await initDb();
await app.register(fastifyStatic, { root: path.join(root, 'web'), prefix: '/', index: false });

const sendPage = async (req, reply) => {
  const meta = await metaForPath(req.url);
  return reply
    .header('content-type', 'text/html; charset=utf-8')
    .header('cache-control', 'no-cache')
    .send(injectHtml(readTemplate(), meta));
};
app.get('/', sendPage);
app.get('/index.html', (req, reply) => reply.redirect('/', 301));
app.get('/portfolio', sendPage);
app.get('/explore', sendPage);
app.get('/list', sendPage);
app.get('/launch', sendPage);
app.get('/stats', sendPage);
app.get('/how', sendPage);
app.get('/about', sendPage);
app.get('/terms', sendPage);
app.get('/privacy', sendPage);
app.get('/contact', sendPage);

app.get('/api/_diag/upstreams', async () => {
  const gecko = 'https://api.geckoterminal.com/api/v2/networks/solana/new_pools?page=1';
  const dex = 'https://api.dexscreener.com/latest/dex/search?q=bonk';
  const enc = encodeURIComponent;
  const probes = [
    ['allorigins-gecko', `https://api.allorigins.win/raw?url=${enc(gecko)}`],
    ['allorigins-dex', `https://api.allorigins.win/raw?url=${enc(dex)}`],
    ['codetabs-gecko', `https://api.codetabs.com/v1/proxy?quest=${enc(gecko)}`],
    ['codetabs-dex', `https://api.codetabs.com/v1/proxy?quest=${enc(dex)}`],
    ['corsproxy-gecko', `https://corsproxy.io/?url=${enc(gecko)}`],
    ['corsproxy-dex', `https://corsproxy.io/?url=${enc(dex)}`],
    ['corslol-gecko', `https://api.cors.lol/?url=${enc(gecko)}`],
    ['corslol-dex', `https://api.cors.lol/?url=${enc(dex)}`],
    ['jina-gecko', `https://r.jina.ai/${gecko}`],
    ['jina-dex', `https://r.jina.ai/${dex}`],
    ['thingproxy-gecko', `https://thingproxy.freeboard.io/fetch/${gecko}`],
    ['whateverorigin-gecko', `https://whateverorigin.org/get?url=${enc(gecko)}`],
    ['corsworkers-gecko', `https://test.cors.workers.dev/?${gecko}`],
    ['corsworkers-dex', `https://test.cors.workers.dev/?${dex}`],
    ['jup-cat-trending', 'https://lite-api.jup.ag/tokens/v2/toptrending/24h?limit=20'],
    ['jup-cat-traded', 'https://lite-api.jup.ag/tokens/v2/toptraded/24h?limit=20'],
    ['jup-cat-organic', 'https://lite-api.jup.ag/tokens/v2/toporganicscore/24h?limit=20'],
    ['jup-recent', 'https://lite-api.jup.ag/tokens/v2/recent'],
  ];
  const probe = async ([name, url]) => {
    const t = Date.now();
    try {
      const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'tdex/0.1' }, signal: AbortSignal.timeout(10000) });
      const body = await r.text();
      return { name, status: r.status, ms: Date.now() - t, len: body.length, snippet: body.replace(/\s+/g, ' ').slice(0, 140) };
    } catch (e) {
      return { name, err: String(e.message).slice(0, 140), ms: Date.now() - t };
    }
  };
  const other = await Promise.all(probes.filter(([n]) => !n.startsWith('jup-')).map(probe));
  const jup = [];
  for (const p of probes.filter(([n]) => n.startsWith('jup-'))) {
    jup.push(await probe(p));
    await new Promise((res) => setTimeout(res, 1300));
  }
  return [...other, ...jup];
});

app.setNotFoundHandler((req, reply) => {
  const pathname = req.url.split('?')[0];
  if (pathname.startsWith('/api/')) return reply.code(404).send({ error: 'Not found' });
  // missing static files (app.js, styles.css, images...) should be a real 404, not the HTML app
  if (/\.[a-z0-9]{1,8}$/i.test(pathname)) return reply.code(404).type('text/plain').send('Not found');
  return sendPage(req, reply);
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
