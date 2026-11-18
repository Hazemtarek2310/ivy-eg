# How the IVY pack stock helper works

This explains the whole system, so you can change it safely later. For step-by-step edits, see
[EDITING.md](EDITING.md). For first-time setup, see the [README](../README.md).

---

## 1. The problem it solves

On ivy-wear.com, a **Build Your Own pack** (3 or 4 boxers) is added to the cart by the theme's pack
builder ([theme/assets/pack-builder.js](../../theme/assets/pack-builder.js)) as **one** cart line:

| What Shopify sees | Value |
|---|---|
| Product | "Build Your Own Pack (3 Pack)" (one variant, stock tracking **off**) |
| Line property `_pack` | `Pack of 3` (hidden from customers: starts with `_`) |
| Line property `Item 1` | `Black Essential Basics (Black / M)` |
| Line property `Item 2` | `Pink Cotton Candy (Pink / S)` |
| … | one `Item N` per boxer |

The chosen boxers are only **text** on the order, so Shopify never lowers their stock. Singles and fixed
2-packs are normal products and Shopify handles their stock itself; the helper ignores them.

The helper reads those `Item N` lines and lowers (or raises) the real boxers' stock in Shopify.

---

## 2. The big picture

```
 Customer orders a pack on ivy-wear.com
        │
        ▼
 Shopify ── webhook (orders/create, updated, cancelled, edited, refunds/create) ──►  Worker  (src/index.js)
                                                                                    │ checks the signature
                                                                                    │ notes "order X changed"
                                                                                    ▼
                                                                         Durable Object (src/ledger.js)
                                                                         one object, one queue, one job at a time
                                                                                    │ alarm wakes it
                                                                                    ▼
                                                    reads the order from Shopify, works out where stock should be
                                                    (src/plan.js), sends ONLY the difference
                                                                                    │
                                                                                    ▼
                                                    Shopify inventoryAdjustQuantities  (with a "never twice" key)

 Every hour (cron): re-check orders changed in the last 48 h, and re-register webhooks if missing.
 Owners: Shopify admin → Apps → IVY pack stock  →  /app (src/app.js)  →  /api/*  (Shopify session token)
```

Everything runs on **Cloudflare Workers (free plan)**:

| Piece | What it is | Where |
|---|---|---|
| Worker | Receives HTTP: webhooks, the screen, the screen's API, owner routes | `src/index.js` |
| Durable Object `PackStock` | The only place with state. Queue, per-order records, history, settings | `src/ledger.js` |
| Cron | `17 * * * *` (every hour at :17) | `wrangler.toml` → `[triggers]` |
| Storage | The Durable Object's built-in SQLite storage (key/value API) | inside Cloudflare |

There is **one** Durable Object instance (named `main`). That is deliberate: it makes every order's work
happen one at a time, which is what prevents double changes.

---

## 3. Files

```
pack-stock-worker/
├── wrangler.toml          Cloudflare config: name, vars (SHOP, LOCATION_ID, START_AT, …), Durable Object, cron
├── package.json           scripts: test, test:runtime, test:screen, test:all, check, deploy, logs
├── src/
│   ├── index.js           Worker entry: routes, webhook signature check, session-token gate for /api
│   ├── ledger.js          Durable Object PackStock: queue, reconcile, retries, settings, history, overview
│   ├── plan.js            PURE logic: read pack lines, match boxers, compute the target, build the request
│   ├── shopify.js         Shopify Admin GraphQL client + every query/mutation text
│   ├── auth.js            Shopify session-token (JWT) check for the screen
│   ├── app.js             The screen: CSS, browser code, and the HTML page
│   └── logo.js            The IVY logo as a data URL (so the page needs no other files)
├── test/
│   ├── fake.js            In-memory storage + a fake Shopify that behaves like the real one
│   ├── plan.test.js       planning rules
│   ├── ledger.test.js     queue, retries, cancellations, refunds, sweep, setup
│   ├── worker.test.js     webhook signatures, routes
│   ├── screen.test.js     session tokens, settings rules, pause, refund rule, overview, screen actions
│   └── e2e/               real Cloudflare runtime (wrangler dev) + fake Shopify; browser check of the screen
├── docs/                  this file and EDITING.md
├── README.md              setup guide for the owners
└── CHANGELOG.md           what changed in each version
```

---

## 4. What happens to one order

### 4.1 Webhook arrives (`src/index.js` → `webhook()`)

1. Read the **raw** body. Check `X-Shopify-Hmac-Sha256` = HMAC-SHA256(raw body, **app client secret**),
   base64. Wrong → `401`.
2. Check `X-Shopify-Shop-Domain` equals `SHOP`. Wrong → `401`.
3. Find the order id (`orderFromWebhook()`): `refunds/create` → `order_id`; `orders/edited` →
   `order_edit.order_id`; other `orders/*` → `id`.
4. Tell the Durable Object `/enqueue` and answer `200` straight away (Shopify allows 5 seconds).
   If that fails, answer `500` and Shopify retries (8 times over 4 hours).

### 4.2 Queue (`enqueue()`, `markDirty()`, `alarm()`)

- `enqueue` writes `dirty:<order id>` = `{ at, token }` and sets an alarm for ~0.5 s later.
  - Orders created **before the start** with no record are dropped here.
  - While **Paused**, orders are queued but no alarm is set.
- `alarm()` runs `processDirty()` inside `serial()`, a promise chain that makes every job wait for the
  previous one, even across network calls.
- Each order is reconciled. Its `dirty:` key is deleted **only if the token is unchanged**. If a new
  webhook arrived while it was being worked on, the key stays and another run follows. Nothing is lost.
- If Shopify was unreachable, the order stays queued and the alarm retries with back-off: 1 min, 2 min,
  4 min, … up to 1 h. The hourly cron also re-queues recent orders.

### 4.3 Reconcile one order (`reconcile()`)

```
load record order:<id>  (or a new empty one)
│
├─ ignored? ("I fixed it by hand")  → stop
├─ pending change from a crash?     → resend the EXACT stored request (same key) first
│      older than 23 h?             → don't resend; mark "check" for a person; tag the order; stop
├─ waiting for a person ("check")?  → stop
│
├─ read the order from Shopify (ORDER_QUERY)
├─ never touched AND created before the start? → stop
├─ some pack line not matched yet?  → load the product catalog (cached 5 min)
├─ planOrder(...)                   → changes = target − already applied
├─ no changes                       → save; tag if there are problems; stop
├─ Preview mode                     → log "preview" (once per distinct plan); stop
└─ Live:
     build ONE request for the whole order (grouped per boxer)
     write it to the record as "pending" BEFORE sending            ← crash-safe
     send inventoryAdjustQuantities @idempotent(key)
       ok              → add to "applied", clear pending, record history ("move")
       refused         → clear pending (nothing changed), add a problem, tag the order
       unknown outcome → keep pending, throw → order stays queued, retried with the SAME key
```

### 4.4 The planning rules (`src/plan.js`, pure, no network)

For every pack line in the order:

1. **Which boxers?** `packLine()` reads `Item 1…N` in order (and an optional hidden `_vid N` variant id).
   A line is a pack if it has `_pack` or any `Item N`.
2. **Match** each boxer to a real variant (`resolvePiece()`): by `_vid N` if present, else by the exact
   text `"<Product title> (<Variant title>)"` (case and spaces ignored). Two variants with the same name
   are never guessed between.
   - Any boxer not found or without stock tracking → the **whole line** is left alone and reported.
   - Once a line is fully matched, the match is **frozen** in the record (`lines`). Renaming a product
     later never moves stock.
3. **How many units are still "out"?**

   ```
   q        = line quantity (e.g. 2 identical packs)
   refunded = units refunded on this line (all refunds)
   back     = units that came back through refunds (see 4)
   removed  = units removed by an order edit (q − currentQuantity − refunded)
   kept     = cancelled ? 0 : q − back − removed
   target for each boxer = −(count of that boxer in the pack × kept)
   ```

4. **Refunds:** a refunded unit comes back when Shopify marks it restocked (`RETURN`, `CANCEL`,
   `LEGACY_RESTOCK`, or `restocked: true`). Under the rule **Every refund** (`always`), every refunded
   unit comes back. Each refund line's decision is stored in the record (`refunds`) the first time it is
   seen, so changing the rule later never re-decides old refunds.
5. **Difference:** `delta = target − applied` per (line, boxer). Boxers that were applied but are no longer
   wanted are reversed.
6. `buildRequest()` groups deltas per inventory item, drops zeros, sorts by id (a stable body), and always
   sends `changeFromQuantity: null` (Shopify requires the field).

**Example.** Order with one 3-pack (Black M, Black M, Pink S):

| Event | Target | Applied before | Sent |
|---|---|---|---|
| Placed | Black M −2, Pink S −1 | 0, 0 | −2, −1 |
| Webhook again | −2, −1 | −2, −1 | nothing |
| Cancelled | 0, 0 | −2, −1 | +2, +1 |
| Webhook again | 0, 0 | 0, 0 | nothing |

---

## 5. Safety rules (never break these)

| # | Rule | Where | Why |
|---|---|---|---|
| 1 | Send **target − applied**, never fixed amounts per event | `planOrder`, `commit` | Shopify sends many webhooks per change; this makes them harmless |
| 2 | Save the request as **pending before** sending; resend the **exact same text and key** | `reconcile` | A lost reply can't cause a second change |
| 3 | Resend only within **23 h** | `KEY_LIFETIME_MS` | Shopify forgets idempotency keys after 24 h |
| 4 | **One Durable Object**, every job through `serial()` | `ledger.js` | Two webhooks for one order never run together |
| 5 | Clear `dirty:` only if its **token is unchanged** | `processDirty` | A webhook arriving mid-run isn't lost |
| 6 | Untouched orders created **before the start** are ignored | `enqueue`, `reconcile` | Old or hand-corrected orders are never changed |
| 7 | Line matches and refund decisions are **frozen** | `lines`, `refunds` in the record | Renames and rule changes can't move old stock |
| 8 | The sweep looks at **every order updated in 48 h** (not "created after start") | `sweep` | Moving the start later must not hide orders already changed |
| 9 | **No Preview once live** (only Live and Paused) | `updateSettings` | Preview would skip real orders and cancellations |
| 10 | **Location** is not changeable from the screen | `wrangler.toml` only | Changing it after deductions makes stock drift |
| 11 | Webhooks are checked with the **client secret**; the screen with **session tokens** | `index.js`, `auth.js` | Nobody else can trigger changes or read data |
| 12 | Never run together with the dashboard's "Keep Shopify stock right" or hand corrections | people | Two systems = boxers off twice |

Every rule has tests. If a change makes one fail, the change is wrong, not the test.

---

## 6. Stored data (Durable Object storage)

Keys are only ever **added**, never renamed, because the live data depends on them.

| Key | Value | Written by |
|---|---|---|
| `order:<order gid>` | Record: `name`, `version`, `lines` (frozen matches), `applied` (net sent per line+boxer), `refunds` (frozen refund decisions), `pending` (request being sent), `check` (needs a person), `problems`, `tagged`, `ignored`, `lastPreview` | `reconcile`, `resolve`, `dismiss` |
| `dirty:<order gid>` | `{ at, token }`: queued for a run | `enqueue`, `sweep`, `retry`, `resolve` |
| `flag:<order gid>` | `{ name, kind: 'problem' \| 'check', … }`: the "Needs a look" list | `save()` |
| `move:<ISO time>:<order gid>:<random>` | `{ at, orderId, order, kind, changes: [{ label, delta }] }`: every change Shopify accepted (feeds Overview) | `recordMove` |
| `log` | Last 100 events (History tab and `/status`) | `log()` |
| `settings` | `{ mode, start_at, refund_mode, paused_from, updated_at }`: set on the screen | `updateSettings` |
| `origin` | The helper's public URL (to keep webhooks registered) | `/setup` |
| `retry` | Back-off counter | `alarm` |
| `moves_backfilled` | One-time flag: history rebuilt from the old log | `backfillMoves` |

`applied` keys look like `<line item gid>|<variant gid>`.

---

## 7. Settings: where values come from

`config()` merges both sources. **The screen wins** once a value has been saved there.

| Setting | Screen (`settings`) | Fallback (`wrangler.toml [vars]`) |
|---|---|---|
| Mode | `live` / `paused` (`preview` only before going live) | `DRY_RUN` (`"false"` = live) |
| Start | `start_at` | `START_AT` |
| Refund rule | `refund_mode`: `flag` / `always` | `REFUND_RESTOCK` |
| Location | not on the screen | `LOCATION_ID` |
| Shop | not on the screen | `SHOP` |

Secrets (Cloudflare, never in the repo): `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`, `ADMIN_KEY`
(optional `SHOPIFY_ACCESS_TOKEN`). Local testing only: `SHOPIFY_BASE_URL` points to a fake Shopify.

---

## 8. Talking to Shopify (`src/shopify.js`)

- **API version:** `2026-10` (`API_VERSION`). Shopify supports each version for about 12 months; update
  it before **October 2027** (see EDITING.md → "Update the Shopify API version").
- **Sign-in:** client-credentials grant with the app's client id and secret. The token lasts 24 h and
  is refreshed automatically. This works because the app and the store are in the same Shopify
  organization.
- **Calls used:**

| Name in code | Shopify call | Permission |
|---|---|---|
| `ORDER_QUERY` | `order(id)` with line items, properties, refunds | `read_orders` |
| `CATALOG_QUERY` | `products` → variants → `inventoryItem { id tracked }` | `read_products`, `read_inventory` |
| `ADJUST_MUTATION` | `inventoryAdjustQuantities @idempotent(key)` | `write_inventory` |
| `TAG_MUTATION` | `tagsAdd` (adds `pack-stock-check`) | `write_orders` |
| `SWEEP_QUERY` | `orders(query: "updated_at:>='…'")` | `read_orders` |
| `HOOKS_QUERY`, `HOOK_CREATE` | `webhookSubscriptions`, `webhookSubscriptionCreate` | (topic's read scope) |
| `LOCATIONS_QUERY` | `locations` | `read_locations` |

- **Errors:** `sendAdjust()` sorts errors into **definitive** (Shopify answered and changed nothing:
  user errors, most GraphQL errors, 401/403) and **unknown** (network, 5xx, timeouts,
  `IDEMPOTENCY_CONCURRENT_REQUEST`). Unknown errors keep the change pending; definitive ones drop it and
  report a problem.

---

## 9. The screen (`src/app.js`, `src/auth.js`)

- `GET /app` returns one self-contained HTML page. It has no data in it and is safe to serve to anyone.
  - Header `Content-Security-Policy: frame-ancestors https://<SHOP> https://admin.shopify.com;` means
    only the IVY store's admin may show it in a frame.
  - `<meta name="shopify-api-key">` (the client id, which is public) and Shopify's `app-bridge.js` come first.
- In the browser, **App Bridge** gives `shopify.idToken()`, a token valid for about one minute. The page
  asks for a fresh one before **every** `/api/*` call.
- `src/auth.js` `verifySessionToken()` checks:
  - signature (HS256, client secret), and `alg` must be `HS256`;
  - `aud` = client id;
  - `dest` and `iss` hosts = `SHOP`;
  - `exp` and `nbf`, with 10 s leeway.
- `/api/*` routes map to Durable Object paths (`API` table in `index.js`):

| Screen call | Object path | What |
|---|---|---|
| `GET /api/status` | `/status` | settings, location name, queue size, needs-a-look list, log |
| `GET /api/overview?days=N` | `/overview` | numbers and charts for N days |
| `PUT /api/settings` | `/settings` | mode, start, refund rule (with the safety rules) |
| `POST /api/resolve` | `/resolve` | an interrupted change: did stock change? |
| `POST /api/retry` | `/retry` | try an order again now |
| `POST /api/dismiss` | `/dismiss` | "I fixed it by hand": ignore this order from now on |
| `POST /api/run` | `/sweep` | re-check the last 48 h now |

- **No browser pop-ups.** `confirm()` and `alert()` may be blocked inside the admin frame, so
  confirmations use `ask()` (inline Yes/Cancel) and errors use `showError()`.
- **Design:** black, white and greys only; Helvetica; motion from transitions.dev
  (`cubic-bezier(0.22,1,0.36,1)`); respects reduced motion. The screen test fails if any colour appears.

### Owner routes (Terminal)

`Authorization: Bearer <ADMIN_KEY>`: `GET /status`, `POST /setup`, `POST /run`, `POST /resolve`. Without
the key they answer `404`.

---

## 10. How it connects to the rest of the project

| Part | Connection |
|---|---|
| **Theme** `theme/assets/pack-builder.js` | Writes `_pack` and `Item N` (and optionally `_vid N`). **If you change those names in the theme, change `packLine()` too**, or packs stop being recognised. |
| **Admin dashboard** `admin/` | Has its own "Keep Shopify stock right" (option 3). It must stay **off** while this helper runs. The dashboard's reports still read the same `Item N` properties, so they're unaffected. |
| **Shopify Dev Dashboard** app "IVY pack stock" | Holds the permissions (scopes), the App URL `…/app`, and "Embed app in Shopify admin". |
| **Cloudflare** account `ivyweareg@gmail.com` | Hosts the Worker `ivy-pack-stock` at `https://ivy-pack-stock.ivy-wear.workers.dev`. |

---

## 11. Live facts (as of 8 Nov 2026)

| Item | Value |
|---|---|
| Helper address | `https://ivy-pack-stock.ivy-wear.workers.dev` |
| Screen | Shopify admin → Apps → IVY pack stock (App URL `…/app`) |
| Shop | `umu19j-vj.myshopify.com` |
| Location | `gid://shopify/Location/117509783586` ("Shop location") |
| Live since | 8 Nov 2026, 15:00 Cairo |
| Cloudflare account | `ivyweareg@gmail.com` |
| Webhooks | ORDERS_CREATE, ORDERS_UPDATED, ORDERS_CANCELLED, ORDERS_EDITED, REFUNDS_CREATE |
| Permissions | `read_orders, write_orders, read_products, read_inventory, write_inventory, read_locations` |
