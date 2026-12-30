import * as wallet from '/wallet.js';
import { mountAssistant, mountEmbeddedChat } from '/assistant.js';

const app = document.getElementById('app');
const headerEl = document.getElementById('header');
let cfg, me;

const h = (tag, props, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
  return el;
};

async function api(path, body, headers) {
  let res;
  try {
    res = await fetch('/api' + path, body !== undefined
      ? { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }
      : { headers });
  } catch { throw new Error('You seem to be offline.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong'), { status: res.status, data });
  return data;
}

async function uploadImage(id, kind, blob) {
  const res = await fetch(`/api/orders/${id}/images/${kind}`, {
    method: 'POST',
    headers: { 'content-type': blob.type },
    body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Image upload failed');
  return data;
}

async function uploadCommunityImage(id, kind, blob) {
  const res = await fetch(`/api/community-requests/${id}/images/${kind}`, {
    method: 'POST',
    headers: { 'content-type': blob.type },
    body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Image upload failed');
  return data;
}

async function shrinkImage(file, maxW, maxH, quality = 0.9) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxW / bitmap.width, maxH / bitmap.height);
  const w = Math.max(1, Math.round(bitmap.width * scale)), hgt = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = hgt;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, hgt);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process image'))), 'image/webp', quality));
}

const usd = (v) => (v === null || v === undefined ? '–' : '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: v < 1 ? 8 : 2 }));
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a || '');
const ago = (t) => {
  if (!t) return '–';
  const s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000);
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

const trimAmount = (n) => Number(n).toFixed(6).replace(/0+$/, '').replace(/\.$/, '');

async function copyText(text, btn, done = 'Copied!') {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h('textarea', { value: text, style: { position: 'fixed', top: '-1000px', opacity: '0' }, readonly: true });
    document.body.append(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
  }
  if (btn) {
    const old = btn.dataset.label || btn.textContent;
    btn.dataset.label = old;
    btn.textContent = done;
    setTimeout(() => { if (btn.isConnected) btn.textContent = old; }, 1600);
  }
}

const compactUsd = (v) => {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '–';
  const n = Number(v), a = Math.abs(n);
  if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return usd(n);
};
const fmtAmount = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: Number(n) < 1 ? 6 : 2 });

// ---------- local-only state: watchlist + recent coins ----------
const store = {
  get(key, fallback) { try { const v = JSON.parse(localStorage.getItem(`tdex_${key}`)); return v ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`tdex_${key}`, JSON.stringify(value)); } catch { /* private mode / quota */ } },
};
const watchKey = (chain, address) => `${chain}:${String(address || '').toLowerCase()}`;
const getWatchlist = () => store.get('watchlist', []);
const isWatched = (chain, address) => getWatchlist().some((w) => w.key === watchKey(chain, address));
function toggleWatch(chain, address, symbol) {
  const key = watchKey(chain, address);
  const list = getWatchlist();
  const i = list.findIndex((w) => w.key === key);
  if (i >= 0) list.splice(i, 1);
  else list.unshift({ key, chain, address, symbol: symbol || '' });
  store.set('watchlist', list.slice(0, 100));
  return i < 0;
}
function paintStar(btn, on) {
  btn.classList.toggle('on', on);
  btn.textContent = on ? '★' : '☆';
  btn.title = on ? 'Remove from watchlist' : 'Add to watchlist';
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
}
function watchStar(chain, address, symbol) {
  const btn = h('button', { type: 'button', class: 'star-btn', 'aria-label': 'Toggle watchlist', onclick: (e) => {
    e.stopPropagation(); e.preventDefault();
    paintStar(btn, toggleWatch(chain, address, symbol));
  } });
  paintStar(btn, isWatched(chain, address));
  return btn;
}
const getRecent = () => store.get('recent', []);
function addRecent(coin) {
  const key = watchKey(coin.chain, coin.address);
  const list = getRecent().filter((r) => watchKey(r.chain, r.address) !== key);
  list.unshift({ chain: coin.chain, address: coin.address, symbol: coin.symbol || '' });
  store.set('recent', list.slice(0, 6));
}

// ---------- promoted ad tracking (impressions + clicks) ----------
function track(kind, ids) {
  const list = (ids || []).filter(Boolean);
  if (!list.length) return;
  try {
    fetch(`/api/track/${kind}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: list }), keepalive: true,
    }).catch(() => {});
  } catch { /* ignore */ }
}

// ---------- safety badge ----------
const RISK_LABEL = { low: 'Low risk', medium: 'Caution', high: 'High risk' };
function safetyBadge(s) {
  if (!s || !s.level || s.level === 'unknown') return null;
  const detail = (s.flags || []).map((f) => f.text).join(' · ');
  return h('span', {
    class: `risk-badge ${s.level}`,
    title: `${RISK_LABEL[s.level]}${s.score !== null && s.score !== undefined ? ` · score ${s.score}/100` : ''}${detail ? ` — ${detail}` : ''}`,
  }, RISK_LABEL[s.level]);
}
async function loadSafety(chain, addresses) {
  const list = [...new Set(addresses.filter(Boolean))].slice(0, 30);
  if (!list.length) return {};
  try { const { results } = await api(`/safety/${chain}/${list.join(',')}`); return results || {}; } catch { return {}; }
}
const riskCellEl = (s) => safetyBadge(s) || h('span', { class: 'soft' }, '–');

// ---------- buy + share links ----------
function buyLinks(chain, address) {
  const a = String(address || '');
  const maps = {
    solana: [['Buy on Jupiter', `https://jup.ag/swap/SOL-${a}`], ['Buy on Raydium', `https://raydium.io/swap/?inputMint=sol&outputMint=${a}`]],
    ethereum: [['Buy on Uniswap', `https://app.uniswap.org/swap?outputCurrency=${a}&chain=mainnet`]],
    base: [['Buy on Uniswap', `https://app.uniswap.org/swap?outputCurrency=${a}&chain=base`], ['Buy on Aerodrome', `https://aerodrome.finance/swap?from=eth&to=${a}`]],
    bsc: [['Buy on PancakeSwap', `https://pancakeswap.finance/swap?outputCurrency=${a}`]],
    arbitrum: [['Buy on Uniswap', `https://app.uniswap.org/swap?outputCurrency=${a}&chain=arbitrum`]],
    polygon: [['Buy on Uniswap', `https://app.uniswap.org/swap?outputCurrency=${a}&chain=polygon`]],
    avalanche: [['Buy on Trader Joe', `https://traderjoexyz.com/avalanche/trade?outputCurrency=${a}`]],
  };
  return maps[chain] || [];
}
function shareLinks(url, text) {
  return {
    x: `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`,
    telegram: `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`,
  };
}
// Block explorer links per chain (transactions + wallets). Unknown chains return null so links are rendered as plain text.
function explorerFor(chain) {
  const map = {
    solana: ['https://solscan.io', '/tx/', '/account/'],
    ethereum: ['https://etherscan.io', '/tx/', '/address/'],
    base: ['https://basescan.org', '/tx/', '/address/'],
    bsc: ['https://bscscan.com', '/tx/', '/address/'],
    arbitrum: ['https://arbiscan.io', '/tx/', '/address/'],
    polygon: ['https://polygonscan.com', '/tx/', '/address/'],
    avalanche: ['https://snowtrace.io', '/tx/', '/address/'],
  };
  const m = map[chain];
  return m ? { tx: (hash) => `${m[0]}${m[1]}${hash}`, addr: (a) => `${m[0]}${m[2]}${a}` } : null;
}
const extLink = (href, text) => h('a', { class: 'ext-link', href, target: '_blank', rel: 'noopener noreferrer' }, text);
const compactNum = (v) => {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '–';
  const n = Number(v), a = Math.abs(n);
  if (a >= 1e12) return (n / 1e12).toFixed(2) + 'T';
  if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
};
const fmtPct = (v) => `${(Number(v) || 0).toFixed(2)}%`;

const hue = (s) => {
  let x = 7;
  for (const ch of String(s || '?')) x = (x * 31 + ch.charCodeAt(0)) % 360;
  return x;
};
const coinAv = (symbol, extra = '') => h('span', {
  class: `coin-av ${extra}`,
  style: { background: `linear-gradient(135deg, hsl(${hue(symbol)} 72% 46%), hsl(${(hue(symbol) + 55) % 360} 78% 36%))` },
}, (symbol || '?').replace(/[^a-zA-Z0-9]/g, '').slice(0, 1).toUpperCase() || '?');

const svgEl = (svg, cls = '') => {
  const s = h('span', { class: `ico ${cls}`.trim(), 'aria-hidden': 'true' });
  s.innerHTML = svg;
  return s;
};
const ICON = {
  search: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>',
  wallet: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/><path d="M21 12h-6a2 2 0 0 0 0 4h6z"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M13 2 4 14h6l-1 8 9-12h-6z"/></svg>',
  book: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z"/><path d="M4 19a2 2 0 0 1 2-2h13"/><path d="M9 7h6"/></svg>',
  fire: '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 2s4.6 3.7 4.6 8.2c0 1.6-.6 3-1.7 4.1A4.8 4.8 0 0 1 11.5 16 4.8 4.8 0 0 1 6.7 11.2c0-1 .3-1.9.8-2.7.3 1 .9 1.6 1.6 1.9C9.5 7.2 10.6 4.4 12 2z"/></svg>',
  star: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="m12 3 2.6 5.6 6.1.8-4.5 4.2 1.2 6L12 16.7 6.6 19.6l1.2-6L3.3 9.4l6.1-.8z"/></svg>',
  up: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 17 6-6 4 4 8-8"/><path d="M14 7h7v7"/></svg>',
  down: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 7 6 6 4-4 8 8"/><path d="M14 17h7v-7"/></svg>',
  github: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.36-3.88-1.36-.53-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.43-2.69 5.4-5.25 5.69.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z"/></svg>',
};

const NAV = [
  ['/', 'Home'],
  ['/explore', 'Explore'],
  ['/chat', 'AI Chat'],
  ['/launch', 'Launch'],
  ['/portfolio', 'Portfolio'],
  ['/list', 'List'],
  ['/stats', 'Stats'],
  ['/about', 'About'],
];

function githubLink() {
  const url = cfg?.github || 'https://github.com/AustinPower3224/TDEX-';
  return h('a', { class: 'btn quiet gh-btn', href: url, target: '_blank', rel: 'noopener noreferrer', title: 'TDEX on GitHub (opens in a new tab)', 'aria-label': 'TDEX on GitHub' },
    svgEl(ICON.github), h('span', { class: 'hide-sm' }, 'GitHub'));
}

function drawFooter() {
  const gh = cfg?.github || 'https://github.com/AustinPower3224/TDEX-';
  for (const id of ['foot-github', 'foot-github-2']) {
    const a = document.getElementById(id);
    if (a) a.href = gh;
  }
  const year = document.getElementById('foot-year');
  if (year) year.textContent = String(new Date().getFullYear());
  const socialEl = document.getElementById('foot-social');
  if (socialEl) {
    const socials = (cfg?.socials || []).filter((s) => s && s.id !== 'github' && s.url);
    socialEl.replaceChildren(...socials.map((s) => h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.label)));
  }
}

function drawHeader() {
  const path = location.pathname;
  const active = NAV.find(([p]) => (p === '/' ? path === '/' : path === p || path.startsWith(`${p}/`)))?.[0] || '';
  headerEl.replaceChildren(
    h('a', { class: 'brand', href: '/', onclick: (e) => { e.preventDefault(); go('/'); } },
      h('span', { class: 'brand-mark' }, 'T'), h('span', { class: 'brand-name' }, cfg?.site || 'TDEX')),
    h('nav', { class: 'mainnav', 'aria-label': 'Main' }, NAV.map(([p, label]) => h('a', {
      href: p, class: p === active ? 'active' : '',
      onclick: (e) => { e.preventDefault(); go(p); },
    }, label))),
    me
      ? h('div', { class: 'wallet-area' },
          githubLink(),
          h('a', { class: 'btn wallet-btn', href: '/account', onclick: (e) => { e.preventDefault(); go('/account'); }, title: me.address },
            svgEl(ICON.wallet), h('span', { class: 'hide-sm' }, short(me.address))),
          h('button', { class: 'btn quiet logout-btn', onclick: async () => { await api('/logout', {}); me = null; drawHeader(); route(); } }, 'Log out'))
      : h('div', { class: 'wallet-area' },
          githubLink(),
          h('a', { class: 'btn wallet-btn', href: '/login', onclick: (e) => { e.preventDefault(); go('/login'); } }, svgEl(ICON.wallet), 'Connect Wallet')),
  );
}

function go(url) { history.pushState(null, '', url); route(); scrollTo(0, 0); }

// ---------- search / boards ----------
const pct = (v) => (v === null || v === undefined ? '–' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);
const TABS = [
  ['trending', 'Trending', ICON.fire],
  ['new', 'New pairs', ICON.star],
  ['gainers', 'Gainers', ICON.up],
  ['losers', 'Losers', ICON.down],
];

function buildSearch() {
  const out = h('ul', { class: 'search-results' });
  let turn = 0;
  const showRecent = () => {
    const recent = getRecent();
    if (!recent.length) return out.replaceChildren();
    out.replaceChildren(
      h('li', { class: 'recent-head' }, h('span', null, 'Recent'), h('button', { type: 'button', class: 'link-btn', onclick: () => { store.set('recent', []); out.replaceChildren(); } }, 'Clear')),
      ...recent.map((r) => h('li', null, h('a', { href: `/${r.chain}/${r.address}`, onclick: (e) => { e.preventDefault(); go(`/${r.chain}/${r.address}`); } },
        h('b', null, r.symbol ? `$${r.symbol}` : short(r.address)), h('span', { class: 'soft' }, ` · ${r.chain} · ${short(r.address)}`)))));
  };
  const input = h('input', {
    type: 'search', placeholder: 'Search a coin or paste a contract address…', autocomplete: 'off', 'aria-label': 'Search coins',
    oninput: async () => {
      const mine = ++turn, q = input.value.trim();
      if (q.length < 2) { showRecent(); return; }
      try {
        const { pools } = await api(`/search?q=${encodeURIComponent(q)}`);
        if (mine !== turn) return;
        const items = pools.length
          ? pools.slice(0, 10).map((p) => h('li', null,
              h('a', { href: `/${p.chain}/${p.address}`, onclick: (e) => {
                e.preventDefault();
                addRecent({ chain: p.chain, address: p.base.address, symbol: p.base.symbol });
                go(`/${p.chain}/${p.address}`);
              } }, h('b', null, `$${p.base.symbol}`), ` / ${p.quote.symbol}`,
                h('span', { class: 'soft' }, ` · ${p.chain} · ${usd(p.liquidity)} liquidity`))))
          : [h('li', { class: 'soft' }, 'No coins found. Try the full contract address.')];
        out.replaceChildren(...items);
      } catch (e) { out.replaceChildren(h('li', { class: 'bad' }, e.message)); }
    },
    onfocus: () => { if (input.value.trim().length < 2) showRecent(); },
    onkeydown: (e) => { if (e.key === 'Escape') { input.blur(); out.replaceChildren(); } },
  });
  const box = h('div', { class: 'search-wrap' },
    h('div', { class: 'search' }, svgEl(ICON.search, 'search-ico'), input, h('kbd', { class: 'kbd hide-sm' }, 'Ctrl + K')),
    out);
  return { box, input };
}

/** Stylised 24h trend glyph: direction and amplitude follow the real 24h change; the wiggle is seeded by the pair address. */
function sparkline(p) {
  const c = p.change.h24;
  const up = (c ?? 0) >= 0;
  const amp = Math.min(1, Math.abs(c ?? 0) / 20);
  let rnd = hue(p.address) + 13;
  const n = 10, pts = [];
  for (let i = 0; i < n; i++) {
    rnd = (rnd * 9301 + 49297) % 233280;
    const noise = (rnd / 233280 - 0.5) * 2;
    const t = i / (n - 1);
    const trend = up ? t : 1 - t;
    const y = 20 - trend * (8 + amp * 8) - noise * 3;
    pts.push(`${(t * 64).toFixed(1)} ${Math.max(2, Math.min(22, y)).toFixed(1)}`);
  }
  const s = h('span', { class: `spark ${up ? 'up' : 'down'}`, 'aria-hidden': 'true' });
  s.innerHTML = `<svg viewBox="0 0 64 24" width="66" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="${pts.join(' ')}"/></svg>`;
  return s;
}

const chainDot = (chainId) => h('span', { class: `chain-dot c-${chainId}`, 'aria-hidden': 'true' });

const pctEl = (c) => h('span', { class: `chg ${c === null || c === undefined ? 'flat' : c >= 0 ? 'up' : 'down'}` }, pct(c));

/** Pool table shared by the home boards and the /explore screener. */
function poolTable({ pools, chain, safety = {}, screenerMode = false }) {
  const head = screenerMode
    ? h('tr', null,
        h('th', { class: 'hide-sm', style: { width: '36px' } }, '#'),
        h('th', null, 'Coin'), h('th', { class: 'num hide-sm' }, 'Age'), h('th', { class: 'num' }, 'Price'),
        h('th', { class: 'num' }, 'Liquidity'), h('th', { class: 'num hide-md' }, '24h vol'),
        h('th', { class: 'num hide-md' }, 'M cap'), h('th', { class: 'num hide-sm' }, 'Buys / sells'),
        h('th', { class: 'num' }, '24h'), h('th', { class: 'hide-sm' }, 'Risk'), h('th', { class: 'act-cell' }, 'Trade'))
    : h('tr', null,
        h('th', { class: 'hide-sm', style: { width: '40px' } }, '#'),
        h('th', null, 'Coin'), h('th', { class: 'num' }, 'Price'),
        h('th', { class: 'num hide-md' }, 'Liquidity'), h('th', { class: 'num hide-sm' }, '24h volume'),
        h('th', { class: 'num' }, '24h'), h('th', { class: 'hide-sm' }, 'Risk'),
        h('th', { class: 'num hide-md' }, 'Age'), h('th', { class: 'spark-cell hide-md', 'aria-label': '24h trend' }),
        h('th', { class: 'act-cell' }, 'Trade'));
  const rows = pools.map((p, i) => {
    const c = p.change?.h24;
    const addr = p.base.address;
    const risk = riskCellEl(safety[String(addr).toLowerCase()]);
    const buys = p.buys ?? p.txns?.h24?.buys ?? 0, sells = p.sells ?? p.txns?.h24?.sells ?? 0;
    const ratio = sells > 0 ? buys / sells : (buys > 0 ? Infinity : null);
    const coin = h('div', { class: 'coin-cell' },
      watchStar(chain, addr, p.base.symbol),
      coinAv(p.base.symbol),
      h('div', { class: 'coin-meta' },
        h('div', { class: 'coin-sym' }, h('b', null, `$${p.base.symbol || '?'}`), h('span', { class: 'quote' }, ` / ${p.quote.symbol}`),
          p.socials ? h('span', { class: 'pill tiny', title: 'Has socials or website' }, 'socials') : null),
        h('div', { class: 'soft small' }, p.base.name || p.dex || '')));
    const trade = h('a', {
      class: 'trade-btn', href: `https://dexscreener.com/${p.chain}/${p.address}`, target: '_blank', rel: 'noopener noreferrer',
      onclick: (e) => e.stopPropagation(),
    }, 'Trade ↗');
    if (screenerMode) {
      return h('tr', { class: 'row-link', onclick: () => go(`/${p.chain}/${p.address}`) },
        h('td', { class: 'num soft hide-sm rank' }, i + 1),
        h('td', null, coin),
        h('td', { class: 'num soft hide-sm' }, p.createdAt ? ago(p.createdAt) : '–'),
        h('td', { class: 'num price' }, usd(p.price)),
        h('td', { class: 'num soft' }, usd(p.liquidity)),
        h('td', { class: 'num soft hide-md' }, usd(p.volume?.h24)),
        h('td', { class: 'num soft hide-md' }, compactUsd(p.fdv ?? p.mcap)),
        h('td', { class: 'num hide-sm' }, h('span', {
          class: `ratio ${ratio === null ? '' : ratio >= 1.2 ? 'up' : ratio <= 0.8 ? 'down' : ''}`,
          title: `${buys} buys · ${sells} sells in 24h`,
        }, buys + sells === 0 ? '–' : `${buys}/${sells}`)),
        h('td', { class: 'num' }, pctEl(c)),
        h('td', { class: 'hide-sm' }, risk),
        h('td', { class: 'act-cell' }, trade));
    }
    return h('tr', { class: 'row-link', onclick: () => go(`/${p.chain}/${p.address}`) },
      h('td', { class: 'num soft hide-sm rank' }, i + 1),
      h('td', null, coin),
      h('td', { class: 'num price' }, usd(p.price)),
      h('td', { class: 'num soft hide-md' }, usd(p.liquidity)),
      h('td', { class: 'num soft hide-sm' }, usd(p.volume?.h24)),
      h('td', { class: 'num' }, pctEl(c)),
      h('td', { class: 'hide-sm' }, risk),
      h('td', { class: 'num soft hide-md' }, p.createdAt ? ago(p.createdAt) : '–'),
      h('td', { class: 'spark-cell hide-md' }, sparkline(p)),
      h('td', { class: 'act-cell' }, trade));
  });
  return h('table', { class: 'board-table' }, h('thead', null, head), h('tbody', null, rows));
}

function chainPicker(initialChain, onChange) {
  let chain = initialChain;
  const select = h('select', { class: 'chain-select', 'aria-label': 'Chain' }, cfg.chains.map((c) => h('option', { value: c.id, selected: c.id === chain }, c.name)));
  const dotBox = h('span', { class: 'chain-dot' });
  const sync = (id) => { chain = id; dotBox.className = `chain-dot c-${id}`; };
  sync(chain);
  select.addEventListener('change', () => { sync(select.value); onChange(select.value); });
  return h('div', { class: 'chain-pick' }, dotBox, select);
}

function boardSection(initialChain = 'solana') {
  let tab = 'trending', chain = initialChain, turn = 0, rows = [], safety = {}, watchOnly = false;
  const body = h('div', { class: 'board-body' });
  const watchBtn = h('button', { type: 'button', class: 'watch-filter', title: 'Show only coins in my watchlist', onclick: () => {
    watchOnly = !watchOnly; watchBtn.classList.toggle('on', watchOnly); paintRows();
  } }, '★ Watchlist');
  const tabs = h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label, svg]) => h('button', {
    type: 'button', role: 'tab', class: id === tab ? 'on' : '',
    onclick: (e) => {
      tab = id;
      for (const b of tabs.children) b.classList.toggle('on', b === e.currentTarget);
      load();
    },
  }, svgEl(svg, 'tab-ico'), label)));

  const paintRows = () => {
    if (!rows.length) return body.replaceChildren(h('p', { class: 'soft empty' }, 'No pools on this chain right now.'));
    const list = watchOnly ? rows.filter((p) => isWatched(chain, p.base.address)) : rows;
    if (!list.length) return body.replaceChildren(h('p', { class: 'soft empty' }, 'No watched coins on this board. Tap ☆ on any coin to add it to your watchlist.'));
    body.replaceChildren(poolTable({ pools: list, chain, safety }));
  };
  const load = async () => {
    const mine = ++turn;
    body.replaceChildren(h('p', { class: 'loader' }, 'Loading pools…'));
    try {
      const { pools } = await api(`/boards/${chain}?tab=${tab}`);
      if (mine !== turn) return;
      rows = pools; safety = {};
      paintRows();
      if (pools.length) {
        const s = await loadSafety(chain, pools.map((p) => p.base.address));
        if (mine !== turn) return;
        safety = s; paintRows();
      }
    } catch (e) {
      if (mine === turn) body.replaceChildren(h('p', { class: 'bad empty' }, e.message));
    }
  };
  load();
  return h('section', { class: 'board-card' },
    h('div', { class: 'row board-head' }, h('div', { class: 'row tabs-row' }, tabs, watchBtn), chainPicker(chain, (id) => { chain = id; load(); })),
    body);
}

/** New-pairs screener for /explore: wider pool of pairs + client-side filters (age, liquidity, cap, volume, buys/sells, socials, risk, watchlist). */
function screenerSection(initialChain = 'solana') {
  let mode = 'new', chain = initialChain, turn = 0, rows = [], safety = {};
  const body = h('div', { class: 'board-body' });
  const countEl = h('span', { class: 'soft small' });
  const modes = h('div', { class: 'tabs', role: 'tablist' }, [['new', 'New pairs', ICON.star], ['top', 'Top volume', ICON.fire]].map(([id, label, svg]) => h('button', {
    type: 'button', role: 'tab', class: id === mode ? 'on' : '',
    onclick: (e) => {
      mode = id;
      for (const b of modes.children) b.classList.toggle('on', b === e.currentTarget);
      fSort.value = mode === 'new' ? 'new' : 'vol';
      load();
    },
  }, svgEl(svg, 'tab-ico'), label)));
  const q = h('input', { type: 'search', placeholder: 'Filter symbol, name or address…', 'aria-label': 'Filter pairs' });
  const sel = (opts) => h('select', { 'aria-label': opts[0][1] }, opts.map(([v, l]) => h('option', { value: v }, l)));
  const fAge = sel([['', 'Any age'], ['60', 'Under 1 hour'], ['360', 'Under 6 hours'], ['1440', 'Under 24 hours'], ['10080', 'Under 7 days']]);
  const fLiq = sel([['', 'Any liquidity'], ['5000', 'Liquidity ≥ $5K'], ['25000', 'Liquidity ≥ $25K'], ['100000', 'Liquidity ≥ $100K'], ['500000', 'Liquidity ≥ $500K']]);
  const fCap = sel([['', 'Any market cap'], ['50000', 'M cap ≥ $50K'], ['250000', 'M cap ≥ $250K'], ['1000000', 'M cap ≥ $1M'], ['5000000', 'M cap ≥ $5M']]);
  const fVol = sel([['', 'Any 24h volume'], ['10000', '24h vol ≥ $10K'], ['50000', '24h vol ≥ $50K'], ['250000', '24h vol ≥ $250K'], ['1000000', '24h vol ≥ $1M']]);
  const fRatio = sel([['', 'Any buys / sells'], ['1', 'More buys than sells'], ['1.5', 'Buys ≥ 1.5× sells'], ['2', 'Buys ≥ 2× sells']]);
  const fSort = sel([['new', 'Sort: newest'], ['liq', 'Sort: liquidity'], ['vol', 'Sort: 24h volume'], ['cap', 'Sort: market cap'], ['chg', 'Sort: 24h change'], ['ratio', 'Sort: buy/sell ratio']]);
  const fSocials = h('input', { type: 'checkbox' });
  const fSafe = h('input', { type: 'checkbox' });
  const fWatch = h('input', { type: 'checkbox' });
  const resetBtn = h('button', {
    type: 'button', class: 'btn quiet small-btn',
    onclick: () => {
      q.value = '';
      for (const el of [fAge, fLiq, fCap, fVol, fRatio]) el.value = '';
      fSort.value = mode === 'new' ? 'new' : 'vol';
      fSocials.checked = fSafe.checked = fWatch.checked = false;
      paint();
    },
  }, 'Reset');
  const ratioOf = (p) => { const b = p.buys ?? 0, s = p.sells ?? 0; return s > 0 ? b / s : (b > 0 ? 99 : 0); };
  const paint = () => {
    const nowMs = Date.now();
    const minAge = Number(fAge.value) || 0, minLiq = Number(fLiq.value) || 0, minCap = Number(fCap.value) || 0;
    const minVol = Number(fVol.value) || 0, minRatio = Number(fRatio.value) || 0, text = q.value.trim().toLowerCase();
    const num = (v) => Number(v) || 0;
    let list = rows.filter((p) => {
      if (text && !`${p.base.symbol} ${p.base.name} ${p.base.address} ${p.address}`.toLowerCase().includes(text)) return false;
      if (minAge && p.createdAt && nowMs - new Date(p.createdAt).getTime() > minAge * 60_000) return false;
      if (minLiq && num(p.liquidity) < minLiq) return false;
      if (minCap && num(p.fdv ?? p.mcap) < minCap) return false;
      if (minVol && num(p.volume?.h24) < minVol) return false;
      if (minRatio && ratioOf(p) < minRatio) return false;
      if (fSocials.checked && !p.socials) return false;
      if (fWatch.checked && !isWatched(chain, p.base.address)) return false;
      if (fSafe.checked) { const s = safety[String(p.base.address).toLowerCase()]; if (!s || s.level !== 'low') return false; }
      return true;
    });
    const sort = fSort.value;
    list = list.slice().sort((a, b) => {
      if (sort === 'liq') return num(b.liquidity) - num(a.liquidity);
      if (sort === 'vol') return num(b.volume?.h24) - num(a.volume?.h24);
      if (sort === 'cap') return num(b.fdv ?? b.mcap) - num(a.fdv ?? a.mcap);
      if (sort === 'chg') return num(b.change?.h24) - num(a.change?.h24);
      if (sort === 'ratio') return ratioOf(b) - ratioOf(a);
      return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
    });
    countEl.textContent = `${list.length} of ${rows.length} pairs`;
    if (!rows.length) return body.replaceChildren(h('p', { class: 'soft empty' }, 'No pairs on this chain right now.'));
    if (!list.length) return body.replaceChildren(h('p', { class: 'soft empty' }, 'No pairs match these filters. Try loosening them.'));
    body.replaceChildren(poolTable({ pools: list, chain, safety, screenerMode: true }));
  };
  for (const el of [fAge, fLiq, fCap, fVol, fRatio, fSort, fSocials, fSafe, fWatch]) el.addEventListener('change', paint);
  q.addEventListener('input', paint);
  fSort.value = 'new';
  const load = async () => {
    const mine = ++turn;
    body.replaceChildren(h('p', { class: 'loader' }, 'Loading pairs…'));
    countEl.textContent = '';
    try {
      const { pools } = await api(`/screener/${chain}?tab=${mode}`);
      if (mine !== turn) return;
      rows = pools; safety = {};
      paint();
      if (pools.length) {
        const s = await loadSafety(chain, pools.map((p) => p.base.address));
        if (mine !== turn) return;
        safety = s; paint();
      }
    } catch (e) {
      if (mine === turn) body.replaceChildren(h('p', { class: 'bad empty' }, e.message));
    }
  };
  load();
  return h('section', { class: 'board-card' },
    h('div', { class: 'row board-head' }, h('div', { class: 'row tabs-row' }, modes, chainPicker(chain, (id) => { chain = id; load(); })), countEl),
    h('div', { class: 'filters' },
      h('div', { class: 'filter filter-wide' }, q),
      h('div', { class: 'filter' }, fAge), h('div', { class: 'filter' }, fLiq), h('div', { class: 'filter' }, fCap), h('div', { class: 'filter' }, fVol),
      h('div', { class: 'filter' }, fRatio), h('div', { class: 'filter' }, fSort),
      h('label', { class: 'check' }, fSocials, 'Socials'),
      h('label', { class: 'check' }, fSafe, 'Low risk only'),
      h('label', { class: 'check' }, fWatch, 'My watchlist'),
      resetBtn),
    body);
}

// ---------- hero illustration ----------
const HERO_ART = `<svg viewBox="0 0 560 380" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <radialGradient id="glow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#39e6c0" stop-opacity=".45"/>
      <stop offset="45%" stop-color="#5b7cff" stop-opacity=".22"/>
      <stop offset="100%" stop-color="#5b7cff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="coinRim" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#39f0c4"/>
      <stop offset="50%" stop-color="#4fc3ff"/>
      <stop offset="100%" stop-color="#a66bff"/>
    </linearGradient>
    <linearGradient id="coinFace" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#2bc9b6"/>
      <stop offset="45%" stop-color="#4a6cf0"/>
      <stop offset="100%" stop-color="#7a4be0"/>
    </linearGradient>
    <radialGradient id="faceShine" cx="35%" cy="25%" r="75%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity=".45"/>
      <stop offset="45%" stop-color="#ffffff" stop-opacity=".06"/>
      <stop offset="100%" stop-color="#000000" stop-opacity=".25"/>
    </radialGradient>
    <linearGradient id="tGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#bdf7ff"/>
    </linearGradient>
    <linearGradient id="orbit" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#39e6c0" stop-opacity="0"/>
      <stop offset="45%" stop-color="#39e6c0" stop-opacity=".9"/>
      <stop offset="100%" stop-color="#8b6cff" stop-opacity=".1"/>
    </linearGradient>
    <linearGradient id="mount" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#16203f"/>
      <stop offset="100%" stop-color="#05070f"/>
    </linearGradient>
    <linearGradient id="mount2" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1f2c5c"/>
      <stop offset="100%" stop-color="#070a16"/>
    </linearGradient>
    <linearGradient id="sol" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#b06bff"/>
      <stop offset="100%" stop-color="#35e6c4"/>
    </linearGradient>
    <radialGradient id="badgeG" cx="35%" cy="30%" r="80%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity=".35"/>
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <g fill="#cfe4ff">
    <circle cx="36" cy="42" r="1.5" opacity=".7"/><circle cx="118" cy="24" r="1" opacity=".5"/>
    <circle cx="176" cy="60" r="1.2" opacity=".45"/><circle cx="268" cy="30" r="1.4" opacity=".6"/>
    <circle cx="432" cy="26" r="1.2" opacity=".5"/><circle cx="486" cy="120" r="1" opacity=".5"/>
    <circle cx="72" cy="150" r="1.2" opacity=".4"/><circle cx="252" cy="136" r="1" opacity=".5"/>
    <circle cx="412" cy="112" r="1.3" opacity=".4"/><circle cx="548" cy="150" r="1.2" opacity=".6"/>
    <circle cx="92" cy="248" r="1.3" opacity=".45"/><circle cx="530" cy="300" r="1.2" opacity=".4"/>
  </g>

  <circle cx="345" cy="165" r="198" fill="url(#glow)"/>

  <g transform="rotate(-15 345 170)" fill="none">
    <ellipse cx="345" cy="182" rx="228" ry="60" stroke="url(#orbit)" stroke-width="2"/>
    <ellipse cx="345" cy="182" rx="192" ry="47" stroke="#6f8cff" stroke-opacity=".25" stroke-width="1.2"/>
  </g>

  <path d="M0 380v-48l58-30 46 22 52-46 64 40 60-34 58 30 52-44 56 36 50-22 64 34v62z" fill="url(#mount)" opacity=".95"/>
  <path d="M0 380v-34l70-22 62 20 70-36 80 34 66-20 74 26 60-18 78 26v24z" fill="url(#mount2)" opacity=".75"/>

  <circle cx="359" cy="183" r="92" fill="#141d4a"/>
  <circle cx="345" cy="170" r="93" fill="url(#coinRim)"/>
  <circle cx="345" cy="170" r="85" fill="#0c1430"/>
  <circle cx="345" cy="170" r="80" fill="url(#coinFace)"/>
  <circle cx="345" cy="170" r="80" fill="url(#faceShine)"/>
  <circle cx="345" cy="170" r="80" fill="none" stroke="#ffffff" stroke-opacity=".28" stroke-width="1.5"/>
  <text x="348" y="213" text-anchor="middle" font-family="'Space Grotesk',system-ui,sans-serif" font-weight="700" font-size="118" fill="#06202a" opacity=".35">T</text>
  <text x="345" y="209" text-anchor="middle" font-family="'Space Grotesk',system-ui,sans-serif" font-weight="700" font-size="118" fill="url(#tGrad)">T</text>

  <g>
    <circle cx="207" cy="89" r="31" fill="#0c2a1f"/>
    <circle cx="205" cy="86" r="31" fill="#1f8a5b"/>
    <circle cx="205" cy="86" r="31" fill="url(#badgeG)"/>
    <circle cx="205" cy="86" r="31" fill="none" stroke="#7dffb2" stroke-opacity=".45"/>
    <text x="205" y="97" text-anchor="middle" font-size="30">🐸</text>
  </g>
  <g>
    <circle cx="512" cy="81" r="29" fill="#3a1c08"/>
    <circle cx="510" cy="78" r="29" fill="#b25a1c"/>
    <circle cx="510" cy="78" r="29" fill="url(#badgeG)"/>
    <circle cx="510" cy="78" r="29" fill="none" stroke="#ffc47d" stroke-opacity=".45"/>
    <text x="510" y="89" text-anchor="middle" font-size="28">🐶</text>
  </g>
  <g>
    <circle cx="152" cy="211" r="27" fill="#141a45"/>
    <circle cx="150" cy="208" r="27" fill="#3b3f8f"/>
    <circle cx="150" cy="208" r="27" fill="url(#badgeG)"/>
    <circle cx="150" cy="208" r="27" fill="none" stroke="#a9b4ff" stroke-opacity=".45"/>
    <text x="150" y="218" text-anchor="middle" font-size="25">🐱</text>
  </g>
  <g>
    <circle cx="525" cy="203" r="28" fill="#070b16"/>
    <circle cx="523" cy="200" r="28" fill="#0e1530"/>
    <circle cx="523" cy="200" r="28" fill="url(#badgeG)"/>
    <circle cx="523" cy="200" r="28" fill="none" stroke="#8f9dff" stroke-opacity=".4"/>
    <g transform="translate(509 189) skewX(-14)" fill="url(#sol)">
      <rect x="0" y="0" width="28" height="5.5" rx="2.2"/>
      <rect x="0" y="10" width="28" height="5.5" rx="2.2"/>
      <rect x="0" y="20" width="28" height="5.5" rx="2.2"/>
    </g>
  </g>
</svg>`;

const heroArt = () => {
  const d = h('div', { class: 'hero-art' });
  d.innerHTML = HERO_ART;
  return d;
};

// ---------- home / explore / stats ----------
function homePage() {
  document.title = `${cfg.site} — every coin, one sharp terminal`;
  const { box: searchBox, input } = buildSearch();
  const promoBox = h('div');
  api('/promoted').then((list) => {
    if (!list.length) return;
    track('impression', list.flatMap((o) => o.orderIds));
    promoBox.replaceChildren(
      h('div', { class: 'section-label' }, 'Promoted'),
      h('div', { class: 'promo-strip' }, list.map((o) => {
        const open = (e) => {
          e.preventDefault();
          track('click', o.orderIds);
          go(`/${o.chain}/${o.tokenAddress}`);
        };
        return h('a', { class: `promo-card${o.boosted ? ' boosted' : ''}`, href: `/${o.chain}/${o.tokenAddress}`, onclick: open },
          o.logo ? h('img', { class: 'logo', src: o.logo, alt: '' }) : coinAv(o.symbol),
          h('div', { style: { minWidth: 0, flex: 1 } },
            h('b', null, `$${o.symbol}`, o.boosted
              ? h('span', { class: 'pill boosted-pill', title: `Boosted ${o.boostCount}× · $${o.boostTotal.toFixed(2)}` }, o.boostCount > 1 ? `Boosted ×${o.boostCount}` : 'Boosted')
              : null),
            h('small', null, (o.description || 'Paid listing').slice(0, 60))));
      })));
  }).catch(() => {});

  app.replaceChildren(h('div', { class: 'home' },
    h('section', { class: 'hero' },
      h('div', { class: 'hero-copy' },
        h('span', { class: 'eyebrow' }, 'Live · multi-chain · verified on-chain'),
        h('h1', null, 'Every coin.', h('br'), h('span', { class: 'grad' }, 'One sharp terminal.')),
        h('p', { class: 'lead' }, `Search any coin on any chain. Projects pay $${cfg.infoPrice} to add their story, links and ads — 10% less than the usual $50.`),
        searchBox,
        h('div', { class: 'row hero-cta' },
          h('a', { class: 'btn primary', href: '/list', onclick: (e) => { e.preventDefault(); go('/list'); } }, svgEl(ICON.bolt), `List your coin — $${cfg.infoPrice}`),
          h('a', { class: 'btn quiet', href: '/how', onclick: (e) => { e.preventDefault(); go('/how'); } }, svgEl(ICON.book), 'How it works'))),
      heroArt()),
    promoBox,
    boardSection('solana')));

  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.focus(); }
  };
  addEventListener('keydown', onKey);
  cleanup = () => removeEventListener('keydown', onKey);
}

function explorePage() {
  document.title = `Explore — ${cfg.site}`;
  app.replaceChildren(
    h('div', { class: 'page-head' },
      h('span', { class: 'eyebrow' }, 'Explore'),
      h('h1', null, 'New pairs,', h('br'), h('span', { class: 'grad' }, 'filtered like a screener.')),
      h('p', { class: 'lead' }, 'Every new pair on the chain plus the top-volume boards. Filter by age, liquidity, market cap, volume, buys vs sells, socials and token safety. Click any row for the chart, trades, safety and story.')),
    screenerSection('solana'));
}

async function statsPage() {
  document.title = `Stats — ${cfg.site}`;
  let s;
  try { s = await api('/stats'); } catch (e) { return app.replaceChildren(h('p', { class: 'bad' }, e.message)); }
  app.replaceChildren(
    h('div', { class: 'page-head' },
      h('span', { class: 'eyebrow' }, 'Stats'),
      h('h1', null, 'The numbers,', h('br'), h('span', { class: 'grad' }, 'verified on-chain.')),
      h('p', { class: 'lead' }, 'Every listing and boost is counted only after its USDC payment is confirmed on the blockchain.')),
    h('div', { class: 'grid stats' },
      h('div', { class: 'stat' }, h('span', null, 'Paid listings'), h('b', null, String(s.listings))),
      h('div', { class: 'stat' }, h('span', null, 'Boosts'), h('b', null, String(s.boosts))),
      h('div', { class: 'stat' }, h('span', null, 'Paid in USDC'), h('b', null, usd(s.totalVolume))),
      h('div', { class: 'stat' }, h('span', null, 'Ad budget unlocked'), h('b', null, usd(s.adBudget))),
      h('div', { class: 'stat' }, h('span', null, 'Promoted impressions'), h('b', null, Number(s.impressions || 0).toLocaleString('en-US'))),
      h('div', { class: 'stat' }, h('span', null, 'Promoted clicks'), h('b', null, Number(s.clicks || 0).toLocaleString('en-US'))),
      h('div', { class: 'stat' }, h('span', null, 'Listing price'), h('b', null, `$${s.infoPrice}`)),
      h('div', { class: 'stat' }, h('span', null, 'Chains covered'), h('b', null, String(s.chains)))),
    h('div', { class: 'card' }, h('h2', null, `Put your coin in front of the whole terminal for $${s.infoPrice}`),
      h('p', { class: 'soft' }, `We keep ${s.cut}% to run the site; the rest is ad budget for your coin. Listings are approved automatically once the USDC payment is confirmed on-chain.`),
      h('div', { class: 'row', style: { marginTop: '14px' } },
        h('a', { class: 'btn primary', href: '/list', onclick: (e) => { e.preventDefault(); go('/list'); } }, `List your coin — $${s.infoPrice}`),
        h('a', { class: 'btn quiet', href: '/how', onclick: (e) => { e.preventDefault(); go('/how'); } }, 'How it works'))));
}

// ---------- community takeover / edit requests (reviewed by the admin before going live) ----------
function communityCard({ chain, address, sym, d }) {
  const state = h('div', { class: 'community-state' });
  const formBox = h('div', { class: 'community-form-box', hidden: true });
  const toggle = h('button', { type: 'button', class: 'btn quiet btn-sm', 'aria-expanded': 'false' }, 'Suggest an edit / takeover');

  const kind = h('select', { 'aria-label': 'Request type' },
    h('option', { value: 'takeover' }, 'Community takeover — old team / community is gone'),
    h('option', { value: 'edit' }, 'Edit / fix the current info'));
  const desc = h('textarea', { rows: 4, maxlength: 1000, placeholder: 'What is this coin about?' });
  desc.value = d.description || '';
  const site = h('input', { type: 'url', placeholder: 'https://', value: d.website || '' });
  const tw = h('input', { type: 'url', placeholder: 'https://x.com/…', value: d.twitter || '' });
  const tg = h('input', { type: 'url', placeholder: 'https://t.me/…', value: d.telegram || '' });
  const logoInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  const bannerInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  const reason = h('textarea', { rows: 3, maxlength: 500, placeholder: 'What happened? e.g. the original team abandoned the coin, the old links are dead and the community moved to @newx…' });
  const contact = h('input', { type: 'text', maxlength: 200, placeholder: 'Your X / Telegram so the reviewer can reach you (optional)' });
  const err = h('p', { class: 'error' });
  const done = h('p', { class: 'note' });
  const submit = h('button', { type: 'submit', class: 'btn' }, 'Send for review');

  const refresh = async () => {
    try {
      const s = await api(`/community/${chain}/${encodeURIComponent(address)}`);
      const bits = [];
      if (d.communityUpdatedAt) {
        bits.push(h('span', { class: 'pill community-pill', title: `Updated by the community · approved ${new Date(d.communityUpdatedAt).toLocaleString()}` }, 'Community updated'));
      }
      bits.push(h('span', { class: 'soft small' }, s.pending > 0
        ? `${s.pending} request${s.pending > 1 ? 's' : ''} waiting for review by the TDEX team.`
        : s.lastApproved ? `Last community update approved ${new Date(s.lastApproved.at).toLocaleDateString()}.` : 'No community updates yet.'));
      state.replaceChildren(...bits);
    } catch { /* summary is optional */ }
  };
  refresh();

  const form = h('form', { class: 'community-form', onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = ''; done.textContent = '';
    submit.disabled = true; submit.textContent = 'Sending…';
    try {
      const created = await api('/community-requests', {
        chain, address, kind: kind.value,
        description: desc.value, website: site.value.trim(), twitter: tw.value.trim(), telegram: tg.value.trim(),
        reason: reason.value, contact: contact.value.trim(),
      });
      try {
        if (logoInput.files[0]) await uploadCommunityImage(created.id, 'logo', await shrinkImage(logoInput.files[0], 512, 512, 0.92));
        if (bannerInput.files[0]) await uploadCommunityImage(created.id, 'banner', await shrinkImage(bannerInput.files[0], 1280, 640, 0.88));
      } catch (imgErr) {
        alert(`Request sent, but the image upload failed: ${imgErr.message}. You can send the images in another request.`);
      }
      done.textContent = 'Request sent. Nothing changes on this page until the TDEX team reviews and approves it.';
      reason.value = ''; contact.value = '';
      logoInput.value = ''; bannerInput.value = '';
      formBox.hidden = true; toggle.textContent = 'Suggest another edit'; toggle.setAttribute('aria-expanded', 'false');
      refresh();
    } catch (x) { err.textContent = x.message; }
    submit.disabled = false; submit.textContent = 'Send for review';
  } },
  h('div', { class: 'community-grid' }, h('label', null, 'Type', kind), h('label', null, 'Your contact (optional)', contact)),
  h('label', null, 'Story', desc),
  h('label', null, 'Website', site),
  h('label', null, 'X / Twitter', tw),
  h('label', null, 'Telegram', tg),
  h('div', { class: 'community-grid' }, h('label', null, 'New logo (optional)', logoInput), h('label', null, 'New banner (optional)', bannerInput)),
  h('label', null, 'Why should this be changed? (required)', reason),
  err, h('div', { class: 'row', style: { marginTop: '10px' } }, submit, done));

  formBox.append(form);
  toggle.addEventListener('click', () => {
    const open = formBox.hidden;
    formBox.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggle.textContent = open ? 'Close' : 'Suggest an edit / takeover';
  });

  return h('section', { class: 'card community-card' },
    h('div', { class: 'row community-head' }, h('h2', null, `$${sym} community`), h('span', { class: 'pill' }, 'Human-reviewed'), toggle),
    state,
    h('p', { class: 'soft small community-copy' }, 'Listings are paid once and stay forever. If the original team is gone or the community moved on, anyone can propose updated info — a community takeover or a correction. Every request is reviewed by the TDEX team before it goes live, and the listing is never removed.'),
    formBox);
}

// ---------- holders (top wallets holding the token, like a trading terminal) ----------
const HOLDER_COLORS = ['#7c5cff', '#3b82f6', '#22d3ee', '#2dd4bf', '#34d399', '#a3e635', '#fbbf24', '#fb923c', '#f87171', '#e879f9'];
function holdersCard(chain, address) {
  const wrap = h('section', { class: 'card holders-card' }, h('h2', null, 'Holders'), h('p', { class: 'loader' }, 'Loading top holders…'));
  const ex = explorerFor(chain);
  const sourceName = (s) => (s === 'rugcheck' ? 'RugCheck' : 'GoPlus');
  api(`/holders/${chain}/${encodeURIComponent(address)}`).then((d) => {
    const list = d.holders || [];
    if (!list.length) {
      wrap.replaceChildren(
        h('div', { class: 'row holders-head' }, h('h2', null, 'Holders')),
        h('p', { class: 'soft small' }, d.source === 'rugcheck'
          ? 'RugCheck has no holder breakdown for this token yet — new tokens can take a few minutes to show up.'
          : 'This data source has no holder breakdown for this token yet.'));
      return;
    }
    const top10 = Number(d.top10Pct) || 0;
    const top1 = Number(d.top1Pct) || 0;
    const others = Math.max(0, 100 - top10);
    const bar = h('div', { class: 'holders-bar', role: 'img', 'aria-label': `Top 10 holders own ${top10.toFixed(1)}% of supply` },
      list.slice(0, 10).map((x, i) => h('span', {
        class: 'holder-seg',
        style: { width: `${Math.max(0, Math.min(100, Number(x.pct) || 0))}%`, background: HOLDER_COLORS[i % HOLDER_COLORS.length] },
        title: `#${i + 1} ${x.label || x.address} — ${fmtPct(x.pct)}`,
      })),
      others > 0.01 ? h('span', { class: 'holder-seg others', style: { width: `${others}%` }, title: `Everyone else — ${others.toFixed(2)}%` }) : null);
    const stats = h('div', { class: 'row holders-stats' },
      h('span', { class: `pill${top10 > 50 ? ' warn' : ''}` }, 'Top 10 ', h('b', null, `${top10.toFixed(1)}%`)),
      h('span', { class: 'pill' }, 'Top 1 ', h('b', null, `${top1.toFixed(2)}%`)),
      d.totalHolders ? h('span', { class: 'pill' }, h('b', null, Number(d.totalHolders).toLocaleString('en-US')), ' holders') : null,
      d.supply ? h('span', { class: 'pill hide-sm' }, 'Supply ', h('b', null, compactNum(d.supply))) : null);
    const rows = list.map((x, i) => h('tr', null,
      h('td', { class: 'soft small' }, String(i + 1)),
      h('td', null, ex
        ? h('a', { class: 'ext-link mono', href: ex.addr(x.address), target: '_blank', rel: 'noopener noreferrer', title: x.address }, short(x.address))
        : h('span', { class: 'mono', title: x.address }, short(x.address)),
        x.label ? [' ', h('span', { class: 'holder-tag known' }, x.label)] : null,
        x.insider ? [' ', h('span', { class: 'holder-tag warn' }, 'Insider')] : null,
        !x.label && x.isContract ? [' ', h('span', { class: 'holder-tag' }, 'Contract')] : null),
      h('td', { class: 'num' }, fmtPct(x.pct)),
      h('td', { class: 'num soft' }, compactNum(x.amount))));
    wrap.replaceChildren(
      h('div', { class: 'row holders-head' }, h('h2', null, 'Holders'), h('span', { class: 'soft small' }, `Top ${list.length} wallets by balance`)),
      bar, stats,
      h('div', { class: 'table-scroll plain' }, h('table', { class: 'board-table holders-table' },
        h('thead', null, h('tr', null, h('th', null, '#'), h('th', null, 'Holder'), h('th', { class: 'num' }, '% supply'), h('th', { class: 'num' }, 'Amount'))),
        h('tbody', null, rows))),
      h('p', { class: 'soft small holders-note' }, `Holder data via ${sourceName(d.source)}, refreshed every 10 minutes. Percentages are of total supply — liquidity pools and burn addresses can appear as holders. Click any wallet to open it on the explorer.`));
  }).catch((e) => {
    wrap.replaceChildren(h('div', { class: 'row holders-head' }, h('h2', null, 'Holders')),
      h('p', { class: 'soft small' }, e.message || 'Holder data is unavailable right now.'));
  });
  return wrap;
}

// ---------- coin page ----------
let cleanup = null;
async function poolPage(chain, address) {
  app.replaceChildren(h('p', { class: 'soft' }, 'Loading coin…'));
  let data;
  try { data = await api(`/pool/${chain}/${encodeURIComponent(address)}`); }
  catch (e) { return app.replaceChildren(h('p', { class: 'bad' }, e.message)); }
  let p = data.pool;
  const d = data.listing?.details;
  const info = data.info || {};
  const baseAddr = p.base.address;
  const sym = p.base.symbol || '?';
  const pageUrl = `${location.origin}/${chain}/${p.address}`;
  const coinUrl = `${location.origin}/${chain}/${baseAddr}`;
  document.title = `${sym} — ${cfg.site}`;

  const priceEl = h('b'), liqEl = h('b'), volEl = h('b'), changeEl = h('b'), capEl = h('b');
  const paint = () => {
    document.title = `${sym} (${sym}) price, chart & trades — ${cfg.site}`;
    priceEl.textContent = usd(p.price);
    liqEl.textContent = usd(p.liquidity);
    volEl.textContent = usd(p.volume.h24);
    capEl.textContent = usd(p.mcap ?? p.fdv);
    changeEl.textContent = pct(p.change.h24);
    const ch = p.change.h24;
    changeEl.className = `chg ${ch === null || ch === undefined ? 'flat' : ch >= 0 ? 'up' : 'down'}`;
  };
  paint();

  // share / copy / watch actions
  const shareText = `$${sym} on ${cfg.site} — ${usd(p.price)} (${pct(p.change.h24)} 24h)`;
  const share = shareLinks(coinUrl, shareText);
  const copyBtn = (label, value) => {
    const b = h('button', { type: 'button', class: 'btn quiet btn-sm' }, label);
    b.addEventListener('click', () => copyText(value, b));
    return b;
  };
  const coinActions = h('div', { class: 'row coin-actions' },
    h('a', { class: 'trade-btn coin-trade', href: `https://dexscreener.com/${chain}/${p.address}`, target: '_blank', rel: 'noopener noreferrer' }, 'Trade ↗'),
    h('a', { class: 'btn quiet btn-sm', href: share.x, target: '_blank', rel: 'noopener noreferrer' }, 'Share on X'),
    h('a', { class: 'btn quiet btn-sm', href: share.telegram, target: '_blank', rel: 'noopener noreferrer' }, 'Telegram'),
    copyBtn('Copy CA', baseAddr), copyBtn('Copy link', coinUrl), watchStar(chain, baseAddr, sym));

  const dsrc = `https://dexscreener.com/${chain}/${p.address}?embed=1&theme=dark&trades=0&info=0`;
  const otherBox = h('div');
  api(`/tokens/${chain}/${encodeURIComponent(baseAddr)}`).then((t) => {
    const others = t.pools.filter((x) => x.address !== p.address).slice(0, 6);
    if (!others.length) return;
    otherBox.replaceChildren(h('section', { class: 'card' }, h('h2', null, `All ${sym} pairs`),
      h('div', { class: 'table-scroll plain' }, h('table', null, h('tbody', null, others.map((x) => h('tr', {
        class: 'row-link', onclick: () => go(`/${x.chain}/${x.address}`),
      }, h('td', null, h('div', { class: 'coin-cell' }, coinAv(x.base.symbol),
          h('div', null, h('b', null, x.base.symbol), h('span', { class: 'soft' }, ` / ${x.quote.symbol}`)))),
        h('td', { class: 'soft' }, x.dex || ''),
        h('td', { class: 'num' }, usd(x.price)),
        h('td', { class: 'num soft' }, usd(x.liquidity)))))))));
  }).catch(() => {});

  // safety card (loads independently so the chart never waits for the risk API)
  const safetyBox = h('section', { class: 'card safety-card' }, h('h2', null, 'Token safety'), h('p', { class: 'loader' }, 'Checking on-chain risk signals…'));
  api(`/safety/${chain}/${encodeURIComponent(baseAddr)}`).then(({ results }) => {
    const s = results?.[String(baseAddr).toLowerCase()];
    if (!s || !s.level || s.level === 'unknown') { safetyBox.remove(); return; }
    const flags = (s.flags || []).map((f) => h('li', { class: `risk-flag ${f.level}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), f.text));
    safetyBox.replaceChildren(
      h('div', { class: 'row safety-head' }, h('h2', null, 'Token safety'), safetyBadge(s),
        s.score !== null && s.score !== undefined ? h('span', { class: 'soft small' }, `Score ${s.score}/100`) : null,
        s.holders ? h('span', { class: 'soft small' }, `${Number(s.holders).toLocaleString('en-US')} holders`) : null),
      flags.length ? h('ul', { class: 'risk-flags' }, flags) : h('p', { class: 'soft' }, 'No risk flags found.'),
      h('p', { class: 'soft small safety-src' }, `Automated check by ${s.source === 'rugcheck' ? 'RugCheck' : 'GoPlus'}. Not financial advice — always do your own research.`));
  }).catch(() => safetyBox.remove());

  // live trades feed + active wallets (wallets aggregated from the recent swaps)
  const ex = explorerFor(chain);
  const tradesBody = h('tbody');
  const walletsBody = h('tbody');
  const tradesSummary = h('span', { class: 'soft small' });
  const shortTime = (t) => {
    const s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000);
    return s < 60 ? `${Math.floor(s)}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
  };
  let tradeFilter = 'all';
  let lastTrades = [];
  const TRADE_FILTERS = [['all', 'All'], ['buy', 'Buys'], ['sell', 'Sells'], ['big', '≥ $1k']];
  const filterBtns = TRADE_FILTERS.map(([key, label]) => h('button', {
    type: 'button', class: `pill-btn${key === 'all' ? ' on' : ''}`, 'aria-pressed': key === 'all' ? 'true' : 'false',
    onclick: () => {
      tradeFilter = key;
      filterBtns.forEach((b) => { const on = b.dataset.key === key; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
      paintTrades();
    },
  }, label));
  filterBtns.forEach((b, i) => { b.dataset.key = TRADE_FILTERS[i][0]; });
  const paintTrades = () => {
    const shown = lastTrades.filter((t) => (tradeFilter === 'all' ? true : tradeFilter === 'big' ? (Number(t.usd) || 0) >= 1000 : t.kind === tradeFilter));
    if (!shown.length) {
      tradesBody.replaceChildren(h('tr', null, h('td', { colspan: 7, class: 'soft' }, lastTrades.length ? 'No trades match this filter.' : 'No trades yet.')));
      return;
    }
    tradesBody.replaceChildren(...shown.map((t) => {
      const side = t.kind === 'buy';
      return h('tr', null,
        h('td', { class: 'soft small' }, h('span', { title: new Date(t.at).toLocaleString() }, shortTime(t.at))),
        h('td', null, h('span', { class: `side ${side ? 'buy' : 'sell'}` }, side ? 'Buy' : 'Sell')),
        h('td', { class: 'num' }, t.amount !== null && t.amount !== undefined ? Number(t.amount).toLocaleString('en-US', { maximumFractionDigits: 4 }) : '–'),
        h('td', { class: 'num soft' }, usd(t.price)),
        h('td', { class: 'num' }, usd(t.usd)),
        h('td', { class: 'hide-sm soft small' }, t.wallet ? (ex ? extLink(ex.addr(t.wallet), short(t.wallet)) : short(t.wallet)) : '–'),
        h('td', { class: 'hide-sm soft small' }, t.tx ? (ex ? extLink(ex.tx(t.tx), short(t.tx)) : short(t.tx)) : '–'));
    }));
  };
  const tradesCard = h('section', { class: 'card trades-card' },
    h('div', { class: 'row trades-head' }, h('h2', null, 'Live trades'), tradesSummary),
    h('div', { class: 'row trade-filters', role: 'group', 'aria-label': 'Filter trades' }, filterBtns),
    h('div', { class: 'table-scroll plain' }, h('table', { class: 'board-table trades-table' },
      h('thead', null, h('tr', null, h('th', null, 'Time'), h('th', null, 'Type'), h('th', { class: 'num' }, `Amount ${sym}`), h('th', { class: 'num' }, 'Price'), h('th', { class: 'num' }, 'Value'), h('th', { class: 'hide-sm' }, 'Wallet'), h('th', { class: 'hide-sm' }, 'Tx'))),
      tradesBody)),
    h('p', { class: 'soft small trades-note' }, 'Last 30 swaps on this pair, refreshed every few seconds. Click a wallet or transaction to open it on the explorer.'));

  const walletsCard = h('section', { class: 'card wallets-card' },
    h('div', { class: 'row trades-head' }, h('h2', null, 'Active wallets'), h('span', { class: 'soft small' }, 'From the last 30 swaps')),
    h('div', { class: 'table-scroll plain' }, h('table', { class: 'board-table wallets-table' },
      h('thead', null, h('tr', null, h('th', null, 'Wallet'), h('th', { class: 'num' }, 'Trades'), h('th', { class: 'num' }, 'Bought'), h('th', { class: 'num' }, 'Sold'), h('th', { class: 'num' }, 'Net'), h('th', { class: 'num hide-sm' }, 'Last'))),
      walletsBody)),
    h('p', { class: 'soft small trades-note' }, 'Wallets seen in the live trades feed, aggregated by bought and sold USD (not profit and loss). Click a wallet to open it on the explorer.'));

  const loadTrades = async () => {
    try {
      const { trades } = await api(`/trades/${chain}/${encodeURIComponent(p.address)}`);
      lastTrades = trades || [];
      if (!lastTrades.length) {
        tradesSummary.textContent = '';
        paintTrades();
        walletsBody.replaceChildren(h('tr', null, h('td', { colspan: 6, class: 'soft' }, 'No wallet activity yet.')));
        return;
      }
      let buysN = 0, sellsN = 0, usdVol = 0;
      const makers = new Set();
      const byWallet = new Map();
      for (const t of lastTrades) {
        if (t.kind === 'buy') buysN++; else sellsN++;
        const val = Number(t.usd) || 0;
        usdVol += val;
        if (!t.wallet) continue;
        makers.add(t.wallet);
        const w = byWallet.get(t.wallet) || { wallet: t.wallet, n: 0, bought: 0, sold: 0, last: null };
        w.n++;
        if (t.kind === 'buy') w.bought += val; else w.sold += val;
        if (!w.last || new Date(t.at) > new Date(w.last)) w.last = t.at;
        byWallet.set(t.wallet, w);
      }
      tradesSummary.textContent = `${buysN} buys · ${sellsN} sells · ${compactUsd(usdVol)} volume · ${makers.size} wallets`;
      paintTrades();
      const wallets = [...byWallet.values()].sort((a, b) => (b.bought + b.sold) - (a.bought + a.sold)).slice(0, 8);
      walletsBody.replaceChildren(...wallets.map((w) => {
        const net = w.bought - w.sold;
        const netCls = net > 0 ? ' net-in' : net < 0 ? ' net-out' : '';
        return h('tr', null,
          h('td', null, ex ? extLink(ex.addr(w.wallet), short(w.wallet)) : h('span', { class: 'mono' }, short(w.wallet))),
          h('td', { class: 'num' }, String(w.n)),
          h('td', { class: 'num' }, compactUsd(w.bought)),
          h('td', { class: 'num' }, compactUsd(w.sold)),
          h('td', { class: `num${netCls}` }, `${net > 0 ? '+' : net < 0 ? '−' : ''}${compactUsd(Math.abs(net))}`),
          h('td', { class: 'num soft small hide-sm' }, `${ago(w.last)} ago`));
      }));
    } catch {
      tradesSummary.textContent = 'Live trades are unavailable right now.';
      if (!lastTrades.length) {
        tradesBody.replaceChildren(h('tr', null, h('td', { colspan: 7, class: 'soft' }, 'Live trades are unavailable right now.')));
        walletsBody.replaceChildren(h('tr', null, h('td', { colspan: 6, class: 'soft' }, 'Live trades are unavailable right now.')));
      }
    }
  };
  loadTrades();

  // top holders + supply concentration (loads independently)
  const holdersBox = holdersCard(chain, baseAddr);

  // buy links
  const buys = buyLinks(chain, baseAddr);
  const buyCard = h('section', { class: 'card buy-card' },
    h('div', { class: 'row buy-head' }, h('h2', null, `Buy ${sym}`),
      h('span', { class: 'soft small' }, buys.length ? 'Opens a DEX aggregator in a new tab. Always check the contract address before swapping.' : 'Open the chart to swap on a DEX.')),
    h('div', { class: 'row buy-links' },
      buys.map(([label, url]) => h('a', { class: 'btn btn-sm', href: url, target: '_blank', rel: 'noopener noreferrer' }, label)),
      h('a', { class: 'btn quiet btn-sm', href: `https://dexscreener.com/${chain}/${p.base.address}`, target: '_blank', rel: 'noopener noreferrer' }, 'Chart on DexScreener')));

  // embeddable badge for paid projects
  const embedCode = `<a href="${coinUrl}" target="_blank" rel="noopener"><img src="${location.origin}/badge/${chain}/${baseAddr}.svg" alt="Paid on TDEX" height="56"></a>`;
  const embedCopy = h('button', { type: 'button', class: 'btn quiet copy-btn' }, 'Copy');
  embedCopy.addEventListener('click', () => copyText(embedCode, embedCopy));
  const badgeCard = d ? h('section', { class: 'card badge-card' },
    h('h2', null, 'Embed the badge'),
    h('p', { class: 'soft small' }, 'Show this badge on your website, docs or X profile and link straight back to this page.'),
    h('div', { class: 'row badge-preview' },
      h('img', { src: `/badge/${chain}/${encodeURIComponent(baseAddr)}.svg`, alt: 'Paid on TDEX badge', height: 56, width: 268 }),
      h('div', { class: 'copy-row', style: { flex: '1 1 320px' } }, h('code', { class: 'embed-code' }, embedCode), embedCopy))) : null;

  // boost options for an already-paid listing
  const boostCard = data.listing ? h('section', { class: 'card boost-card' },
    h('h2', null, `Boost $${sym}`),
    h('p', { class: 'soft small' }, `Boosts put this coin first in the Promoted strip on the home page for ${cfg.boostDays} days. Each boost is a separate USDC payment, no wallet connection needed, with its own tracked impressions and clicks. When it ends the coin stays listed permanently.`),
    h('div', { class: 'row boost-opts' }, cfg.boosts.map((amt) => {
      const b = h('button', {
        type: 'button', class: 'btn quiet btn-sm',
        onclick: async () => {
          const old = b.textContent; b.disabled = true; b.textContent = 'Creating order…';
          try { const o = await api('/orders', { kind: 'boost', chain, address: baseAddr, amount: amt }); go(`/order/${o.id}`); }
          catch (e) { alert(e.message); b.disabled = false; b.textContent = old; }
        },
      }, `Boost $${amt}`);
      return b;
    }))) : null;

  const listingCard = d ? h('section', { class: 'card' },
    d.banner ? h('img', { class: 'banner', src: d.banner, alt: '' }) : null,
    h('div', { class: 'row' },
      d.logo ? h('img', { class: 'logo', src: d.logo, alt: '' }) : null,
      h('h2', null, `About ${sym}`, ' ', h('span', { class: 'pill' }, 'Paid listing'),
        data.listing.boostTotal > 0 ? [' ', h('span', { class: 'pill boosted-pill' }, `Boosted · $${data.listing.boostTotal.toFixed(2)}`)] : null,
        d.communityUpdatedAt ? [' ', h('span', { class: 'pill community-pill', title: `Updated by the community · approved ${new Date(d.communityUpdatedAt).toLocaleString()}` }, 'Community updated')] : null)),
    d.description ? h('p', null, d.description) : null,
    h('div', { class: 'row' },
      d.website ? h('a', { class: 'btn quiet btn-sm', href: d.website, target: '_blank', rel: 'noopener nofollow ugc' }, 'Website') : null,
      d.twitter ? h('a', { class: 'btn quiet btn-sm', href: d.twitter, target: '_blank', rel: 'noopener nofollow ugc' }, 'X / Twitter') : null,
      d.telegram ? h('a', { class: 'btn quiet btn-sm', href: d.telegram, target: '_blank', rel: 'noopener nofollow ugc' }, 'Telegram') : null)) : null;

  // community takeover / edit requests for a listed coin
  const communityBox = d ? communityCard({ chain, address: baseAddr, sym, d }) : null;

  const aboutFallback = !d && info.description ? h('section', { class: 'card' }, h('h2', null, 'About'), h('p', null, info.description)) : null;

  app.replaceChildren(...[
    h('p', { class: 'crumb soft small' }, h('a', { href: '/explore', onclick: (e) => { e.preventDefault(); go('/explore'); } }, 'Explore'), ` / ${chain}`),
    h('div', { class: 'coin-head' },
      coinAv(sym, 'big'),
      h('div', { class: 'coin-title' },
        h('h1', null, p.base.name || sym, h('span', { class: 'sym' }, `$${sym}`),
          data.listing ? h('span', { class: 'pill paid-pill', title: 'This coin paid for a listing on TDEX' }, 'Paid listing') : null,
          data.listing?.boosts ? h('span', { class: 'pill boosted-pill', title: 'Promoted boosts purchased' }, `Boosted ×${data.listing.boosts}`) : null),
        h('p', { class: 'soft small' }, `${p.quote.symbol} on ${chain} · ${p.dex || 'DEX'} · pair `, h('span', { class: 'addr' }, p.address))),
      coinActions),
    h('div', { class: 'grid stats' },
      h('div', { class: 'stat' }, h('span', null, 'Price'), priceEl),
      h('div', { class: 'stat' }, h('span', null, 'Liquidity'), liqEl),
      h('div', { class: 'stat' }, h('span', null, '24h volume'), volEl),
      h('div', { class: 'stat' }, h('span', null, 'Market cap / FDV'), capEl),
      h('div', { class: 'stat' }, h('span', null, '24h change'), changeEl)),
    safetyBox,
    h('div', { class: 'card chart-card' },
      h('iframe', { class: 'chart', src: dsrc, title: 'Chart', allowFullscreen: true, referrerPolicy: 'strict-origin-when-cross-origin' })),
    listingCard,
    communityBox,
    aboutFallback,
    buyCard,
    holdersBox,
    tradesCard,
    walletsCard,
    boostCard,
    badgeCard,
    otherBox,
    h('section', { class: 'card' }, h('h2', null, `Is ${sym} yours?`),
      h('p', { class: 'soft' }, `Add its banner, story and links. $${(cfg.infoPrice * (100 - cfg.cut) / 100).toFixed(2)} of the $${cfg.infoPrice} goes into ads for it.`),
      h('a', { class: 'btn', href: `/list?chain=${chain}&address=${encodeURIComponent(baseAddr)}`, onclick: (e) => { e.preventDefault(); go(`/list?chain=${chain}&address=${encodeURIComponent(baseAddr)}`); } }, 'Add coin info')),
  ].filter(Boolean));

  const timer = setInterval(async () => {
    try { const n = await api(`/pool/${chain}/${encodeURIComponent(p.address)}`); p = n.pool; paint(); } catch { /* keep last values */ }
    loadTrades();
  }, 8000);
  cleanup = () => clearInterval(timer);
}

// ---------- portfolio lookup (read-only, no connection) ----------
function portfolioPage() {
  document.title = `Portfolio lookup — ${cfg.site}`;
  const q = new URLSearchParams(location.search);
  const addr = h('input', { type: 'search', placeholder: 'Paste a Solana wallet address…', value: q.get('address') || '', autocomplete: 'off', spellcheck: false, 'aria-label': 'Solana wallet address' });
  const err = h('p', { class: 'error' });
  const result = h('div');
  const load = async (address) => {
    const value = String(address || '').trim();
    err.textContent = ''; result.replaceChildren();
    if (!value) { err.textContent = 'Paste a Solana wallet address first.'; return; }
    history.replaceState(null, '', `/portfolio?address=${encodeURIComponent(value)}`);
    addr.value = value;
    result.replaceChildren(h('p', { class: 'loader' }, 'Reading wallet from Solana…'));
    let data;
    try { data = await api(`/portfolio/solana/${encodeURIComponent(value)}`); }
    catch (e) { err.textContent = e.message; result.replaceChildren(); return; }
    const chg = (v) => (v === null || v === undefined ? null : h('span', { class: `chg ${v >= 0 ? 'up' : 'down'}` }, pct(v)));
    const rows = data.tokens.map((t) => h('tr', { class: 'row-link', onclick: () => go(`/solana/${t.mint}`) },
      h('td', null, h('div', { class: 'coin-cell' }, coinAv(t.symbol || t.mint.slice(0, 2)),
        h('div', { class: 'coin-meta' }, h('div', { class: 'coin-sym' }, h('b', null, t.symbol ? `$${t.symbol}` : short(t.mint))),
          h('div', { class: 'soft small' }, t.name || short(t.mint))))),
      h('td', { class: 'num' }, fmtAmount(t.balance)),
      h('td', { class: 'num soft' }, t.price !== null ? usd(t.price) : '–'),
      h('td', { class: 'num hide-sm' }, chg(t.change24h)),
      h('td', { class: 'num price' }, t.value > 0 ? usd(t.value) : '–')));
    result.replaceChildren(
      h('div', { class: 'grid stats', style: { marginTop: '16px' } },
        h('div', { class: 'stat' }, h('span', null, 'Total value'), h('b', null, usd(data.total))),
        h('div', { class: 'stat' }, h('span', null, 'SOL'), h('b', null, fmtAmount(data.sol.amount)), h('span', { class: 'soft small' }, `${usd(data.sol.value)}${data.sol.price ? ` · ${usd(data.sol.price)}/SOL` : ''}`)),
        h('div', { class: 'stat' }, h('span', null, 'Tokens'), h('b', null, String(data.tokens.length))),
        h('div', { class: 'stat' }, h('span', null, 'With a market price'), h('b', null, `${data.priced}/${data.tokens.length}`))),
      h('div', { class: 'table-scroll plain', style: { marginTop: '14px' } }, h('table', { class: 'board-table' },
        h('thead', null, h('tr', null, h('th', null, 'Token'), h('th', { class: 'num' }, 'Balance'), h('th', { class: 'num' }, 'Price'), h('th', { class: 'num hide-sm' }, '24h'), h('th', { class: 'num' }, 'Value'))),
        h('tbody', null,
          h('tr', { class: 'row-link', onclick: () => go('/solana/So11111111111111111111111111111111111111112') },
            h('td', null, h('div', { class: 'coin-cell' }, coinAv('SOL'), h('div', { class: 'coin-meta' }, h('div', { class: 'coin-sym' }, h('b', null, 'SOL')), h('div', { class: 'soft small' }, 'Solana (native)')))),
            h('td', { class: 'num' }, fmtAmount(data.sol.amount)),
            h('td', { class: 'num soft' }, data.sol.price ? usd(data.sol.price) : '–'),
            h('td', { class: 'num hide-sm' }, chg(data.sol.change24h)),
            h('td', { class: 'num price' }, usd(data.sol.value))),
          rows))),
      h('p', { class: 'soft small', style: { marginTop: '10px' } }, `Read-only lookup for ${data.address}. Prices from DexScreener; tokens with no trading pair show no value. Click any token to open its chart and safety checks.`));
  };
  const form = h('form', { class: 'portfolio-form', onsubmit: (e) => { e.preventDefault(); load(addr.value); } }, addr, h('button', { class: 'btn' }, 'Look up'));
  app.replaceChildren(
    h('div', { class: 'page-head' },
      h('span', { class: 'eyebrow' }, 'Portfolio'),
      h('h1', null, 'Paste a wallet.', h('br'), h('span', { class: 'grad' }, 'See its coins.')),
      h('p', { class: 'lead' }, 'Read-only Solana portfolio lookup. Paste any wallet address — no connection, no signature, no login.')),
    h('div', { class: 'card' }, form, err, result));
  if (q.get('address')) load(q.get('address'));
}

// ---------- login ----------
function loginPage() {
  const err = h('p', { class: 'error' });
  const box = h('div', { class: 'wallets' });
  const draw = () => {
    box.replaceChildren(...['evm', 'solana'].filter((kind) => cfg.wallets?.[kind] ?? true).map((kind) => {
      const label = kind === 'evm' ? 'MetaMask' : 'Phantom';
      const b = h('button', { type: 'button', class: 'wallet', onclick: async () => {
        err.textContent = ''; b.disabled = true;
        try { me = await wallet.login(kind, api); drawHeader(); go('/account'); }
        catch (e) { err.textContent = e.message; b.disabled = false; }
      } },
      h('span', { class: 'pill' }, kind === 'evm' ? 'EVM' : 'SOL'),
      h('span', null, h('b', null, label), h('small', null, kind === 'evm' ? 'Pay with USDC on Base' : 'Pay with USDC on Solana')));
      return b;
    }));
  };
  if (!box.children.length) box.append(h('p', { class: 'note' }, 'Payments are not configured yet: the site owner has to add a receiving wallet.'));
  draw();
  app.replaceChildren(h('div', { style: { maxWidth: '480px' } },
    h('h1', null, 'Log in'), h('p', { class: 'lead' }, 'Use your wallet to pay for coins, see the ones you paid for and edit them for free.'),
    box, err,
    h('p', { class: 'soft small' }, 'You sign a message to prove the wallet is yours. It is free and moves no money.')));
}

// ---------- list ----------
function listPage() {
  document.title = `List a coin — ${cfg.site}`;
  const q = new URLSearchParams(location.search);
  const chainSel = h('select', { name: 'chain' }, cfg.chains.map((c) => h('option', { value: c.id, selected: c.id === (q.get('chain') || 'solana') }, c.name)));
  const addr = h('input', { name: 'address', required: true, value: q.get('address') || '', placeholder: 'Contract address', autocomplete: 'off', spellcheck: false });
  const verdict = h('p', { class: 'soft small' });
  const desc = h('textarea', { name: 'description', rows: 4, maxlength: 1000, placeholder: 'What is this coin about?' });
  const site = h('input', { name: 'website', type: 'url', placeholder: 'https://' });
  const tw = h('input', { name: 'twitter', type: 'url', placeholder: 'https://x.com/…' });
  const tg = h('input', { name: 'telegram', type: 'url', placeholder: 'https://t.me/…' });
  const logoInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  const bannerInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  const err = h('p', { class: 'error' });
  const submit = h('button', { class: 'btn' }, `Continue — pay $${cfg.infoPrice}`);
  const nets = cfg.payNetworks || [];
  const netSel = nets.length > 1
    ? h('select', { name: 'network' }, nets.map((n) => h('option', { value: n }, n === 'solana' ? 'Solana — USDC' : 'Base — USDC')))
    : null;

  const check = async () => {
    verdict.textContent = ''; if (!addr.value.trim()) return;
    verdict.textContent = 'Checking the contract…';
    try {
      const v = await api(`/check?chain=${chainSel.value}&address=${encodeURIComponent(addr.value.trim())}`);
      verdict.className = v.status === 'ok' ? 'ok small' : 'bad small';
      verdict.textContent = v.pool ? `${v.message} · ${usd(v.pool.price)} · ${usd(v.pool.liquidity)} liquidity` : v.message;
      submit.disabled = v.status === 'bad';
    } catch (e) { verdict.className = 'bad small'; verdict.textContent = e.message; }
  };
  chainSel.addEventListener('change', check); addr.addEventListener('change', check); check();
  const ads = cfg.infoPrice * (100 - cfg.cut) / 100;

  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    submit.disabled = true; submit.textContent = 'Creating order…';
    try {
      const o = await api('/orders', {
        kind: 'info', chain: chainSel.value, address: addr.value.trim(),
        description: desc.value, website: site.value.trim(), twitter: tw.value.trim(), telegram: tg.value.trim(),
        network: netSel?.value || undefined,
      });
      try {
        if (logoInput.files[0]) {
          submit.textContent = 'Uploading picture…';
          await uploadImage(o.id, 'logo', await shrinkImage(logoInput.files[0], 512, 512, 0.92));
        }
        if (bannerInput.files[0]) {
          submit.textContent = 'Uploading banner…';
          await uploadImage(o.id, 'banner', await shrinkImage(bannerInput.files[0], 1280, 640, 0.88));
        }
      } catch (imgErr) {
        // order exists; keep it, the user can retry images later
        alert(`Order created, but the image upload failed: ${imgErr.message}. You can continue and retry.`);
      }
      go(`/order/${o.id}`);
    } catch (x) { err.textContent = x.message; submit.disabled = false; submit.textContent = `Continue — pay $${cfg.infoPrice}`; }
  } },
  h('label', null, 'Chain', chainSel), h('label', null, 'Coin address (CA)', addr), verdict,
  h('label', null, 'Story', desc), h('label', null, 'Website (optional)', site),
  h('label', null, 'X / Twitter (optional)', tw), h('label', null, 'Telegram (optional)', tg),
  h('label', null, 'Coin picture (optional)', logoInput), h('label', null, 'Banner (optional)', bannerInput),
  netSel ? h('label', null, 'Pay with', netSel) : null,
  err, h('div', { style: { marginTop: '16px' } }, submit));

  app.replaceChildren(h('div', null,
    h('h1', null, 'List your coin, get ads with it'),
    h('p', { class: 'lead' }, `$${cfg.infoPrice} adds your coin’s story and links, and puts $${ads.toFixed(2)} of it into ads for the right people. Pay in USDC — no wallet login needed.`),
    h('div', { class: 'card' }, form),
    h('p', { class: 'note' }, `No wallet connection needed. After Continue you get a payment address — send the exact USDC amount from any wallet, exchange or Phantom and the listing is detected automatically. Listings are permanent: once paid they are never removed (only boosts run for ${cfg.boostDays} days).`),
    h('p', { class: 'soft small' }, `We keep ${cfg.cut}% to run the site and reviews. The rest is ad budget. Payments are checked on-chain and listings are approved automatically once the USDC arrives.`)));
}

// ---------- launch (create a memecoin on pump.fun) ----------
const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(new Error('Could not read the image.'));
  r.readAsDataURL(blob);
});
const launchSleep = (ms) => new Promise((r) => setTimeout(r, ms));
const launchImg = (l, cls = 'logo') => (l.image ? h('img', { class: cls, src: l.image, alt: '' }) : coinAv(l.symbol));

function launchHead() {
  return h('div', { class: 'page-head' },
    h('span', { class: 'eyebrow' }, 'Launch'),
    h('h1', null, 'Create a memecoin.', h('br'), h('span', { class: 'grad' }, 'Right from TDEX.')),
    h('p', { class: 'lead' }, `Launch on pump.fun with your Phantom wallet. Your wallet pays Solana's network + account rent (≈ ${cfg.launch.estRentSol} SOL) and a €${cfg.launch.feeEur} launch fee to TDEX. No custody: you sign every transaction.`));
}

// Quick-fill format, shared by the single form and the batch form:
// name | ticker | description | dev buy SOL | website | x | telegram   (only name + ticker are required).
const LAUNCH_LINE_EXAMPLE = 'Dolphin Coin | DOLPH | cute dolphin | 0.1 | dolphin.xyz | x.com/dolphin | t.me/dolphin';
const launchUrl = (v) => {
  const s = String(v || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  return /\.[a-z]{2,}/i.test(s) ? `https://${s.replace(/^\/+/, '')}` : s;
};
function parseLaunchLines(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let parts;
    if (line.includes('|')) parts = line.split('|');
    else if (line.includes('\t')) parts = line.split('\t');
    else if (line.includes(';')) parts = line.split(';');
    else parts = line.split(',');
    parts = parts.map((p) => p.trim());
    const [name = '', symbol = '', description = '', devBuy = '', website = '', twitter = '', telegram = ''] = parts;
    if (/^(name|nombre)$/i.test(name) && /^(symbol|ticker|s[ií]mbolo)$/i.test(symbol)) continue; // pasted CSV header
    if (!name || !symbol) continue;
    const buy = Number(String(devBuy).replace(',', '.').replace(/[^0-9.]/g, '')) || 0;
    out.push({
      name, symbol: symbol.replace(/^\$/, '').toUpperCase(), description, devBuySol: buy,
      website: launchUrl(website), twitter: launchUrl(twitter), telegram: launchUrl(telegram),
    });
  }
  return out;
}
function launchTabs(active) {
  const tab = (key, href, label) => h('a', {
    class: `launch-tab${active === key ? ' active' : ''}`, href,
    onclick: (e) => { e.preventDefault(); go(href); },
  }, label);
  return h('div', { class: 'launch-tabs' },
    tab('single', '/launch', 'Una moneda'),
    tab('batch', '/launch/batch', `Lote de hasta ${cfg.launch.maxBatch}`));
}
function launchPasteCard(multi, onFill) {
  const ta = h('textarea', {
    rows: multi ? 4 : 2, spellcheck: false,
    placeholder: multi ? `${LAUNCH_LINE_EXAMPLE}\nPepe Solana | PEPES | another coin | 0 | pepesol.xyz | x.com/pepesol` : LAUNCH_LINE_EXAMPLE,
  });
  const msg = h('p', { class: 'soft small launch-paste-msg' });
  const btn = h('button', { type: 'button', class: 'btn quiet small-btn', onclick: () => {
    const rows = parseLaunchLines(ta.value);
    if (!rows.length) { msg.textContent = 'No valid coins found. Each line needs at least a name and a ticker, separated by | (also works with tab, ; or ,).'; return; }
    const used = multi ? Math.min(rows.length, cfg.launch.maxBatch) : 1;
    onFill(rows.slice(0, used));
    msg.textContent = rows.length > used
      ? `Filled ${used} coin${used === 1 ? '' : 's'} (max per batch: ${cfg.launch.maxBatch}).`
      : `Filled ${used} coin${used === 1 ? '' : 's'}. Check the form and launch.`;
  } }, 'Rellenar');
  return h('div', { class: 'card launch-paste' },
    h('b', null, 'Pegado rápido'),
    h('p', { class: 'soft small' }, multi
      ? 'Paste one coin per line: name | ticker | description | dev buy SOL | website | x | telegram (only name and ticker are required; tab, ; or comma also work). Images are added per coin below.'
      : 'Paste one line in the same format to fill this form at once: name | ticker | description | dev buy SOL | website | x | telegram.'),
    ta, h('div', { class: 'launch-paste-actions' }, btn, msg));
}
function launchAiCard(multi, onFill) {
  const max = multi ? cfg.launch.maxBatch : 1;
  const ta = h('textarea', { rows: multi ? 3 : 2, spellcheck: false, placeholder: multi
    ? 'https://x.com/user/status/1234567890\nhttps://x.com/other/status/9876543210\n(or the tweet text — one tweet per line)'
    : 'https://x.com/user/status/1234567890 — or paste the tweet text' });
  const hint = h('input', { maxlength: 200, autocomplete: 'off', placeholder: 'Optional angle (e.g. "space dolphin", "funny", "for cat lovers")' });
  const msg = h('p', { class: 'soft small launch-paste-msg' });
  const btn = h('button', { type: 'button', class: 'btn primary small-btn', onclick: async () => {
    msg.textContent = ''; msg.classList.remove('bad');
    const lines = ta.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const urls = lines.filter((l) => /^https?:\/\//i.test(l));
    let tweets;
    if (urls.length) tweets = urls.slice(0, max).map((url) => ({ url }));
    else if (multi) tweets = lines.filter((l) => l.length >= 2).slice(0, max).map((text) => ({ text }));
    else if (ta.value.trim().length >= 2) tweets = [{ text: ta.value.trim().slice(0, 2000) }];
    else tweets = [];
    if (!tweets.length) { msg.textContent = 'Paste one or more tweet links (or the tweet text) first.'; return; }
    btn.disabled = true; const old = btn.textContent; btn.textContent = 'Generating…';
    try {
      const r = await api('/launch/ai', { tweets, hint: hint.value.trim() });
      if (!r.coins?.length) throw new Error('The AI returned no coins. Try again.');
      const used = Math.min(r.coins.length, max);
      onFill(r.coins.slice(0, used));
      msg.textContent = r.ai
        ? `Done — filled ${used} coin${used === 1 ? '' : 's'} with AI. Check and edit anything below.`
        : 'The free AI was busy, so the coin was built straight from the tweet text. Edit anything below or try again.';
    } catch (e) { msg.textContent = e.message; msg.classList.add('bad'); }
    btn.disabled = false; btn.textContent = old;
  } }, 'Generate with AI');
  return h('div', { class: 'card launch-paste launch-ai' },
    h('b', null, multi ? 'Create with AI from X (Twitter) — whole batch' : 'Create with AI from X (Twitter)'),
    h('p', { class: 'soft small' }, multi
      ? `Paste up to ${max} tweet links (one per line) or the tweet text (one tweet per line); a free AI writes the name, ticker and description of each coin and fills the slots below. You can still edit everything and add images.`
      : 'Paste a tweet link or the tweet text; a free AI writes the coin name, ticker and description for you. You can still edit everything.'),
    ta, hint, h('div', { class: 'launch-paste-actions' }, btn, msg));
}

function launchCard(l) {
  return h('a', { class: 'launch-card', href: `/launch/${l.id}`, onclick: (e) => { e.preventDefault(); go(`/launch/${l.id}`); } },
    launchImg(l),
    h('div', { style: { minWidth: 0 } },
      h('b', null, `$${l.symbol}`),
      h('small', { class: 'launch-name' }, l.name),
      h('small', { class: 'mono' }, short(l.mint))));
}

async function launchPage(id, sub) {
  document.title = `Launch a coin — ${cfg.site}`;
  if (!cfg.launch?.enabled) {
    return app.replaceChildren(launchHead(), h('div', { class: 'card' }, h('p', { class: 'note' }, 'Launches are not available right now.')));
  }
  const auto = new URLSearchParams(location.search).get('go') === '1';
  if (id === 'batch') return sub ? launchBatchStatusPage(sub, auto) : launchBatchFormPage();
  if (id) return launchStatusPage(id, auto);

  const name = h('input', { name: 'name', required: true, maxlength: 32, placeholder: 'e.g. Dolphin Coin', autocomplete: 'off' });
  const symbol = h('input', { name: 'symbol', required: true, maxlength: 10, placeholder: 'e.g. DOLPH', autocomplete: 'off', spellcheck: false });
  const desc = h('textarea', { name: 'description', rows: 3, maxlength: 500, placeholder: 'What is this coin about? (optional)' });
  const imageInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  const website = h('input', { name: 'website', type: 'url', placeholder: 'https://' });
  const twitter = h('input', { name: 'twitter', type: 'url', placeholder: 'https://x.com/…' });
  const telegram = h('input', { name: 'telegram', type: 'url', placeholder: 'https://t.me/…' });
  const devBuy = h('input', { name: 'devBuySol', type: 'number', min: 0, max: cfg.launch.maxDevBuySol, step: 0.05, value: '0' });
  const fee = h('p', { class: 'fee-line' }, 'Loading live SOL price…');
  const err = h('p', { class: 'error' });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, `Launch coin — €${cfg.launch.feeEur} fee`);

  const recent = h('div');
  api('/launches').then(({ launches }) => {
    if (launches.length) {
      recent.replaceChildren(
        h('div', { class: 'section-label' }, 'Recently launched on TDEX'),
        h('div', { class: 'launch-grid' }, launches.map(launchCard)));
    }
  }).catch(() => {});

  if (!me || me.kind !== 'solana') {
    const connect = h('button', { class: 'btn primary', onclick: async () => {
      err.textContent = ''; connect.disabled = true;
      try { me = await wallet.login('solana', api); drawHeader(); go('/launch'); }
      catch (e) { err.textContent = e.message; connect.disabled = false; }
    } }, me ? 'Switch to Phantom' : 'Connect Phantom');
    return app.replaceChildren(launchHead(), launchTabs('single'),
      h('div', { class: 'card launch-connect' },
        h('p', null, me ? 'You are logged in with MetaMask. Launching a coin needs a Solana wallet (Phantom).' : 'Connect your Phantom wallet to launch a coin. Logging in is free — you only sign a message.'),
        connect, err),
      recent);
  }

  let quote = null;
  const paintFee = () => {
    if (!quote) return;
    const dev = Math.max(0, Number(devBuy.value) || 0);
    const total = quote.commissionSol + cfg.launch.estRentSol + dev;
    fee.replaceChildren(
      h('b', null, `Launch fee €${cfg.launch.feeEur} ≈ ${quote.commissionSol.toFixed(4)} SOL`), ` (SOL ≈ €${quote.solEur.toFixed(2)})`,
      h('br'),
      `Network + rent ≈ ${cfg.launch.estRentSol} SOL`, dev > 0 ? ` · dev buy ${dev} SOL (stays in your tokens)` : ' · dev buy 0 SOL',
      h('br'),
      h('b', null, `Have ≈ ${total.toFixed(4)} SOL in your wallet`), ' plus a little extra for network fees.');
  };
  api('/launch/quote').then((q) => { quote = q; paintFee(); }).catch((e) => { fee.textContent = e.message; });
  devBuy.addEventListener('input', paintFee);

  const fill = (row) => {
    name.value = row.name || ''; symbol.value = row.symbol || ''; desc.value = row.description || '';
    website.value = row.website || ''; twitter.value = row.twitter || ''; telegram.value = row.telegram || '';
    devBuy.value = String(row.devBuySol || 0); paintFee();
  };
  const ai = cfg.launch.ai ? launchAiCard(false, ([row]) => fill(row)) : null;
  const paste = launchPasteCard(false, ([row]) => fill(row));

  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    if (!quote) { err.textContent = 'Still loading the live fee, try again in a second.'; return; }
    submit.disabled = true; submit.textContent = 'Preparing…';
    try {
      let image;
      if (imageInput.files[0]) image = await blobToDataUrl(await shrinkImage(imageInput.files[0], 512, 512, 0.9));
      const created = await api('/launch', {
        name: name.value, symbol: symbol.value, description: desc.value,
        website: website.value, twitter: twitter.value, telegram: telegram.value,
        devBuySol: Number(devBuy.value) || 0, image,
      });
      go(`/launch/${created.id}?go=1`);
    } catch (x) { err.textContent = x.message; submit.disabled = false; submit.textContent = `Launch coin — €${cfg.launch.feeEur} fee`; }
  } },
  h('label', null, 'Name', name),
  h('label', null, 'Ticker', symbol),
  h('label', null, 'Description (optional)', desc),
  h('label', null, 'Image (optional, PNG/JPG/WebP — square looks best)', imageInput),
  h('label', null, 'Website (optional)', website),
  h('label', null, 'X / Twitter (optional)', twitter),
  h('label', null, 'Telegram (optional)', telegram),
  h('label', null, `Dev buy in SOL (optional, 0–${cfg.launch.maxDevBuySol})`, devBuy),
  fee, err,
  h('div', { style: { marginTop: '16px' } }, submit));

  app.replaceChildren(launchHead(), launchTabs('single'), ai, paste,
    h('div', { class: 'card' }, form),
    h('p', { class: 'note' }, `The €${cfg.launch.feeEur} launch fee is a non-refundable service fee paid in SOL to the TDEX wallet. The coin itself is created and owned by your wallet on pump.fun; supply, decimals and the bonding curve are set by pump. Coins launched here appear in pump.fun and on DexScreener once indexed.`),
    recent);
}

// ---------- batch launch: up to LAUNCH_MAX_BATCH coins, one fee transfer, one Phantom signature per coin ----------
async function launchBatchFormPage() {
  const max = cfg.launch.maxBatch;
  const head = h('div', { class: 'page-head' },
    h('span', { class: 'eyebrow' }, 'Launch · batch'),
    h('h1', null, `Create up to ${max} coins.`, h('br'), h('span', { class: 'grad' }, 'In one go.')),
    h('p', { class: 'lead' }, `Fill the batch (or paste a list), pay every launch fee in one SOL transfer and confirm each creation in Phantom. Each coin still pays its own Solana network + rent (≈ ${cfg.launch.estRentSol} SOL) and its optional dev buy.`));

  const err = h('p', { class: 'error' });
  if (!me || me.kind !== 'solana') {
    const connect = h('button', { class: 'btn primary', onclick: async () => {
      err.textContent = ''; connect.disabled = true;
      try { me = await wallet.login('solana', api); drawHeader(); go('/launch/batch'); }
      catch (e) { err.textContent = e.message; connect.disabled = false; }
    } }, me ? 'Switch to Phantom' : 'Connect Phantom');
    return app.replaceChildren(head, launchTabs('batch'),
      h('div', { class: 'card launch-connect' },
        h('p', null, me ? 'You are logged in with MetaMask. Launching coins needs a Solana wallet (Phantom).' : 'Connect your Phantom wallet to launch coins. Logging in is free — you only sign a message.'),
        connect, err));
  }

  let quote = null;
  const slots = [];
  const paintFee = () => {
    if (!quote) return;
    const filled = slots.filter((s) => s.filled());
    const n = filled.length;
    const fee = cfg.launch.feeEur * n;
    const commission = quote.commissionSol * n;
    const rent = cfg.launch.estRentSol * n;
    const dev = filled.reduce((a, s) => a + Math.max(0, Number(s.devBuy.value) || 0), 0);
    const total = commission + rent + dev;
    feeEl.replaceChildren(
      h('b', null, n ? `${n} × €${cfg.launch.feeEur} = €${fee.toFixed(2)} ≈ ${commission.toFixed(4)} SOL` : `${cfg.launch.feeEur} € per coin · ${commission.toFixed(4)} SOL each`),
      ` (SOL ≈ €${quote.solEur.toFixed(2)})`, h('br'),
      `Network + rent ≈ ${rent.toFixed(4)} SOL`, dev > 0 ? ` · dev buys ${dev} SOL (stay in your tokens)` : ' · no dev buy', h('br'),
      h('b', null, `Have ≈ ${total.toFixed(4)} SOL in your wallet`), ' plus a little extra for network fees.');
  };
  const feeEl = h('p', { class: 'fee-line' }, 'Loading live SOL price…');
  api('/launch/quote').then((q) => { quote = q; paintFee(); }).catch((e) => { feeEl.textContent = e.message; });

  for (let i = 0; i < max; i++) {
    const name = h('input', { maxlength: 32, placeholder: 'e.g. Dolphin Coin', autocomplete: 'off' });
    const symbol = h('input', { maxlength: 10, placeholder: 'DOLPH', autocomplete: 'off', spellcheck: false });
    const desc = h('textarea', { rows: 2, maxlength: 500, placeholder: 'What is this coin about? (optional)' });
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
    const website = h('input', { type: 'url', placeholder: 'https://' });
    const twitter = h('input', { type: 'url', placeholder: 'https://x.com/…' });
    const telegram = h('input', { type: 'url', placeholder: 'https://t.me/…' });
    const devBuy = h('input', { type: 'number', min: 0, max: cfg.launch.maxDevBuySol, step: 0.05, value: '0' });
    const sub = h('small', { class: 'soft launch-slot-sub' }, 'empty');
    const clear = h('button', { type: 'button', class: 'btn quiet small-btn', onclick: (e) => {
      e.preventDefault(); e.stopPropagation();
      for (const el of [name, symbol, desc, website, twitter, telegram]) el.value = '';
      devBuy.value = '0'; file.value = '';
      sub.textContent = 'empty'; paintFee();
    } }, 'Clear');
    const slot = {
      i, name, symbol, desc, file, website, twitter, telegram, devBuy,
      filled: () => Boolean(name.value.trim() || symbol.value.trim() || desc.value.trim() || website.value.trim() || twitter.value.trim() || telegram.value.trim() || Number(devBuy.value) > 0 || file.files[0]),
      clear: () => { for (const el of [name, symbol, desc, website, twitter, telegram]) el.value = ''; devBuy.value = '0'; file.value = ''; },
      set: (row) => {
        name.value = row.name || ''; symbol.value = row.symbol || ''; desc.value = row.description || '';
        website.value = row.website || ''; twitter.value = row.twitter || ''; telegram.value = row.telegram || '';
        devBuy.value = String(row.devBuySol || 0);
      },
      paintSub: () => {
        const n = name.value.trim(), s = symbol.value.trim().replace(/^\$/, '').toUpperCase();
        sub.textContent = n || s ? `${s ? '$' + s : ''}${s && n ? ' — ' : ''}${n}` : 'empty';
      },
    };
    const touch = () => { slot.paintSub(); paintFee(); };
    for (const el of [name, symbol, desc, website, twitter, telegram, devBuy]) el.addEventListener('input', touch);
    file.addEventListener('change', touch);
    slot.el = h('details', { class: 'card launch-slot', open: i === 0 },
      h('summary', null, h('b', null, `Coin ${i + 1}`), sub, clear),
      h('div', { class: 'launch-slot-grid' },
        h('label', null, 'Name', name),
        h('label', null, 'Ticker', symbol),
        h('label', { class: 'span-2' }, 'Description (optional)', desc),
        h('label', null, 'Image (optional, PNG/JPG/WebP)', file),
        h('label', null, `Dev buy in SOL (optional, 0–${cfg.launch.maxDevBuySol})`, devBuy),
        h('label', null, 'Website (optional)', website),
        h('label', null, 'X / Twitter (optional)', twitter),
        h('label', null, 'Telegram (optional)', telegram)));
    slots.push(slot);
  }

  const fillSlots = (rows) => {
    for (const s of slots) { s.clear(); s.paintSub(); }
    rows.forEach((row, i) => slots[i].set(row));
    slots.forEach((s) => s.paintSub());
    paintFee();
  };
  const ai = cfg.launch.ai ? launchAiCard(true, fillSlots) : null;
  const paste = launchPasteCard(true, fillSlots);

  const submit = h('button', { class: 'btn primary', type: 'submit' }, 'Launch batch');
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    if (!quote) { err.textContent = 'Still loading the live fee, try again in a second.'; return; }
    const filled = slots.filter((s) => s.filled());
    if (!filled.length) { err.textContent = 'Fill in at least one coin (or paste a list above).'; return; }
    for (const s of filled) {
      if (!s.name.value.trim()) { err.textContent = `Coin ${s.i + 1}: give it a name.`; return; }
      if (!s.symbol.value.trim()) { err.textContent = `Coin ${s.i + 1}: give it a ticker.`; return; }
    }
    submit.disabled = true; submit.textContent = 'Preparing…';
    try {
      const coins = [];
      for (const s of filled) {
        let image;
        if (s.file.files[0]) image = await blobToDataUrl(await shrinkImage(s.file.files[0], 512, 512, 0.9));
        coins.push({
          name: s.name.value.trim(), symbol: s.symbol.value.trim(), description: s.desc.value.trim(),
          website: s.website.value.trim(), twitter: s.twitter.value.trim(), telegram: s.telegram.value.trim(),
          devBuySol: Math.max(0, Number(s.devBuy.value) || 0), image,
        });
      }
      const created = await api('/launch/batch', { coins });
      go(`/launch/batch/${created.id}?go=1`);
    } catch (x) { err.textContent = x.message; submit.disabled = false; submit.textContent = 'Launch batch'; }
  } },
  slots.map((s) => s.el), feeEl, err,
  h('div', { style: { marginTop: '14px' } }, submit));

  app.replaceChildren(head, launchTabs('batch'), ai, paste, form,
    h('p', { class: 'note' }, `The launch fee (€${cfg.launch.feeEur} per coin) is a non-refundable service fee paid in SOL to the TDEX wallet in one transfer for the whole batch. Each coin is created and owned by your wallet on pump.fun; supply, decimals and the bonding curve are set by pump. If one coin fails you can retry it without paying the fee again.`));
}

async function launchBatchStatusPage(id, auto) {
  document.title = `Batch launch — ${cfg.site}`;
  const head = h('div', { class: 'page-head' },
    h('span', { class: 'eyebrow' }, 'Launch · batch'),
    h('h1', null, 'Batch ', h('span', { class: 'grad' }, 'launch')));
  let batch;
  try { batch = await api(`/launch/batch/${id}`); }
  catch (e) { app.replaceChildren(head, launchTabs('batch'), h('p', { class: 'bad' }, e.message)); return; }
  let timer = null, busy = false, errMsg = '', stepMsg = '';
  const stopPolling = () => { if (timer) { clearInterval(timer); timer = null; } };
  cleanup = () => stopPolling();
  const box = h('div');
  const sigOf = (b) => `${b.paid}|${b.payTx || ''}|${b.launches.map((l) => `${l.id}:${l.status}:${l.error || ''}:${l.createTx || ''}`).join(',')}`;
  const anySubmitted = () => batch.launches.some((l) => l.status === 'submitted');
  const left = () => batch.launches.filter((l) => l.status === 'paid' || l.status === 'failed');
  const LABEL = { draft: 'Unpaid', paid: 'Ready', submitted: 'Sending…', confirmed: 'Live', failed: 'Failed' };

  const coinRow = (l) => h('div', { class: `launch-batch-row ${l.status}` },
    launchImg(l, 'logo launch-logo sm'),
    h('div', { class: 'lb-main' },
      h('div', null, h('b', null, `$${l.symbol}`), ' ', h('span', { class: 'soft' }, l.name)),
      h('div', { class: 'soft small' },
        l.status === 'confirmed' ? `Mint: ${short(l.mint)}`
          : l.status === 'failed' ? (l.error || 'The creation failed.')
            : l.status === 'draft' ? 'Waiting for the batch payment'
              : l.status === 'paid' ? 'Ready — confirm in Phantom when creating' : 'Sent to Solana, waiting for confirmation…')),
    h('span', { class: `lb-chip ${l.status}` }, LABEL[l.status] || l.status),
    l.status === 'confirmed' ? h('div', { class: 'row launch-links lb-links' },
      h('a', { class: 'btn quiet small-btn', href: l.pumpUrl, target: '_blank', rel: 'noopener' }, 'pump.fun'),
      h('a', { class: 'btn quiet small-btn', href: l.dexscreenerUrl, target: '_blank', rel: 'noopener' }, 'DexScreener'),
      h('a', { class: 'btn quiet small-btn', href: `${l.explorer}/account/${l.mint}`, target: '_blank', rel: 'noopener' }, 'Solscan'),
      h('a', { class: 'btn quiet small-btn', href: `/solana/${l.mint}`, onclick: (e) => { e.preventDefault(); go(`/solana/${l.mint}`); } }, 'TDEX')) : null);

  const paint = () => {
    const actions = [];
    if (batch.owner) {
      if (!batch.paid) {
        actions.push(h('button', { class: 'btn primary', disabled: busy || !!stepMsg, onclick: run },
          busy || stepMsg ? 'Working…' : `Pay batch fee (€${batch.feeEurTotal.toFixed(2)} ≈ ${batch.commissionSol.toFixed(4)} SOL)`));
      } else {
        const pending = left().length;
        if (pending) {
          const started = batch.launches.some((l) => l.status === 'confirmed' || l.status === 'submitted');
          actions.push(h('button', { class: 'btn primary', disabled: busy || !!stepMsg, onclick: run },
            busy || stepMsg ? 'Working…' : `${started ? 'Create the rest' : 'Create all in Phantom'} (${pending})`));
        }
      }
    }
    let statusText = '';
    if (!batch.owner) statusText = batch.paid ? 'The creator is creating the coins…' : 'Waiting for the creator to pay the batch fee.';
    else if (!batch.paid && !busy) statusText = 'Pay the batch fee in Phantom (one transfer for every coin), then sign each coin creation.';
    else if (batch.paid && !busy && left().length) statusText = 'Fee paid. Press the button to sign the creation of the remaining coins in Phantom, one after another.';
    else if (batch.paid && anySubmitted()) statusText = 'Transactions sent to Solana — waiting for confirmation…';
    else if (batch.paid && !left().length && !batch.launches.some((l) => l.status === 'submitted')) statusText = 'All coins in this batch are live on pump.fun.';
    box.replaceChildren(h('div', { class: 'card launch-status' },
      h('div', { class: 'launch-batch-head' },
        h('div', null, h('b', null, `${batch.launches.length} coin${batch.launches.length === 1 ? '' : 's'} in this batch`), ' ',
          h('span', { class: 'soft' }, batch.paid ? '· fee paid' : '· payment pending')),
        h('div', { class: 'soft small' }, `€${batch.feeEurTotal.toFixed(2)} (${batch.launches.length} × €${batch.feeEur.toFixed(2)}) ≈ ${batch.commissionSol.toFixed(4)} SOL · SOL ≈ €${batch.solEur.toFixed(2)}`)),
      stepMsg ? h('p', { class: 'launch-step-msg' }, stepMsg) : null,
      (!busy && errMsg) ? h('p', { class: 'launch-err' }, errMsg) : null,
      statusText ? h('p', { class: 'note' }, statusText) : null,
      actions.length ? h('div', { class: 'row launch-links' }, actions) : null,
      h('div', { class: 'launch-batch-list' }, batch.launches.map(coinRow))));
  };

  const refresh = async () => {
    try {
      const fresh = await api(`/launch/batch/${id}`);
      if (sigOf(fresh) !== sigOf(batch)) { batch = fresh; paint(); }
    } catch { /* RPC hiccup: poll again */ }
    if (!anySubmitted() && !busy) stopPolling();
  };
  const ensurePolling = () => {
    if (anySubmitted()) { if (!timer) timer = setInterval(refresh, 2500); }
    else if (!busy) stopPolling();
  };

  const run = async () => {
    if (busy) return;
    busy = true; errMsg = ''; stepMsg = ''; paint();
    const attempted = new Set();
    try {
      if (!batch.paid) {
        stepMsg = 'Confirm the batch fee payment in Phantom…'; paint();
        const p = await api(`/launch/batch/${id}/pay-tx`, {});
        if (p.paid) {
          batch = await api(`/launch/batch/${id}`);
        } else {
          const sig = await wallet.sendSolana(me, p.transaction);
          stepMsg = 'Waiting for the payment to land on Solana…'; paint();
          let ok = false, lastErr;
          for (let i = 0; i < 10; i++) {
            try { batch = await api(`/launch/batch/${id}/pay`, { signature: sig }); ok = true; break; }
            catch (e) { lastErr = e; if (!/not found yet/i.test(e.message)) break; await launchSleep(1500); }
          }
          if (!ok) throw lastErr || new Error('Payment not confirmed yet. Reload in a moment.');
        }
      }
      const todo = () => batch.launches.filter((l) => (l.status === 'paid' || l.status === 'failed') && !attempted.has(l.id));
      const total = todo().length;
      let n = 0;
      while (todo().length) {
        const coin = todo()[0];
        attempted.add(coin.id);
        n++;
        stepMsg = `$${coin.symbol}: building the pump.fun transaction…`; paint();
        const built = await api(`/launch/${coin.id}/build`, {});
        stepMsg = `Confirm in Phantom to create $${coin.symbol} (${n} of ${total})…`; paint();
        const signed = await wallet.signSolanaTx(me, built.transaction);
        stepMsg = `Sending $${coin.symbol} to Solana…`; paint();
        await api(`/launch/${coin.id}/submit`, signed);
        batch = await api(`/launch/batch/${id}`);
        paint();
      }
    } catch (e) {
      errMsg = e.message;
      try { batch = await api(`/launch/batch/${id}`); } catch { /* keep the last state */ }
    }
    busy = false; stepMsg = ''; paint();
    ensurePolling();
  };

  app.replaceChildren(head, launchTabs('batch'), box);
  paint();
  ensurePolling();
  if (auto && batch.owner) {
    history.replaceState(null, '', `/launch/batch/${id}`);
    if (!batch.paid || left().length) run();
  }
}

async function launchStatusPage(id, auto) {
  app.replaceChildren(launchHead(), h('p', { class: 'soft' }, 'Loading launch…'));
  let launch;
  try { launch = await api(`/launch/${id}`); }
  catch (e) { app.replaceChildren(launchHead(), h('p', { class: 'bad' }, e.message)); return; }
  let timer = null, busy = false, errMsg = '', stepMsg = '';
  const stopPolling = () => { if (timer) { clearInterval(timer); timer = null; } };
  cleanup = () => stopPolling();
  const box = h('div');

  const steps = () => {
    const done = (n) => {
      const s = launch.status;
      if (s === 'confirmed') return true;
      if (n === 1) return s !== 'draft';
      if (n === 2) return s === 'submitted';
      return false;
    };
    const labels = [
      ['Pay the launch fee', `€${launch.feeEur} ≈ ${launch.commissionSol.toFixed(4)} SOL${launch.paidAt ? ' · paid' : ''}`],
      ['Create the coin', `Solana network + rent paid by your wallet${launch.devBuySol > 0 ? ` · dev buy ${launch.devBuySol} SOL` : ''}`],
      ['Confirmed on Solana', launch.status === 'confirmed' ? 'Your coin is live' : 'usually a few seconds'],
    ];
    const s = launch.status;
    const current = s === 'draft' ? 0 : (s === 'confirmed' ? -1 : (s === 'submitted' ? 2 : 1));
    return h('ol', { class: 'launch-steps' }, labels.map(([title, sub], i) => h('li', { class: done(i + 1) ? 'done' : (i === current ? 'now' : '') },
      h('b', null, title), h('small', null, sub))));
  };

  const paint = () => {
    const s = launch.status;
    const actions = [];
    if (launch.owner) {
      if (s === 'draft' && launch.batchId) actions.push(h('a', { class: 'btn primary', href: `/launch/batch/${launch.batchId}`, onclick: (e) => { e.preventDefault(); go(`/launch/batch/${launch.batchId}`); } }, 'Go to the batch to pay'));
      else if (s === 'draft') actions.push(h('button', { class: 'btn primary', disabled: busy || !!(stepMsg), onclick: run }, busy || stepMsg ? 'Paying…' : `Pay launch fee (${launch.commissionSol.toFixed(4)} SOL)`));
      if (s === 'paid' || s === 'failed') actions.push(h('button', { class: 'btn primary', disabled: busy || !!(stepMsg), onclick: run }, busy || stepMsg ? 'Working…' : (s === 'failed' ? 'Try creating the coin again' : 'Create the coin in Phantom')));
      if (launch.batchId && s !== 'draft') actions.push(h('a', { class: 'btn quiet', href: `/launch/batch/${launch.batchId}`, onclick: (e) => { e.preventDefault(); go(`/launch/batch/${launch.batchId}`); } }, 'View batch'));
    }
    if (s === 'confirmed') {
      actions.push(
        h('a', { class: 'btn primary', href: launch.pumpUrl, target: '_blank', rel: 'noopener' }, 'View on pump.fun'),
        h('a', { class: 'btn quiet', href: launch.dexscreenerUrl, target: '_blank', rel: 'noopener' }, 'DexScreener'),
        h('a', { class: 'btn quiet', href: `${launch.explorer}/account/${launch.mint}`, target: '_blank', rel: 'noopener' }, 'Solscan'),
        h('a', { class: 'btn quiet', href: `/solana/${launch.mint}`, onclick: (e) => { e.preventDefault(); go(`/solana/${launch.mint}`); } }, 'Open in TDEX'));
    }
    let statusText = '';
    if (s === 'draft' && !launch.owner) statusText = 'Waiting for the creator to pay the launch fee.';
    if (s === 'draft' && launch.owner && launch.batchId) statusText = 'This coin is part of a batch: pay the batch fee from the batch page.';
    if (s === 'submitted') statusText = 'Sent to Solana — waiting for confirmation…';
    if (s === 'paid' && !busy && launch.owner) statusText = 'Fee received. Confirm the creation transaction in Phantom.';
    if (s === 'failed' && !busy) statusText = 'The last attempt did not land. Your launch fee is paid, so you can try again without paying it twice.';
    if (s === 'confirmed') statusText = 'Your coin is live on Solana and trading on pump.fun.';
    box.replaceChildren(h('div', { class: 'card launch-status' },
      h('div', { class: 'row launch-status-head' },
        launchImg(launch, 'logo launch-logo'),
        h('div', { style: { minWidth: 0 } },
          h('b', null, `$${launch.symbol}`), ' ', h('span', { class: 'soft' }, launch.name),
          h('div', { class: 'soft small' }, launch.description || ''),
          h('div', { class: 'mono soft small' }, `Mint: ${launch.mint}`))),
      steps(),
      stepMsg ? h('p', { class: 'launch-step-msg' }, stepMsg) : null,
      statusText ? h('p', { class: 'note' }, statusText) : null,
      (launch.error && !busy) ? h('p', { class: 'launch-err' }, launch.error) : null,
      (errMsg && !busy) ? h('p', { class: 'error' }, errMsg) : null,
      actions.length ? h('div', { class: 'row launch-links' }, actions) : null,
      s === 'confirmed' && launch.createTx ? h('p', { class: 'soft small mono launch-tx' }, `Tx: ${launch.createTx}`) : null));
  };

  const refresh = async () => {
    try {
      const fresh = await api(`/launch/${id}`);
      if (fresh.status !== launch.status || fresh.error !== launch.error || fresh.createTx !== launch.createTx || fresh.confirmedAt !== launch.confirmedAt) {
        launch = fresh; paint();
      }
      if (launch.status !== 'submitted') stopPolling();
    } catch { /* keep polling */ }
  };
  const startPolling = () => { if (!timer) timer = setInterval(refresh, 2500); };

  const run = async () => {
    if (busy) return;
    busy = true; errMsg = ''; stepMsg = ''; paint();
    try {
      if (launch.status === 'draft') {
        stepMsg = 'Confirm the launch-fee payment in Phantom…'; paint();
        const p = await api(`/launch/${id}/pay-tx`, {});
        if (!p.paid) {
          const sig = await wallet.sendSolana(me, p.transaction);
          stepMsg = 'Waiting for the payment to land on Solana…'; paint();
          let ok = false, lastErr;
          for (let i = 0; i < 10; i++) {
            try { launch = await api(`/launch/${id}/pay`, { signature: sig }); ok = true; break; }
            catch (e) { lastErr = e; if (!/not found yet/i.test(e.message)) break; await launchSleep(1500); }
          }
          if (!ok) throw lastErr || new Error('Payment not confirmed yet. Reload in a moment.');
        } else {
          launch = await api(`/launch/${id}`);
        }
      }
      if (launch.status === 'paid' || launch.status === 'failed') {
        stepMsg = 'Building your pump.fun transaction…'; paint();
        const built = await api(`/launch/${id}/build`, {});
        stepMsg = 'Confirm in Phantom to create the coin…'; paint();
        const signed = await wallet.signSolanaTx(me, built.transaction);
        stepMsg = 'Sending to Solana and confirming…'; paint();
        launch = await api(`/launch/${id}/submit`, signed);
      }
    } catch (e) {
      errMsg = e.message;
      try { launch = await api(`/launch/${id}`); } catch { /* keep the last state */ }
    }
    busy = false; stepMsg = ''; paint();
    if (launch.status === 'submitted') startPolling();
  };

  app.replaceChildren(launchHead(), box);
  paint();
  if (launch.status === 'submitted') startPolling();
  if (auto && launch.owner && !busy) {
    history.replaceState(null, '', `/launch/${id}`);
    if (launch.status === 'paid' || (launch.status === 'draft' && !launch.batchId)) run();
  }
}

// ---------- order ----------
const STEPS = [['awaiting_payment', 'Payment'], ['planning', 'Planning'], ['review', 'Review'], ['approved', 'Approved'], ['started', 'Ads started'], ['live', 'Ads running'], ['done', 'Finished']];
async function orderPage(id) {
  document.title = `Order — ${cfg.site}`;
  const box = h('div');
  let lastKey = '', timer = null;

  const refresh = async (manual = false, hintEl = null) => {
    const before = lastKey;
    try {
      const fresh = await api(`/orders/${id}/check`, {});
      if (lastKey !== before) return fresh; // a newer update (e.g. manual verify) already won the race
      if (JSON.stringify(fresh) !== lastKey) paint(fresh);
      else if (manual && hintEl) hintEl.textContent = 'Not confirmed yet. It can take a few seconds after sending.';
      return fresh;
    } catch (e) {
      if (manual && hintEl) hintEl.textContent = e.message;
      return null;
    }
  };

  const payPanel = (o) => {
    const pay = o.pay;
    const exact = trimAmount(pay.amount);
    const copyBtn = (value) => {
      const b = h('button', { type: 'button', class: 'btn quiet copy-btn' }, 'Copy');
      b.addEventListener('click', () => copyText(value, b));
      return b;
    };

    const hint = h('p', { class: 'soft small pay-hint' });
    const checkNow = h('button', { type: 'button', class: 'btn quiet', onclick: async (e) => {
      const b = e.currentTarget; b.disabled = true; hint.textContent = 'Checking the blockchain…';
      await refresh(true, hint);
      b.disabled = false;
    } }, 'I sent it — check now');

    const txInput = h('input', { type: 'text', placeholder: pay.chain === 'base' ? '0x…' : 'Solana transaction signature', autocomplete: 'off', spellcheck: false });
    const txErr = h('p', { class: 'error' });
    const verifyBtn = h('button', { type: 'submit', class: 'btn quiet' }, 'Verify payment');
    const manualForm = h('form', { onsubmit: async (e) => {
      e.preventDefault(); txErr.textContent = '';
      const tx = txInput.value.trim();
      if (!tx) { txErr.textContent = 'Paste the transaction signature first.'; return; }
      verifyBtn.disabled = true; verifyBtn.textContent = 'Checking on-chain…';
      try {
        for (let i = 0; i < 20; i++) {
          try {
            const updated = await api(`/orders/${id}/sent`, { tx });
            paint(updated);
            return;
          } catch (err) {
            if (!err.data?.retry) throw err;
            await new Promise((r) => setTimeout(r, 3000));
          }
        }
        txErr.textContent = 'Payment not confirmed yet. Wait a few seconds and try again.';
      } catch (err) { txErr.textContent = err.message; }
      verifyBtn.disabled = false; verifyBtn.textContent = 'Verify payment';
    } }, h('div', { class: 'pay-manual-row' }, txInput, verifyBtn), txErr);

    return h('div', { class: 'pay-panel' },
      h('span', { class: 'eyebrow' }, `Pay on ${pay.network} · no wallet connection needed`),
      h('h2', null, 'Send exactly ', h('span', { class: 'pay-amount' }, `${exact} USDC`)),
      h('p', { class: 'soft' }, `That is $${o.price.toFixed(2)} plus a few unique decimals that identify your order automatically.`),
      h('div', { class: `pay-grid${pay.chain === 'solana' ? '' : ' no-qr'}` },
        pay.chain === 'solana' ? h('div', { class: 'qr-card' },
          h('img', { src: pay.qr, alt: 'QR code with the payment address and exact amount', width: 220, height: 220 }),
          h('small', null, 'Scan with Phantom or any Solana Pay wallet')) : null,
        h('div', { class: 'pay-fields' },
          h('div', { class: 'pay-field' },
            h('span', { class: 'pay-label' }, `Exact amount (${pay.coin} on ${pay.network})`),
            h('div', { class: 'copy-row' }, h('code', { class: 'pay-num' }, `${exact} ${pay.coin}`), copyBtn(exact))),
          h('div', { class: 'pay-field' },
            h('span', { class: 'pay-label' }, `${pay.coin} address on ${pay.network}`),
            h('div', { class: 'copy-row' }, h('code', { class: 'pay-addr' }, pay.address), copyBtn(pay.address))),
          h('p', { class: 'note' }, `Send USDC on ${pay.network} only, from any wallet or exchange. The exact amount including the extra decimals links the payment to this order — a round $${o.price.toFixed(0)} will not be detected.`))),
      h('p', { class: 'pay-wait' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Waiting for your payment… this page updates automatically.'),
      h('div', { class: 'row pay-actions' }, checkNow, hint),
      h('details', { class: 'pay-manual' },
        h('summary', null, 'Already sent it? Verify with the transaction signature'),
        h('p', { class: 'soft small' }, 'Optional. Paste the transaction signature from your wallet if the page has not updated after a minute.'),
        manualForm));
  };

  const paint = (o) => {
    lastKey = JSON.stringify(o);
    const at = STEPS.findIndex(([s]) => s === o.status);
    let main;
    if (o.status === 'awaiting_payment') {
      if (!cfg.paymentsEnabled) main = h('p', { class: 'note' }, 'Payments are closed. Nothing was charged.');
      else if (o.txHash) main = h('p', null, 'Payment sent. Waiting for confirmations…');
      else if (!o.pay) main = h('p', { class: 'note' }, 'Payment details are not available right now. Try again in a minute.');
      else main = payPanel(o);
    } else if (o.status === 'rejected' || o.status === 'refunded') {
      main = h('p', { class: 'note' }, `${o.status === 'refunded' ? 'This order was refunded.' : 'This order was declined and will be refunded.'} ${o.note || ''}`);
    } else {
      const paidLive = Boolean(o.paidAt);
      const ctr = o.impressions ? `${((o.clicks / o.impressions) * 100).toFixed(1)}%` : '–';
      const boostActive = o.kind === 'boost' && paidLive && (!o.expiresAt || o.expiresAt > Date.now());
      const boostUntil = o.expiresAt ? new Date(o.expiresAt).toLocaleString() : '';
      main = h('div', null,
        h('p', null, o.kind === 'boost'
          ? (paidLive
              ? (boostActive
                  ? `Payment confirmed. This boost is live and pushes $${o.symbol} up the Promoted strip${boostUntil ? ` until ${boostUntil}` : ''}. Boosts run for ${cfg.boostDays} days; the listing itself stays permanently.`
                  : `This boost ended${boostUntil ? ` on ${boostUntil}` : ''}. The listing stays live permanently — you can buy a new boost any time.`)
              : `Status: ${LABEL[o.status] || o.status}.`)
          : o.status === 'approved' || o.status === 'live' || o.status === 'done'
            ? 'Payment confirmed. Your listing is live and stays permanently — listings are never removed.'
            : `Status: ${LABEL[o.status] || o.status}.`),
        o.details?.description ? h('p', null, o.details.description) : null,
        o.txHash ? h('p', { class: 'soft small' }, 'Transaction: ', h('span', { class: 'addr' }, o.txHash)) : null,
        paidLive ? h('div', { class: 'metric-row' },
          h('div', { class: 'metric' }, h('span', null, 'Impressions'), h('b', null, String(o.impressions ?? 0))),
          h('div', { class: 'metric' }, h('span', null, 'Clicks'), h('b', null, String(o.clicks ?? 0))),
          h('div', { class: 'metric' }, h('span', null, 'CTR'), h('b', null, ctr))) : null,
        paidLive ? h('div', { class: 'row', style: { marginTop: '10px' } },
          h('a', { class: 'btn quiet btn-sm', href: `/${o.chain}/${encodeURIComponent(o.tokenAddress)}`, onclick: (e) => { e.preventDefault(); go(`/${o.chain}/${o.tokenAddress}`); } }, `Open $${o.symbol} page`),
          h('button', { type: 'button', class: 'btn quiet btn-sm', onclick: (e) => copyText(`${location.origin}/go/${o.id}`, e.currentTarget) }, 'Copy tracked link')) : null,
        h('p', { class: 'soft small' }, 'Bookmark this page: it is your order link.'));
    }

    const boostBox = o.kind === 'info' && o.paidAt && cfg.paymentsEnabled ? h('div', { class: 'card' },
      h('h2', null, `Boost $${o.symbol}`),
      h('p', { class: 'soft small' }, `Boosts put your coin first in the Promoted strip on the home page for ${cfg.boostDays} days. Each boost is a separate USDC payment (no wallet connection) with its own impressions and clicks. Your listing stays permanent when the boost ends.`),
      h('div', { class: 'row boost-opts' }, cfg.boosts.map((amt) => {
        const b = h('button', {
          type: 'button', class: 'btn quiet btn-sm',
          onclick: async () => {
            const old = b.textContent; b.disabled = true; b.textContent = 'Creating order…';
            try { const bo = await api('/orders', { kind: 'boost', chain: o.chain, address: o.tokenAddress, amount: amt }); go(`/order/${bo.id}`); }
            catch (e) { alert(e.message); b.disabled = false; b.textContent = old; }
          },
        }, `Boost $${amt}`);
        return b;
      }))) : null;

    box.replaceChildren(...[
      h('h1', null, `${o.kind === 'boost' ? 'Boost' : 'Coin info'} for ${o.symbol}`),
      at >= 0 ? h('ol', { class: 'steps' }, STEPS.map(([s, l], i) => h('li', { class: i < at ? 'done' : i === at ? 'on' : '' }, l))) : null,
      h('div', { class: 'card' }, main),
      boostBox,
      h('div', { class: 'card' }, h('b', null, `$${o.price.toFixed(2)}`), h('p', { class: 'soft small' }, `Order ID: ${o.ref}`),
        h('p', { class: 'soft small' }, `${Math.round(100 - cfg.cut)}% ads ($${o.adBudget.toFixed(2)}) · ${cfg.cut}% platform`)),
    ].filter(Boolean));
  };

  app.replaceChildren(box);
  let initial;
  try { initial = await api(`/orders/${id}`); } catch (e) { return box.replaceChildren(h('p', { class: 'bad' }, e.message)); }
  paint(initial);
  timer = setInterval(async () => {
    if (!box.isConnected) { clearInterval(timer); return; }
    if (!lastKey) return;
    const cur = JSON.parse(lastKey);
    if (cur.status !== 'awaiting_payment') { clearInterval(timer); return; }
    try {
      const before = lastKey;
      const fresh = await api(`/orders/${id}/check`, {});
      if (lastKey !== before) return;
      if (JSON.stringify(fresh) !== lastKey) paint(fresh);
    } catch { /* keep showing the last known state */ }
  }, 5000);
  cleanup = () => clearInterval(timer);
}

// ---------- account ----------
const LABEL = { awaiting_payment: 'Not paid', planning: 'Planning', review: 'In review', approved: 'Approved', started: 'Ads started', live: 'Ads running', done: 'Ads finished', rejected: 'Declined', refunded: 'Refunded' };
async function accountPage() {
  if (!me) return go('/login');
  document.title = `My coins — ${cfg.site}`;
  let list;
  try { list = await api('/account'); } catch (e) { return app.replaceChildren(h('p', { class: 'bad' }, e.message)); }
  app.replaceChildren(
    h('div', { class: 'page-head' },
      h('span', { class: 'eyebrow' }, 'Account'),
      h('h1', null, 'My coins'),
      h('p', { class: 'soft' }, `Logged in as ${short(me.address)}`)),
    list.length ? h('div', null, list.map((o) => h('div', { class: 'card row' },
      h('div', { style: { flex: 1 } }, h('b', null, `$${o.symbol}`), h('div', { class: 'soft small' }, `${o.kind === 'info' ? 'Coin info' : 'Boost'} · ${LABEL[o.status] || o.status}`)),
      h('div', { class: 'num' }, `$${o.price}`),
      h('a', { class: 'btn quiet', href: `/order/${o.id}`, onclick: (e) => { e.preventDefault(); go(`/order/${o.id}`); } }, o.status === 'awaiting_payment' && !o.txHash ? 'Pay' : 'Open')))) : h('p', { class: 'soft' }, 'Nothing yet.'),
    h('div', { class: 'row', style: { marginTop: '18px' } },
      h('a', { class: 'btn primary', href: '/list', onclick: (e) => { e.preventDefault(); go('/list'); } }, `List a coin — $${cfg.infoPrice}`),
      h('button', { class: 'btn quiet', onclick: async () => { await api('/logout', {}); me = null; drawHeader(); go('/'); } }, 'Log out')));
}

// ---------- how ----------
function howPage() {
  document.title = `How it works — ${cfg.site}`;
  const ads = cfg.infoPrice * (100 - cfg.cut) / 100;
  app.replaceChildren(h('div', null,
    h('h1', null, 'You list a coin. We advertise it.'),
    h('p', { class: 'lead' }, `Listing costs $${cfg.infoPrice} once and stays permanently — like DexScreener, a paid listing is never removed. Pay in USDC straight to our address, no wallet login or connection needed. $${ads.toFixed(2)} goes into ads; we keep ${cfg.cut}% to run the site and reviews. Boosts are extra and run for ${cfg.boostDays} days.`),
    h('div', { class: 'card' }, h('h2', null, 'How to pay'),
      h('ol', null,
        h('li', null, 'Fill in List a coin and press Continue.'),
        h('li', null, 'Send the exact USDC amount shown to the address on the order page — from any wallet, Phantom or exchange.'),
        h('li', null, 'We watch the blockchain and approve the listing automatically once the payment lands.'),
        h('li', null, 'Bookmark the order page: it is your private link to follow the listing.'),
        h('li', null, `Your listing stays permanently. Boosts are optional extras that keep the coin first in the Promoted strip for ${cfg.boostDays} days.`),
        h('li', null, 'If the original team is gone, the community can request a takeover or edit from the coin page — every request is reviewed by a human before it goes live.'))),
    h('p', { class: 'note' }, 'Only USDC on the network shown is accepted, and the amount must include the extra decimals so it can be matched to your order.')));
}

// ---------- AI chat page ----------
function chatPage() {
  const name = (cfg.agent && cfg.agent.name) || 'Nova';
  const enabled = !cfg.agent || cfg.agent.enabled !== false;
  document.title = `${enabled ? `Chat with ${name}` : 'AI assistant'} — ${cfg.site}`;
  const host = h('div', { class: 'ag-page-chat' });
  app.replaceChildren(h('div', { class: 'ag-page' },
    h('div', { class: 'page-head' },
      h('span', { class: 'eyebrow' }, 'AI assistant'),
      h('h1', null, enabled ? `Chat with ${name}` : 'AI assistant'),
      h('p', { class: 'lead' }, enabled
        ? `${name} is ${cfg.site}'s AI guide and chat buddy. Ask how to list a coin, how to launch one on pump.fun, how boosts work — or just stop by for a chat. Free, no sign-up, in English.`
        : 'The AI assistant is taking a break right now. Please check back soon.')),
    host));
  const view = mountEmbeddedChat(host, cfg);
  cleanup = () => { try { if (view && view.destroy) view.destroy(); } catch { /* ignore */ } };
}

// ---------- public docs: About, Terms, Privacy, Contact ----------
const DOC_UPDATED = 'December 30, 2026';
const docPara = (...kids) => h('p', null, ...kids);
const docBullets = (items) => h('ul', null, items.map((it) => h('li', null, it)));
const docSection = (title, ...body) => h('section', { class: 'card doc-card' }, title ? h('h2', null, title) : null, ...body);
function docPage({ title, heading, eyebrow, lead, updated, blocks, extra }) {
  document.title = `${title} — ${cfg.site}`;
  app.replaceChildren(h('article', { class: 'doc' },
    h('div', { class: 'page-head' },
      h('span', { class: 'eyebrow' }, eyebrow),
      h('h1', null, heading || title),
      h('p', { class: 'lead' }, lead)),
    updated ? h('p', { class: 'doc-updated soft small' }, `Last updated: ${updated}`) : null,
    ...blocks.map((b) => docSection(...b)),
    extra || null,
  ));
}
function aboutPage() {
  const gh = cfg.github || 'https://github.com/AustinPower3224/TDEX-';
  docPage({
    title: 'About',
    heading: `About ${cfg.site}`,
    eyebrow: 'Company',
    lead: `${cfg.site} is an open-source token directory and memecoin launcher: live prices, charts, safety checks and paid listings for coins on every major chain, plus one-click pump.fun launches from your own Phantom wallet.`,
    blocks: [
      ['What you can do here', docBullets([
        ['Search any token and see live price, liquidity, volume, chart, recent trades, holders, safety signals and a paid listing if the team added one.'],
        ['List a coin for a one-time fee in USDC and add its story, links, logo and banner. Approved listings stay permanently.'],
        ['Boost a listed coin to the top of the Promoted strip for a fixed number of days.'],
        ['Launch a memecoin on pump.fun directly from the browser — one coin or a batch — and pay Solana network costs from your own wallet. The optional AI helper turns a public X/Twitter tweet into a name, ticker and description.'],
        ['Look up any Solana wallet read-only, track a watchlist and browse fresh pairs on every supported chain.'],
        [`Chat with ${(cfg.agent && cfg.agent.name) || 'Nova'}, the on-site AI assistant, on the `, h('a', { href: '/chat', onclick: (e) => { e.preventDefault(); go('/chat'); } }, 'AI chat page'), ' — a friendly guide for TDEX and a casual companion (she is an AI, replies in English and gives no financial advice).'],
      ])],
      ['What TDEX does not do', docBullets([
        'TDEX is not an exchange, broker, investment adviser, bank or custodian. We never hold your funds, your tokens or your private keys.',
        'A paid listing or boost is advertising, not an endorsement, recommendation or proof that a coin is safe. Anyone can pay to list a coin.',
        'Nothing on the site is financial, legal or tax advice. Most new coins lose most or all of their value — do your own research and never spend more than you can afford to lose.',
      ])],
      ['How TDEX is funded', docPara(`Paid listings cost $${cfg.infoPrice} in USDC (on Solana or Base), boosts start at $${Math.min(...cfg.boosts)} and the pump.fun launcher charges a ${cfg.launch.feeEur.toFixed(2)} EUR service fee per coin, converted to SOL at the live rate. Listings and boosts include a ${cfg.cut}% platform fee; the rest goes to promoting the coin. Network fees and account rent are always paid by the creator directly to the blockchain, never to TDEX.`)],
      ['Open source and security', docPara('The full source code is public on ', h('a', { href: gh, target: '_blank', rel: 'noopener noreferrer' }, 'GitHub'), ' under the MIT license. Anyone can audit what the server builds, how payments are verified and how the launcher works. Wallet logins use a signed message and a session cookie — we never ask for a seed phrase or private key, and the launcher only prepares transactions for you to sign in Phantom.'),
        docPara('Found a bug or a security issue? Open an issue or contact us through the ', h('a', { href: '/contact', onclick: (e) => { e.preventDefault(); go('/contact'); } }, 'contact page'), '.')],
    ],
    extra: h('div', { class: 'row doc-cta' },
      h('a', { class: 'btn', href: '/launch', onclick: (e) => { e.preventDefault(); go('/launch'); } }, 'Launch a coin'),
      h('a', { class: 'btn quiet', href: '/list', onclick: (e) => { e.preventDefault(); go('/list'); } }, `List a coin — $${cfg.infoPrice}`),
      h('a', { class: 'btn quiet', href: '/how', onclick: (e) => { e.preventDefault(); go('/how'); } }, 'How listings work'),
      h('a', { class: 'btn quiet', href: gh, target: '_blank', rel: 'noopener noreferrer' }, 'View on GitHub')),
  });
}

function termsPage() {
  const gh = cfg.github || 'https://github.com/AustinPower3224/TDEX-';
  docPage({
    title: 'Terms of Service',
    eyebrow: 'Legal',
    lead: `These terms govern your use of ${cfg.site}, including paid listings, boosts, the pump.fun launcher and the AI helper. By using the site you agree to them. If you do not agree, do not use ${cfg.site}.`,
    updated: DOC_UPDATED,
    blocks: [
      ['1. Eligibility', docPara('You must be at least 18 years old and have the legal capacity to enter into these terms. You may not use TDEX if you are located in, or acting on behalf of, a person subject to international sanctions, or if doing so would break any law that applies to you. You are responsible for making sure your listings, launches and promotions are lawful wherever they are seen.')],
      ['2. What TDEX is', docPara('TDEX is a non-custodial directory and interface. It displays public market data (from GeckoTerminal, DexScreener and others) and lets you pay for advertising, prepare token launch transactions and read token safety signals. TDEX is not a party to any trade between you and anyone else, does not operate a trading venue, does not provide investment, legal or tax advice, and does not hold, transfer or control your crypto assets except as described for fee verification.')],
      ['3. Listings and boosts', docBullets([
        'Listing fees and boost fees are paid in USDC to the treasury address shown at checkout. You must send the exact amount shown so the payment can be matched on-chain.',
        'Paid listings are permanent, but a listing can be edited, hidden or removed if it is unlawful, abusive, fraudulent, infringes rights or harms the service. Boosts run for the period stated on the order page and may be ended early if they breach these terms.',
        'Fees are non-refundable except where the law requires it or where TDEX chooses to refund an order at its discretion. If a refund is agreed, it is processed manually to the sending wallet or another wallet you specify.',
        'We may review submissions and decline or remove content. We do not guarantee approval times, traffic, rankings, conversions or results from any listing or boost.',
        'You must have the right to use every logo, banner, text, link and trademark you submit, and the information must not mislead people about the coin, its team or its affiliations.',
      ])],
      ['4. Memecoin launcher (pump.fun)', docBullets([
        'The launcher prepares a transaction for the pump.fun program on Solana and a separate SOL transfer for the TDEX service fee. Your wallet pays the fee, account rent and network fees directly. TDEX never takes custody of your SOL, your dev buy or your tokens.',
        'The service fee is earned once the fee transfer is confirmed on-chain and is non-refundable, whatever happens to the coin afterwards. A launch may still fail because of congestion, slippage, wallet rejection, pump.fun program changes or other causes outside our control.',
        'The token is created on pump.fun and is governed by pump.fun\'s own terms and the Solana protocol. Once a transaction is submitted to the blockchain it cannot be reversed by TDEX. You alone choose the name, ticker, image, description, socials and optional dev buy.',
        'You are solely responsible for complying with every law that applies to creating, offering, promoting or selling your token, including financial-promotion, securities, consumer-protection and tax rules. Do not launch a coin that impersonates another project, brand or person, or that promises returns or partnerships that do not exist.',
      ])],
      ['5. AI helper and assistant', docBullets([
        'The "Create with AI" feature produces suggestions automatically from public tweet text you paste and an optional angle. AI output can be inaccurate, incomplete or similar to output produced for others. It is a draft, not advice and not a guarantee of originality or availability. Review and edit everything before launching. Only paste public tweet content: the text and optional angle are sent to the third-party AI endpoints listed in our Privacy Policy, and you must not submit confidential information, personal data or anything you do not have the right to share.',
        'The on-site assistant (an anime-style avatar chat) is a software interface, not a real person, and it is clearly labelled as AI. Its answers are generated automatically, may be inaccurate or incomplete, and are general information about TDEX and casual conversation only: they are not financial, legal or tax advice, not a recommendation to buy, sell or launch any coin, and not a price prediction. Always check fees, links and figures on the relevant page before acting.',
        'The assistant cannot sign transactions, access wallets, move funds, place orders, list coins or launch tokens, and it never asks for a seed phrase or private key. Do not send messages containing private keys, seed phrases, passwords or other people\'s personal data. Messages (including recent conversation history) are sent to third-party AI endpoints to generate a reply; we do not store chat logs, and conversations live only in your browser tab. Do not use the assistant for anything unlawful, abusive, sexual, hateful or exploitative; we may rate-limit, filter or disable it at any time.',
      ])],
      ['6. Acceptable use', docPara('You agree not to use TDEX to: break any law or regulation; commit fraud, phishing, theft or market manipulation; impersonate any person or project; infringe intellectual property or privacy rights; publish hateful, harassing, violent or sexually exploitative content; distribute malware or deceptive links; evade sanctions or launder money; or interfere with the site, its security, its rate limits or other users (including scraping at scale, denial-of-service attacks or automated abuse). We may suspend or block access when we reasonably believe these rules are being broken.')],
      ['7. Your content and licence', docPara('You keep ownership of the content you submit. By submitting it you grant TDEX a worldwide, non-exclusive, royalty-free licence to host, display, resize, reproduce and promote that content as needed to run the service (for example on the site, in previews, in the public metadata endpoint used by pump.fun, and in social previews). The TDEX name, design and source code are protected by their own rights; the code is available under the MIT licence on ', h('a', { href: gh, target: '_blank', rel: 'noopener noreferrer' }, 'GitHub'), '.')],
      ['8. Takedown requests', docPara('If you believe content on TDEX infringes your rights or is unlawful, contact us through the ', h('a', { href: '/contact', onclick: (e) => { e.preventDefault(); go('/contact'); } }, 'contact page'), ' with the link, the material concerned and evidence of your rights. We review complete requests and may remove or disable access to the content while we investigate. We may also forward requests to the relevant authorities where required.')],
      ['9. Third-party services', docPara('TDEX relies on third-party providers (for example pump.fun, Solana RPC nodes, GeckoTerminal, DexScreener, RugCheck, GoPlus, Render, Turso, GitHub and the free AI endpoints). Their services, data and terms are outside our control and may change, be unavailable or be inaccurate. Links to other sites are provided for convenience and do not mean we endorse them.')],
      ['10. Disclaimers', docPara('TDEX is provided "as is" and "as available", without warranties of any kind, express or implied, including merchantability, fitness for a particular purpose, non-infringement and uninterrupted or error-free operation, to the fullest extent permitted by law. Crypto assets are volatile and risky; blockchain transactions are irreversible; safety scores and badges are informational signals based on third-party data and are not a guarantee that a token is safe.')],
      ['11. Limitation of liability', docPara('To the fullest extent permitted by law, TDEX and its operator will not be liable for any indirect, incidental, special, consequential or punitive loss, or for lost profits, lost tokens, lost opportunities or loss of data, arising from your use of the site, any token, any listing or any third-party service. Where liability cannot be excluded, our total aggregate liability for all claims relating to the service is limited to the greater of (a) the fees you paid directly to TDEX in the three months before the event giving rise to the claim, or (b) EUR 50. Nothing in these terms limits liability that cannot lawfully be limited.')],
      ['12. Indemnity', docPara('You agree to indemnify and hold harmless TDEX and its operator from claims, losses, liabilities, damages, costs and reasonable legal fees arising out of your content, your token, your breach of these terms or your violation of any law or third-party right.')],
      ['13. Changes, suspension and termination', docPara('We may update these terms, the site or any feature at any time. Material changes will be reflected in the "Last updated" date above; continued use after a change means you accept the updated terms. We may suspend or discontinue all or part of the service, with or without notice. Sections that by their nature should survive termination (including content licences, disclaimers, liability limits and indemnities) will survive.')],
      ['14. Governing law and disputes', docPara('These terms are governed by the laws applicable at the operator\'s principal place of business, without regard to conflict-of-law rules. Mandatory consumer protections in your country of habitual residence continue to apply. Before starting formal proceedings, please contact us so we can try to resolve the issue informally.')],
      ['15. Contact', docPara('Questions about these terms, a listing, a payment or a launch can be sent through the ', h('a', { href: '/contact', onclick: (e) => { e.preventDefault(); go('/contact'); } }, 'contact page'), '.')],
    ],
    extra: h('div', { class: 'row doc-cta' }, h('a', { href: '/about' }, 'About TDEX'), h('span', { class: 'soft' }, '·'), h('a', { href: '/privacy' }, 'Privacy Policy'), h('span', { class: 'soft' }, '·'), h('a', { href: '/contact' }, 'Contact')),
  });
}

function privacyPage() {
  const socials = (cfg.socials || []).filter((s) => s.id !== 'github');
  docPage({
    title: 'Privacy Policy',
    eyebrow: 'Legal',
    lead: `This policy explains what ${cfg.site} collects, why, who processes it and the choices you have. We collect as little as possible and never sell your data.`,
    updated: DOC_UPDATED,
    blocks: [
      ['1. Who we are', docPara(`${cfg.site} is an open-source crypto directory and memecoin launcher. For privacy questions or requests, use the `, h('a', { href: '/contact', onclick: (e) => { e.preventDefault(); go('/contact'); } }, 'contact page'), '. The site is operated by the TDEX maintainer; the source code is public on GitHub.')],
      ['2. What we collect', docBullets([
        ['Wallet data (optional login): your public wallet address and a signature over a one-time nonce. We never receive your private key or seed phrase.'],
        ['Order and listing data: coin address, chain, description, links, uploaded logo/banner, chosen boosts, contact details you type into a request, and payment amounts and transaction signatures.'],
        ['Launch data: coin name, ticker, description, image, socials, optional dev buy, wallet address, mint address, transaction signatures and launch status. Confirmed launches and their metadata are public.'],
        ['AI helper inputs: the public tweet link or tweet text you paste, the tweet author/text we read from public sources, and any optional angle you add.'],
        ['Assistant chat: the messages you type and the recent replies in the same chat, which your browser sends with each request so the assistant has context. Chats are not stored on our servers or linked to your account; they exist only in the open page/tab. If you enable the optional voice (text-to-speech or microphone), speech is handled by your own browser/device and the voice preference is saved in localStorage; we do not receive audio.'],
        ['Technical data: IP address, browser/user-agent, requested URL, timestamps and rate-limit counters, generated automatically by our server and hosting provider to run and secure the site.'],
        ['Local browser storage: a session cookie if you log in, plus watchlist, recent coins and admin key (if you use /admin) stored in your browser only. We do not use advertising or analytics cookies.'],
      ])],
      ['3. Why we use it', docPara('We use this data to provide the site and the features you ask for (listing review, payment matching, launch preparation, AI drafts, community requests), to prevent fraud, abuse and duplicate payments, to keep logs and debug errors, to enforce our Terms of Service and to comply with legal obligations. Where data protection law requires a legal basis, we rely on performing our contract with you, our legitimate interests in running and securing the service, your consent where we ask for it, and legal compliance.')],
      ['4. Public blockchain data', docPara('Solana and Base are public blockchains. Wallet addresses, token mints, transaction amounts and signatures connected with orders, boosts or launches are permanently visible to anyone and cannot be deleted by TDEX. Paid listings, launches, token metadata and community-approved updates are also public on this site.')],
      ['5. AI, assistant chat and tweet processing', docBullets([
        'When you use "Create with AI", TDEX fetches public tweet data without connecting to your X account (no login, no DMs, no followers). The tweet text, author handle and your optional angle are sent to one or more third-party OpenAI-compatible providers — currently APIsFreeLLM, flm, Free.ai, Pollinations, Vireonix and any provider the site operator configures — until one returns a usable answer. Those providers process the text under their own policies and may log requests. Do not paste private, confidential or personal information into the AI box.',
        'When you chat with the on-site assistant, your messages and recent replies in that conversation (plus the page you are on, so it can give context) are sent from our server to the same free third-party AI providers, tried in order until one answers. Our server keeps the last turns in memory only for the length of the request, applies rate limits, and does not save chats to a database. The provider that answers receives the conversation under its own policy and may log it; do not share secrets, private keys, seed phrases or other people\'s personal data. The assistant\'s voice uses your browser\'s built-in speech synthesis (and, if you press the microphone button, your browser\'s speech recognition), so audio is handled on your device or by your browser vendor, not by TDEX.',
      ])],
      ['6. Who we share data with', docBullets([
        ['Hosting and infrastructure: Render (web hosting), Turso (database) and our domain/DNS provider, which process data on our behalf to run the site.'],
        ['Blockchain and data providers: Solana RPC providers, Base RPC providers, GeckoTerminal, DexScreener, RugCheck and GoPlus, which receive the public addresses or requests needed to fetch prices, charts, safety data and verify payments.'],
        ['AI providers: the free endpoints listed in section 5, which receive the tweet text, author handle and optional angle for AI drafts, or the messages you send to the assistant and its recent replies (plus the approximate page path) for chat.'],
        ['Authorities or rights holders: when we believe disclosure is required by law, needed to enforce our terms, or necessary to respond to a valid takedown or fraud report.'],
        ['We do not sell, rent or trade personal data, and we do not share it for cross-context behavioural advertising.'],
      ])],
      ['7. Cookies and local storage', docPara('The only cookie we set is a session cookie (sid) when you log in with MetaMask or Phantom, used to keep you signed in. It is HTTP-only and expires after a limited period or when you log out. Watchlist, recent coins, the assistant voice preference and the admin key are kept in localStorage in your browser and are not sent to us unless a feature needs them (the voice preference is never sent). You can clear them at any time in your browser settings.')],
      ['8. Retention', docPara('We keep order, listing and launch records while the listing is live or the order is open and for as long as needed to resolve disputes, prevent fraud and meet legal obligations. Server logs are rotated and kept for a short period. Session records are deleted when you log out or when they expire. Public blockchain records and public listings cannot be removed from the blockchain or third-party caches.')],
      ['9. Security', docPara('We use HTTPS, server-side validation, magic-byte checks on uploads, rate limits, non-custodial wallet flows and access controls for the admin area. No method of transmission or storage is completely secure, and you use the site at your own risk. If you suspect a vulnerability, please report it through the contact page instead of exploiting it.')],
      ['10. Your rights', docPara('Depending on where you live, you may have the right to access, correct, delete, restrict or object to the processing of your personal data, to data portability, to withdraw consent, and to complain to your local data protection authority. To make a request, contact us through the contact page. We may need to verify your wallet ownership or request details before acting. Some data (for example blockchain records and completed listing information) cannot be erased from public ledgers or restored once deleted from our database.')],
      ['11. Children', docPara('TDEX is not directed to children and is not intended for anyone under 18. We do not knowingly collect personal data from children. If you believe a child has provided us data, contact us and we will delete it.')],
      ['12. International transfers', docPara('Our providers may store and process data in countries other than yours, including the United States. Where required, we rely on appropriate safeguards for those transfers. By using the site you understand that your data may be handled in those locations.')],
      ['13. Changes to this policy', docPara('We may update this policy as the service changes. The "Last updated" date at the top shows the current version. Significant changes will be highlighted on this page or in the site footer.')],
      ['14. Contact', docPara('Privacy questions and data requests: ', h('a', { href: '/contact', onclick: (e) => { e.preventDefault(); go('/contact'); } }, 'contact page'), cfg.contactEmail ? [' or ', h('a', { href: `mailto:${cfg.contactEmail}` }, cfg.contactEmail), '.'] : '.', socials.length ? [' You can also reach us on ', ...socials.flatMap((s, i) => [i ? ', ' : '', extLink(s.url, s.label)]), '.'] : '')],
    ],
    extra: h('div', { class: 'row doc-cta' }, h('a', { href: '/about' }, 'About TDEX'), h('span', { class: 'soft' }, '·'), h('a', { href: '/terms' }, 'Terms of Service'), h('span', { class: 'soft' }, '·'), h('a', { href: '/contact' }, 'Contact')),
  });
}

function contactPage() {
  const gh = (cfg.github || 'https://github.com/AustinPower3224/TDEX-').replace(/\/+$/, '');
  const issues = `${gh}/issues`;
  const newIssue = `${issues}/new`;
  const socials = (cfg.socials || []).filter((s) => s.id !== 'github');
  const subject = h('input', { type: 'text', maxlength: 140, placeholder: 'What is it about?' });
  const message = h('textarea', { rows: 6, maxlength: 4000, placeholder: 'Tell us what happened, which coin or order it concerns, and any transaction signature or mint address.' });
  const open = h('a', { class: 'btn', href: newIssue, target: '_blank', rel: 'noopener noreferrer' }, 'Open GitHub issue');
  const sync = () => {
    const title = subject.value.trim() || 'Contact from the TDEX website';
    const body = message.value.trim() || 'Hi TDEX team,';
    open.href = `${newIssue}?title=${encodeURIComponent(`[Contact] ${title}`)}&body=${encodeURIComponent(`${body}\n\n---\nSent from the TDEX contact page.`)}`;
  };
  subject.addEventListener('input', sync);
  message.addEventListener('input', sync);
  sync();

  const channels = [];
  channels.push(['GitHub issues', docPara('The fastest way to reach us for bugs, payment or launch problems, listing corrections and takedown requests. Issues are public, so never include private keys, seed phrases or personal secrets. ', extLink(issues, 'Open an issue'))]);
  if (cfg.contactEmail) channels.push(['Email', docPara('Prefer email? Write to ', h('a', { href: `mailto:${cfg.contactEmail}` }, cfg.contactEmail), '. We usually reply within a few business days.')]);
  if (socials.length) channels.push(['Social profiles', docPara('Follow updates and send us a message on ', ...socials.flatMap((s, i) => [i ? ', ' : '', extLink(s.url, s.label)]), '.')]);
  channels.push(['Source code', docPara('TDEX is open source under the MIT license. Browse the code, open a pull request or check what the server does on ', extLink(gh, 'GitHub'), '.')]);

  docPage({
    title: 'Contact',
    eyebrow: 'Support',
    lead: 'Questions, bug reports, listing fixes, takedown requests or partnership ideas — reach the person behind TDEX through any of the channels below.',
    blocks: [
      ...channels,
      ['What to include', docBullets([
        'For listings or boosts: the coin page link, the order link (if you have one) and the transaction signature.',
        'For launches: the mint address, the pump.fun link and roughly what time the launch happened.',
        'For takedowns: the link to the content, what right is infringed and evidence that you own it or are authorised to act for the owner.',
        'For bugs or security: the page, what you expected, what happened and (if possible) the browser you used. Please report security issues privately rather than posting exploit details publicly.',
      ])],
      ['Send a message through GitHub', docPara('Fill this in and press the button to open a pre-filled public issue on our GitHub repository. You need a GitHub account to post it. The message is public, so do not include confidential information.'),
        h('div', { class: 'contact-form' },
          h('label', null, 'Subject', subject),
          h('label', null, 'Message', message),
          h('div', { class: 'row', style: { marginTop: '14px' } }, open, h('span', { class: 'soft small' }, 'Opens github.com in a new tab')))],
    ],
    extra: h('div', { class: 'row doc-cta' }, h('a', { href: '/about' }, 'About TDEX'), h('span', { class: 'soft' }, '·'), h('a', { href: '/terms' }, 'Terms of Service'), h('span', { class: 'soft' }, '·'), h('a', { href: '/privacy' }, 'Privacy Policy')),
  });
}

// ---------- admin ----------
const ADMIN_ACTIONS = {
  planning: [['approve', 'Approve'], ['reject', 'Reject']],
  review: [['approve', 'Approve'], ['reject', 'Reject']],
  awaiting_payment: [['reject', 'Reject']],
  approved: [['start', 'Start ads'], ['finish', 'Finish'], ['refund', 'Refund']],
  started: [['finish', 'Finish']],
  live: [['finish', 'Finish']],
  rejected: [['refund', 'Mark refunded']],
  done: [], refunded: [], refund_requested: [],
};
async function adminPage() {
  document.title = `Admin — ${cfg.site}`;
  let key = sessionStorage.getItem('tdex_admin_key') || '';
  const wrap = h('div');
  app.replaceChildren(h('h1', null, 'Admin'), h('p', { class: 'lead' }, 'Approve listings, mark ads live or finished, reject and refund orders, end boosts early and review community takeover / edit requests.'), wrap);

  const draw = async () => {
    if (!key) {
      const input = h('input', { type: 'password', placeholder: 'Admin key', value: '' });
      wrap.replaceChildren(h('form', { class: 'card', onsubmit: (e) => {
        e.preventDefault(); key = input.value.trim(); sessionStorage.setItem('tdex_admin_key', key); draw();
      } }, h('label', null, 'Admin key (x-admin-key)', input), h('div', { style: { marginTop: '14px' } }, h('button', { class: 'btn' }, 'Open'))));
      return;
    }
    let orders; let requests = [];
    try {
      const headers = { 'x-admin-key': key };
      const [oRes, cRes] = await Promise.all([fetch('/api/admin/orders', { headers }), fetch('/api/admin/community-requests', { headers })]);
      const data = await oRes.json().catch(() => ({}));
      if (!oRes.ok) throw new Error(data.error || 'Could not load orders');
      orders = data;
      if (cRes.ok) requests = await cRes.json().catch(() => []);
    } catch (e) {
      wrap.replaceChildren(h('p', { class: 'bad' }, e.message), h('button', { class: 'btn quiet', onclick: () => { key = ''; sessionStorage.removeItem('tdex_admin_key'); draw(); } }, 'Change key'));
      return;
    }
    const act = async (id, action) => {
      const note = action === 'reject' || action === 'refund' ? prompt(`Note for ${action} (optional)`) : '';
      if (note === null) return;
      const res = await fetch(`/api/admin/orders/${id}/${action}`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-key': key }, body: JSON.stringify({ note }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) alert(data.error || 'Action failed');
      draw();
    };
    const actReq = async (id, action) => {
      const note = action === 'reject' ? prompt('Note for the requester (optional)') : '';
      if (note === null) return;
      const res = await fetch(`/api/admin/community-requests/${id}/${action}`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-key': key }, body: JSON.stringify({ note }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) alert(data.error || 'Action failed');
      draw();
    };
    const nowMs = Date.now();
    const rows = orders.map((o) => {
      const d = o.details || {};
      const links = [d.website, d.twitter, d.telegram].filter(Boolean).map((u) => h('a', { href: u, target: '_blank', rel: 'noopener nofollow ugc' }, u)).flatMap((a, i) => [i ? ' · ' : '', a]);
      const guest = !o.wallet || o.wallet === 'guest';
      const payer = guest ? 'direct transfer (no login)' : short(o.wallet.split(':').pop());
      const txUrl = `${o.paymentChain === 'base' ? 'https://basescan.org/tx/' : 'https://solscan.io/tx/'}${o.txHash}`;
      const boostLive = o.kind === 'boost' && o.paidAt && (!o.expiresAt || o.expiresAt > nowMs);
      const actions = [...(ADMIN_ACTIONS[o.status] || [])];
      if (boostLive) actions.push(['endboost', 'End boost']);
      return h('tr', null,
        h('td', null, h('b', null, o.symbol), h('div', { class: 'soft small' }, `${o.kind} · ${o.chain}`), h('div', { class: 'small' }, o.kind === 'info' ? h('a', { href: `/${o.chain}/${encodeURIComponent(o.tokenAddress)}`, target: '_blank' }, short(o.tokenAddress)) : '')),
        h('td', null, h('span', { class: 'pill' }, LABEL[o.status] || o.status), h('div', { class: 'soft small' }, `$${o.price} · ads $${o.adBudget.toFixed(2)}`),
          o.paidAt ? h('div', { class: 'soft small' }, `${o.impressions ?? 0} impressions · ${o.clicks ?? 0} clicks`) : null,
          o.kind === 'boost' && o.paidAt ? h('div', { class: 'soft small' }, boostLive
            ? `boost active until ${o.expiresAt ? new Date(o.expiresAt).toLocaleString() : `+${cfg.boostDays}d`}`
            : `boost ended${o.expiresAt ? ` ${new Date(o.expiresAt).toLocaleDateString()}` : ''}`) : null,
          o.kind === 'info' && o.paidAt ? h('div', { class: 'soft small' }, d.communityUpdatedAt ? `community updated ${new Date(d.communityUpdatedAt).toLocaleDateString()}` : 'permanent listing') : null),
        h('td', { class: 'small' }, d.description ? h('div', null, d.description) : null, d.logo ? h('a', { href: d.logo, target: '_blank' }, 'logo') : null, d.logo && d.banner ? ' · ' : '', d.banner ? h('a', { href: d.banner, target: '_blank' }, 'banner') : null, links.length ? h('div', null, links) : null, o.note ? h('div', { class: 'soft' }, `Note: ${o.note}`) : null),
        h('td', { class: 'small' }, o.txHash ? h('a', { href: txUrl, target: '_blank', rel: 'noopener noreferrer' }, short(o.txHash)) : '—', h('div', { class: 'soft' }, payer)),
        h('td', null, h('div', { class: 'actions' }, actions.map(([action, label]) =>
          h('button', { class: `btn ${action === 'reject' || action === 'refund' ? 'danger' : 'quiet'}`, onclick: () => act(o.id, action) }, label)))));
    });
    const pendingCount = requests.filter((r) => r.status === 'pending').length;
    const reqRows = requests.map((r) => {
      const f = r.details?.fields || {};
      const links = [f.website, f.twitter, f.telegram].filter(Boolean).map((u) => h('a', { href: u, target: '_blank', rel: 'noopener nofollow ugc' }, u)).flatMap((a, i) => [i ? ' · ' : '', a]);
      const fieldsUsed = ['description', 'website', 'twitter', 'telegram', 'logo', 'banner'].filter((k) => f[k] !== undefined && f[k] !== '');
      return h('tr', null,
        h('td', null, h('b', null, `$${r.symbol || '?'}`), h('div', { class: 'soft small' }, `${r.chain} · ${r.kind === 'takeover' ? 'takeover' : 'edit'}`),
          h('a', { class: 'small', href: `/${r.chain}/${encodeURIComponent(r.tokenAddress)}`, target: '_blank' }, short(r.tokenAddress))),
        h('td', null, h('span', { class: `pill ${r.kind === 'takeover' ? 'boosted-pill' : ''}` }, r.kind === 'takeover' ? 'Community takeover' : 'Edit')),
        h('td', { class: 'small' }, f.description ? h('div', { class: 'req-desc' }, f.description) : null, links.length ? h('div', null, links) : null,
          f.logo || f.banner ? h('div', null, f.logo ? h('a', { href: f.logo, target: '_blank' }, 'new logo') : null, f.logo && f.banner ? ' · ' : '', f.banner ? h('a', { href: f.banner, target: '_blank' }, 'new banner') : null) : null,
          h('div', { class: 'soft small' }, fieldsUsed.length ? `changes: ${fieldsUsed.join(', ')}` : 'text fields unchanged')),
        h('td', { class: 'small' }, r.details?.reason ? h('div', null, r.details.reason) : null,
          r.details?.contact ? h('div', { class: 'soft small' }, `Contact: ${r.details.contact}`) : null,
          r.note ? h('div', { class: 'soft small' }, `Note: ${r.note}`) : null,
          h('div', { class: 'soft small' }, new Date(r.createdAt).toLocaleString())),
        h('td', null, h('span', { class: 'pill' }, r.status), r.reviewedAt ? h('div', { class: 'soft small' }, new Date(r.reviewedAt).toLocaleDateString()) : null),
        h('td', null, r.status === 'pending' ? h('div', { class: 'actions' },
          h('button', { class: 'btn quiet', onclick: () => actReq(r.id, 'approve') }, 'Approve live'),
          h('button', { class: 'btn danger', onclick: () => actReq(r.id, 'reject') }, 'Reject')) : '—'));
    });
    wrap.replaceChildren(
      h('div', { class: 'row', style: { marginBottom: '12px' } },
        h('span', { class: 'soft' }, `${orders.length} orders`),
        h('button', { class: 'btn quiet', onclick: draw }, 'Refresh'),
        h('button', { class: 'btn quiet', onclick: () => { key = ''; sessionStorage.removeItem('tdex_admin_key'); draw(); } }, 'Log out')),
      orders.length ? h('div', { class: 'table-scroll' }, h('table', { class: 'admin-table' }, h('thead', null, h('tr', null, h('th', null, 'Coin'), h('th', null, 'Status'), h('th', null, 'Details'), h('th', null, 'Payment'), h('th', null, 'Actions'))), h('tbody', null, rows)))
        : h('p', { class: 'soft' }, 'No orders yet.'),
      h('h2', { class: 'admin-sub' }, `Community requests (${pendingCount} pending)`),
      h('p', { class: 'soft small' }, 'Approve = the proposed info replaces the listing immediately and a "Community updated" pill appears on the coin page. Reject = nothing changes.'),
      requests.length ? h('div', { class: 'table-scroll' }, h('table', { class: 'admin-table' }, h('thead', null, h('tr', null, h('th', null, 'Coin'), h('th', null, 'Type'), h('th', null, 'Proposed info'), h('th', null, 'Why / contact'), h('th', null, 'Status'), h('th', null, 'Actions'))), h('tbody', null, reqRows)))
        : h('p', { class: 'soft' }, 'No community requests yet.'));
  };
  draw();
}

// ---------- router ----------
async function route() {
  if (!cfg) return;
  try { dispatchEvent(new CustomEvent('tdex:route')); } catch { /* older browsers */ }
  if (cleanup) { cleanup(); cleanup = null; }
  drawHeader();
  drawFooter();
  const parts = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const [a, b, c] = parts;
  if (!a) return homePage();
  if (a === 'explore') return explorePage();
  if (a === 'chat') return chatPage();
  if (a === 'portfolio') return portfolioPage();
  if (a === 'stats') return statsPage();
  if (a === 'login') return loginPage();
  if (a === 'launch') return launchPage(b, c);
  if (a === 'list') return listPage();
  if (a === 'account') return accountPage();
  if (a === 'how') return howPage();
  if (a === 'about') return aboutPage();
  if (a === 'terms') return termsPage();
  if (a === 'privacy') return privacyPage();
  if (a === 'contact') return contactPage();
  if (a === 'admin') return adminPage();
  if (a === 'order' && b) return orderPage(b);
  if (cfg.chains.some((c) => c.id === a) && b) return poolPage(a, b);
  app.replaceChildren(h('p', null, 'That page does not exist. ', h('a', { href: '/', onclick: (e) => { e.preventDefault(); go('/'); } }, 'Go home')));
}
addEventListener('popstate', route);

const [c, who] = await Promise.all([api('/config'), api('/me').catch(() => ({ me: null }))]);
cfg = c; me = who.me;
drawHeader();
try { mountAssistant(cfg); } catch (e) { console.warn('assistant unavailable', e); }
route();
