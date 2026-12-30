// "Create with AI from X/Twitter": turns tweet links (or pasted tweet text) into coin name, ticker and description
// for the launcher. Free and key-less by default: one request per batch is sent to a chain of public OpenAI-compatible
// endpoints until one answers with usable JSON; if every one fails a local heuristic builds the coin from the tweet
// words, so the feature never breaks. Any OpenAI-compatible endpoint can be preferred with AI_API_URL / AI_API_KEY / AI_MODEL.
// Only public tweet text is sent to those third-party endpoints; no wallet, session or user data leaves the server.
import crypto from 'node:crypto';
import { config } from './config.js';

const bad = (status, error) => Object.assign(new Error(error), { status });
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
export const sanitizeSymbol = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^\$+/, '').slice(0, 10);

const TWEET_URL_RE = /^https?:\/\/(?:www\.|mobile\.|m\.)?(?:x|twitter)\.com\/(?:([A-Za-z0-9_]{1,15})|i(?:\/web)?)\/status(?:es)?\/(\d{1,25})(?:[/?#]|$)/i;
const fetchJson = async (url, headers = {}) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(9000), headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; TDEX/1.0)', ...headers } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
};
const decodeEntities = (s) => s
  .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

// Read a public tweet without any API key: fxtwitter first, then vxtwitter, then X's own oEmbed endpoint.
export async function fetchTweet(ref) {
  const m = TWEET_URL_RE.exec(String(ref || '').trim());
  if (!m) throw bad(400, 'That is not a tweet link. Use a link like https://x.com/user/status/1234567890 or paste the tweet text.');
  const [, user, id] = m;
  const canonical = user ? `https://x.com/${user}/status/${id}` : `https://x.com/i/status/${id}`;
  try {
    const j = await fetchJson(user ? `https://api.fxtwitter.com/${user}/status/${id}` : `https://api.fxtwitter.com/status/${id}`);
    const t = j?.tweet;
    if (j?.code === 200 && t?.text) {
      const author = String(t.author?.screen_name || user || '').replace(/^@/, '');
      return { text: String(t.text).slice(0, 2000), author, url: author ? `https://x.com/${author}/status/${id}` : canonical };
    }
  } catch { /* try the next source */ }
  if (user) {
    try {
      const j = await fetchJson(`https://api.vxtwitter.com/${user}/status/${id}`);
      if (j?.text) return { text: String(j.text).slice(0, 2000), author: String(j.user_screen_name || user).replace(/^@/, ''), url: canonical };
    } catch { /* try oEmbed */ }
  }
  try {
    const oembed = `https://publish.twitter.com/oembed?url=${encodeURIComponent(`https://twitter.com/${user || 'i'}/status/${id}`)}&omit_script=1`;
    const j = await fetchJson(oembed);
    const pm = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(String(j?.html || ''));
    const text = clean(decodeEntities(pm ? pm[1] : String(j?.html || '')), 2000);
    if (text) return { text, author: user || String(j?.author_name || '').replace(/^@/, ''), url: canonical };
  } catch { /* give up */ }
  throw bad(400, 'Could not read that tweet (it may be private, deleted or X is blocking it). Paste the tweet text instead.');
}

// ---------- local fallback (no network): name/ticker/description straight from the tweet words ----------
const STOP = new Set(('the a an and or but if then than that this these those with without from into onto your you yours my me we our us they them their he she it its is are was were ' +
  'be been being have has had do does did not no yes just about over under very really lol lmao more most some any all can will would could should i im ive dont cant didnt ' +
  'whats when where which who how why new now get got make made like also still even much many one two out up off on in to of for at by as so too here there ' +
  'launch launched launching set setting created creating built building going gonna want need know think look looks feel feels today tomorrow yesterday hour hours minute minutes ' +
  'day days week weeks time guys people world best first last super mega check follow thread live soon only eats ate pays paying give away').split(' '));
// Words that are usually topic words in a tweet, not a good coin name on their own.
const GENERIC = new Set(('solana sol coin coins token tokens crypto memecoin memecoins meme memes pump pumpfun chain blockchain web3 defi nft nfts airdrop').split(' '));
const titleWord = (w) => (w ? w[0].toUpperCase() + w.slice(1).toLowerCase() : '');
export function heuristicCoin(item) {
  const raw = String(item?.text || '').replace(/https?:\/\/\S+/g, ' ').trim();
  const cashtag = /\$([A-Za-z][A-Za-z0-9]{1,9})\b/.exec(raw)?.[1];
  const text = raw.replace(/[@#]([A-Za-z0-9_]+)/g, '$1').replace(/\s+/g, ' ').trim();
  const all = text.match(/[A-Za-z][A-Za-z0-9]*/g) || [];
  const meaningful = all.filter((w) => w.length >= 3 && !STOP.has(w.toLowerCase()) && !GENERIC.has(w.toLowerCase()));
  const words = meaningful.length ? meaningful : all.filter((w) => w.length >= 3 && !STOP.has(w.toLowerCase()));
  // First two meaningful words in tweet order: "my cat miner on solana" -> "Cat Miner" / CATM.
  const p1 = words[0] || 'Tweet', p2 = words[1];
  let name = p2 ? `${titleWord(p1)} ${titleWord(p2)}` : titleWord(p1);
  if (name.length > 32) name = name.slice(0, 32).trim();
  let symbol = cashtag ? sanitizeSymbol(cashtag) : '';
  if (symbol.length < 2) {
    const a = p1.replace(/[^A-Za-z0-9]/g, '');
    symbol = sanitizeSymbol(p2 ? a.slice(0, 4) + p2[0] : a.slice(0, 6));
  }
  if (symbol.length < 2) symbol = sanitizeSymbol(`${symbol}COIN`).slice(0, 6) || 'COIN';
  const excerpt = text.slice(0, 320).trim();
  const who = item?.author ? `@${item.author} on X` : 'a tweet on X';
  let description = text
    ? `Inspired by ${who}: "${excerpt}${text.length > 320 ? '…' : ''}"`
    : `Community coin inspired by ${who}.`;
  description = description.slice(0, 500);
  return { name, symbol, description, imagePrompt: '' };
}

// ---------- AI prompt + providers ----------
function buildPrompt(items, hint) {
  const lines = items.map((it, i) => `${i + 1}. ${it.author ? `@${it.author}: ` : ''}${String(it.text || '').replace(/\s+/g, ' ').slice(0, 420)}`).join('\n');
  return [
    'You turn tweets into Solana memecoin launches. For each tweet below create ONE coin.',
    'Reply with ONLY a JSON array (no markdown, no commentary), exactly one object per tweet, in the same order.',
    'Each object has keys: "name" (catchy coin name, max 32 characters), "symbol" (ticker, 2-10 characters, A-Z and 0-9 only, no $, short and memorable), "description" (max 380 characters, English, playful and fun, no financial promises or price predictions, no fake partnerships), "imagePrompt" (short English prompt for a square cartoon coin logo, no text).',
    `Creative seed: ${crypto.randomInt(1000, 999999)}.`,
    hint ? `Extra angle requested by the creator: ${hint}` : '',
    `TWEETS (${items.length}):`,
    lines,
  ].filter(Boolean).join('\n');
}

const UA = 'TDEX/1.0 (memecoin launcher; https://tdex.onrender.com)';
const openAiBody = (prompt, model, { temperature = 0.9, maxTokens = 1600 } = {}) => JSON.stringify({
  model,
  temperature,
  max_tokens: maxTokens,
  messages: [{ role: 'system', content: 'You reply with JSON only.' }, { role: 'user', content: prompt }],
});
const contentOf = (j) => {
  const content = j?.choices?.[0]?.message?.content;
  if (!content) throw new Error('AI endpoint returned no content');
  return String(content);
};
async function callOpenAiCompatible(url, prompt, { model, key, headers = {}, timeout = 16000, maxTokens } = {}) {
  const res = await fetch(url, {
    method: 'POST',
    signal: AbortSignal.timeout(timeout),
    headers: {
      'content-type': 'application/json', accept: 'application/json', 'user-agent': UA,
      ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers,
    },
    body: openAiBody(prompt, model, { maxTokens }),
  });
  if (!res.ok) throw new Error(`AI HTTP ${res.status}`);
  return contentOf(await res.json());
}

// Optional OpenAI-compatible provider chosen by the operator (Groq, Gemini's OpenAI endpoint, OpenRouter, a local model...).
const callConfiguredAi = (prompt) => callOpenAiCompatible(`${config.aiApiUrl.replace(/\/+$/, '')}/chat/completions`, prompt, {
  model: config.aiModel || 'llama-3.3-70b-versatile', key: config.aiApiKey, timeout: 25000,
});

// Free, key-less public endpoints, tried in order until one answers with usable JSON. Each one gets the whole batch in a
// single request. They are third-party best-effort services (limits and availability change), so several are chained:
// APIsFreeLLM and Free.ai run their own models, flm is a community OpenAI-compatible server, Pollinations Classic allows
// roughly one reply per network per 45 s, and Vireonix is a last resort router. Only public tweet text is sent.
const callApisFreeLlm = (prompt) => callOpenAiCompatible('https://api.apisfreellm.com/v1/chat/completions', prompt, { model: 'free-ai', timeout: 16000 });
const callFlm = (prompt) => callOpenAiCompatible('https://flm.stonech.at/v1/chat/completions', prompt, { model: 'auto', key: 'flm_anonymous', timeout: 16000 });
const callFreeAi = (prompt) => callOpenAiCompatible('https://api.free.ai/v1/chat/completions', prompt, { model: 'mistral', timeout: 16000 });
async function callPollinationsGet(prompt) {
  const res = await fetch(`https://text.pollinations.ai/${encodeURIComponent(prompt)}`, {
    signal: AbortSignal.timeout(15000),
    headers: { accept: 'text/plain', 'user-agent': UA },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`AI HTTP ${res.status}`);
  if (!body || /^\s*\{[^{]*"success"\s*:\s*false/i.test(body)) throw new Error('AI rate limited');
  return body;
}
const callPollinationsPost = (prompt) => callOpenAiCompatible('https://text.pollinations.ai/openai', prompt, { model: 'openai-fast', timeout: 12000 });
const callVireonix = (prompt) => callOpenAiCompatible('https://vireonix.ai/v1/chat/completions', prompt, { model: 'auto', timeout: 16000 });

export function parseAiArray(text) {
  let s = String(text || '').trim();
  if (!s) return null;
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const tryParse = (str) => { try { const v = JSON.parse(str); return v; } catch { return null; } };
  let v = tryParse(s);
  if (!v) {
    const a = s.indexOf('['), b = s.lastIndexOf(']');
    if (a >= 0 && b > a) v = tryParse(s.slice(a, b + 1));
  }
  if (!v) {
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a >= 0 && b > a) v = tryParse(s.slice(a, b + 1));
  }
  if (!v || typeof v !== 'object') return null;
  let arr = null;
  if (Array.isArray(v)) arr = v;
  else {
    // Some models wrap the list: { "items": [...] }, { "actions": [...] }, { "coins": [...] }, { "data": [...] }.
    const wrapped = [v.items, v.actions, v.coins, v.data, v.results, v.data?.items, v.data?.coins].find(Array.isArray);
    if (wrapped) arr = wrapped;
    else if (v.name || v.symbol) arr = [v];
  }
  return arr ? arr.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : null;
}

function cleanAiCoin(obj, fallback) {
  let name = clean(obj?.name, 80).replace(/^["'`]+|["'`]+$/g, '').trim();
  if (name.length > 32) name = name.slice(0, 32).trim();
  const sym = sanitizeSymbol(obj?.symbol).replace(/^\$+/, '');
  const symbol = sym.length >= 2 ? sym : fallback.symbol;
  let description = clean(obj?.description, 500);
  const imagePrompt = clean(obj?.imagePrompt, 200);
  return { name: name || fallback.name, symbol, description: description || fallback.description, imagePrompt };
}

export async function generateCoins(items, hint = '') {
  const fallbacks = items.map((it) => heuristicCoin(it));
  let parsed = null;
  if (config.aiEnabled) {
    const prompt = buildPrompt(items, hint);
    const providers = [];
    if (config.aiApiUrl) providers.push(callConfiguredAi);
    providers.push(callApisFreeLlm, callFlm, callFreeAi, callPollinationsGet, callPollinationsPost, callVireonix);
    const deadline = Date.now() + 40000; // never keep the user waiting longer than this across all providers
    for (const call of providers) {
      if (Date.now() > deadline) break;
      try {
        const out = parseAiArray(await call(prompt));
        if (out && out.length) { parsed = out; break; }
      } catch { /* try the next provider, then the local fallback */ }
    }
  }
  return items.map((it, i) => {
    const ai = parsed?.[i];
    if (ai && typeof ai === 'object') return { ...cleanAiCoin(ai, fallbacks[i]), source: 'ai' };
    return { ...fallbacks[i], source: 'fallback' };
  });
}

export function registerLaunchAi(app) {
  const recent = new Map(); // wallet -> timestamps of the last minute (light protection for the free AI quota)
  app.post('/api/launch/ai', async (req) => {
    if (!config.launchEnabled) throw bad(503, 'Launches are closed.');
    if (!config.aiEnabled) throw bad(503, 'AI generation is turned off.');
    if (!req.user) throw bad(401, 'Connect Phantom first.');
    if (req.user.kind !== 'solana') throw bad(400, 'Use a Solana wallet (Phantom) to launch coins.');
    const body = req.body || {};
    const rawList = Array.isArray(body.tweets) ? body.tweets : ((body.url || body.text) ? [{ url: body.url, text: body.text }] : []);
    if (!rawList.length) throw bad(400, 'Paste a tweet link or the tweet text.');
    if (rawList.length > config.launchMaxBatch) throw bad(400, `At most ${config.launchMaxBatch} tweets at once.`);
    const hint = clean(body.hint, 200);
    const ts = Date.now();
    const mine = (recent.get(req.user.address) || []).filter((t) => ts - t < 60_000);
    if (mine.length >= 8) throw bad(429, 'Too many AI requests. Wait a minute and try again.');
    mine.push(ts);
    recent.set(req.user.address, mine);
    const items = [];
    for (let i = 0; i < rawList.length; i++) {
      const raw = rawList[i] || {};
      const url = String(raw.url ?? '').trim();
      const text = String(raw.text ?? '').trim();
      const label = rawList.length > 1 ? `Tweet ${i + 1}: ` : '';
      try {
        if (url) {
          const t = await fetchTweet(url);
          items.push({ text: t.text, author: t.author, url: t.url });
        } else if (text.length >= 2) {
          items.push({ text: text.slice(0, 2000), author: '', url: '' });
        } else {
          throw bad(400, 'Paste a tweet link or its text.');
        }
      } catch (e) {
        throw bad(e.status || 400, `${label}${String(e.message || e).replace(/^Tweet \d+: /, '')}`);
      }
    }
    const coins = await generateCoins(items, hint);
    return {
      ai: coins.some((c) => c.source === 'ai'),
      coins: coins.map((c, i) => ({
        ...c,
        tweet: { url: items[i].url || '', author: items[i].author || '', text: items[i].text.slice(0, 280) },
      })),
    };
  });
}
