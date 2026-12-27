# TDEX

Open-source token directory with paid coin listings. Search any coin on any chain, see live prices and charts, pay in USDC (Base or Solana) to add coin info and run Telegram ad campaigns, all reviewed by a human before going live.

Built with Fastify + libSQL/Turso + vanilla JS. No framework, no build step, no external scripts on the page.

## Features

- **Coin search & pages** — live price, liquidity, volume, 24h change and a DexScreener chart, powered by the public GeckoTerminal API (cached server-side, stale-while-limited).
- **DexScreener-style home** — tabs for Trending, New pairs, Gainers and Losers per chain, plus an "All pairs" table on each coin page and 15-second live refresh.
- **Promoted strip** — approved paid listings appear in a separate promoted strip on the home page.
- **Wallet-less checkout** — no login or wallet connection to pay. Creating a listing returns a Solana (or Base) USDC address plus the exact amount due (e.g. `45.004213` USDC) and a QR code; the buyer sends from any wallet or exchange.
- **Paid listings** — $45 adds a coin's story and links. 15% platform fee, 85% ad budget.
- **Automatic on-chain detection** — the server watches the treasury USDC account and matches incoming transfers by exact amount, or verifies a pasted transaction signature. A transaction pays at most one order, and orders are credited only after the transfer is confirmed on-chain.
- **Optional wallet login** — MetaMask (EVM) and Phantom (Solana) can still log in to keep an account's orders together. Sign a nonce, get a session cookie. Never asks for keys. Guest orders are accessed through their private order link.
- **Boosts** — $22.50–$450 for coins that already have a paid listing (10% under the $25–$500 competitor).
- **Coin images** — logo and banner upload, validated by magic bytes, resized in the browser before upload and stored in the database and served from `/uploads/`.
- **Instant approval** — once the USDC payment is verified on-chain the order is approved automatically (`AUTO_APPROVE=true` by default) and the listing appears in the Promoted strip. Set `AUTO_APPROVE=false` to keep the manual review step.
- **Admin review** — a `/admin` page plus API: approve, reject, refund, mark ads live/finished with an `x-admin-key` header.
- **Public API** — `GET /api/v1/paid/:chain/:addresses` returns paid status and boosts, rate-limited and cache-friendly.

## Stack

- Node 20+, ESM JavaScript
- Fastify 5: `@fastify/static`, `@fastify/cookie`, `@fastify/rate-limit`
- libSQL via `@libsql/client` (Turso in production, local SQLite file in dev)
- `viem` for Base, `@solana/web3.js` + `@solana/spl-token` for Solana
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
| `TREASURY_SOL` | Wallet that receives USDC on Solana |
| `BASE_RPC` / `SOLANA_RPC` | Used to verify payments (use a paid RPC in production) |
| `PAYMENTS_ENABLED` | `false` disables checkout |
| `DATA_DIR` | Where the local `tdex.db` lives when Turso is not configured (default `./data`) |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | Turso database URL and token (required on ephemeral hosts like Render free) |
| `INFO_PRICE` / `BOOSTS` / `CUT_PERCENT` | Pricing: default $45 listing, 22.5/45/90/225/450 boosts, 15% platform cut |

Prices and fee live in `server/config.js` (`config.prices`, `config.cutPercent`) and can be overridden with env vars `INFO_PRICE`, `BOOSTS`, `CUT_PERCENT`. Defaults: listing $45, boosts 22.5/45/90/225/450, cut 15% — priced 10% under the $50 / $25–$500 competitor.

## API overview

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| GET | `/api/config` | — | Site config: chains, prices, fee, payment status |
| GET | `/api/search?q=` | — | Search pools (GeckoTerminal) |
| GET | `/api/pool/:chain/:address` | — | Pool data, token info, paid listing |
| GET | `/api/trades/:chain/:address` | — | Last trades for a pool |
| GET | `/api/boards/:chain?tab=` | — | Trending / new / gainers / losers pools for the home page |
| GET | `/api/tokens/:chain/:address` | — | All pools for a token, token info, paid listing |
| GET | `/api/promoted` | — | Approved paid listings for the promoted strip |
| GET | `/api/check?chain=&address=` | — | Validate a coin address before listing |
| POST | `/api/login/start` | — | `{ kind, address }` → `{ nonce, message }` |
| POST | `/api/login` | — | `{ nonce, signature }` → session cookie |
| POST | `/api/logout` | cookie | Clear session |
| GET | `/api/me` | cookie | Current wallet |
| POST | `/api/orders` | — | Create an `info` order (guest or logged in) or a `boost` order (cookie) |
| GET | `/api/orders/:id` | — | Public view of an order, including the payment address, exact amount and QR link while unpaid |
| POST | `/api/orders/:id/check` | — | Poll for payment: scans the treasury USDC account, credits the order if found |
| GET | `/api/orders/:id/qr.svg` | — | Solana Pay QR code (address + exact amount) for an unpaid order |
| GET | `/api/account` | cookie | Orders of the logged-in wallet |
| POST | `/api/orders/:id/pay` | cookie (owner) | Optional: build a USDC transaction for a connected wallet |
| POST | `/api/orders/:id/sent` | order link or cookie (owner) | Submit a tx signature; verified on-chain, then `planning`/auto-approved |
| POST | `/api/orders/:id/edit` | order link or cookie (owner) | Edit coin info for a paid listing |
| POST | `/api/orders/:id/images/:kind` | order link or cookie (owner) | Upload `logo` (≤1 MB) or `banner` (≤3 MB), PNG/JPEG/WebP |
| GET | `/api/admin/orders` | `x-admin-key` | List orders |
| POST | `/api/admin/orders/:id/:action` | `x-admin-key` | `approve`, `start`, `finish`, `reject`, `refund` (optional `{ note }`) |
| GET | `/api/v1/paid/:chain/:addresses` | — | Paid status for up to 30 comma-separated addresses |

## Payment flow (direct USDC transfer, no wallet connection)

1. `POST /api/orders` creates an order with `awaiting_payment` status and a unique amount (e.g. `45.004213` USDC = $45 + a micro-USDC offset that is unique among open orders). No login or wallet connection is required.
2. The order page shows the treasury address, the exact amount, a copy button and (on Solana) a Solana Pay QR code (`solana:<treasury>?amount=45.004213&spl-token=<USDC mint>`). The buyer sends USDC from any wallet or exchange.
3. The checkout page polls `POST /api/orders/:id/check`; the server scans the treasury's USDC token account (`TREASURY_SOL` for Solana) for confirmed transfers whose destination is the treasury ATA and whose total equals the order amount exactly, then credits the matching order. A background scan also runs every 20 s while the server is awake.
4. Alternatively the buyer can paste the transaction signature (`/sent`); the server reads the transaction and verifies destination + exact amount. Amounts are never trusted from the client.
5. A tx signature can be used for one order only (`orders.tx_hash` is unique), and transfers older than the order (beyond a 5-minute clock-skew grace) are ignored. On success the order becomes `planning`, or `approved` immediately when `AUTO_APPROVE=true`.

Base (EVM) payments work the same way: `TREASURY_EVM` receives ERC-20 USDC `Transfer` logs and the order is matched by exact amount; the connected-wallet helpers (`/api/orders/:id/pay` + `web/wallet.js`) remain available for EVM/solana wallet-initiated payments.

Refunds are still manual: send USDC back and mark the order refunded from `/admin`.

## Admin

Open http://localhost:3000/admin, paste `ADMIN_KEY`, and manage orders from the table: Approve / Reject while planning, Start ads / Finish after approval, Mark refunded after a decline. Notes on reject/refund are optional.

Or from curl:

```bash
curl -H "x-admin-key: $ADMIN_KEY" http://localhost:3000/api/admin/orders

curl -X POST -H "x-admin-key: $ADMIN_KEY" -H "content-type: application/json" \
  -d '{"note":"Looks good"}' \
  http://localhost:3000/api/admin/orders/<order-id>/approve
```

Actions: `approve` (planning/review → approved), `start` (approved → live), `finish` (→ done), `reject` (awaiting_payment/planning/review → rejected), `refund` (rejected/planning/review/approved → refunded). Refunds are manual: send USDC back to the order wallet and mark the order refunded.

## Project layout

```
server/
  index.js      Fastify app, routes, CSP, static serving
  config.js     env + chains + USDC addresses + prices
  db.js         libSQL client + schema (nonces, sessions, orders, uploads)
  auth.js       nonce login (EVM + Solana), sessions
  market.js     GeckoTerminal proxy with in-memory cache
  payments.js   build + verify USDC payments
  orders.js     orders, admin actions, public API
web/
  index.html
  app.js        tiny router + pages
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

## What is intentionally not included

- **Telegram Ads integration.** Orders are approved and marked live manually. Hook `ads.telegram.org` (or a sponsored redirect) in `server/orders.js` when you have an approved ads account.
- **AI campaign planner & reviewer.** The order payload is ready for it; call your LLM before `review`.
- **Automated refunds.** Refund status is a bookkeeping state; payouts are manual.
- **Token images/banner uploads.** Add an upload route and storage if you want the full listing experience.

## License

MIT — see [LICENSE](./LICENSE).
