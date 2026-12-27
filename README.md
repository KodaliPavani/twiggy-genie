# Twiggy Genie

An AI-powered, safety-first food discovery and ordering assistant built as a TypeScript monorepo with a React/Vite web app, Express REST API, official Model Context Protocol (MCP) Streamable HTTP server, and SQLite persistence.

> **India AI Open — Round 2: AI Engineer (Build)**  
> **Repository:** <https://github.com/KodaliPavani/Twiggy-Genie-Build>  
> **Deployment Status:** Not yet publicly deployed (local development verified; production deployment guide included below).

---

## 1. Project Introduction

### Problem Statement
Conversational food-ordering assistants often fail in production because they hallucinate menu items, ignore dietary/allergen constraints, miscalculate budgets by omitting delivery fees, or place orders without explicit user confirmation.

### Project Objectives
- Ground every restaurant, dish, price, and ETA in the real seeded database (120 restaurants, 3,000 dishes across 6 cities).
- Enforce dietary rules, allergen exclusions, delivery area, restaurant hours, and budgets at the backend and MCP layers—not only in prompts or the UI.
- Support both conversational ordering (via Genie) and direct MCP client integration (Inspector, Claude Desktop, Cursor) over a single shared commerce layer.
- Require explicit, expiring confirmation IDs before creating any order.
- Provide full transparency through an interactive cart, order preview, live tracking, order history, and safe reorder validation.

---

## 2. Key Features

- **AI-Powered Food Discovery:** Natural-language restaurant and dish search with cuisine, ingredient, spice level, rating, ETA, exclusion, and open-only filters.
- **Multi-Turn Conversational Ordering:** Retains active filters, result type, pagination (`Show more` / `Show previous`), restaurant context, and active request budget across turns.
- **Dietary & Allergen Enforcement:** Hard backend filtering for `veg`, `jain`, `eggetarian`, and `nonveg` preferences plus normalized allergen exclusions (`peanut`, `tree_nut`, `dairy`, `gluten`, `soy`, `shellfish`, `egg`).
- **Budget-Aware Recommendations & Validation:** Clear separation between **Profile default budget**, **Current request budget**, and **Active order limit**. Every check evaluates the **final payable amount** (`food subtotal + ₹40 delivery fee`).
- **Full Cart Management:** Add, increment/decrement, remove, and clear items with retry-safe UUID `request_id` idempotency and immediate backend synchronization.
- **Order Preview & Explicit Confirmation:** Generates a SHA-256-hashed, single-use, expiring confirmation ID showing itemized summary, delivery address, ETA, subtotal, delivery fee, final payable total, and warnings (including > ₹2,000 reconfirmation).
- **Order Placement, Tracking & Cancellation:** Atomic SQLite order creation (`cart` cleared only after successful placement), simulated status progression, live progress tracker, and guarded cancellation.
- **Track Placed Orders & Order History:** Dedicated sidebar views separating active and completed orders, with order details modal, history filter tabs, and safe **Reorder** validation.
- **MCP Streamable HTTP Integration:** All eight typed, Zod-validated MCP tools exposed at `/mcp` (plus standalone MCP server option).
- **Secure Authentication & Isolation:** HTTP-only cookie sessions for the browser, revocable JWT bearer tokens for MCP/evaluation, and strict per-user ownership checks.

---

## 3. System Architecture

Twiggy Genie uses a layered monorepo architecture where REST endpoints, the conversational agent, and MCP tools all delegate to the **same shared commerce services** and SQLite database.

```mermaid
flowchart LR
    UI["React + Vite Frontend"]
    EXT["External MCP Clients (Inspector / Claude / Cursor)"]
    API["Express REST + Agent API"]
    MCP["MCP Streamable HTTP (/mcp)"]
    AGENT["Agent + Intent Extractor (Deterministic / Optional Gemini)"]
    SVC["Shared Commerce Services (Guardrails, Cart, Orders)"]
    DB[("SQLite Database (twiggy.db)")]

    UI -->|"REST (HTTP-only Cookie)"| API
    UI -->|"MCP tools/call (Cookie + Origin check)"| MCP
    EXT -->|"MCP tools/call (Bearer JWT)"| MCP
    API --> AGENT
    AGENT --> SVC
    API --> SVC
    MCP --> SVC
    SVC --> DB
```

**Request & Response Flow:**
1. Browser users authenticate via `/api/auth/signup` or `/api/auth/login` and receive an `HttpOnly` `twiggy_session` cookie. External MCP and eval callers authenticate with `Authorization: Bearer <token>`.
2. Natural-language requests hit `POST /api/agent/message`, which parses intent deterministically (with optional Gemini function-calling enrichment when `GEMINI_API_KEY` is configured), updates conversation context, and invokes shared commerce services.
3. Cart preview, order placement, tracking, and cancellation from the UI invoke the existing MCP tools (`preview_order`, `place_order`, `track_order`, `cancel_order`) directly at `/mcp`.
4. All hard constraints (diet, allergens, budget, restaurant open status, delivery radius, ownership, and confirmation ID validity) are enforced in `backend/src/services/commerce.ts` against SQLite before any mutation commits.

For database schema, sequence diagrams, state transitions, and security internals, see [ARCHITECTURE.md](./ARCHITECTURE.md).

---

## 4. Technology Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript 5.8, Vite 6.4, Lucide React icons |
| **Backend API** | Node.js `>=22.12.0`, Express 5.1, TypeScript, Zod 4.6, CORS, `dotenv` |
| **Authentication** | `bcryptjs`, `jsonwebtoken`, `auth_sessions` DB revocation, `HttpOnly` cookies |
| **MCP Server** | `@modelcontextprotocol/sdk` 1.12.1 (`StreamableHTTPServerTransport`), Zod schemas |
| **Database** | Built-in `node:sqlite` (`DatabaseSync`), SQLite with foreign keys & `BEGIN IMMEDIATE` transactions |
| **AI / LLM** | Deterministic parser (`intent.ts`) + optional `@google/generative-ai` (`gemini-2.0-flash` default) |
| **Testing & Evals** | Vitest 5.1, Supertest 7.1, real MCP TypeScript `Client`, custom HTTP evaluator (`evals/run-evals.ts`) |
| **Target Deployment** | Vercel (static Vite frontend) + Render (single-instance Node web service with persistent disk) |

---

## 5. Project Development Journey

| Stage | Status | Objective & Key Work | Outcome / Remaining Notes |
|---|---|---|---|
| **Stage 1: Dataset & Foundation** | Completed | Structured monorepo (`frontend`, `backend`, `mcp-server`, `evals`), seeded 120 restaurants and 3,000 dishes across 6 cities with preserved IDs (`R001`–`R120`, `D0001`–`D3000`). | Idempotent upsert seeding (`npm run db:seed`); exact field parity verified against source JSON. |
| **Stage 2: M1 — Auth & Profiles** | Completed | Implemented signup/login/session/logout with bcrypt hashing, `HttpOnly` cookies, DB-backed `auth_sessions` revocation, CSRF origin checks, nullable profile budgets, and `/api/eval/token`. | 6/6 auth tests passing (per file); profile updates persist diet, allergens, city, address, optional coordinates, and default budget. |
| **Stage 3: M2 — Commerce Backend** | Completed (~95% assessment) | Built search, menu, cart, delivery radius/ETA calculation, closed-restaurant blocking, confirmation previews, atomic placement, lifecycle simulator (15 s intervals), and SSE updates. | 15/15 commerce tests passing. Remaining gap: street addresses are not geocoded; ETA uses Haversine distance + `TRAVEL_SPEED_KMH` rather than road/traffic routing. |
| **Stage 4: M3 — MCP Server** | Completed | Mounted Streamable HTTP MCP server at `/mcp` (and standalone `mcp-server` entry point) exposing all 8 typed Zod-backed tools with shared commerce services and database resolver. | 7/7 MCP integration tests passing (real client + cookie/CSRF + `D0062` cart-to-order flow). MCP Inspector v2.13.0 verified `view_cart`; Inspector notes portability warnings on nullable JSON Schema type arrays. |
| **Stage 5: M4 — Conversational Agent** | Completed (deterministic path) | Implemented deterministic intent extraction, multi-turn filter/pagination/budget memory, clarification prompts, and separate confirmation turns. | Tested via backend/Supertest (`app.test.ts` + `intent.test.ts`). Optional live Gemini enrichment was not evaluated (no API key configured during audits). |
| **Stage 6: M5 — Safety & Guardrails** | Partially Completed | Enforced diet, allergens, final-payable budget, ₹2,000 reconfirmation flag, user isolation, confirmation replay/expiry checks, and untrusted metadata on restaurant descriptions. | Backend guardrails fully verified. External third-party MCP host models cannot be guaranteed from this repository to honor untrusted-data warnings. |
| **Stage 7: M6 — Evaluation & Testing** | Partially Completed (39/40 = 97.5%) | Built automated evaluator executing all 40 intents in `dataset/intents.json` against isolated evaluation users with strict restriction checks. | 39/40 passed, **0 constraint violations**. Intent 5 failed because 0 open Pune restaurants have paneer-biryani dishes. Deterministic mode only (Gemini disabled). |
| **Stage 8: UX Hardening & Deployment** | Local Ready / **Not Deployed** | Added full cart-to-order UI (Preview Order, Confirm Order, tracking/cancellation cards), unified budget summary, Track Placed Orders & Order History views, and cleaned account menu. Prepared Render + Vercel deployment plan. | `npm run build` and **202/202** backend/MCP test executions pass locally. Public deployment remains pending (no live Render/Vercel URLs yet). |

---

## 6. How Twiggy Genie Works (User Journey)

1. **Authenticate:** User signs up (name, email, password, city, delivery address) or logs in. Browser keeps an `HttpOnly` cookie session—no tokens in `localStorage`.
2. **Configure Preferences:** Via **Settings** in the sidebar/header, the user updates diet, allergens, optional exact coordinates (`lat`/`lng`), and optional default food budget.
3. **Ask Genie:** User sends a natural-language request (e.g., *"A spicy meal under ₹300"*). The active request budget overrides the profile default only for that conversation/order.
4. **Discover Restaurants & Dishes:** Genie filters strictly by city, delivery radius (`DELIVERY_RADIUS_KM`), open status, diet, allergens, and active budget (`price + ₹40 <= budget`).
5. **Add to Cart:** Clicking **Add to cart** (or selecting by option number in chat) validates restrictions and projected cart total atomically with a UUID `request_id` for idempotency.
6. **Review Cart & Budget:** Cart sidebar shows unit price × quantity, line total, food subtotal, delivery fee (₹40), ETA, final payable total, and the **Budget Summary** (`Profile default budget`, `Current request budget`, `Active order limit`, and remaining amount).
7. **Preview Order:** Clicking **Preview Order** (or asking to checkout) invokes the `preview_order` MCP tool, returning an expiring `confirmation_id`, itemized summary, delivery address, ETA, totals, and applicable warnings.
8. **Explicit Confirmation:** Nothing is ordered automatically. Clicking **Confirm Order** invokes `place_order` with that `confirmation_id`, creates the order in SQLite, and clears the cart atomically inside the same transaction.
9. **Track, Cancel, or Reorder:** Users monitor orders in the confirmation card or **Track Placed Orders** (`track_order`, `cancel_order` when eligible) and browse receipts or safely **Reorder** (validating current prices, availability, and restrictions into the cart) from **Order History**.

---

## 7. MCP Integration

All eight MCP tools are mounted at `POST /mcp` (Streamable HTTP) with strict Zod input and output schemas.

| Tool | Purpose | Key Behavior / Validation |
|---|---|---|
| `search_restaurants` | Search restaurants (default) or dishes (`search_type: "dishes"`) | Enforces user city, delivery radius, open status, diet, allergens, and budget. Labels restaurant `description` as untrusted data. |
| `get_menu` | Fetch a restaurant's menu | Rejects unserviceable venues; filters dishes by authenticated user's diet, allergens, and budget. Labels `description` as untrusted. |
| `add_to_cart` | Add dish quantity to the user's cart | Validates open status, serviceability, diet, allergens, and final-payable budget inside `BEGIN IMMEDIATE`. Accepts UUID `request_id`. |
| `view_cart` | Inspect the authenticated user's cart | Returns items, subtotal, ₹40 delivery fee, total, ETA, deliverability, and optional conversation-scoped `budget` summary. |
| `preview_order` | Create a secure, expiring order preview | Invalidates prior unused confirmations; returns `confirmation_id`, address, ETA, warnings, totals, expiry, and `requires_reconfirmation` (`> ₹2,000`). |
| `place_order` | Place an order from a valid confirmation | Requires unused, unexpired `confirmation_id` matching the exact cart snapshot, total, budget, restrictions, and open status. Clears cart on success. |
| `track_order` | Retrieve status, items, and history | Strictly scoped to the authenticated user (`WHERE id=? AND user_id=?`). |
| `cancel_order` | Cancel an eligible order | Permitted only before `DELIVERED` or `CANCELLED`; records `CANCELLED` in `order_status_history`. |

**Authentication on `/mcp`:**
- **External MCP clients & eval tokens:** `Authorization: Bearer <token>` with `Accept: application/json, text/event-stream`.
- **Browser UI:** Existing `HttpOnly` `twiggy_session` cookie with strict `FRONTEND_URL` `Origin` validation on state-changing requests.
- Unauthenticated or invalid requests return `401`; disallowed cookie origins return `403`.

---

## 8. Safety and Reliability

- **Dietary Restrictions:** `veg` allows only `veg`; `jain` requires `jain_friendly = 1`; `eggetarian` excludes `nonveg`; `nonveg` allows all. Applied on search, menu, cart add/update, preview, and placement.
- **Allergen Normalization:** Aliases (`peanuts → peanut`, `eggs → egg`, `tree_nuts → tree_nut`) are matched consistently so conflicting dishes are excluded from discovery and blocked from carts.
- **Budget Consistency (including delivery fee):** Every check evaluates `food subtotal + ₹40 delivery fee <= active_budget`. Precedence: explicit request budget → conversation budget → profile default budget → no limit. Over-budget additions reject atomically without mutating existing cart items.
- **Explicit Confirmation & High-Value Gate:** Orders cannot be created without a valid preview confirmation ID. Orders above **₹2,000** set `requires_reconfirmation: true` and surface an explicit warning in both preview and chat.
- **Expiring Single-Use Confirmations:** Raw 32-byte random IDs are stored as SHA-256 hashes with configurable TTL (`CONFIRMATION_TTL_MINUTES`, default 10 min), invalidated upon any cart change, expired after TTL, and marked `used = 1` on placement.
- **Per-User Isolation:** Every cart, confirmation, order, and conversation query is scoped to the verified JWT/session `userId`—client-supplied IDs never grant access. Cross-user order reads/cancellations return `404`.
- **Untrusted Data / Prompt Injection:** Restaurant descriptions are excluded from the internal intent-extractor prompt, and MCP `search_restaurants` / `get_menu` mark descriptions untrusted in both tool descriptions and output schemas. External host models remain responsible for honoring those annotations.
- **Closed & Out-of-Area Venues:** Closed restaurants may have menus inspected directly, but are excluded from user searches and rejected by cart add, update, preview, and placement.

---

## 9. Dataset

Checked-in seed files reside in `dataset/` (`restaurants.json`/`.csv`, `dishes.json`/`.csv`, `intents.json`):

| Metric | Verified Count |
|---|---:|
| Restaurants | **120** (`R001`–`R120`: **111 open**, **9 closed**) |
| Dishes | **3,000** (`D0001`–`D3000`, 25 per restaurant) |
| Supported Cities | **6** (`Bengaluru`, `Chennai`, `Delhi`, `Hyderabad`, `Mumbai`, `Pune`) |
| Evaluation Intents | **40** (`dataset/intents.json`) |
| Orphan Dishes | **0** |

Run `npm run db:seed` to upsert restaurants and dishes transactionally without deleting user, cart, or order records. Note: upsert does not automatically prune unrelated extra IDs from an older customized database, and the dataset currently contains no `chapathi` or `roti` dish names.

---

## 10. Evaluation and Test Results

### Automated Test Suite (Latest Local Run)

Command: `npm run test` (runs Vitest sequentially across both `src/*.test.ts` and compiled `dist/*.test.js`).

| Test File | Scope | Passed (`src` / `dist`) | Status |
|---|---|---:|:---:|
| `app.test.ts` | Core REST, multi-turn chat, budget precedence (₹1,000 / ₹300 / ₹500 / new chat), `D0062` ₹184/₹224/₹408 flow, enriched orders, reorder & isolation | 37 / 37 (74 total) | PASS |
| `commerce.test.ts` | M2 exact dataset seed parity, search filters, ETA formula, radius, closed venues, cart totals, order lifecycle transitions | 15 / 15 (30 total) | PASS |
| `mcp.test.ts` | M3 Streamable HTTP auth, 8 typed tool contracts, expiry/replay, `D0062` MCP flow, DB persistence, soy allergen, cookie + Origin CSRF | 7 / 7 (14 total) | PASS |
| `auth.test.ts` | M1 bcrypt signup, duplicate email, login, profile updates, session revocation, cross-user isolation | 6 / 6 (12 total) | PASS |
| `intent.test.ts` | Deterministic intent classification, exclusions, search vs. add-to-cart, budget vs. ETA unit guard | 36 / 36 (72 total) | PASS |
| **Total** | **10 test files executed** | **202 / 202 (0 failed)** | **PASS** |

- **Production Build (`npm run build`):** `backend`, `mcp-server`, and `frontend` all compile cleanly (`tsc && vite build`).

### M4 Conversational & M5 Safety Summary
- **M4 (Deterministic Mode):** Multi-turn filters, exclusions, pagination, conversation ID isolation, clarification prompts (*"something nice"*, *"make it two"* on empty cart), preview totals, and explicit confirmation all passed via Supertest. Live Gemini enrichment was **not** tested.
- **M5 (Guardrails):** Diet, allergen, budget, ₹2,000 reconfirmation, ownership, and backend enforcement passed. Restaurant-description prompt injection is isolated in-app and flagged untrusted in MCP metadata; external MCP host resistance cannot be verified from this repo.

### M6 Original-Intent Evaluation (`evals/reports/eval-results.json`)

Executed against a fresh isolated SQLite database with Gemini disabled (deterministic mode). Full per-case output is preserved in [evals/reports/eval-results.md](./evals/reports/eval-results.md) and [evals/reports/eval-results.json](./evals/reports/eval-results.json).

| Metric | Measured Value |
|---|---:|
| Original intents executed | 40 |
| Task success rate | **39 / 40 (97.5%)** |
| Observed constraint violations (diet / allergen / budget) | **0** |
| Average agent HTTP requests per case | 1.00 |
| Average MCP JSON-RPC tool calls per case* | 0.00 |
| Average agent endpoint latency | 31.58 ms |
| Average end-to-end harness latency | 59.18 ms |
| Estimated LLM API cost (deterministic run)** | $0.00 |

\* *The M6 HTTP evaluator invokes `POST /api/agent/message` directly rather than MCP JSON-RPC; MCP tool execution is tested separately in `backend/src/mcp.test.ts`.*  
\** *Cost is $0.00 solely because Gemini was disabled for this run. Production LLM token usage and cost are unmeasured because the API does not currently expose token counts.*

**Known Failure (Intent 5):**
- Input: `"order 10 paneer biryanis for the office"` (Pune profile).
- Actual reply: `"I couldn't find any open dishes matching those filters..."` (0 cart items, 0 orders).
- Cause: The dataset has **0 open Pune restaurants with paneer-biryani dishes**. The system correctly refused to invent a dish or place an order, so it committed zero violations, but did not trigger the expected ₹2,000 reconfirmation preview.

---

## 11. Installation and Local Setup

**Prerequisites:** Node.js `>=22.12.0` and npm.

```powershell
npm install
copy .env.example .env
npm run db:seed
npm run build
npm run dev
```

| Service | Local URL |
|---|---|
| Frontend (Vite) | `http://localhost:5173` |
| Backend API (Express) | `http://localhost:4000` |
| MCP endpoint (mounted in backend) | `http://localhost:4000/mcp` |
| Standalone MCP server (`MCP_PORT`) | `http://localhost:4001/mcp` |

**Validation Commands** (matching root `package.json`):

```powershell
npm run test                                                       # All backend & MCP tests (src + dist)
npm run test -w backend -- src/commerce.test.ts --no-file-parallelism
npm run test -w backend -- src/mcp.test.ts --no-file-parallelism
npm run build                                                      # Build backend, mcp-server, frontend
npm run eval                                                       # Run M6 evaluator (requires running API)
```

---

## 12. Environment Configuration

Copy `.env.example` to `.env` for local development. Never commit real secrets.

| Variable | Default / Example | Purpose |
|---|---|---|
| `PORT` | `4000` | Backend HTTP port (Render supplies this in production) |
| `MCP_PORT` | `4001` | Standalone MCP server port (unused when mounted on backend) |
| `JWT_SECRET` | *(set strong random string >= 32 chars)* | Signing secret for session & eval JWTs (enforced in production) |
| `DATABASE_PATH` | `./data/twiggy.db` | Root-relative or absolute path to SQLite DB (`/var/data/twiggy.db` in prod) |
| `GEMINI_API_KEY` | *(empty — optional)* | Enables optional Gemini intent enrichment when set |
| `GEMINI_MODEL` | `gemini-2.0-flash` | Gemini model name |
| `FRONTEND_URL` | `http://localhost:5173` | Allowed CORS & cookie-CSRF origin(s), comma-separated |
| `CONFIRMATION_TTL_MINUTES` | `10` | Order preview confirmation expiry window |
| `DELIVERY_RADIUS_KM` | `15` | Maximum serviceable distance from user coordinates/city center |
| `TRAVEL_SPEED_KMH` | `30` | Average delivery speed used for ETA calculation |
| `VITE_API_URL` | `http://localhost:4000` | Frontend build-time public API origin (never put secrets in `VITE_*`) |

Generate a strong local secret without committing it:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

---

## 13. REST API Documentation

### Public & Authentication Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Health check → `{ "ok": true }` |
| `POST` | `/api/auth/signup` | Public | Register account (`name`, `email`, `password`, `confirm_password`, `city`, `address`); sets `HttpOnly` cookie |
| `POST` | `/api/auth/login` | Public | Authenticate (`email`, `password`); sets `HttpOnly` cookie |
| `GET` | `/api/auth/session` | Auth | Returns active `{ user, profile }` |
| `POST` | `/api/auth/logout` | Auth | Revokes active session in `auth_sessions` and clears cookie |
| `POST` | `/api/eval/token` | Public | Creates isolated evaluation user and returns `{ "token": "..." }` |

### Discovery, Profile & Location

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` / `PUT` | `/api/profile` | Auth | Read/update `name`, `email`, `diet`, `allergens`, `city`, `address`, `lat`/`lng`, nullable `budget` |
| `GET` | `/api/location/availability` | Auth | Delivery status (`available`, `unsupported_city`, `no_restaurants_nearby`, `location_unavailable`), radius, and whether coordinates are approximate |
| `GET` | `/api/restaurants` | Public | Filter open restaurants (`city`, `cuisine`, `min_rating`, `diet`, `max_price`, `spice_level`, `allergens`) |
| `GET` | `/api/restaurants/:id` & `/menu` | Public | Restaurant details and menu (includes closed venues for inspection) |
| `GET` | `/api/dishes` & `/:id` | Public | Filter/retrieve seeded dishes |

### Cart, Orders & Conversational Agent

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/cart?conversation_id=...` | Auth | User cart with `items`, `subtotal`, `delivery_fee`, `total`, ETA, deliverability, and `budget` summary |
| `POST` | `/api/cart/items` | Auth | Add item (`dish_id`, `quantity`, optional `conversation_id`, UUID `request_id`) |
| `PUT` | `/api/cart/items/:id` | Auth | Update item quantity (`quantity`, optional `conversation_id`) |
| `DELETE` | `/api/cart/items/:id` & `/api/cart` | Auth | Remove single item or clear cart |
| `POST` | `/api/orders/preview` | Auth | Create expiring confirmation preview (`confirmation_id`, address, ETA, warnings, totals) |
| `POST` | `/api/orders` | Auth | Place order with `{ "confirmation_id": "..." }` |
| `GET` | `/api/orders` | Auth | List all orders owned by the user (enriched with `restaurant_name`, `items`, `current_price`, `history`) |
| `GET` | `/api/orders/:id` | Auth | Order details (404 if missing or owned by another user) |
| `POST` | `/api/orders/:id/cancel` | Auth | Cancel order if not `DELIVERED` or `CANCELLED` |
| `GET` | `/api/orders/:id/events` | Auth | Server-Sent Events stream pushing order state every 3 s |
| `POST` | `/api/agent/message` | Auth | Process natural-language message (`message`, optional `conversation_id`, `request_id`) |
| `POST` | `/api/agent/add-option` | Auth | Add dish from active recommendation list (`dish_id`, optional `conversation_id`, `request_id`) |
| `POST` | `/api/agent/restaurant-menu` | Auth | Show menu options for a restaurant in current results |
| `POST` | `/api/agent/confirm` | Auth | Confirm pending chat order preview |
| `POST` | `/api/agent/reset` | Auth | Start a new conversation (restores saved profile default budget) |

**Example — Issue Evaluation Token:**

```powershell
curl.exe -X POST "http://localhost:4000/api/eval/token" `
  -H "Content-Type: application/json" `
  -d "{\"diet\":\"veg\",\"allergens\":[\"peanut\"],\"city\":\"Bengaluru\"}"
```

---

## 14. Running the MCP Server

- **Recommended (mounted with backend):** `npm run dev` or `npm run start -w backend` serves both REST and Streamable HTTP MCP on `http://localhost:4000/mcp` using the same in-process database connection.
- **Standalone process:** `npm run dev -w mcp-server` or `npm run start -w mcp-server` serves `/mcp` on `MCP_PORT` (`4001`).

Connect with MCP Inspector, Claude Desktop, or Cursor using:
- **Transport:** Streamable HTTP (`http://localhost:4000/mcp`)
- **Headers:** `Authorization: Bearer <token>` and `Accept: application/json, text/event-stream`

*Note:* MCP Inspector v2.13.0 successfully connects and invokes tools (`view_cart` verified), though it emits non-fatal portability warnings for nullable JSON Schema `type` arrays (`["number","null"]`).

---

## 15. Deployment

> **Status: Not deployed yet.** No live Render, Vercel, or public MCP URLs exist. The repository is published at <https://github.com/KodaliPavani/Twiggy-Genie-Build>, but cloud-provider services have not been provisioned.

| Service | Planned Host | Live URL |
|---|---|---|
| Frontend | Vercel (static Vite) | Not deployed |
| Commerce API & MCP | Render Web Service (single instance) | Not deployed (`/mcp` on API origin) |
| Database | SQLite on Render Persistent Disk (`/var/data/twiggy.db`) | Not deployed |

### Render Backend + MCP Configuration
- **Root directory:** Repository root | **Instances:** `1` (required for SQLite disk)
- **Build command:** `npm ci && npm run build`
- **Start command:** `npm run db:seed && npm run start --workspace backend`
- **Health check:** `/api/health` | **Persistent disk mount:** `/var/data` (`DATABASE_PATH=/var/data/twiggy.db`)
- **Required env vars:** `NODE_ENV=production`, `DATABASE_PATH`, `FRONTEND_URL` (exact Vercel HTTPS origin), `JWT_SECRET` (≥ 32 chars), plus optional `DELIVERY_RADIUS_KM`, `TRAVEL_SPEED_KMH`, `CONFIRMATION_TTL_MINUTES`, `GEMINI_API_KEY`, `GEMINI_MODEL`. Leave `PORT` to Render and omit `MCP_PORT` so only one process serves REST + MCP.
- *Limitation:* Render persistent disks require a paid plan and support single-instance services only (no horizontal scaling).

### Vercel Frontend Configuration
- **Root directory:** Repository root | **Install:** `npm ci`
- **Build command:** `npm run build --workspace frontend` | **Output directory:** `frontend/dist`
- **Env var:** `VITE_API_URL=https://<render-service>.onrender.com` (public URL only—never secrets).

### Post-Deployment Verification Checklist
1. `GET <API_BASE_URL>/api/health` → HTTP 200 `{"ok":true}`.
2. Confirm DB counts: 120 restaurants (`R001`–`R120`), 3,000 dishes (`D0001`–`D3000`).
3. Register, update profile, reload over HTTPS (verify `HttpOnly`, `Secure`, `SameSite=None` cookie persistence).
4. Run full discovery → cart → preview → confirm → track → cancel flow on the public frontend.
5. Connect MCP Inspector to `https://<API_BASE_URL>/mcp` with a fresh eval bearer token and test all 8 tools.
6. Restart the Render service and confirm profile/order persistence and dataset counts.
7. Confirm production JSON logs contain no secrets, request bodies, or bearer tokens.

### Backup & Recovery
- Seed upserts run on startup without deleting user/order tables.
- Before schema or dataset changes, stop the service and copy `/var/data/twiggy.db` to encrypted off-disk storage. Render retains daily persistent-disk snapshots for 7 days (restoring reverts the entire disk). To migrate beyond single-instance hosting, replace SQLite with managed PostgreSQL.

---

## 16. Project Directory Structure

```text
twiggy_genie_v1/
├── README.md                 # Project overview, journey, results, setup & deployment
├── ARCHITECTURE.md           # Technical architecture, schema, flows & Mermaid diagrams
├── .env.example              # Environment variable template
├── package.json              # Monorepo workspaces and root scripts
├── dataset/                  # 120 restaurants, 3,000 dishes (JSON/CSV) & 40 intents
├── backend/
│   ├── src/app.ts            # Express REST & agent routes + CORS/cookie setup
│   ├── src/server.ts         # Server entrypoint + 15 s order lifecycle simulator
│   ├── src/mcp.ts            # Streamable HTTP MCP server (8 Zod-typed tools)
│   ├── src/middleware/auth.ts# Bearer & cookie session validation + Origin CSRF guard
│   ├── src/data/db.ts        # SQLite schema, migrations & shared DB resolver
│   ├── src/services/         # agent.ts, auth.ts, commerce.ts, conversation.ts, intent.ts
│   ├── src/scripts/seed.ts   # Idempotent transactional dataset seeder
│   └── src/*.test.ts         # app, auth, commerce, intent, and MCP test suites
├── mcp-server/
│   └── src/index.ts          # Optional standalone MCP server entrypoint
├── frontend/
│   └── src/                  # App.tsx, OrdersView.tsx, ProfileView.tsx, AuthView.tsx, api.ts, CSS
└── evals/
    ├── run-evals.ts          # M6 automated HTTP intent evaluator
    └── reports/              # Generated eval-results.md & eval-results.json
```

---

## 17. Future Improvements

- **Address Geocoding & Road Routing:** Convert street addresses to exact coordinates and compute real road/traffic ETAs instead of Haversine estimates.
- **Managed PostgreSQL Migration:** Replace single-instance SQLite to enable horizontal scaling and high availability.
- **Live Gemini Evaluation & Cost Telemetry:** Benchmark model-enabled intent extraction and expose token usage so LLM cost is accurately measured.
- **Dataset Expansion:** Add missing staples (e.g., chapathi, roti) and align M6 Intent 5 with an open Pune paneer-biryani fixture or expected no-match response.
- **Seed Pruning & Automated E2E UI Tests:** Optionally prune stale rows on re-seed and add Playwright browser tests for full UI coverage.
- **MCP Schema Portability:** Offer a JSON Schema compatibility option for clients that warn on nullable `type` arrays.

---

## 18. Acknowledgements

Built using the India AI Open Round 2 dataset specification (`dataset/`) and the official [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk). Deployment architecture references [Render persistent disks](https://render.com/docs/disks), [Render web services](https://render.com/docs/web-services), and [Vercel Vite deployments](https://vercel.com/docs/frameworks/frontend/vite).
