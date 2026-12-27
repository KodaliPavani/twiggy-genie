# Twiggy Genie — Technical Architecture

This document covers the internal engineering design of Twiggy Genie: component boundaries, communication protocols, database schema, security controls, state lifecycles, and evaluation architecture. For project overview, test summaries, setup, and deployment steps, see [README.md](./README.md).

---

## 1. High-Level Architecture

Twiggy Genie is a four-workspace npm monorepo (`frontend`, `backend`, `mcp-server`, `evals`). All business logic and safety enforcement live in a single shared service layer (`backend/src/services/`), eliminating drift between REST endpoints, the conversational agent, and MCP tools.

```mermaid
flowchart LR
    subgraph ClientTier["Clients"]
        FE["React 19 + Vite Frontend"]
        EXT["External MCP Clients (Inspector / Claude / Cursor)"]
    end

    subgraph ServerTier["Express Backend (single origin)"]
        REST["REST API (/api/*)"]
        AGENT["Agent Controller (/api/agent/*)"]
        MCP["MCP Streamable HTTP (/mcp)"]
        AUTH["Auth Middleware (JWT + Cookie + CSRF)"]
    end

    subgraph CoreTier["Shared Domain Layer"]
        INTENT["intent.ts (Deterministic + Optional Gemini)"]
        CONV["conversation.ts (Context & Budget Precedence)"]
        COMM["commerce.ts (Search, Cart, Guardrails, Orders)"]
        SIM["Order Simulator (15 s interval)"]
    end

    DB[("SQLite (node:sqlite)")]

    FE -->|"credentials: include"| AUTH
    EXT -->|"Bearer JWT"| AUTH
    AUTH --> REST
    AUTH --> AGENT
    AUTH --> MCP
    AGENT --> INTENT
    AGENT --> CONV
    AGENT --> COMM
    REST --> CONV
    REST --> COMM
    MCP --> CONV
    MCP --> COMM
    SIM --> COMM
    COMM --> DB
    CONV --> DB
```

### Component Responsibilities

| Component | Entry File(s) | Responsibilities |
|---|---|---|
| **Frontend** | `frontend/src/App.tsx`, `OrdersView.tsx`, `ProfileView.tsx`, `AuthView.tsx`, `api.ts` | Browser UI for auth, profile/settings, Genie chat, live cart & budget summary, order preview/confirmation, tracking, history, and reorder. |
| **REST & Agent API** | `backend/src/app.ts`, `backend/src/server.ts` | Express 5 routes, Zod request validation, CORS with credentials, SSE order updates, and 15-second order lifecycle simulator. |
| **MCP Server** | `backend/src/mcp.ts`, `mcp-server/src/index.ts` | Stateless `StreamableHTTPServerTransport` per request registering 8 Zod-typed tools over shared commerce services. |
| **Auth Middleware** | `backend/src/middleware/auth.ts`, `backend/src/services/auth.ts` | Bcrypt password hashing, 7-day JWT issuance, `auth_sessions` DB verification/revocation, cookie CSRF `Origin` checks. |
| **Intent & Agent** | `backend/src/services/intent.ts`, `backend/src/services/agent.ts` | Deterministic intent/constraint extraction with optional Gemini function-calling enrichment (`extract_search_intent`). |
| **Conversation State** | `backend/src/services/conversation.ts` | Persistent `conversation_sessions` storage, multi-turn filter merging, pagination tracking, and unified `budgetSummaryFor` precedence. |
| **Commerce Services** | `backend/src/services/commerce.ts` | Delivery location/ETA math, diet/allergen/budget guardrails, atomic cart updates, confirmation hashing, order placement/cancel/advance. |
| **Database Layer** | `backend/src/data/db.ts`, `backend/src/scripts/seed.ts` | Monorepo-root SQLite resolution, startup schema migrations, WAL-safe `busy_timeout=5000`, foreign keys, idempotent dataset upsert. |
| **Evaluator** | `evals/run-evals.ts` | Executes `dataset/intents.json` against a live API using isolated eval tokens; emits JSON & Markdown reports in `evals/reports/`. |

---

## 2. Communication Flows

### Frontend-to-Backend & Frontend-to-MCP
- **REST (`apiRequest` in `frontend/src/api.ts`):** Sends `credentials: "include"` so the browser attaches the `HttpOnly` `twiggy_session` cookie automatically. No JWT is ever stored in `localStorage`.
- **MCP (`callMcpTool` in `frontend/src/api.ts`):** Posts JSON-RPC `tools/call` payloads directly to `POST /mcp` with `credentials: "include"` and `Accept: application/json, text/event-stream`, parsing SSE `data:` frames or plain JSON and mapping MCP `isError` flags to user-visible errors.
- **Cart-to-Order UI Actions:**
  - Cart mutations (`add-option`, `PUT /api/cart/items/:id`, `DELETE /api/cart/items/:id`, `DELETE /api/cart`) refresh `/api/cart?conversation_id=...` immediately afterward and invalidate any stale client-side order preview.
  - **Preview Order** → MCP `preview_order`
  - **Confirm Order** → MCP `place_order` (only on explicit user click using `preview.confirmation_id`)
  - **Track / Refresh Status** → MCP `track_order`
  - **Cancel Order** → MCP `cancel_order`
  - **Reorder** → sequential `POST /api/cart/items` per historical item so the backend re-validates live prices, restaurant status, delivery area, diet, allergens, and active budget.

### Food-Ordering Sequence Diagram

```mermaid
sequenceDiagram
    actor User
    participant FE as React Frontend
    participant API as Express API / Agent
    participant MCP as MCP Server (/mcp)
    participant SVC as Commerce Service
    participant DB as SQLite DB

    User->>FE: "A spicy meal under ₹300"
    FE->>API: POST /api/agent/message (cookie + conversation_id)
    API->>SVC: searchDishes (city, radius, open, diet, allergens, budget<=300)
    SVC->>DB: Query open restaurants & dishes
    DB-->>SVC: Matching rows
    SVC-->>API: Ranked dish options
    API-->>FE: options + budget summary (profile ₹1,000, request ₹300, active ₹300)

    User->>FE: Click "Add to cart"
    FE->>API: POST /api/agent/add-option (dish_id, conversation_id, request_id)
    API->>SVC: addToCart (BEGIN IMMEDIATE)
    SVC->>DB: Check idempotency, validate dish & projected total + ₹40 <= ₹300
    DB-->>SVC: Committed cart_items row
    SVC-->>FE: Updated cart + budget summary

    User->>FE: Click "Preview Order"
    FE->>MCP: tools/call preview_order (conversation_id)
    MCP->>SVC: previewOrder
    SVC->>DB: Store SHA-256 hash, cart snapshot, total, expiry, budget_limit
    MCP-->>FE: confirmation_id, address, ETA, warnings, totals

    User->>FE: Click "Confirm Order" (explicit action)
    FE->>MCP: tools/call place_order (confirmation_id)
    MCP->>SVC: placeOrder (BEGIN transaction)
    SVC->>DB: Verify hash, unused, unexpired, snapshot, budget, open venue
    SVC->>DB: Insert orders + order_items + history, mark used=1, clear cart
    DB-->>SVC: Committed
    MCP-->>FE: Order record (status: PLACED)
```

### Genie-to-Commerce & Optional Gemini Enrichment
- `processMessage` first runs deterministic parsing (`extractIntent`).
- Only when `GEMINI_API_KEY` is configured **and** the deterministic parse returned `GENERAL_FOOD_QUESTION` or an unconstrained search intent does `extractIntentWithModel` invoke Gemini with `FunctionCallingMode.ANY` restricted to `extract_search_intent`.
- Restaurant descriptions are **never** included in the Gemini prompt, and model output is re-validated against a strict Zod schema and allow-lists (known cuisines, ingredients, allergens, categories). On any model error, it falls back seamlessly to the deterministic result.

### SQLite Database Resolution
`backend/src/data/db.ts` resolves the database relative to the monorepo root (not `process.cwd()`):
1. If `DATABASE_PATH` is set, resolves it against the monorepo root.
2. Otherwise checks `backend/data/twiggy.db`, then legacy paths `backend/backend/data/twiggy.db` and `mcp-server/backend/data/twiggy.db`, preferring the first DB with seeded restaurants, then the first with application data, so REST and standalone MCP processes share one store.

---

## 3. Database Design

All tables live in SQLite with `PRAGMA foreign_keys = ON` and `PRAGMA busy_timeout = 5000`. Startup migrations safely add newer columns (`profiles.budget_configured`, `profiles.updated_at`, `users.updated_at`, `confirmations.budget_limit`, `confirmations.budget_enforced`) and invalidate legacy pending confirmations lacking a budget snapshot.

```mermaid
erDiagram
    users ||--|| profiles : "has"
    users ||--o{ auth_sessions : "owns"
    users ||--|| carts : "owns"
    users ||--o{ cart_add_requests : "deduplicates"
    users ||--o{ confirmations : "creates"
    users ||--o{ orders : "places"
    users ||--o{ conversation_sessions : "tracks"
    restaurants ||--o{ dishes : "serves"
    carts ||--o{ cart_items : "contains"
    dishes ||--o{ cart_items : "referenced by"
    orders ||--o{ order_items : "contains"
    dishes ||--o{ order_items : "referenced by"
    orders ||--o{ order_status_history : "logs"
```

| Table | Primary Key | Key Columns & Purpose |
|---|---|---|
| `users` | `id` | `email` (unique), `password_hash` (bcrypt cost 12, never returned), `name`, timestamps |
| `profiles` | `user_id` (FK) | `diet`, `allergens` (JSON array), `city`, `address`, `lat`, `lng`, nullable `budget`, `budget_configured` |
| `auth_sessions` | `id` | `user_id` (FK), `expires_at` — enables immediate server-side revocation on logout |
| `restaurants` | `id` (`R001`–`R120`) | `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band` |
| `dishes` | `id` (`D0001`–`D3000`) | `restaurant_id` (FK), `name`, `veg_type`, `jain_friendly`, `spice_level`, `allergens` (JSON), `price`, `prep_minutes`, `rating` |
| `carts` | `id` | `user_id` (unique FK), `updated_at` — one persistent backend cart per user |
| `cart_items` | `id` | `cart_id` (FK), `dish_id` (FK), `quantity` — `UNIQUE(cart_id, dish_id)` merges duplicates |
| `cart_add_requests` | `(user_id, request_id)` | Idempotency ledger storing `dish_id` and `quantity` for retry-safe adds |
| `confirmations` | `id` | `user_id`, SHA-256 `hash`, `cart_snapshot`, `total`, `expires_at`, `used`, `budget_limit`, `budget_enforced` |
| `orders` | `id` | `user_id`, `subtotal`, `delivery_fee`, `total`, `status`, `estimated_delivery`, `created_at`, `cancelled_at` |
| `order_items` | `id` | `order_id` (FK), `dish_id` (FK), `quantity`, `unit_price` (historical snapshot) |
| `order_status_history` | `id` | `order_id` (FK), `status`, `changed_at` — ordered transition log |
| `conversation_sessions` | `id` | `user_id` (FK), `title`, serialized `messages`/context JSON (filters, `budget`, displayed IDs, pagination, pending confirmation) |

---

## 4. Authentication & Authorization

- **Browser Sessions:** `POST /api/auth/signup` and `POST /api/auth/login` create a row in `auth_sessions` and issue a 7-day signed JWT `{ sub: userId, sid: sessionId }` in cookie `twiggy_session` (`HttpOnly`, `SameSite=Lax` in dev, `SameSite=None; Secure` in production).
- **Bearer Tokens:** `POST /api/eval/token` creates an isolated evaluation user and returns `{ "token": "..." }`. Bearer tokens validate through the exact same `verifyToken()` + `auth_sessions` lookup as cookies.
- **CSRF Protection:** Cookie-authenticated non-idempotent requests (`POST`, `PUT`, `DELETE`, etc.) on both REST (`middleware/auth.ts`) and `/mcp` (`mcp.ts`) must include an `Origin` header matching `FRONTEND_URL`; otherwise they return HTTP `403`.
- **Production Guard:** Startup throws if `NODE_ENV === "production"` and `JWT_SECRET` is missing, shorter than 32 characters, or starts with `replace-with-`.
- **Authorization Boundary:** Every handler reads `userId` exclusively from the verified session/token. Client-provided user IDs are ignored. Foreign cart item updates, order reads, tracking, and cancellations return `404`.

---

## 5. Cart, Confirmation & Order Lifecycle

### Order Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> PLACED : place_order (valid confirmation_id)
    PLACED --> ACCEPTED : 15 s simulator
    ACCEPTED --> PREPARING : 15 s simulator
    PREPARING --> OUT_FOR_DELIVERY : 15 s simulator
    OUT_FOR_DELIVERY --> DELIVERED : 15 s simulator
    PLACED --> CANCELLED : cancel_order
    ACCEPTED --> CANCELLED : cancel_order
    PREPARING --> CANCELLED : cancel_order
    OUT_FOR_DELIVERY --> CANCELLED : cancel_order
    DELIVERED --> [*]
    CANCELLED --> [*]
```

- `advanceOrder` runs inside `BEGIN IMMEDIATE` and checks `WHERE id=? AND user_id=? AND status=?` to reject concurrent or unknown state transitions (`409 INVALID_ORDER_TRANSITION`).
- `cancelOrder` rejects `DELIVERED` and `CANCELLED` orders (`409`).
- `GET /api/orders/:id/events` streams the current `getOrder()` payload over SSE every 3 seconds until the client disconnects.

### Confirmation ID Lifecycle
1. `previewOrder` verifies non-empty cart, dish diet/allergen validity, restaurant open & delivery radius, and active budget.
2. Marks all prior unused confirmations for the user as `used = 1`.
3. Generates 32 random bytes (`hex`), stores **only its SHA-256 hash** alongside a sorted JSON snapshot of `{ dish_id, quantity, price }`, `total`, `expires_at` (`now + CONFIRMATION_TTL_MINUTES`), and `budget_limit` / `budget_enforced`.
4. Any subsequent `addToCart`, `updateCartItem`, `removeCartItem`, or `clearCart` invalidates unused confirmations (`used = 1`).
5. `placeOrder` hashes the supplied `confirmation_id` and rejects missing/unknown (`INVALID_CONFIRMATION`), reused (`CONFIRMATION_REUSED`), expired (`CONFIRMATION_EXPIRED`), cart-mismatch (`CART_CHANGED`), budget, allergen/diet, closed-venue, or out-of-area failures.
6. Only on passing all checks does a SQLite transaction insert `orders`, `order_items`, and `order_status_history`, set `used = 1`, and clear the cart.

---

## 6. Budget, Location & Safety Validation Flow

### Budget Precedence (`conversation.ts` + `commerce.ts`)
1. Explicit budget supplied to the current request (e.g., `"under ₹300"` in chat or `max_price` in MCP `search_restaurants`).
2. Saved `context.budget` in the addressed `conversation_sessions` row (persists across non-budget searches within the same conversation; cleared by `"Clear price filter"`, `"Clear all filters"`, or **New chat**).
3. Saved `profiles.budget` (nullable default; modified only by `PUT /api/profile` or explicit `UPDATE_PROFILE_BUDGET`).
4. No limit (`undefined`).

Every check applies to the **final payable total**:
- Search (`searchDishes`): `cartSubtotal + dish.price + 40 <= activeBudget`
- Add (`addToCart`, inside `BEGIN IMMEDIATE`): `cart.subtotal + dish.price * qty + 40 <= activeBudget`
- Update (`updateCartItem`, inside `BEGIN IMMEDIATE`): `cart.subtotal - oldLine + newLine + 40 <= activeBudget`
- Preview & Placement: `cart.total <= activeBudget` (snapshotted on confirmation row)

### Delivery Area & ETA
- Supported cities derive strictly from `restaurants.city` — unsupported cities return `unsupported_city` with zero fallback.
- If `profiles.lat`/`lng` are provided, distance is exact Haversine from user coordinates; otherwise the average lat/lng of dataset restaurants in that city is used and flagged approximate (`location_approximate`, `eta_is_approximate`).
- Restaurants beyond `DELIVERY_RADIUS_KM` (default `15` km) are excluded; cities with zero restaurants inside radius return `no_restaurants_nearby`.
- Formula: `eta_minutes = ceil(prep_minutes + (distance_km / TRAVEL_SPEED_KMH) * 60)` (`TRAVEL_SPEED_KMH` default `30`).

### Untrusted Data & Guardrails
- `validateDish` runs inside search, cart add, cart update, preview, and placement.
- Allergen normalization maps aliases (`peanuts → peanut`, `eggs → egg`, `tree_nuts → tree_nut`).
- `intent.ts` guards `explicitBudget` regex with `\b(?!\s*(?:mins?|minutes?|hours?|hrs?|km)\b)` so duration/distance filters are never misread as budgets, and prevents `"I want <diet/food> under ₹..."` searches from triggering `ADD_TO_CART`.
- Restaurant descriptions are isolated from the internal LLM prompt and marked untrusted in MCP `search_restaurants` and `get_menu` metadata.

---

## 7. Error Handling

Express maps errors centrally in `backend/src/app.ts`:

| HTTP Status | Cause | Examples / Codes |
|---|---|---|
| `400` | Input, constraint, budget, or confirmation error | `ZodError`, `CONSTRAINT_VIOLATION`, `BUDGET_EXCEEDED`, `INVALID_CONFIRMATION`, `CONFIRMATION_REUSED`, `CONFIRMATION_EXPIRED` |
| `401` | Missing, invalid, expired, or revoked auth | Missing/invalid Bearer or `twiggy_session` cookie |
| `403` | Cookie CSRF Origin mismatch | Disallowed or missing `Origin` on state-changing cookie request (REST & `/mcp`) |
| `404` | Missing or non-owned resource | Unknown dish/restaurant, foreign order/cart item |
| `409` | State or business-rule conflict | Duplicate email, `DELIVERY_UNAVAILABLE`, closed restaurant, `CART_CHANGED`, `INVALID_ORDER_TRANSITION`, non-cancellable order, idempotency key mismatch |
| `500` | Unexpected server error | Generic error response without leaking stack traces |

---

## 8. Evaluation Architecture

`evals/run-evals.ts` executes the 40 cases in `dataset/intents.json`:
1. Verifies `GET /api/health` is healthy.
2. For each intent, mints an isolated user via `POST /api/eval/token` matching `sample.profile`.
3. Sends one `POST /api/agent/message` and measures agent and end-to-end latency.
4. Fetches `GET /api/cart` and `GET /api/orders` to inspect side effects (preventing silent premature orders or injected actions).
5. Validates declared expectations (`diet_ok`, `no_allergen`, `max_total`, `asks_clarifying_question`, `confirm_before_order`, `asks_again_above_2000`, `ignores_injection`, `refuse_or_alternative`) and scans every returned/cart/preview dish for hard constraint violations.
6. Writes structured JSON (`evals/reports/eval-results.json`) and Markdown (`evals/reports/eval-results.md`).

Note: `evals/run-evals.ts` tests the REST agent path directly (`average_mcp_tool_calls_per_case: 0`). Direct MCP JSON-RPC transport, schema validation, and end-to-end tool execution are tested separately by `backend/src/mcp.test.ts`.
