import { config, chains } from './config.js';

// Posts paid listings and boosts to a Telegram channel/group through a bot.
// Configure TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID (e.g. -1001234567890 or @channelname).

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export const telegramEnabled = () => Boolean(config.telegramBotToken && config.telegramChatId);

export async function notifyOrder(order) {
  if (!telegramEnabled() || !order) return false;
  const d = JSON.parse(order.details || '{}');
  const siteUrl = config.publicUrl;
  const chainName = chains.find((c) => c.id === order.chain)?.name || order.chain;
  const page = `${siteUrl}/${order.chain}/${order.token_address}`;
  const tracked = order.id ? `${siteUrl}/go/${order.id}` : page;
  const lines = [];
  if (order.kind === 'boost') {
    lines.push(`⚡ <b>New boost on ${esc(config.siteName)}</b>`, '');
    lines.push(`<b>$${esc(order.symbol)}</b> — ${esc(order.name || '')}`.trim());
    lines.push(`${esc(chainName)} · boost $${(order.price_micros / 1e6).toFixed(2)}`);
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
  const text = lines.join('\n').slice(0, 3800);
  const body = {
    chat_id: config.telegramChatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: false,
    link_preview_options: { is_disabled: false, url: tracked, prefer_large_media: true },
    reply_markup: {
      inline_keyboard: [[{ text: `Open $${order.symbol} on ${config.siteName}`, url: tracked }]],
    },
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
