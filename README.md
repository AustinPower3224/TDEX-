# TDEX

Open-source token directory with paid coin listings. Search any coin on any chain, see live prices and charts, pay in USDC (Base or Solana) to add coin info and run Telegram ad campaigns, all reviewed by a human before going live.

Built with Fastify + libSQL/Turso + vanilla JS. No framework, no build step, no external scripts on the page.

## Features

- **Coin search & pages** - live price, liquidity, volume, 24h change and a DexScreener chart, powered by the public GeckoTerminal API (cached server-side, stale-while-limited). When GeckoTerminal rate-limits, TDEX automatically falls back to DexScreener, and for Solana to the keyless Jupiter Tokens API (boards, new pairs, search, coin pages and coin info), so the app keeps working instead of showing a rate-limit error.
- **DexScreener-style home** — tabs for Trending, New pairs, Gainers and Losers per chain, plus an "All pairs" table on each coin page and 8–15-second live refresh.
- **Explore screener** (`/explore`) — a wider pool of new pairs and top-volume pairs with filters for age, liquidity, market cap, 24h volume, buys/sells ratio, socials, low-risk only and your watchlist, plus sorting.
- **Promoted strip + real boost tracking** — approved paid listings appear permanently; boosts stay in the Promoted strip for `BOOST_DAYS` (default 7) days and then drop out (boosted coins first, aggregated by active boost total). Impressions and clicks are counted server-side per order, with CTR shown on the order page and admin table.
- **Community takeovers & edits** — a paid listing is never removed. If a coin's original team/community is gone, anyone can open the coin page and send a takeover or edit proposal (new story, links, logo/banner + a short reason). Requests wait as `pending` until the admin approves or rejects them in `/admin`; an approved request updates the listing immediately and adds a "Community updated" pill. Limits: 3 open requests per coin, 8 per connection per day.
- **Watchlist & recent coins** — star any coin on the boards or its page; stored locally in the browser (no account). The search box remembers recently opened coins.
- **Token safety** — RugCheck (Solana) and GoPlus (EVM) risk reports normalised into a Low / Caution / High risk badge with flags (mint/freeze authority, holder concentration, liquidity locked, honeypot, taxes, owner privileges…). Shown on boards, the screener and coin pages; cached 10 min in memory and persisted stale-safe for 24 h.
- **Live trades feed** — last 30 swaps on the coin page with side, base amount, price, USD value, wallet and transaction hash, refreshed every 8 s. Filter by All / Buys / Sells / ≥ $1k; every wallet and tx links to the block explorer (Solscan, Etherscan, Basescan, BscScan, Arbiscan, Polygonscan, Snowtrace). An "Active wallets" table aggregates those swaps per wallet: trades, bought, sold and net USD.
- **Holders** — top holders table with a supply-distribution bar (top 10 segments + rest), top-10 / top-1 concentration, total holders and supply. RugCheck on Solana (top 20, with insider / known-account labels), GoPlus on EVM (top 10). Wallet rows link to the explorer; cached 10 min in memory and persisted for 24 h stale fallback.
- **Buy links, share buttons, copy CA** — Jupiter/Raydium (Solana), Uniswap/Aerodrome (Base), PancakeSwap (BNB), Trader Joe (Avalanche), Uniswap (Ethereum/Arbitrum/Polygon) plus X/Telegram share and copy-address/link buttons.
- **Wallet-less checkout** — no login or wallet connection to pay. Creating a listing returns a Solana (or Base) USDC address plus the exact amount due (e.g. `45.004213` USDC) and a QR code; the buyer sends from any wallet or exchange.
- **Paid listings** — $45 adds a coin's story and links. Listings are permanent once paid (like DexScreener): they are never expired or auto-removed. 15% platform fee, 85% ad budget.
- **Memecoin launcher (`/launch`)** — create a coin on pump.fun straight from TDEX with Phantom. The creator's wallet pays Solana's network fee + account rent (~0.015 SOL) and a launch fee (default **€1.50**, converted live to SOL at the SOL/EUR rate and sent to `TREASURY_SOL`), plus an optional dev buy. TDEX builds the pump.fun `create_v2` (+ buy) transaction server-side, pre-signs it with a one-time mint keypair and the user signs in Phantom — non-custodial. Coin image + metadata are stored in the database and served publicly at `/m/:code`; confirmed launches are listed on `/launch` with links to pump.fun, DexScreener, Solscan and the TDEX coin page.
- **Batch launch (`/launch/batch`)** — create up to `LAUNCH_MAX_BATCH` (default 5) coins in one go: one SOL transfer covers every launch fee, then Phantom asks for one signature per coin (each coin still pays its own rent + network + optional dev buy). A quick-fill box fills the whole batch from pasted lines (`name | ticker | description | dev buy SOL | website | x | telegram`, only name + ticker required; `;`, tab or comma also work), and the "Create with AI from X (Twitter)" card fills it from tweet links or tweet text.
- **In-site AI assistant (Nova)** - a floating anime-style avatar built from hand-written inline SVG (no external images, CDNs or licensed models, so the strict CSP stays intact) that works as a TDEX guide and a friendly companion chat. There is also a dedicated full chat page at `/chat` (linked in the header and footer) and the floating widget everywhere else. Everything is in English: UI labels, replies (always English, whatever language the user writes in) and the voice. She blinks, moves her mouth while speaking with the browser's built-in `speechSynthesis` (English female voice preferred, mute toggle saved in `localStorage`) and offers optional English speech recognition as voice input. Replies come from free, key-less OpenAI-compatible providers (the same `AI_*` overrides can pin a preferred one), racing for the fastest usable answer with a local English intent-based fallback; nothing is stored server-side, history stays in the open tab and is sent per request. Rate-limited (10 messages/minute per IP), limited to 10 turns / 600 chars per message, clearly labelled as AI, PG-13, no wallet access and no financial advice. Chat is hidden on `/admin` and the floating widget is hidden on `/chat`. Rename it with `AGENT_NAME`, turn it off with `AGENT_ENABLED=false`.
- **Automatic on-chain detection** - the server watches the treasury USDC account and matches incoming transfers by exact amount, or verifies a pasted transaction signature. A transaction pays at most one order, and orders are credited only after the transfer is confirmed on-chain.
- **Optional wallet login** — MetaMask (EVM) and Phantom (Solana) can still log in to keep an account's orders together. Sign a nonce, get a session cookie. Never asks for keys. Guest orders are accessed through their private order link.
- **Boosts** — $22.50–$450 for coins that already have a paid listing (10% under the $25–$500 competitor). Each boost runs for `BOOST_DAYS` (default 7) days from payment — or can be ended early from `/admin` — then leaves the Promoted strip while the listing stays. Boosts can be bought from the coin page or the order page, as a guest, and each boost is tracked separately.
- **Coin images** — logo and banner upload, validated by magic bytes, resized in the browser before upload and stored in the database and served from `/uploads/`.
- **Instant approval** — once the USDC payment is verified on-chain the order is approved automatically (`AUTO_APPROVE=true` by default) and the listing appears in the Promoted strip. Set `AUTO_APPROVE=false` to keep the manual review step. If the server is not configured for auto-approve, or a payment is weird, the manual review flow still exists.
- **Telegram auto-post** — once a listing or boost is paid, the bot posts it to your channel/group with links and a tracked `/go/:orderId` button (set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`).
- **About, Terms, Privacy and Contact pages** — dedicated `/about`, `/terms`, `/privacy` and `/contact` pages in the footer alongside "How it works". The GitHub repository is linked in the header, footer and About page; optional X, Telegram and Discord profiles appear in the footer and on Contact once set (`SOCIAL_X`, `SOCIAL_TELEGRAM`, `SOCIAL_DISCORD`). Contact works out of the box through pre-filled GitHub issues and can also show a `CONTACT_EMAIL`.
- **Dynamic SEO / social previews** — every coin page is server-rendered with its own title, description, canonical URL, Open Graph and Twitter tags, JSON-LD, and a generated 1200×630 PNG (`/og/:chain/:address.png`). `robots.txt` + `sitemap.xml` list paid coins.
- **Embeddable badge** — `/badge/:chain/:address.svg` renders a "Paid listing on TDEX" badge; coin pages include a copy-paste snippet.
- **Read-only portfolio** (`/portfolio`) — paste any Solana wallet address to see SOL + SPL/Token-2022 balances valued with DexScreener prices. No connection, no signature.
- **Admin review** — a `/admin` page plus API: approve, reject, refund, mark ads live/finished with an `x-admin-key` header.
- **Public API** — `GET /api/v1/paid/:chain/:addresses` returns paid status and boosts, rate-limited and cache-friendly, next to the open JSON endpoints below.

## Stack

- Node 20+, ESM JavaScript
- Fastify 5: `@fastify/static`, `@fastify/cookie`, `@fastify/rate-limit`
- libSQL via `@libsql/client` (Turso in production, local SQLite file in dev)
- `viem` for Base, `@solana/web3.js` + `@solana/spl-token` for Solana
- `qrcode` (Solana Pay payment QR), `@resvg/resvg-js` (PNG Open Graph images from SVG with the bundled Space Grotesk font)
- Vanilla HTML/CSS/JS frontend served statically

## Quick start

```bash
git clone <your-repo-url> TDEX
cd TDEX
npm install
cp .env.example .env
# edit .env: set SESSION_SECRET, ADMIN_KEY, TREASURY_EVM, TREASURY_SOL
npm start
```

Open http://localhost:3000.

To try the checkout without money, set `PAYMENTS_ENABLED=false`; orders can still be created and reviewed but nothing can be paid.

## Configuration

| Variable | Purpose |
| --- | --- |
| `PORT` / `HOST` | HTTP server binding (default `3000` / `0.0.0.0`) |
| `SITE_NAME` | Brand shown in the UI and login message |
| `SESSION_SECRET` | Reserved for signing; set a long random value in production |
| `ADMIN_KEY` | Key for `/api/admin/*` (`x-admin-key` header) |
| `TREASURY_EVM` | Wallet that receives USDC on Base |
| `TREASURY_SOL` | Wallet that receives USDC on Solana and launch fees (SOL) from `/launch` |
| `BASE_RPC` / `SOLANA_RPC` | Used to verify payments (use a paid RPC in production) |
| `SOLANA_RPC_FALLBACKS` | Comma-separated Solana RPC URLs tried in order when `SOLANA_RPC` rate-limits or is down (default: publicnode, leorpc). Used by the launcher and launch-fee verification |
| `SOLANA_TX_VERSION` | Highest Solana transaction version the scanner accepts (default `1`; mainnet USDC transfers are version 1 transactions and web3.js rejects a lower limit). Auto-bumps if an even newer version appears on-chain |
| `PAYMENTS_ENABLED` | `false` disables checkout |
| `DATA_DIR` | Where the local `tdex.db` lives when Turso is not configured (default `./data`) |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | Turso database URL and token (required on ephemeral hosts like Render free) |
| `INFO_PRICE` / `BOOSTS` / `CUT_PERCENT` | Pricing: default $45 listing, 22.5/45/90/225/450 boosts, 15% platform cut |
| `BOOST_DAYS` | How many days a paid boost stays in the Promoted strip (default `7`). Listings never expire |
| `LAUNCH_ENABLED` | `false` disables the pump.fun launcher (also requires `TREASURY_SOL`) |
| `LAUNCH_FEE_EUR` | Launch fee per coin in EUR, paid in SOL to `TREASURY_SOL` (default `1.5`) |
| `LAUNCH_MAX_DEV_BUY_SOL` | Max optional creator dev buy per launch in SOL (default `10`) |
| `LAUNCH_MAX_BATCH` | Max coins per batch launch (default `5`, capped at `10`). One commission transfer covers them all |
| `LAUNCH_EST_RENT_SOL` | Rent + network estimate shown in the UI (default `0.015`; the real cost is whatever Solana charges in the create tx) |
| `LAUNCH_PRIORITY_FEE_MICRO_LAMPORTS` | Priority fee for the creation tx in micro-lamports per CU (default `1000000`; dropped automatically when the tx would exceed 1232 bytes) |
| `AI_ENABLED` | `false` hides the "Create with AI from X/Twitter" feature (default `true`) |
| `AI_API_URL` | Optional OpenAI-compatible base URL (`…/v1`) for the AI features (tweet-to-coin helper and assistant chat), tried first when set; empty = free key-less providers with local fallback |
| `AI_API_KEY` | Bearer token for `AI_API_URL` (not needed for the free default) |
| `AI_MODEL` | Model name sent to `AI_API_URL` (default `llama-3.3-70b-versatile`) |
| `AGENT_ENABLED` | `false` hides the assistant widget and `/chat` chat and turns off `POST /api/agent/chat` (default `true`) |
| `AGENT_NAME` | Display name and persona name of the assistant (default `Nova`, max 24 characters) |
| `PUBLIC_URL` | Public origin used in canonical/OG tags, badge, Telegram posts and the sitemap (defaults to `RENDER_EXTERNAL_URL`, then `https://tdex.onrender.com`) |
| `GITHUB_URL` | Repository linked in the header, footer, About page and contact form (default `https://github.com/AustinPower3224/TDEX-`) |
| `CONTACT_EMAIL` | Optional public email shown on `/contact` and in the Privacy Policy; when empty, contact goes through GitHub issues |
| `SOCIAL_X` / `SOCIAL_TELEGRAM` / `SOCIAL_DISCORD` | Optional social profiles shown in the footer and on `/contact`. X and Telegram accept a full URL or `@handle`; Discord needs a full `https://` invite/profile URL. Leave empty to hide |
| `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` | Bot token and target chat/channel id (e.g. `-1001234567890` or `@channelname`) for auto-posting paid listings and boosts. Leave empty to disable |

Prices and fee live in `server/config.js` (`config.prices`, `config.cutPercent`) and can be overridden with env vars `INFO_PRICE`, `BOOSTS`, `CUT_PERCENT`. Defaults: listing $45, boosts 22.5/45/90/225/450, cut 15% — priced 10% under the $50 / $25–$500 competitor.

## API overview

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/api/config` | — | Site config: chains, prices, fee, payment status, GitHub URL, contact email, configured social links and assistant settings (`agent: { enabled, name }`) |
| GET | `/api/search?q=` | — | Search pools (GeckoTerminal) |
| GET | `/api/pool/:chain/:address` | — | Pool data, token info, paid listing |
| GET | `/api/screener/:chain?tab=new\|top` | — | Screener pairs (up to 48, new + top volume) with `socials`, `buys`, `sells` |
| GET | `/api/trades/:chain/:address` | — | Last 30 trades for a pool (kind, base amount, price, USD, wallet, tx hash) |
| GET | `/api/holders/:chain/:address` | — | Top holders + supply concentration (`holders[]`, `top1Pct`, `top10Pct`, `totalHolders`, `supply`, `source`) — RugCheck on Solana, GoPlus on EVM |
| GET | `/api/boards/:chain?tab=` | — | Trending / new / gainers / losers pools for the home page |
| GET | `/api/tokens/:chain/:address` | — | All pools for a token, token info, paid listing |
| GET | `/api/safety/:chain/:addresses` | — | Risk summary (`low`/`medium`/`high`/`unknown`, score, flags, source) for up to 30 comma-separated addresses — RugCheck on Solana, GoPlus on EVM |
| GET | `/api/portfolio/solana/:address` | — | Read-only Solana portfolio: SOL + token balances with DexScreener prices |
| GET | `/api/promoted` | — | Paid listings for the Promoted strip, active boosts aggregated (`orderIds`, `boosted`, `boostCount`, `boostTotal`), boosted first |
| GET | `/api/community/:chain/:address` | — | Community request summary for a coin (`pending`, `approvedCount`, `lastApproved`) |
| POST | `/api/community-requests` | — | Create a `takeover` or `edit` request for a coin with a paid listing (`chain`, `address`, `kind`, `reason`, optional `description`, `website`, `twitter`, `telegram`, `contact`). Rate-limited; stays pending until an admin approves |
| POST | `/api/community-requests/:id/images/:kind` | — | Optional `logo` (≤1 MB) or `banner` (≤3 MB) for a pending request |
| GET | `/api/stats` | — | Paid listings, boosts, USDC volume, ad budget, impressions and clicks |
| POST | `/api/track/impression` / `/api/track/click` | — | `{ ids: [...] }` increments tracking on paid orders (bots ignored) |
| GET | `/go/:orderId` | – | Counts a click on the order, then 302 to the coin page (used in Telegram posts) |
| GET | `/api/launch/quote` | – | Memecoin launch fee: `feeEur`, live `solEur`, `commissionLamports`/`commissionSol`, `estRentSol`, `maxDevBuySol`, `maxBatch` |
| POST | `/api/launch/ai` | Solana session | Turn tweet links and/or tweet text into coins: `{ tweets: [{ url } or { text }] }` (or `{ url }` / `{ text }`), optional `hint`; up to `LAUNCH_MAX_BATCH` tweets → `{ ai, coins: [{ name, symbol, description, imagePrompt, source, tweet }] }` |
| POST | `/api/agent/chat` | — | Assistant chat. Body `{ messages: [{ role: 'user'\|'assistant', content }], page? }` (always answers in English): last 10 turns, ≤600 chars each, last must be `user`; server adds the persona/TDEX facts prompt. Returns `{ reply, name, ai }` (`ai: false` = local fallback). Free and key-less, no chat storage, 10 requests/minute per IP. `503` when `AGENT_ENABLED=false` |
| GET | `/api/launches` | – | Last 24 confirmed launches (`id`, `mint`, `name`, `symbol`, `image`, links) |
| POST | `/api/launch` | Solana session | Create a launch (`name`, `symbol`, `description`, optional data-URL `image`, `website`, `twitter`, `telegram`, `devBuySol`) → `draft` launch + mint |
| GET | `/api/launch/:id` | – (adds `owner`) | Launch status: `draft` → `paid` → `submitted` → `confirmed` / `failed`, mint, fee, txs |
| POST | `/api/launch/:id/pay-tx` | owner | Unsigned SOL transfer of the launch fee to `TREASURY_SOL` |
| POST | `/api/launch/:id/pay` | owner | Verify the fee transfer on-chain (`signature`) and mark the launch `paid` |
| POST | `/api/launch/:id/build` | owner | Build the pump.fun `create_v2` (+ dev buy) v0 transaction, pre-signed by the mint keypair |
| POST | `/api/launch/:id/submit` | owner | Broadcast the signed creation transaction (`transaction` base64) or record its `signature` |
| POST | `/api/launch/batch` | Solana session | Create a batch of up to `LAUNCH_MAX_BATCH` coins (`coins: [{ name, symbol, description, image, website, twitter, telegram, devBuySol }]`) → `draft` batch + one launch per coin |
| GET | `/api/launch/batch/:id` | - (adds `owner`) | Batch status: `paid`, fee total, and each coin's status (`draft` → `paid` → `submitted` → `confirmed` / `failed`) |
| POST | `/api/launch/batch/:id/pay-tx` | owner | Unsigned SOL transfer of the whole batch fee (N × launch fee) to `TREASURY_SOL` |
| POST | `/api/launch/batch/:id/pay` | owner | Verify the batch transfer on-chain (`signature`) and mark every coin `paid` |
| GET | `/m/:code` | - | Public pump.fun metadata JSON for the coin (image, name, symbol, socials) |
| GET | `/api/check?chain=&address=` | — | Validate a coin address before listing |
| GET | `/og/default.png`, `/og/:chain/:address.png` | — | Generated 1200×630 social preview image for the site or a coin |
| GET | `/badge/:chain/:address.svg` | — | Embeddable "Paid listing on TDEX" badge |
| GET | `/robots.txt`, `/sitemap.xml` | — | Crawler rules and sitemap (static pages + paid coins) |
| POST | `/api/login/start` | — | `{ kind, address }` → `{ nonce, message }` |
| POST | `/api/login` | — | `{ nonce, signature }` → session cookie |
| POST | `/api/logout` | cookie | Clear session |
| GET | `/api/me` | cookie | Current wallet |
| POST | `/api/orders` | — | Create an `info` order, or a `boost` order for a coin with a paid listing (guest or logged in) |
| GET | `/api/orders/:id` | — | Public view of an order, including the payment address, exact amount and QR link while unpaid |
| POST | `/api/orders/:id/check` | — | Poll for payment: scans the treasury USDC account, credits the order if found |
| GET | `/api/orders/:id/qr.svg` | — | Solana Pay QR code (address + exact amount) for an unpaid order |
| GET | `/api/account` | cookie | Orders of the logged-in wallet |
| POST | `/api/orders/:id/pay` | cookie (owner) | Optional: build a USDC transaction for a connected wallet |
| POST | `/api/orders/:id/sent` | order link or cookie (owner) | Submit a tx signature; verified on-chain, then `planning`/auto-approved |
| POST | `/api/orders/:id/edit` | order link or cookie (owner) | Edit coin info for a paid listing |
| POST | `/api/orders/:id/images/:kind` | order link or cookie (owner) | Upload `logo` (≤1 MB) or `banner` (≤3 MB), PNG/JPEG/WebP |
| GET | `/api/admin/orders` | `x-admin-key` | List orders |
| POST | `/api/admin/orders/:id/:action` | `x-admin-key` | `approve`, `start`, `finish`, `reject`, `refund`, or `endboost` (ends a paid boost early); optional `{ note }` |
| GET | `/api/admin/community-requests` | `x-admin-key` | List takeover / edit requests (`pending` first) |
| POST | `/api/admin/community-requests/:id/:action` | `x-admin-key` | `approve` (applies the proposed fields to the paid listing) or `reject`; optional `{ note }` |
| GET | `/api/v1/paid/:chain/:addresses` | — | Paid status for up to 30 comma-separated addresses |

## Payment flow (direct USDC transfer, no wallet connection)

1. `POST /api/orders` creates an order with `awaiting_payment` status and a unique amount (e.g. `45.004213` USDC = $45 + a micro-USDC offset that is unique among open orders). No login or wallet connection is required.
2. The order page shows the treasury address, the exact amount, a copy button and (on Solana) a Solana Pay QR code (`solana:<treasury>?amount=45.004213&spl-token=<USDC mint>`). The buyer sends USDC from any wallet or exchange.
3. The checkout page polls `POST /api/orders/:id/check`; the server scans the treasury's USDC token account (`TREASURY_SOL` for Solana) for confirmed transfers whose destination is the treasury ATA and whose total equals the order amount exactly, then credits the matching order. A background scan also runs every 20 s while the server is awake.
4. Alternatively the buyer can paste the transaction signature (`/sent`); the server reads the transaction and verifies destination + exact amount. Amounts are never trusted from the client. Versioned Solana transactions (v0 and v1+, which Phantom and most current wallets produce) are parsed through `getSolanaTx()` in `server/payments.js`.
5. A tx signature can be used for one order only (`orders.tx_hash` is unique and the credit UPDATE is atomic, so concurrent verify calls cannot double-credit), and transfers older than the order (beyond a 5-minute clock-skew grace) are rejected. On success the order becomes `planning`, or `approved` immediately when `AUTO_APPROVE=true`.

Base (EVM) payments work the same way: `TREASURY_EVM` receives ERC-20 USDC `Transfer` logs and the order is matched by exact amount; the connected-wallet helpers (`/api/orders/:id/pay` + `web/wallet.js`) remain available for EVM/solana wallet-initiated payments.

Refunds are still manual: send USDC back and mark the order refunded from `/admin`.

## Memecoin launcher (pump.fun)

The launcher lets any Phantom wallet create a pump.fun coin from `/launch`. The creator pays for everything; TDEX only earns the launch fee.

1. Connect Phantom (wallet login, free) and fill in name (`≤32`), ticker (`2–10` A–Z/0–9), description, optional image (PNG/JPEG/WebP, resized to 512×512 WebP in the browser), socials and an optional dev buy. `POST /api/launch` validates everything, stores the image and metadata in the database and reserves a fresh mint keypair. The fee is quoted in SOL from the live SOL/EUR rate.
2. **Fee:** `POST /api/launch/:id/pay-tx` returns a SOL transfer of the launch fee (default €1.50 ≈ 0.027 SOL) to `TREASURY_SOL`; the user signs and sends it in Phantom. `POST /api/launch/:id/pay` verifies the transfer on-chain (from = launch wallet, to = treasury, amount ≥ fee, not older than the launch, not reused by another launch) and marks the launch `paid`.
3. **Create:** `POST /api/launch/:id/build` builds a v0 transaction with `ComputeBudget` + pump.fun `create_v2` (`@pump-fun/pump-sdk`), or `create_v2` + buy when a dev buy is set. The one-time mint keypair pre-signs it; the user signs in Phantom (`solana:signTransaction`, falling back to `solana:signAndSendTransaction`) and `POST /api/launch/:id/submit` broadcasts it (`sendRawTransaction` with preflight) and records the signature. If the broadcast is rejected nothing is created and the launch stays `paid` so the user can retry without paying the fee again; a submitted tx that fails or is dropped is marked `failed` and can also be retried.
4. The launch page polls `GET /api/launch/:id`; when the signature confirms the launch becomes `confirmed` (mint keypair deleted) and links to pump.fun, DexScreener, Solscan and `/solana/:mint`. The metadata JSON (including the token-2022 mint) is public at `GET /m/:code`, so pump.fun and explorers can resolve the name, ticker, image and socials.

The launch fee is a non-refundable service fee: rent and network fees are paid directly by the creator's wallet in the creation transaction; the fee transaction is separate so the create+buy transaction stays under Solana's 1232-byte limit.

### Create with AI from X/Twitter

Both the single form and the batch page have a **Create with AI from X (Twitter)** card: paste one or more public tweet links (`https://x.com/user/status/…`, read key-less via fxtwitter → vxtwitter → X oEmbed) or the tweet text itself, plus an optional angle, and `POST /api/launch/ai` returns a coin name (≤32 chars), ticker (2–10 A–Z/0–9) and description for each tweet in the same order. The form slots are filled so the creator can still edit everything, pick images, set dev buys and launch.

The AI step is free and requires no key: the server sends one request per batch (all tweets together) through a chain of public OpenAI-compatible endpoints — APIsFreeLLM (`free-ai`), flm (`auto`), Free.ai (`mistral`), Pollinations Classic (GET + OpenAI-compatible POST) and Vireonix (`auto`) — until one returns usable JSON, with the whole chain capped at ~40 s. If every one is down, rate-limited or returns garbage, a local heuristic derives the name, ticker and description from the tweet words instead (`source: "fallback"`), so the feature never blocks a launch. To use a provider you control (Groq, Gemini, OpenRouter, a local model…) set `AI_API_URL` to any OpenAI-compatible base URL (`…/v1`) with `AI_API_KEY` and `AI_MODEL`; it is tried first, before the free chain. `AI_ENABLED=false` hides the feature. AI output is treated as untrusted text: it is cleaned server-side and escaped in the UI like any other user input. Only the public tweet author/text and the optional angle are sent to those third-party free endpoints — never wallet, session or user data — so do not paste private text.

### Batch launches (`/launch/batch`)

`POST /api/launch/batch` stores up to `LAUNCH_MAX_BATCH` coins as `draft` launches linked to a `launch_batches` row (`batch_id`, `batch_index`). A batch coin cannot be paid on its own: `POST /api/launch/batch/:id/pay-tx` returns a single transfer of `N × launch fee` to `TREASURY_SOL`, `POST /api/launch/batch/:id/pay` verifies it (same checks as a single payment, amount ≥ batch total, reuse guard across single launches and batches) and marks the batch plus all its coins `paid`. After that the existing `/api/launch/:id/build` and `/api/launch/:id/submit` endpoints are used for each coin in turn: the batch page pays the fee, then loops over the remaining coins asking Phantom to sign each creation; it stops on the first error (already-paid coins can be retried later without paying the fee again) and polls `GET /api/launch/batch/:id` until every submitted transaction confirms or fails. Because each transaction only creates one mint, the per-transaction size stays under Solana's 1232-byte limit.

Every Solana RPC call made by the launcher walks `solConnections()` (`SOLANA_RPC` first, then `SOLANA_RPC_FALLBACKS`) so a rate-limited public endpoint does not break a launch.

## Admin

Open http://localhost:3000/admin, paste `ADMIN_KEY`, and manage orders from the table: Approve / Reject while planning, Start ads / Finish after approval, End boost for an active boost, Mark refunded after a decline. Below the orders table, "Community requests" lists takeover / edit proposals — Approve live applies the proposed info to the listing right away, Reject leaves it untouched. Notes on reject/refund are optional.

Or from curl:

```bash
curl -H "x-admin-key: $ADMIN_KEY" http://localhost:3000/api/admin/orders

curl -X POST -H "x-admin-key: $ADMIN_KEY" -H "content-type: application/json" \
  -d '{"note":"Looks good"}' \
  http://localhost:3000/api/admin/orders/<order-id>/approve
```

Actions: `approve` (planning/review → approved), `start` (approved → live), `finish` (→ done), `reject` (awaiting_payment/planning/review → rejected), `refund` (rejected/planning/review/approved → refunded), `endboost` (paid boost → expires immediately; listings are never removed). Community requests: `approve` applies the proposed fields to the paid listing, `reject` leaves it unchanged. Refunds are manual: send USDC back to the order wallet and mark the order refunded.

## Project layout

```
server/
  index.js      Fastify app, routes, CSP, SEO/OG injection, tracking, static serving
  config.js     env + chains + USDC addresses + prices
  db.js         libSQL client + schema (nonces, sessions, orders, community_requests, uploads, market_cache, launches) + column migrations
  auth.js       nonce login (EVM + Solana), sessions
  market.js     GeckoTerminal / DexScreener proxy with cache, trades, screener
  safety.js     RugCheck + GoPlus token risk scoring with memory/DB cache
  holders.js    RugCheck + GoPlus top holders and supply concentration, cached
  portfolio.js  read-only Solana wallet balances + DexScreener valuations
  og.js         per-route meta tags, OG PNG renderer (Resvg), SVG badge, robots.txt, sitemap
  telegram.js   optional bot auto-post for paid listings and boosts
  payments.js   build + verify USDC payments, background Solana watcher
  launch.js     pump.fun memecoin launcher: fee quote (live SOL/EUR), fee verification, create tx build/broadcast, public metadata
  orders.js     orders, admin actions, public API
  community.js  community takeover / edit requests + admin review
  assets/       SpaceGrotesk.ttf (font for OG images)
web/
  index.html    app shell with <!--SEO--><!--/SEO--> marker for server-injected meta
  app.js        tiny router + pages (home, explore screener, coin, portfolio, launch, list, order, stats, about, terms, privacy, contact…)
  wallet.js     MetaMask / Phantom glue
  styles.css
```

## Deploy

### Render (free tier) + Turso

Render's free web service has an ephemeral filesystem (data is wiped on redeploy/spin-down), so production uses [Turso](https://turso.tech) (free hosted libSQL) for the database and image storage. Local dev still uses a plain SQLite file in `./data`.

1. **Turso**: create a free account (GitHub login works), create a database (e.g. `tdex`), and from the dashboard copy the database URL (`libsql://...`) and create an auth token.
2. **Render**: sign up with GitHub → **New → Blueprint** → select `AustinPower3224/TDEX-` (it reads `render.yaml`) → fill the secret variables:
   - `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` (from step 1)
   - `SESSION_SECRET` (long random string), `ADMIN_KEY` (long random string)
   - `TREASURY_SOL` is pre-filled with your Phantom address
3. Deploy. Render gives you `https://tdex-xxxx.onrender.com`. Open `/admin` with your `ADMIN_KEY`.
4. **Free tier caveat**: the service sleeps after ~15 minutes without traffic, so the next visitor waits ~30–60 s for it to wake up. Orders and images are safe (they live in Turso).
5. Send a small real test order (USDC on Solana), confirm it arrives in Phantom, then mark it refunded from `/admin` if you want to return it.

### Railway (paid, always on)

1. Create a new Railway project from the GitHub repo (it detects `Dockerfile` + `railway.json`).
2. Add a **Volume** mounted at `/data` (SQLite + uploaded images live there).
3. Set variables:

```
NODE_ENV=production
DATA_DIR=/data
SESSION_SECRET=<long random string>
ADMIN_KEY=<long random string>
TREASURY_EVM=0x...        # wallet that receives USDC on Base
TREASURY_SOL=...          # wallet that receives USDC on Solana
INFO_PRICE=45
CUT_PERCENT=15
BOOST_DAYS=7
PAYMENTS_ENABLED=true
```

4. Deploy. Railway gives you an HTTPS URL; open `/admin` with your `ADMIN_KEY`.
5. Send a small real test order (USDC on Base or Solana) and check the wallet received the exact amount, then mark the order refunded from `/admin` if you want to return it.

### Any Docker host / VPS

```bash
docker build -t tdex .
docker run -d --name tdex -p 3000:3000 -v tdex-data:/data --env-file .env tdex
```

Put Caddy/nginx in front for TLS; the app already sets CSP and `trustProxy`.

### Environment variables

See the Configuration table above. For production also set `DATA_DIR=/data`; the `.env.example` file lists every variable.

## Optional integrations

### Telegram channel auto-post

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Create a channel (or use a group), add the bot as an admin, and get the chat id (e.g. `-1001234567890` for a channel, or `@yourchannel` if public).
3. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` on the host (Render → Environment). For local dev put them in `.env`.

Every paid listing or boost is then posted once, when the payment is credited, with a link to the coin page and a tracked `/go/:orderId` button. Leave either variable empty to disable (the site works the same, it just does not post).

### Safety data sources

- Solana: [RugCheck](https://rugcheck.xyz) public report API (no key). Scores are computed from mint/freeze authority, RugCheck risk flags, top-10 holder concentration and liquidity locked %.
- Ethereum, Base, BNB Chain, Arbitrum, Polygon, Avalanche: [GoPlus](https://gopluslabs.io) token security API (no key) — honeypot, taxes, mintable, owner privileges, open source, proxy, holder count.
- Results are cached in memory for 10 minutes, persisted in `market_cache` and served stale (up to 24 h) if the upstream API is down. Badges are informational, not financial advice.
- The Holders card uses the same two sources: RugCheck `topHolders` (owners, %, insider flag, known-account labels) and GoPlus `holders` (address, %, contract tag) plus `holder_count`.

## What is intentionally not included

- **Telegram Ads API integration.** Paid listings and boosts are promoted on TDEX itself, posted to your Telegram channel, and tracked with impressions/clicks; buying real Telegram Ads inventory is not automated.
- **AI campaign planner & reviewer.** The order payload is ready for it; call your LLM before `review`.
- **Automated refunds.** Refund status is a bookkeeping state; payouts are manual.
- **Trading or custody.** TDEX never holds funds or connects to your wallet for portfolio lookups; buy links open third-party DEX aggregators and charts embed DexScreener.

## License

MIT — see [LICENSE](./LICENSE).
