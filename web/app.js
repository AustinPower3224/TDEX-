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

const hue = (s) => {
  let x = 7;
  for (const ch of String(s || '?')) x = (x * 31 + ch.charCodeAt(0)) % 360;
  return x;
};
const coinAv = (symbol, extra = '') => h('span', {
  class: `coin-av ${extra}`,
  style: { background: `linear-gradient(135deg, hsl(${hue(symbol)} 72% 46%), hsl(${(hue(symbol) + 55) % 360} 78% 36%))` },
}, (symbol || '?').replace(/[^a-zA-Z0-9]/g, '').slice(0, 1).toUpperCase() || '?');

function drawHeader() {
  headerEl.replaceChildren(
    h('a', { class: 'brand', href: '/', onclick: (e) => { e.preventDefault(); go('/'); } },
      h('span', { class: 'brand-mark' }, 'T'), h('span', null, cfg?.site || 'TDEX')),
    h('nav', null,
      h('a', { href: '/list', onclick: (e) => { e.preventDefault(); go('/list'); } }, 'List a coin'),
      me
        ? h('a', { href: '/account', onclick: (e) => { e.preventDefault(); go('/account'); } }, `My coins (${short(me.address)})`)
        : h('a', { href: '/login', onclick: (e) => { e.preventDefault(); go('/login'); } }, 'Log in'),
      me ? h('button', { class: 'btn quiet', onclick: async () => { await api('/logout', {}); me = null; drawHeader(); route(); } }, 'Log out') : null),
  );
}

function go(url) { history.pushState(null, '', url); route(); scrollTo(0, 0); }

// ---------- home ----------
const TABS = [['trending', 'Trending'], ['new', 'New pairs'], ['gainers', 'Gainers'], ['losers', 'Losers']];
const pct = (v) => (v === null || v === undefined ? '–' : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);

function homePage() {
  document.title = `${cfg.site} — live prices, charts and trades`;
  const out = h('ul', { class: 'search-results' });
  let turn = 0;
  const input = h('input', {
    type: 'search', placeholder: 'Search a coin or paste a contract address', autocomplete: 'off',
    oninput: async () => {
      const mine = ++turn, q = input.value.trim();
      if (q.length < 2) return out.replaceChildren();
      try {
        const { pools } = await api(`/search?q=${encodeURIComponent(q)}`);
        if (mine !== turn) return;
        const items = pools.length
          ? pools.map((p) => h('li', null,
              h('a', { href: `/${p.chain}/${p.address}`, onclick: (e) => { e.preventDefault(); go(`/${p.chain}/${p.address}`); } },
                h('b', null, p.base.symbol), ` / ${p.quote.symbol}`,
                h('span', { class: 'soft' }, ` · ${p.chain} · ${usd(p.liquidity)} liquidity`))))
          : [h('li', { class: 'soft' }, 'No coins found. Try the full contract address.')];
        out.replaceChildren(...items);
      } catch (e) { out.replaceChildren(h('li', { class: 'bad' }, e.message)); }
    },
  });

  let tab = 'trending', chain = 'solana', boardTurn = 0;
  const boardBox = h('div', { class: 'board-body' }), promoBox = h('div');
  const searchIco = h('span', { class: 'search-ico' });
  searchIco.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>';
  const chainSel = h('select', {
    style: { width: 'auto' }, 'aria-label': 'Chain',
    onchange: () => { chain = chainSel.value; loadBoard(); },
  }, cfg.chains.map((c) => h('option', { value: c.id, selected: c.id === chain }, c.name)));
  const tabBtns = h('div', { class: 'tabs' }, TABS.map(([id, label]) => h('button', {
    type: 'button', class: id === tab ? 'on' : '',
    onclick: (e) => {
      tab = id;
      for (const b of tabBtns.children) b.classList.toggle('on', b === e.currentTarget);
      loadBoard();
    },
  }, label)));

  const loadBoard = async () => {
    const mine = ++boardTurn;
    boardBox.replaceChildren(h('p', { class: 'loader' }, 'Loading pools…'));
    try {
      const { pools } = await api(`/boards/${chain}?tab=${tab}`);
      if (mine !== boardTurn) return;
      if (!pools.length) return boardBox.replaceChildren(h('p', { class: 'soft', style: { padding: '16px 6px' } }, 'No pools on this chain right now.'));
      boardBox.replaceChildren(h('table', null,
        h('thead', null, h('tr', null,
          h('th', { class: 'hide-sm', style: { width: '44px' } }, '#'),
          h('th', null, 'Coin'), h('th', { class: 'num' }, 'Price'),
          h('th', { class: 'num hide-md' }, 'Liquidity'),
          h('th', { class: 'num hide-sm' }, '24h volume'),
          h('th', { class: 'num' }, '24h'),
          h('th', { class: 'num hide-md' }, 'Age'))),
        h('tbody', null, pools.map((p, i) => {
          const c = p.change.h24;
          return h('tr', { class: 'row-link', onclick: () => go(`/${p.chain}/${p.address}`) },
            h('td', { class: 'num soft hide-sm' }, i + 1),
            h('td', null, h('div', { class: 'coin-cell' }, coinAv(p.base.symbol),
              h('div', null, h('b', null, p.base.symbol || '?'), h('span', { class: 'soft' }, ` / ${p.quote.symbol}`),
                h('div', { class: 'soft small' }, p.base.name || p.dex || '')))),
            h('td', { class: 'num' }, usd(p.price)),
            h('td', { class: 'num soft hide-md' }, usd(p.liquidity)),
            h('td', { class: 'num soft hide-sm' }, usd(p.volume.h24)),
            h('td', { class: 'num' }, h('span', { class: `chg ${c === null || c === undefined ? 'flat' : c >= 0 ? 'up' : 'down'}` }, pct(c))),
            h('td', { class: 'num soft hide-md' }, p.createdAt ? ago(p.createdAt) : '–'));
        }))));
    } catch (e) {
      if (mine === boardTurn) boardBox.replaceChildren(h('p', { class: 'bad', style: { padding: '16px 6px' } }, e.message));
    }
  };

  const loadPromo = async () => {
    try {
      const list = await api('/promoted');
      if (!list.length) return;
      promoBox.replaceChildren(
        h('div', { class: 'section-label' }, 'Promoted'),
        h('div', { class: 'promo-strip' }, list.map((o) => h('a', {
          class: 'promo-card', href: `/${o.chain}/${o.tokenAddress}`,
          onclick: (e) => { e.preventDefault(); go(`/${o.chain}/${o.tokenAddress}`); },
        }, o.logo ? h('img', { class: 'logo', src: o.logo, alt: '' }) : h('span', { class: 'pill' }, 'P'),
        h('div', { style: { minWidth: 0 } }, h('b', null, o.symbol), h('small', null, (o.description || 'Paid listing').slice(0, 60)))))));
    } catch { /* promoted strip is optional */ }
  };

  app.replaceChildren(h('div', { class: 'home' },
    h('section', { class: 'hero' },
      h('span', { class: 'eyebrow' }, 'Live · multi-chain · verified on-chain'),
      h('h1', null, 'Every coin.', h('br'), h('span', { class: 'grad' }, 'One sharp terminal.')),
      h('p', { class: 'lead' }, `Search any coin on any chain. Projects pay $${cfg.infoPrice} to add their story, links and ads — 10% less than the usual $50.`),
      h('div', { class: 'search' }, searchIco, input),
      out,
      h('div', { class: 'row hero-cta' },
        h('a', { class: 'btn', href: '/list', onclick: (e) => { e.preventDefault(); go('/list'); } }, `List your coin — $${cfg.infoPrice}`),
        h('a', { class: 'btn quiet', href: '/how', onclick: (e) => { e.preventDefault(); go('/how'); } }, 'How it works'))),
    promoBox,
    h('section', { class: 'board-card' },
      h('div', { class: 'row board-head' }, tabBtns, chainSel),
      boardBox)));
  loadBoard();
  loadPromo();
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
    changeEl.className = (p.change.h24 ?? 0) >= 0 ? 'ok' : 'bad';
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
    h('p', { class: 'crumb soft small' }, h('a', { href: '/', onclick: (e) => { e.preventDefault(); go('/'); } }, 'Home'), ` / ${chain}`),
    h('div', { class: 'coin-head' },
      coinAv(p.base.symbol, 'big'),
      h('div', null,
        h('h1', null, p.base.name || p.base.symbol, h('span', { class: 'sym' }, `$${p.base.symbol}`)),
        h('p', { class: 'soft small' }, `${p.quote.symbol} on ${chain} · ${p.dex || 'DEX'} · pair `, h('span', { class: 'addr' }, p.address)))),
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
  const submit = h('button', { class: 'btn' }, `Continue, $${cfg.infoPrice}`);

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
    if (!me) return go('/login');
    submit.disabled = true; submit.textContent = 'Creating order…';
    try {
      const o = await api('/orders', { kind: 'info', chain: chainSel.value, address: addr.value.trim(), description: desc.value, website: site.value.trim(), twitter: tw.value.trim(), telegram: tg.value.trim() });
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
    } catch (x) { err.textContent = x.message; submit.disabled = false; submit.textContent = `Continue, $${cfg.infoPrice}`; }
  } },
  h('label', null, 'Chain', chainSel), h('label', null, 'Coin address (CA)', addr), verdict,
  h('label', null, 'Story', desc), h('label', null, 'Website (optional)', site),
  h('label', null, 'X / Twitter (optional)', tw), h('label', null, 'Telegram (optional)', tg),
  h('label', null, 'Coin picture (optional)', logoInput), h('label', null, 'Banner (optional)', bannerInput),
  err, h('div', { style: { marginTop: '16px' } }, submit));

  app.replaceChildren(h('div', null,
    h('h1', null, 'List your coin, get ads with it'),
    h('p', { class: 'lead' }, `$${cfg.infoPrice} adds your coin’s story and links, and puts $${ads.toFixed(2)} of it into ads for the right people.`),
    h('div', { class: 'card' }, form),
    me ? null : h('p', { class: 'note' }, 'You will be asked to log in with your wallet before the order is created.'),
    h('p', { class: 'soft small' }, `We keep ${cfg.cut}% to run the site and reviews. The rest is ad budget. Payments are checked on-chain and listings are approved automatically once the USDC arrives.`)));
}

// ---------- order ----------
const STEPS = [['awaiting_payment', 'Payment'], ['planning', 'Planning'], ['review', 'Review'], ['approved', 'Approved'], ['started', 'Ads started'], ['live', 'Ads running'], ['done', 'Finished']];
async function orderPage(id) {
  document.title = `Order — ${cfg.site}`;
  const box = h('div');
  const load = async () => {
    let o;
    try { o = await api(`/orders/${id}`); } catch (e) { return box.replaceChildren(h('p', { class: 'bad' }, e.message)); }
    const at = STEPS.findIndex(([s]) => s === o.status);
    const own = me && o.wallet.toLowerCase() === `${me.kind}:${me.address}`.toLowerCase();
    const err = h('p', { class: 'error' });
    let main;
    if (o.status === 'awaiting_payment') {
      if (!cfg.paymentsEnabled) main = h('p', { class: 'note' }, 'Payments are closed. Nothing was charged.');
      else if (o.txHash) main = h('p', null, 'Payment sent. Waiting for confirmations…');
      else if (!own) main = h('p', { class: 'note' }, me ? 'This order belongs to another wallet. Log in with the wallet that made it.' : 'Log in with the wallet that made this order to pay for it.');
      else {
        const btn = h('button', { class: 'btn', onclick: async () => {
          err.textContent = ''; btn.disabled = true; btn.textContent = 'Check your wallet…';
          try {
            const tx = await wallet.pay(me, id, api);
            btn.textContent = 'Confirming payment…';
            for (let i = 0; i < 20; i++) {
              try { await api(`/orders/${id}/sent`, { tx }); await load(); return; }
              catch (e) { if (!e.data?.retry) throw e; await new Promise((r) => setTimeout(r, 3000)); }
            }
            err.textContent = `Payment sent but not confirmed yet. Transaction: ${tx}`;
          } catch (e) { err.textContent = e.message; btn.disabled = false; btn.textContent = `Pay $${o.price} with ${wallet.NAMES[me.kind]}`; }
        } }, `Pay $${o.price} with ${wallet.NAMES[me.kind] || 'wallet'}`);
        main = h('div', null,
          h('h2', null, `Pay $${o.price} in USDC`),
          h('p', { class: 'soft' }, `From ${short(me.address)} on ${me.kind === 'evm' ? 'Base' : 'Solana'}. Your wallet shows a tiny bit more, like ${(o.price + 0.000001).toFixed(6)}, which links the payment to this order.`),
          btn, err,
          h('p', { class: 'soft small' }, 'Before signing, check in your wallet that you are sending USDC to the address shown. TDEX never asks you to approve spending.'));
      }
    } else if (o.status === 'rejected' || o.status === 'refunded') {
      main = h('p', { class: 'note' }, `${o.status === 'refunded' ? 'This order was refunded.' : 'This order was declined and will be refunded.'} ${o.note || ''}`);
    } else {
      main = h('div', null,
        h('p', null, o.status === 'approved' || o.status === 'live' || o.status === 'done'
          ? 'Payment confirmed. Your listing is live and appears in the Promoted strip.'
          : `Status: ${LABEL[o.status] || o.status}.`),
        o.details?.description ? h('p', null, o.details.description) : null,
        h('p', { class: 'soft small' }, o.txHash ? `Transaction: ${o.txHash}` : ''));
    }
    box.replaceChildren(
      h('h1', null, `Coin info for ${o.symbol}`),
      at >= 0 ? h('ol', { class: 'steps' }, STEPS.map(([s, l], i) => h('li', { class: i < at ? 'done' : i === at ? 'on' : '' }, l))) : null,
      h('div', { class: 'card' }, main),
      h('div', { class: 'card' }, h('b', null, `$${o.price}`), h('p', { class: 'soft small' }, `Order ID: ${o.ref}`),
        h('p', { class: 'soft small' }, `${Math.round(100 - cfg.cut)}% ads ($${o.adBudget.toFixed(2)}) · ${cfg.cut}% platform`)));
  };
  app.replaceChildren(box);
  await load();
  setInterval(load, 8000);
}

// ---------- account ----------
const LABEL = { awaiting_payment: 'Not paid', planning: 'Planning', review: 'In review', approved: 'Approved', started: 'Ads started', live: 'Ads running', done: 'Ads finished', rejected: 'Declined', refunded: 'Refunded' };
async function accountPage() {
  if (!me) return go('/login');
  document.title = `My coins — ${cfg.site}`;
  let list;
  try { list = await api('/account'); } catch (e) { return app.replaceChildren(h('p', { class: 'bad' }, e.message)); }
  app.replaceChildren(
    h('h1', null, 'My coins'),
    h('p', { class: 'soft' }, `Logged in as ${short(me.address)}`),
    list.length ? h('div', null, list.map((o) => h('div', { class: 'card row' },
      h('div', { style: { flex: 1 } }, h('b', null, o.symbol), h('div', { class: 'soft small' }, `${o.kind === 'info' ? 'Coin info' : 'Boost'} · ${LABEL[o.status] || o.status}`)),
      h('div', { class: 'num' }, `$${o.price}`),
      h('a', { class: 'btn quiet', href: `/order/${o.id}`, onclick: (e) => { e.preventDefault(); go(`/order/${o.id}`); } }, o.status === 'awaiting_payment' && !o.txHash ? 'Pay' : 'Open')))) : h('p', { class: 'soft' }, 'Nothing yet.'),
    h('a', { class: 'btn', href: '/list', onclick: (e) => { e.preventDefault(); go('/list'); } }, 'List a coin'));
}

// ---------- how ----------
function howPage() {
  document.title = `How it works — ${cfg.site}`;
  const ads = cfg.infoPrice * (100 - cfg.cut) / 100;
  app.replaceChildren(h('div', null,
    h('h1', null, 'You list a coin. We advertise it.'),
    h('p', { class: 'lead' }, `Listing costs $${cfg.infoPrice}. $${ads.toFixed(2)} goes into Telegram ads. We keep ${cfg.cut}% to run the site and reviews.`),
    h('div', { class: 'card' }, h('h2', null, 'How to pay'),
      h('ol', null,
        h('li', null, 'Fill in List a coin and press Continue.'),
        h('li', null, 'Log in with your wallet: Phantom pays with USDC on Solana, MetaMask with USDC on Base.'),
        h('li', null, 'Press Pay and approve it in your wallet.'),
        h('li', null, 'Follow the campaign under My coins.'))),
    h('p', { class: 'note' }, 'Payments are verified on-chain and listings are approved automatically. Ads are not wired to a live Telegram Ads account; that part is manual.')));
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
      return h('tr', null,
        h('td', null, h('b', null, o.symbol), h('div', { class: 'soft small' }, `${o.kind} · ${o.chain}`), h('div', { class: 'small' }, o.kind === 'info' ? h('a', { href: `/${o.chain}/${encodeURIComponent(o.tokenAddress)}`, target: '_blank' }, short(o.tokenAddress)) : '')),
        h('td', null, h('span', { class: 'pill' }, LABEL[o.status] || o.status), h('div', { class: 'soft small' }, `$${o.price} · ads $${o.adBudget.toFixed(2)}`)),
        h('td', { class: 'small' }, d.description ? h('div', null, d.description) : null, d.logo ? h('a', { href: d.logo, target: '_blank' }, 'logo') : null, d.logo && d.banner ? ' · ' : '', d.banner ? h('a', { href: d.banner, target: '_blank' }, 'banner') : null, links.length ? h('div', null, links) : null, o.note ? h('div', { class: 'soft' }, `Note: ${o.note}`) : null),
        h('td', { class: 'small' }, o.txHash ? h('a', { href: `https://basescan.org/tx/${o.txHash}`, target: '_blank' }, short(o.txHash)) : '—', h('div', { class: 'soft' }, o.wallet.split(':')[1].slice(0, 10) + '…')),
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
  const parts = location.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const [a, b] = parts;
  if (!a) return homePage();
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
