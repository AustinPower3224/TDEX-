import 'dotenv/config';

const env = (key, fallback = '') => process.env[key] ?? fallback;

export const config = {
  port: Number(env('PORT', 3000)),
  host: env('HOST', '0.0.0.0'),
  siteName: env('SITE_NAME', 'TDEX'),
  sessionSecret: env('SESSION_SECRET', 'change-me-in-production'),
  adminKey: env('ADMIN_KEY', ''),
  treasuryEvm: env('TREASURY_EVM', ''),
  treasurySol: env('TREASURY_SOL', ''),
  baseRpc: env('BASE_RPC', 'https://mainnet.base.org'),
  solanaRpc: env('SOLANA_RPC', 'https://api.mainnet-beta.solana.com'),
  // Tried in order when the primary RPC rate-limits or is down (launcher + payment verification).
  solanaRpcFallbacks: env('SOLANA_RPC_FALLBACKS', 'https://solana-rpc.publicnode.com,https://solana.leorpc.com/?api_key=FREE')
    .split(',').map((s) => s.trim()).filter(Boolean),
  // Highest Solana transaction version accepted when reading payments (mainnet produces v1+ transactions since 2026;
  // web3.js rejects any version above this, so the scanner auto-bumps if the RPC reports an even newer one).
  solanaTxVersion: Math.max(0, Math.trunc(Number(env('SOLANA_TX_VERSION', '1') || '1')) || 0),
  publicUrl: env('PUBLIC_URL', env('RENDER_EXTERNAL_URL', 'https://tdex.onrender.com')).replace(/\/+$/, ''),
  telegramBotToken: env('TELEGRAM_BOT_TOKEN', ''),
  telegramChatId: env('TELEGRAM_CHAT_ID', ''),
  telegramApiBase: env('TELEGRAM_API_BASE', 'https://api.telegram.org').replace(/\/+$/, ''),
  paymentsEnabled: env('PAYMENTS_ENABLED', 'true') !== 'false',
  autoApprove: env('AUTO_APPROVE', 'true') !== 'false',
  dataDir: env('DATA_DIR', ''),
  maxUploadBytes: { logo: 1 * 1024 * 1024, banner: 3 * 1024 * 1024 },
  prices: {
    info: Number(env('INFO_PRICE', 45)),
    boosts: env('BOOSTS', '22.5,45,90,225,450').split(',').map(Number).filter((n) => n > 0),
  },
  cutPercent: Number(env('CUT_PERCENT', 15)),
  // Listings are permanent once paid. Boosts only stay in the Promoted strip for this many days.
  boostDays: Math.max(1, Number(env('BOOST_DAYS', 7)) || 7),
  // Memecoin launcher (pump.fun): the creator pays Solana rent + network in their own tx and a EUR launch fee to TREASURY_SOL.
  launchEnabled: env('LAUNCH_ENABLED', 'true') !== 'false' && Boolean(env('TREASURY_SOL', '')),
  launchFeeEur: Math.max(0, Number(env('LAUNCH_FEE_EUR', '1.5')) || 0),
  launchMaxDevBuySol: Math.max(0, Number(env('LAUNCH_MAX_DEV_BUY_SOL', '10')) || 0),
  // Max coins per batch launch (one commission payment, then one Phantom signature per coin).
  launchMaxBatch: Math.max(1, Math.min(10, Math.trunc(Number(env('LAUNCH_MAX_BATCH', '5')) || 5))),
  launchPriorityFeeMicroLamports: Math.max(0, Number(env('LAUNCH_PRIORITY_FEE_MICRO_LAMPORTS', '1000000')) || 0),
  launchEstRentSol: Math.max(0, Number(env('LAUNCH_EST_RENT_SOL', '0.015')) || 0.015),
  // "Create with AI from X/Twitter" helper. Key-less Pollinations by default; any OpenAI-compatible endpoint can be
  // plugged in with AI_API_URL / AI_API_KEY / AI_MODEL (e.g. a free Groq or Gemini key).
  aiEnabled: env('AI_ENABLED', 'true') !== 'false',
  aiApiUrl: env('AI_API_URL', '').trim(),
  aiApiKey: env('AI_API_KEY', '').trim(),
  aiModel: env('AI_MODEL', '').trim(),
  // Public footer / About / Contact details. GitHub is always shown; social profiles appear only when set.
  githubUrl: env('GITHUB_URL', 'https://github.com/AustinPower3224/TDEX-').trim(),
  contactEmail: env('CONTACT_EMAIL', '').trim(),
  socialX: env('SOCIAL_X', '').trim(),
  socialTelegram: env('SOCIAL_TELEGRAM', '').trim(),
  socialDiscord: env('SOCIAL_DISCORD', '').trim(),
  // In-site AI assistant (anime-style avatar + free key-less chat). Name is shown in the UI and used in the persona.
  agentEnabled: env('AGENT_ENABLED', 'true') !== 'false',
  agentName: env('AGENT_NAME', 'Nova').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 24) || 'Nova',
};

// Accept either a full https URL or a bare handle (@name) for X and Telegram.
function socialUrl(raw, kind) {
  const v = String(raw || '').trim();
  if (!v) return '';
  if (/^https?:\/\//i.test(v)) return v;
  const handle = v.replace(/^@+/, '').replace(/[^A-Za-z0-9_]/g, '');
  if (!handle) return '';
  if (kind === 'x') return `https://x.com/${handle}`;
  if (kind === 'telegram') return `https://t.me/${handle}`;
  return '';
}
const safeLink = (raw) => (/^https?:\/\//i.test(String(raw || '').trim()) ? String(raw).trim() : '');
const contactEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.contactEmail) ? config.contactEmail : '';

// Public links shown in the header/footer and on /contact. Only real, configured profiles are listed.
export const publicSocials = [
  { id: 'x', label: 'X (Twitter)', url: socialUrl(config.socialX, 'x') },
  { id: 'telegram', label: 'Telegram', url: socialUrl(config.socialTelegram, 'telegram') },
  { id: 'discord', label: 'Discord', url: safeLink(config.socialDiscord) },
  { id: 'github', label: 'GitHub', url: safeLink(config.githubUrl) },
].filter((s) => s.url);
export const publicContact = { email: contactEmail };

export const USDC = {
  base: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  solana: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
};

// coin listings can be on any of these; payments only on base + solana
export const chains = [
  { id: 'solana', name: 'Solana', gecko: 'solana', pay: true },
  { id: 'ethereum', name: 'Ethereum', gecko: 'eth', pay: false },
  { id: 'bsc', name: 'BNB Chain', gecko: 'bsc', pay: false },
  { id: 'base', name: 'Base', gecko: 'base', pay: true },
  { id: 'arbitrum', name: 'Arbitrum', gecko: 'arbitrum', pay: false },
  { id: 'polygon', name: 'Polygon', gecko: 'polygon_pos', pay: false },
  { id: 'avalanche', name: 'Avalanche', gecko: 'avax', pay: false },
  { id: 'sui', name: 'Sui', gecko: 'sui-network', pay: false },
  { id: 'ton', name: 'TON', gecko: 'ton', pay: false },
  { id: 'tron', name: 'Tron', gecko: 'tron', pay: false },
];

export const chainById = (id) => chains.find((c) => c.id === id);
export const chainByGecko = (g) => chains.find((c) => c.gecko === g);
