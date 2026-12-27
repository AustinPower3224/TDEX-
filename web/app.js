import * as wallet from '/wallet.js';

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
};

const NAV = [
  ['/', 'Home'],
  ['/explore', 'Explore'],
  ['/list', 'Create'],
  ['/stats', 'Stats'],
  ['/how', 'About'],
];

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
          h('a', { class: 'btn wallet-btn', href: '/account', onclick: (e) => { e.preventDefault(); go('/account'); }, title: me.address },
            svgEl(ICON.wallet), h('span', { class: 'hide-sm' }, short(me.address))),
          h('button', { class: 'btn quiet logout-btn', onclick: async () => { await api('/logout', {}); me = null; drawHeader(); route(); } }, 'Log out'))
      : h('a', { class: 'btn wallet-btn', href: '/login', onclick: (e) => { e.preventDefault(); go('/login'); } }, svgEl(ICON.wallet), 'Connect Wallet'),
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
  const input = h('input', {
    type: 'search', placeholder: 'Search a coin or paste a contract address…', autocomplete: 'off', 'aria-label': 'Search coins',
    oninput: async () => {
      const mine = ++turn, q = input.value.trim();
      if (q.length < 2) return out.replaceChildren();
      try {
        const { pools } = await api(`/search?q=${encodeURIComponent(q)}`);
        if (mine !== turn) return;
        const items = pools.length
          ? pools.map((p) => h('li', null,
              h('a', { href: `/${p.chain}/${p.address}`, onclick: (e) => { e.preventDefault(); go(`/${p.chain}/${p.address}`); } },
                h('b', null, `$${p.base.symbol}`), ` / ${p.quote.symbol}`,
                h('span', { class: 'soft' }, ` · ${p.chain} · ${usd(p.liquidity)} liquidity`))))
          : [h('li', { class: 'soft' }, 'No coins found. Try the full contract address.')];
        out.replaceChildren(...items);
      } catch (e) { out.replaceChildren(h('li', { class: 'bad' }, e.message)); }
    },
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

function boardSection(initialChain = 'solana') {
  let tab = 'trending', chain = initialChain, turn = 0;
  const body = h('div', { class: 'board-body' });
  const select = h('select', { class: 'chain-select', 'aria-label': 'Chain' },
    cfg.chains.map((c) => h('option', { value: c.id, selected: c.id === chain }, c.name)));
  const dotBox = h('span', { class: 'chain-dot' });
  const setChain = (id) => { chain = id; dotBox.className = `chain-dot c-${id}`; };
  setChain(chain);
  select.addEventListener('change', () => { setChain(select.value); load(); });
  const chainPick = h('div', { class: 'chain-pick' }, dotBox, select);
  const tabs = h('div', { class: 'tabs', role: 'tablist' }, TABS.map(([id, label, svg]) => h('button', {
    type: 'button', role: 'tab', class: id === tab ? 'on' : '',
    onclick: (e) => {
      tab = id;
      for (const b of tabs.children) b.classList.toggle('on', b === e.currentTarget);
      load();
    },
  }, svgEl(svg, 'tab-ico'), label)));

  const load = async () => {
    const mine = ++turn;
    body.replaceChildren(h('p', { class: 'loader' }, 'Loading pools…'));
    try {
      const { pools } = await api(`/boards/${chain}?tab=${tab}`);
      if (mine !== turn) return;
      if (!pools.length) return body.replaceChildren(h('p', { class: 'soft empty' }, 'No pools on this chain right now.'));
      body.replaceChildren(h('table', { class: 'board-table' },
        h('thead', null, h('tr', null,
          h('th', { class: 'hide-sm', style: { width: '40px' } }, '#'),
          h('th', null, 'Coin'), h('th', { class: 'num' }, 'Price'),
          h('th', { class: 'num hide-md' }, 'Liquidity'),
          h('th', { class: 'num hide-sm' }, '24h volume'),
          h('th', { class: 'num' }, '24h'),
          h('th', { class: 'num hide-md' }, 'Age'),
          h('th', { class: 'spark-cell hide-md', 'aria-label': '24h trend' }),
          h('th', { class: 'act-cell' }, 'Actions'))),
        h('tbody', null, pools.map((p, i) => {
          const c = p.change.h24;
          return h('tr', { class: 'row-link', onclick: () => go(`/${p.chain}/${p.address}`) },
            h('td', { class: 'num soft hide-sm rank' }, i + 1),
            h('td', null, h('div', { class: 'coin-cell' }, coinAv(p.base.symbol),
              h('div', { class: 'coin-meta' },
                h('div', { class: 'coin-sym' }, h('b', null, `$${p.base.symbol || '?'}`), h('span', { class: 'quote' }, ` / ${p.quote.symbol}`)),
                h('div', { class: 'soft small' }, p.base.name || p.dex || '')))),
            h('td', { class: 'num price' }, usd(p.price)),
            h('td', { class: 'num soft hide-md' }, usd(p.liquidity)),
            h('td', { class: 'num soft hide-sm' }, usd(p.volume.h24)),
            h('td', { class: 'num' }, h('span', { class: `chg ${c === null || c === undefined ? 'flat' : c >= 0 ? 'up' : 'down'}` }, pct(c))),
            h('td', { class: 'num soft hide-md' }, p.createdAt ? ago(p.createdAt) : '–'),
            h('td', { class: 'spark-cell hide-md' }, sparkline(p)),
            h('td', { class: 'act-cell' }, h('a', {
              class: 'trade-btn', href: `https://dexscreener.com/${p.chain}/${p.address}`, target: '_blank', rel: 'noopener noreferrer',
              onclick: (e) => e.stopPropagation(),
            }, 'Trade ↗')));
        }))));
    } catch (e) {
      if (mine === turn) body.replaceChildren(h('p', { class: 'bad empty' }, e.message));
    }
  };
  load();
  return h('section', { class: 'board-card' },
    h('div', { class: 'row board-head' }, tabs, chainPick),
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
    promoBox.replaceChildren(
      h('div', { class: 'section-label' }, 'Promoted'),
      h('div', { class: 'promo-strip' }, list.map((o) => h('a', {
        class: 'promo-card', href: `/${o.chain}/${o.tokenAddress}`,
        onclick: (e) => { e.preventDefault(); go(`/${o.chain}/${o.tokenAddress}`); },
      }, o.logo ? h('img', { class: 'logo', src: o.logo, alt: '' }) : coinAv(o.symbol),
      h('div', { style: { minWidth: 0 } }, h('b', null, `$${o.symbol}`), h('small', null, (o.description || 'Paid listing').slice(0, 60)))))));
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
      h('h1', null, 'Live pairs.', h('br'), h('span', { class: 'grad' }, 'Every chain, one board.')),
      h('p', { class: 'lead' }, 'Trending, new pairs, gainers and losers — pick a tab and a chain. Click any row for the chart, stats and story.')),
    boardSection('solana'));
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
      h('div', { class: 'stat' }, h('span', null, 'Listing price'), h('b', null, `$${s.infoPrice}`)),
      h('div', { class: 'stat' }, h('span', null, 'Chains covered'), h('b', null, String(s.chains)))),
    h('div', { class: 'card' }, h('h2', null, `Put your coin in front of the whole terminal for $${s.infoPrice}`),
      h('p', { class: 'soft' }, `We keep ${s.cut}% to run the site; the rest is ad budget for your coin. Listings are approved automatically once the USDC payment is confirmed on-chain.`),
      h('div', { class: 'row', style: { marginTop: '14px' } },
        h('a', { class: 'btn primary', href: '/list', onclick: (e) => { e.preventDefault(); go('/list'); } }, `List your coin — $${s.infoPrice}`),
        h('a', { class: 'btn quiet', href: '/how', onclick: (e) => { e.preventDefault(); go('/how'); } }, 'How it works'))));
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
  document.title = `${p.base.symbol} — ${cfg.site}`;

  const priceEl = h('b'), liqEl = h('b'), volEl = h('b'), changeEl = h('b'), capEl = h('b');
  const paint = () => {
    document.title = `${p.base.symbol} — ${cfg.site}`;
    priceEl.textContent = usd(p.price);
    liqEl.textContent = usd(p.liquidity);
    volEl.textContent = usd(p.volume.h24);
    capEl.textContent = usd(p.mcap ?? p.fdv);
    changeEl.textContent = pct(p.change.h24);
    const ch = p.change.h24;
    changeEl.className = `chg ${ch === null || ch === undefined ? 'flat' : ch >= 0 ? 'up' : 'down'}`;
  };
  paint();

  const dsrc = `https://dexscreener.com/${chain}/${p.address}?embed=1&theme=dark&trades=0&info=0`;
  const otherBox = h('div');
  api(`/tokens/${chain}/${encodeURIComponent(p.base.address)}`).then((t) => {
    const others = t.pools.filter((x) => x.address !== p.address).slice(0, 6);
    if (!others.length) return;
    otherBox.replaceChildren(h('section', { class: 'card' }, h('h2', null, `All ${p.base.symbol} pairs`),
      h('table', null, h('tbody', null, others.map((x) => h('tr', {
        class: 'row-link', onclick: () => go(`/${x.chain}/${x.address}`),
      }, h('td', null, h('div', { class: 'coin-cell' }, coinAv(x.base.symbol),
          h('div', null, h('b', null, x.base.symbol), h('span', { class: 'soft' }, ` / ${x.quote.symbol}`)))),
        h('td', { class: 'soft' }, x.dex || ''),
        h('td', { class: 'num' }, usd(x.price)),
        h('td', { class: 'num soft' }, usd(x.liquidity))))))));
  }).catch(() => {});

  app.replaceChildren(
    h('p', { class: 'crumb soft small' }, h('a', { href: '/explore', onclick: (e) => { e.preventDefault(); go('/explore'); } }, 'Explore'), ` / ${chain}`),
    h('div', { class: 'coin-head' },
      coinAv(p.base.symbol, 'big'),
      h('div', { class: 'coin-title' },
        h('h1', null, p.base.name || p.base.symbol, h('span', { class: 'sym' }, `$${p.base.symbol}`)),
        h('p', { class: 'soft small' }, `${p.quote.symbol} on ${chain} · ${p.dex || 'DEX'} · pair `, h('span', { class: 'addr' }, p.address))),
      h('a', { class: 'trade-btn coin-trade', href: `https://dexscreener.com/${chain}/${p.address}`, target: '_blank', rel: 'noopener noreferrer' }, 'Trade ↗')),
    h('div', { class: 'grid stats' },
      h('div', { class: 'stat' }, h('span', null, 'Price'), priceEl),
      h('div', { class: 'stat' }, h('span', null, 'Liquidity'), liqEl),
      h('div', { class: 'stat' }, h('span', null, '24h volume'), volEl),
      h('div', { class: 'stat' }, h('span', null, 'Market cap / FDV'), capEl),
      h('div', { class: 'stat' }, h('span', null, '24h change'), changeEl)),
    h('div', { class: 'card chart-card' },
      h('iframe', { class: 'chart', src: dsrc, title: 'Chart', allowFullscreen: true, referrerPolicy: 'strict-origin-when-cross-origin' })),
    d ? h('section', { class: 'card' },
      d.banner ? h('img', { class: 'banner', src: d.banner, alt: '' }) : null,
      h('div', { class: 'row' },
        d.logo ? h('img', { class: 'logo', src: d.logo, alt: '' }) : null,
        h('h2', null, `About ${p.base.symbol}`, ' ', h('span', { class: 'pill' }, 'Paid listing'))),
      d.description ? h('p', null, d.description) : null,
      h('div', { class: 'row' },
        d.website ? h('a', { class: 'btn quiet', href: d.website, target: '_blank', rel: 'noopener nofollow ugc' }, 'Website') : null,
        d.twitter ? h('a', { class: 'btn quiet', href: d.twitter, target: '_blank', rel: 'noopener nofollow ugc' }, 'X / Twitter') : null,
        d.telegram ? h('a', { class: 'btn quiet', href: d.telegram, target: '_blank', rel: 'noopener nofollow ugc' }, 'Telegram') : null)) : null,
    !d && info.description ? h('section', { class: 'card' }, h('h2', null, 'About'), h('p', null, info.description)) : null,
    otherBox,
    h('section', { class: 'card' }, h('h2', null, `Is ${p.base.symbol} yours?`),
      h('p', { class: 'soft' }, `Add its banner, story and links. $${Math.round(cfg.infoPrice * (100 - cfg.cut) / 100 * 100) / 100} of the $${cfg.infoPrice} goes into ads for it.`),
      h('a', { class: 'btn', href: `/list?chain=${chain}&address=${encodeURIComponent(p.base.address)}`, onclick: (e) => { e.preventDefault(); go(`/list?chain=${chain}&address=${encodeURIComponent(p.base.address)}`); } }, 'Add coin info')),
  );

  const timer = setInterval(async () => {
    try { const n = await api(`/pool/${chain}/${encodeURIComponent(p.address)}`); p = n.pool; paint(); } catch { /* keep last values */ }
  }, 15000);
  cleanup = () => clearInterval(timer);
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
    h('p', { class: 'note' }, 'No wallet connection needed. After Continue you get a payment address — send the exact USDC amount from any wallet, exchange or Phantom and the listing is detected automatically.'),
    h('p', { class: 'soft small' }, `We keep ${cfg.cut}% to run the site and reviews. The rest is ad budget. Payments are checked on-chain and listings are approved automatically once the USDC arrives.`)));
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
      main = h('div', null,
        h('p', null, o.status === 'approved' || o.status === 'live' || o.status === 'done'
          ? 'Payment confirmed. Your listing is live and appears in the Promoted strip.'
          : `Status: ${LABEL[o.status] || o.status}.`),
        o.details?.description ? h('p', null, o.details.description) : null,
        h('p', { class: 'soft small' }, o.txHash ? `Transaction: ${o.txHash}` : ''),
        h('p', { class: 'soft small' }, 'Bookmark this page: it is your order link.'));
    }
    box.replaceChildren(
      h('h1', null, `${o.kind === 'boost' ? 'Boost' : 'Coin info'} for ${o.symbol}`),
      at >= 0 ? h('ol', { class: 'steps' }, STEPS.map(([s, l], i) => h('li', { class: i < at ? 'done' : i === at ? 'on' : '' }, l))) : null,
      h('div', { class: 'card' }, main),
      h('div', { class: 'card' }, h('b', null, `$${o.price.toFixed(2)}`), h('p', { class: 'soft small' }, `Order ID: ${o.ref}`),
        h('p', { class: 'soft small' }, `${Math.round(100 - cfg.cut)}% ads ($${o.adBudget.toFixed(2)}) · ${cfg.cut}% platform`)));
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
    h('p', { class: 'lead' }, `Listing costs $${cfg.infoPrice}. Pay in USDC straight to our address — no wallet login or connection needed. $${ads.toFixed(2)} goes into Telegram ads; we keep ${cfg.cut}% to run the site and reviews.`),
    h('div', { class: 'card' }, h('h2', null, 'How to pay'),
      h('ol', null,
        h('li', null, 'Fill in List a coin and press Continue.'),
        h('li', null, 'Send the exact USDC amount shown to the address on the order page — from any wallet, Phantom or exchange.'),
        h('li', null, 'We watch the blockchain and approve the listing automatically once the payment lands.'),
        h('li', null, 'Bookmark the order page: it is your private link to follow the listing.'))),
    h('p', { class: 'note' }, 'Only USDC on the network shown is accepted, and the amount must include the extra decimals so it can be matched to your order. Ads are not wired to a live Telegram Ads account; that part is manual.')));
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
  app.replaceChildren(h('h1', null, 'Admin'), h('p', { class: 'lead' }, 'Approve listings and campaign plans, mark ads live or finished, reject and refund orders.'), wrap);

  const draw = async () => {
    if (!key) {
      const input = h('input', { type: 'password', placeholder: 'Admin key', value: '' });
      wrap.replaceChildren(h('form', { class: 'card', onsubmit: (e) => {
        e.preventDefault(); key = input.value.trim(); sessionStorage.setItem('tdex_admin_key', key); draw();
      } }, h('label', null, 'Admin key (x-admin-key)', input), h('div', { style: { marginTop: '14px' } }, h('button', { class: 'btn' }, 'Open'))));
      return;
    }
    let orders;
    try {
      const res = await fetch('/api/admin/orders', { headers: { 'x-admin-key': key } });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not load orders');
      orders = data;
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
    const rows = orders.map((o) => {
      const d = o.details || {};
      const links = [d.website, d.twitter, d.telegram].filter(Boolean).map((u) => h('a', { href: u, target: '_blank', rel: 'noopener nofollow ugc' }, u)).flatMap((a, i) => [i ? ' · ' : '', a]);
      const guest = !o.wallet || o.wallet === 'guest';
      const payer = guest ? 'direct transfer (no login)' : short(o.wallet.split(':').pop());
      const txUrl = `${o.paymentChain === 'base' ? 'https://basescan.org/tx/' : 'https://solscan.io/tx/'}${o.txHash}`;
      return h('tr', null,
        h('td', null, h('b', null, o.symbol), h('div', { class: 'soft small' }, `${o.kind} · ${o.chain}`), h('div', { class: 'small' }, o.kind === 'info' ? h('a', { href: `/${o.chain}/${encodeURIComponent(o.tokenAddress)}`, target: '_blank' }, short(o.tokenAddress)) : '')),
        h('td', null, h('span', { class: 'pill' }, LABEL[o.status] || o.status), h('div', { class: 'soft small' }, `$${o.price} · ads $${o.adBudget.toFixed(2)}`)),
        h('td', { class: 'small' }, d.description ? h('div', null, d.description) : null, d.logo ? h('a', { href: d.logo, target: '_blank' }, 'logo') : null, d.logo && d.banner ? ' · ' : '', d.banner ? h('a', { href: d.banner, target: '_blank' }, 'banner') : null, links.length ? h('div', null, links) : null, o.note ? h('div', { class: 'soft' }, `Note: ${o.note}`) : null),
        h('td', { class: 'small' }, o.txHash ? h('a', { href: txUrl, target: '_blank', rel: 'noopener noreferrer' }, short(o.txHash)) : '—', h('div', { class: 'soft' }, payer)),
        h('td', null, h('div', { class: 'actions' }, (ADMIN_ACTIONS[o.status] || []).map(([action, label]) =>
          h('button', { class: `btn ${action === 'reject' || action === 'refund' ? 'danger' : 'quiet'}`, onclick: () => act(o.id, action) }, label)))));
    });
    wrap.replaceChildren(
      h('div', { class: 'row', style: { marginBottom: '12px' } },
        h('span', { class: 'soft' }, `${orders.length} orders`),
        h('button', { class: 'btn quiet', onclick: draw }, 'Refresh'),
        h('button', { class: 'btn quiet', onclick: () => { key = ''; sessionStorage.removeItem('tdex_admin_key'); draw(); } }, 'Log out')),
      orders.length ? h('div', { class: 'table-scroll' }, h('table', { class: 'admin-table' }, h('thead', null, h('tr', null, h('th', null, 'Coin'), h('th', null, 'Status'), h('th', null, 'Details'), h('th', null, 'Payment'), h('th', null, 'Actions'))), h('tbody', null, rows)))
        : h('p', { class: 'soft' }, 'No orders yet.'));
  };
  draw();
}

// ---------- router ----------
async function route() {
  if (!cfg) return;
  if (cleanup) { cleanup(); cleanup = null; }
  drawHeader();
  const parts = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const [a, b] = parts;
  if (!a) return homePage();
  if (a === 'explore') return explorePage();
  if (a === 'stats') return statsPage();
  if (a === 'login') return loginPage();
  if (a === 'list') return listPage();
  if (a === 'account') return accountPage();
  if (a === 'how') return howPage();
  if (a === 'admin') return adminPage();
  if (a === 'order' && b) return orderPage(b);
  if (cfg.chains.some((c) => c.id === a) && b) return poolPage(a, b);
  app.replaceChildren(h('p', null, 'That page does not exist. ', h('a', { href: '/', onclick: (e) => { e.preventDefault(); go('/'); } }, 'Go home')));
}
addEventListener('popstate', route);

const [c, who] = await Promise.all([api('/config'), api('/me').catch(() => ({ me: null }))]);
cfg = c; me = who.me;
drawHeader();
route();
