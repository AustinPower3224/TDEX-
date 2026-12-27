import { config, chains } from './config.js';

// Posts paid listings, boosts and new community review requests to a Telegram channel/group through a bot.
// Configure TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (e.g. -1001234567890 or @channelname).

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export const telegramEnabled = () => Boolean(config.telegramBotToken && config.telegramChatId);

async function sendMessage({ text, url, button }) {
  if (!telegramEnabled()) return false;
  const body = {
    chat_id: config.telegramChatId,
    text: String(text).slice(0, 3900),
    parse_mode: 'HTML',
    disable_web_page_preview: false,
    link_preview_options: { is_disabled: false, url, prefer_large_media: true },
    reply_markup: { inline_keyboard: [[{ text: button, url }]] },
  };
  try {
    const res = await fetch(`${config.telegramApiBase}/bot${config.telegramBotToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) {
      console.warn(`[telegram] sendMessage failed: ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
      return false;
    }
    return true;
  } catch (e) {
    console.warn(`[telegram] sendMessage error: ${e.message}`);
    return false;
  }
}

export async function notifyOrder(order) {
  if (!telegramEnabled() || !order) return false;
  const d = JSON.parse(order.details || '{}');
  const siteUrl = config.publicUrl;
  const chainName = chains.find((c) => c.id === order.chain)?.name || order.chain;
  const page = `${siteUrl}/${order.chain}/${order.token_address}`;
  const tracked = order.id ? `${siteUrl}/go/${order.id}` : page;
  const lines = [];
  if (order.kind === 'boost') {
    const until = order.expires_at ? ` · runs until ${new Date(Number(order.expires_at)).toISOString().slice(0, 10)}` : '';
    lines.push(`⚡ <b>New boost on ${esc(config.siteName)}</b>`, '');
    lines.push(`<b>$${esc(order.symbol)}</b> — ${esc(order.name || '')}`.trim());
    lines.push(`${esc(chainName)} · boost $${(order.price_micros / 1e6).toFixed(2)}${until}`);
  } else {
    lines.push(`🟢 <b>New paid listing on ${esc(config.siteName)}</b>`, '');
    lines.push(`<b>$${esc(order.symbol)}</b>${order.name ? ` — ${esc(order.name)}` : ''}`);
    lines.push(`Chain: ${esc(chainName)}`);
    if (d.description) lines.push('', esc(String(d.description).slice(0, 350)) + (String(d.description).length > 350 ? '…' : ''));
    const links = [];
    if (d.website) links.push(`<a href="${esc(d.website)}">Website</a>`);
    if (d.twitter) links.push(`<a href="${esc(d.twitter)}">X</a>`);
    if (d.telegram) links.push(`<a href="${esc(d.telegram)}">Telegram</a>`);
    if (links.length) lines.push('', links.join(' · '));
  }
  lines.push('', `<a href="${esc(tracked)}">View on ${esc(config.siteName)} ↗</a>`);
  return sendMessage({ text: lines.join('\n'), url: tracked, button: `Open $${order.symbol} on ${config.siteName}` });
}

/** Ping the admin chat when someone asks for a community takeover / listing edit, so it gets reviewed. */
export async function notifyCommunityRequest(r) {
  if (!telegramEnabled() || !r) return false;
  const d = r.details || {};
  const f = d.fields || {};
  const chainName = chains.find((c) => c.id === r.chain)?.name || r.chain;
  const kindLabel = r.kind === 'takeover' ? 'Community takeover' : 'Edit / correction';
  const adminUrl = `${config.publicUrl}/admin`;
  const lines = [
    `🗳️ <b>New community request on ${esc(config.siteName)}</b>`,
    '',
    `<b>$${esc(r.symbol)}</b>${r.name ? ` — ${esc(r.name)}` : ''}`,
    `${esc(chainName)} · ${kindLabel}`,
  ];
  if (d.reason) lines.push('', `<b>Why:</b> ${esc(String(d.reason).slice(0, 400))}`);
  const changed = ['description', 'website', 'twitter', 'telegram', 'logo', 'banner'].filter((k) => f[k] !== undefined && f[k] !== '');
  if (changed.length) lines.push('', `<b>Proposes:</b> ${esc(changed.join(', '))}`);
  const links = [];
  if (f.website) links.push(`<a href="${esc(f.website)}">Website</a>`);
  if (f.twitter) links.push(`<a href="${esc(f.twitter)}">X</a>`);
  if (f.telegram) links.push(`<a href="${esc(f.telegram)}">Telegram</a>`);
  if (links.length) lines.push(links.join(' · '));
  if (d.contact) lines.push('', `<b>Contact:</b> ${esc(String(d.contact).slice(0, 200))}`);
  lines.push('', `<a href="${esc(adminUrl)}">Review in ${esc(config.siteName)} admin ↗</a>`);
  return sendMessage({ text: lines.join('\n'), url: adminUrl, button: `Review in ${config.siteName} admin` });
}
