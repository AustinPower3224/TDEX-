import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import { config, chains, chainById, publicSocials, publicContact } from './config.js';
import { dbGet, dbAll } from './db.js';
import { poolByAddress, poolForToken } from './market.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONT_PATH = path.join(root, 'server', 'assets', 'SpaceGrotesk.ttf');
const TEMPLATE_PATH = path.join(root, 'web', 'index.html');
const PAID = ['approved', 'started', 'live', 'done'];

const escXml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escHtml = escXml;
const clean = (s, max = 160) => String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const trim = (s, max) => {
  const t = String(s ?? '');
  return t.length > max ? `${t.slice(0, Math.max(1, max - 1))}…` : t;
};

export function fmtUsd(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '–';
  const n = Number(v);
  if (n >= 1) return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (n === 0) return '$0';
  if (n < 0.000001) return '$' + n.toFixed(10).replace(/0+$/, '').replace(/\.$/, '');
  return '$' + n.toPrecision(4).replace(/0+$/, '').replace(/\.$/, '');
}
export function compactUsd(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '–';
  const n = Number(v);
  const a = Math.abs(n);
  if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return fmtUsd(n);
}
const pctText = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '–' : `${Number(v) > 0 ? '+' : ''}${Number(v).toFixed(1)}%`);

async function hasPaidListing(chain, tokenAddress) {
  try {
    const row = await dbGet(`SELECT id FROM orders WHERE kind = 'info' AND chain = ? AND lower(token_address) = lower(?)
      AND paid_at IS NOT NULL AND status IN ('approved','started','live','done') LIMIT 1`, chain, tokenAddress);
    return Boolean(row);
  } catch { return false; }
}

// ---------- HTML meta tags ----------
export async function metaForPath(rawPath) {
  const site = config.siteName;
  const base = config.publicUrl;
  let pathname = String(rawPath || '/').split('?')[0];
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');
  const parts = pathname.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  const defaults = {
    title: `${site} — every coin, one sharp terminal`,
    description: `Live crypto prices, charts, new pairs and trending coins across ${chains.length} chains. List your coin on ${site} for $${config.prices.info} in USDC — no wallet connection needed.`,
    url: `${base}/`,
    image: `${base}/og/default.png`,
    type: 'website',
    robots: 'index,follow',
  };
  if (!parts.length) return defaults;

  const simple = {
    explore: ['Explore live pairs', 'Trending, new pairs, gainers and losers across every chain. Click any row for the chart, stats, trades and story.'],
    chat: ['AI assistant chat', `Chat with the ${site} AI assistant: a friendly guide for coin listings, pump.fun launches and boosts, plus casual conversation. Free, in English, clearly labelled as AI.`],
    stats: ['Live stats', `Paid listings, boosts and USDC volume counted on-chain. Listing price $${config.prices.info}.`],
    list: [`List your coin — $${config.prices.info}`, `Add your coin's story, links, logo and banner and get promoted across ${site}. Pay in USDC on Solana — no wallet connection needed.`],
    how: ['How it works', `How paid coin listings, USDC checkout, ads and boosts work on ${site}.`],
    about: ['About', `What ${site} is, how paid listings and the pump.fun launcher work, how it is funded and where the open-source code lives.`],
    terms: ['Terms of Service', `The terms that apply when you use ${site}, list a coin, buy a boost or launch a token.`],
    privacy: ['Privacy Policy', `What data ${site} collects, why, who processes it and the choices you have.`],
    contact: ['Contact', `Get in touch with the ${site} team for support, bug reports, content takedowns or partnerships.`],
    portfolio: ['Portfolio lookup', 'Paste any Solana wallet address and see its tokens and value — read-only, no wallet connection.'],
    login: ['Log in', `Connect a wallet to keep your ${site} orders together. Optional — listings can be paid without connecting.`],
    account: ['My coins', `Your ${site} orders and listings.`, 'noindex,nofollow'],
    admin: ['Admin', `${site} admin.`, 'noindex,nofollow'],
  };
  if (simple[parts[0]]) {
    const [t, d, robots] = simple[parts[0]];
    return { ...defaults, title: `${t} — ${site}`, description: d, url: `${base}${pathname}`, robots: robots || 'index,follow' };
  }
  if (parts[0] === 'order') {
    return { ...defaults, title: `Order — ${site}`, description: 'Complete your TDEX order.', url: `${base}${pathname}`, robots: 'noindex,nofollow' };
  }

  const chain = chainById(parts[0]);
  if (chain && parts[1]) {
    const addr = parts[1];
    let pool = null;
    try { pool = await poolByAddress(chain.id, addr) || await poolForToken(chain.id, addr); } catch { /* unknown coin */ }
    if (!pool) {
      return { ...defaults, title: `Coin not found — ${site}`, description: defaults.description, url: `${base}${pathname}`, robots: 'noindex,follow' };
    }
    const paid = await hasPaidListing(chain.id, pool.base.address);
    const sym = pool.base.symbol || 'Coin';
    const name = clean(pool.base.name || sym, 60);
    const title = `${sym} price today — ${name} chart, trades & safety | ${site}`;
    const stats = [
      pool.price !== null ? `Price ${fmtUsd(pool.price)}` : null,
      pool.change?.h24 !== null && pool.change?.h24 !== undefined ? `24h ${pctText(pool.change.h24)}` : null,
      pool.liquidity !== null ? `Liquidity ${compactUsd(pool.liquidity)}` : null,
      (pool.mcap ?? pool.fdv) !== null && (pool.mcap ?? pool.fdv) !== undefined ? `Market cap ${compactUsd(pool.mcap ?? pool.fdv)}` : null,
    ].filter(Boolean);
    const description = clean(`${sym} (${name}) on ${chain.name}${chain.id === 'solana' ? '' : ''}. ${stats.join(', ')}. Live chart, trades and token safety checks${paid ? '. Paid listing on ' + site : ''}.`, 160);
    return {
      title,
      description,
      url: `${base}/${chain.id}/${encodeURIComponent(addr)}`,
      image: `${base}/og/${chain.id}/${encodeURIComponent(pool.base.address)}.png`,
      type: 'website',
      robots: 'index,follow',
      chain: chain.id,
      tokenAddress: pool.base.address,
      symbol: sym,
      coinName: name,
    };
  }
  return { ...defaults, title: 'Page not found — ' + site, robots: 'noindex,follow' };
}

export function injectHtml(template, meta) {
  const tags = [
    `<link rel="canonical" href="${escHtml(meta.url)}">`,
    `<meta name="robots" content="${escHtml(meta.robots || 'index,follow')}">`,
    `<meta property="og:site_name" content="${escHtml(config.siteName)}">`,
    `<meta property="og:type" content="${escHtml(meta.type || 'website')}">`,
    `<meta property="og:title" content="${escHtml(meta.title)}">`,
    `<meta property="og:description" content="${escHtml(meta.description)}">`,
    `<meta property="og:url" content="${escHtml(meta.url)}">`,
    `<meta property="og:image" content="${escHtml(meta.image)}">`,
    meta.type === 'website' ? '<meta property="og:image:width" content="1200">' : '',
    meta.type === 'website' ? '<meta property="og:image:height" content="630">' : '',
    `<meta property="og:image:alt" content="${escHtml(meta.title)}">`,
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${escHtml(meta.title)}">`,
    `<meta name="twitter:description" content="${escHtml(meta.description)}">`,
    `<meta name="twitter:image" content="${escHtml(meta.image)}">`,
    `<meta name="description" content="${escHtml(meta.description)}">`,
  ].filter(Boolean);
  if (meta.tokenAddress) {
    const ld = {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: meta.title,
      description: meta.description,
      url: meta.url,
      about: { '@type': 'Thing', name: `${meta.coinName} (${meta.symbol})` },
    };
    tags.push(`<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`);
  } else {
    const ld = {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: config.siteName,
      url: `${config.publicUrl}/`,
      sameAs: publicSocials.map((s) => s.url),
    };
    if (publicContact.email) ld.email = publicContact.email;
    tags.push(`<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`);
  }
  let html = template.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escHtml(meta.title)}</title>`);
  const block = `<!--SEO-->\n${tags.join('\n')}\n<!--/SEO-->`;
  html = /<!--SEO-->[\s\S]*?<!--\/SEO-->/.test(html) ? html.replace(/<!--SEO-->[\s\S]*?<!--\/SEO-->/, block) : html.replace('</head>', `${block}\n</head>`);
  return html;
}

let templateCache = null;
export function readTemplate() {
  if (templateCache === null) templateCache = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  return templateCache;
}

// ---------- OG image ----------
function brandMark(x, y, size) {
  const r = size * 0.26;
  return `
    <rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${r}" fill="url(#brand)"/>
    <text x="${x + size / 2}" y="${y + size * 0.73}" text-anchor="middle" font-family="Space Grotesk" font-weight="700" font-size="${Math.round(size * 0.68)}" fill="#04121c">T</text>`;
}

function ogSvg({ pool, chainName, paid }) {
  const W = 1200, H = 630;
  const brand = brandMark(64, 52, 52);
  const foot = `<text x="64" y="588" font-family="Space Grotesk" font-weight="500" font-size="24" fill="#7b8bb0">${escXml(config.publicUrl.replace(/^https?:\/\//, ''))} · Every coin. One sharp terminal.</text>`;
  const bg = `
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#05070f"/><stop offset="0.55" stop-color="#0a1024"/><stop offset="1" stop-color="#101a3d"/></linearGradient>
      <radialGradient id="glow" cx="82%" cy="8%" r="70%"><stop offset="0" stop-color="#39e6c0" stop-opacity="0.34"/><stop offset="0.5" stop-color="#4a6cf0" stop-opacity="0.14"/><stop offset="1" stop-color="#4a6cf0" stop-opacity="0"/></radialGradient>
      <radialGradient id="glow2" cx="8%" cy="100%" r="60%"><stop offset="0" stop-color="#8b5cf6" stop-opacity="0.22"/><stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/></radialGradient>
      <linearGradient id="brand" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#39f0c4"/><stop offset="0.55" stop-color="#4a7df0"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient>
      <linearGradient id="gradText" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#4ff3d4"/><stop offset="1" stop-color="#8fb4ff"/></linearGradient>
    </defs>
    <rect width="${W}" height="${H}" fill="url(#bg)"/>
    <rect width="${W}" height="${H}" fill="url(#glow)"/>
    <rect width="${W}" height="${H}" fill="url(#glow2)"/>
    <g opacity="0.07" stroke="#9fb4ff" stroke-width="1">
      ${Array.from({ length: 11 }, (_, i) => `<line x1="${i * 120}" y1="0" x2="${i * 120}" y2="${H}"/>`).join('')}
      ${Array.from({ length: 6 }, (_, i) => `<line x1="0" y1="${i * 110}" x2="${W}" y2="${i * 110}"/>`).join('')}
    </g>`;
  const top = `${brand}<text x="132" y="89" font-family="Space Grotesk" font-weight="700" font-size="34" fill="#ffffff">${escXml(config.siteName)}</text>`;
  if (!pool) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${bg}${top}
      <text x="64" y="270" font-family="Space Grotesk" font-weight="700" font-size="78" fill="#ffffff">Every coin.</text>
      <text x="64" y="360" font-family="Space Grotesk" font-weight="700" font-size="78" fill="url(#gradText)">One sharp terminal.</text>
      <text x="64" y="436" font-family="Space Grotesk" font-weight="500" font-size="30" fill="#a9b8d8">Live prices, charts, new pairs and token safety across ${chains.length} chains.</text>
      <rect x="64" y="484" width="392" height="60" rx="30" fill="url(#brand)"/>
      <text x="260" y="523" text-anchor="middle" font-family="Space Grotesk" font-weight="700" font-size="25" fill="#04121c">List your coin — $${config.prices.info} USDC</text>
      ${foot}
    </svg>`;
  }
  const sym = `$${trim(pool.base.symbol || '?', 14)}`;
  const name = trim(clean(pool.base.name || pool.base.symbol || '', 60), 44);
  const price = fmtUsd(pool.price);
  const ch = pool.change?.h24;
  const chColor = ch === null || ch === undefined ? '#9fb0d0' : ch >= 0 ? '#4ff3d4' : '#ff7d92';
  const chTxt = pctText(ch);
  const pill = paid
    ? `<rect x="928" y="56" width="208" height="44" rx="22" fill="#12352f" stroke="#39e6c0" stroke-opacity="0.55"/><text x="1032" y="85" text-anchor="middle" font-family="Space Grotesk" font-weight="700" font-size="19" fill="#7dffdc">PAID LISTING</text>`
    : `<rect x="928" y="56" width="208" height="44" rx="22" fill="#111a36" stroke="#3a4b80"/><text x="1032" y="85" text-anchor="middle" font-family="Space Grotesk" font-weight="600" font-size="18" fill="#b7c6e6">${escXml(trim(chainName, 14))}</text>`;

  const stats = [
    ['LIQUIDITY', compactUsd(pool.liquidity)],
    ['24H VOLUME', compactUsd(pool.volume?.h24)],
    ['MARKET CAP', compactUsd(pool.mcap ?? pool.fdv)],
    ['24H CHANGE', chTxt],
  ];
  const statBoxes = stats.map(([label, val], i) => {
    const x = 64 + i * 274;
    const color = label === '24H CHANGE' ? chColor : '#ffffff';
    return `<rect x="${x}" y="446" width="252" height="96" rx="18" fill="#0b1228" fill-opacity="0.86" stroke="#22305a"/>
      <text x="${x + 20}" y="482" font-family="Space Grotesk" font-weight="600" font-size="16" letter-spacing="1.6" fill="#7f8eb0">${label}</text>
      <text x="${x + 20}" y="520" font-family="Space Grotesk" font-weight="700" font-size="31" fill="${color}">${escXml(val)}</text>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    ${bg}${top}${pill}
    <text x="64" y="238" font-family="Space Grotesk" font-weight="700" font-size="92" fill="#ffffff">${escXml(sym)}</text>
    <text x="66" y="288" font-family="Space Grotesk" font-weight="500" font-size="30" fill="#9fb0d0">${escXml(name)} · ${escXml(trim(chainName, 16))}${pool.dex ? ` · ${escXml(trim(pool.dex, 18))}` : ''}</text>
    <text x="64" y="398" font-family="Space Grotesk" font-weight="700" font-size="66" fill="url(#gradText)">${escXml(price)}</text>
    <text x="1136" y="398" text-anchor="end" font-family="Space Grotesk" font-weight="700" font-size="34" fill="${chColor}">${escXml(chTxt)}</text>
    <text x="1136" y="362" text-anchor="end" font-family="Space Grotesk" font-weight="600" font-size="17" letter-spacing="1.4" fill="#7f8eb0">24H CHANGE</text>
    ${statBoxes}
    ${foot}
  </svg>`;
}

const pngCache = new Map();
const PNG_TTL = 10 * 60_000;

function renderPng(svg) {
  const opts = {
    fitTo: { mode: 'width', value: 1200 },
    font: {
      fontFiles: fs.existsSync(FONT_PATH) ? [FONT_PATH] : [],
      loadSystemFonts: !fs.existsSync(FONT_PATH),
      defaultFontFamily: 'Space Grotesk',
    },
  };
  return Buffer.from(new Resvg(svg, opts).render().asPng());
}

export async function ogDefaultPng() {
  const hit = pngCache.get('default');
  if (hit && hit.expires > Date.now()) return hit.png;
  const png = renderPng(ogSvg({ pool: null, chainName: '', paid: false }));
  pngCache.set('default', { png, expires: Date.now() + PNG_TTL });
  return png;
}

export async function ogPng(chainId, address) {
  const chain = chainById(chainId);
  if (!chain) throw Object.assign(new Error('Unsupported chain.'), { status: 400 });
  let pool = null, paid = false, key = `${chainId}:${address}`;
  try {
    pool = await poolByAddress(chain.id, address) || await poolForToken(chain.id, address);
    if (pool) {
      key = `${chainId}:${pool.base.address.toLowerCase()}`;
      paid = await hasPaidListing(chain.id, pool.base.address);
    }
  } catch { /* generic image */ }
  const hit = pngCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.png;
  const svg = ogSvg({ pool, chainName: chain.name, paid });
  const png = renderPng(svg);
  pngCache.set(key, { png, expires: Date.now() + PNG_TTL });
  if (pngCache.size > 250) { for (const [k, v] of pngCache) if (v.expires < Date.now()) pngCache.delete(k); }
  return png;
}

// ---------- embeddable badge ----------
export function badgeSvg(symbol, paid = true) {
  const sym = trim(String(symbol || 'COIN').replace(/[^\w.$-]/g, ''), 12) || 'COIN';
  const top = paid ? 'PAID LISTING ON TDEX' : 'LISTED ON TDEX';
  const url = config.publicUrl.replace(/^https?:\/\//, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="268" height="56" viewBox="0 0 268 56" role="img" aria-label="${escXml(top)}: $${escXml(sym)}">
  <defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#39f0c4"/><stop offset="0.55" stop-color="#4a7df0"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient></defs>
  <rect x="0.5" y="0.5" width="267" height="55" rx="12" fill="#070c1a" stroke="#22305a"/>
  <rect x="8" y="8" width="40" height="40" rx="10" fill="url(#b)"/>
  <text x="28" y="37" text-anchor="middle" font-family="Space Grotesk, system-ui, sans-serif" font-weight="700" font-size="27" fill="#04121c">T</text>
  <text x="58" y="23" font-family="Space Grotesk, system-ui, sans-serif" font-weight="600" font-size="10.5" letter-spacing="1.1" fill="${paid ? '#4ff3d4' : '#8fa3c8'}">${escXml(top)}</text>
  <text x="58" y="42" font-family="Space Grotesk, system-ui, sans-serif" font-weight="700" font-size="17" fill="#ffffff">$${escXml(sym)} <tspan font-weight="500" font-size="12.5" fill="#8fa3c8">· ${escXml(url)}</tspan></text>
</svg>`;
}

// ---------- robots / sitemap ----------
export function robotsTxt() {
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /api/',
    'Disallow: /admin',
    'Disallow: /order/',
    'Disallow: /account',
    'Disallow: /login',
    '',
    `Sitemap: ${config.publicUrl}/sitemap.xml`,
    '',
  ].join('\n');
}

export async function sitemapXml() {
  const base = config.publicUrl;
  const urls = [
    { loc: `${base}/`, pri: '1.0', freq: 'hourly' },
    { loc: `${base}/explore`, pri: '0.9', freq: 'hourly' },
    { loc: `${base}/chat`, pri: '0.7', freq: 'weekly' },
    { loc: `${base}/stats`, pri: '0.6', freq: 'daily' },
    { loc: `${base}/list`, pri: '0.8', freq: 'weekly' },
    { loc: `${base}/how`, pri: '0.6', freq: 'monthly' },
    { loc: `${base}/about`, pri: '0.7', freq: 'monthly' },
    { loc: `${base}/contact`, pri: '0.6', freq: 'monthly' },
    { loc: `${base}/terms`, pri: '0.4', freq: 'monthly' },
    { loc: `${base}/privacy`, pri: '0.4', freq: 'monthly' },
    { loc: `${base}/portfolio`, pri: '0.7', freq: 'weekly' },
  ];
  let rows = [];
  try {
    rows = await dbAll(`SELECT chain, token_address, MAX(COALESCE(paid_at, updated_at)) AS ts FROM orders
      WHERE kind = 'info' AND paid_at IS NOT NULL AND status IN ('approved','started','live','done')
      GROUP BY chain, lower(token_address) ORDER BY ts DESC LIMIT 1000`);
  } catch { /* sitemap still serves static pages */ }
  for (const r of rows) {
    urls.push({
      loc: `${base}/${r.chain}/${encodeURIComponent(r.token_address)}`,
      lastmod: r.ts ? new Date(Number(r.ts)).toISOString().slice(0, 10) : null,
      pri: '0.8',
      freq: 'hourly',
    });
  }
  const esc = escXml;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}<changefreq>${u.freq}</changefreq><priority>${u.pri}</priority></url>`).join('\n')}\n</urlset>\n`;
}
