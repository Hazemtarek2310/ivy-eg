# Production rounds, automatic product cost, couriers & rates: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each restock round's costs and good pieces set product cost automatically (an average, packs = sum of their
pieces). A Couriers page holds dated prices per governorate and shows shipping profit for each order.

**Architecture:**
- Round maths are pure functions in `server/rounds.js`. Their results are written as dated `product_costs` rows
  (`source='batch'`), so every existing cost reader picks them up.
- Every cost reader moves to one helper, `lineCost`, in `server/costs.js`.
- Courier prices move from the `order_money` settings blob into tables. They are read through one fee function,
  `orderFee`, in `server/couriers.js`, which `ordermoney.js`, shipping profit and the Couriers page all use.

**Tech Stack:** Node 22 ESM, Express 5, Postgres (PGlite locally and in tests), React 19 + Vite. Tests use `node:test` (`npm test`).

**Spec:** `docs/superpowers/specs/2026-12-11-production-rounds-and-couriers-design.md` (sections A–D and F; E is a later plan).

## Global Constraints
- Money is integer piastres. Each stored value is rounded once, half up (`Math.round` on a non-negative exact value).
- Migrations are additive (`016_…`, `017_…`). Never edit an applied one; constraint swaps are done in the new file.
- Nothing dated in a closed month is created, changed or removed. Use `assertOpen` / `assertNotBeforeClose` from
  `server/locks.js`. A recompute that would touch a closed month is refused **whole** (one `db.tx`).
- A missing cost or fee is never counted as 0. It is flagged and counted separately.
- Rounds are received **in one go** (no partial receipts). Courier return fees are unknown until typed.
- UI: black/white/grey, green = profit and red = loss, always with a sign or word. Helvetica, no browser pop-ups, plain words.
- Run every test against the local copy only. No test data goes to live. Never read `.env*`.
- Commit after each task on branch `profit-and-couriers`. Do not push or deploy (owners say "deploy").
- `npm test` stays green after every task. The existing `order-money.test.js` and `bosta.test.js` must pass **unchanged**.

## Review Focus
1. **Shopify stock already includes the new round** (owner restocked in Shopify first). The Receive dialog prefill must
   say so and let the owner lower it. The test pins that `before` is whatever the owner sends, not the prefill (Task 3).
2. **A round whose output product is later deleted or merged in Shopify** (`product_id` set null). The recompute must
   skip it without crashing, and the round page shows "product removed" (Task 3).
3. **A build-your-own pack line with 0 pieces matched** (old orders, renamed pieces). The line is missing cost, not cost 0.
   The Products warning lists it (Task 4).
4. **Order governorate text in Arabic or with "Governorate"/"محافظة" suffixes**, e.g. "محافظة القاهرة", "Cairo Governorate".
   It must match Cairo (Task 5).
5. **Rate edited with an `effective_from` in a closed month.** Refused. Orders already in automatic order money for
   that month keep their fee rows (Task 6).

---

### Task 1: Migration 016: rounds, cost lines, outputs, cost source

**Files:**
- Create: `server/migrations/016_production_rounds.sql`
- Test: `tests/rounds.api.test.js` (migration section)

**Interfaces:**
- Produces these tables and columns:
  - `batches.name text`, `batches.legacy boolean not null default false`.
  - `batch_costs(id serial pk, batch_id int not null references batches on delete cascade, label text not null,
    supplier text, amount bigint not null check (amount >= 0), product_id text references products on delete set null,
    sort int not null default 0)`. `product_id` null means "all outputs".
  - `batch_outputs(id serial pk, batch_id int not null references batches on delete cascade, product_id text references
    products on delete set null, planned int not null check (planned >= 0), good int check (good >= 0),
    before_qty int check (before_qty >= 0), round_cost bigint, new_avg bigint, unique(batch_id, product_id))`.
  - `transactions.batch_cost_id int references batch_costs(id) on delete set null`.
  - `product_costs.source text not null default 'manual' check (source in ('manual','batch','shopify'))`,
    `product_costs.batch_id int references batches(id) on delete set null`.
  - Drop the constraint `product_costs_product_id_effective_from_key` and add a unique index
    `product_costs_day_source` on `(product_id, effective_from, source)`.
  - Rows imported from Shopify (note `'From Shopify cost per item'`) get `source='shopify'`.
- Data migration for each existing batch:
  - `name = coalesce(description, supplier || ' · ' || coalesce(ordered_at, created_at::date))`;
  - one `batch_costs` row: `label 'Factory'`, `supplier = batches.supplier`, `amount = quantity * unit_cost`, all outputs;
  - one `batch_outputs` row: `product_id`, `planned = quantity`. For status `received`, also `good = quantity`;
  - `legacy = (status = 'received')`.
- Update the two `on conflict (product_id, effective_from)` upserts: `routes/commerce.js` ~L283 becomes
  `(product_id, effective_from, source)` with source `'manual'`; `routes/shopify.js` ~L136 the same with `'shopify'`.

- [ ] **Step 1:** Write the test `migration turns an old batch into a round`. It inserts a batch the old way (quantity 100,
  unit_cost 15000, status received) before migration 016 runs: seed via SQL in `before()` after `connect`, then call
  `bootstrap`; or test on a fresh DB through the existing POST and assert the shape. Assert:
  - one cost line, amount 1,500,000;
  - one output, planned 100, good 100;
  - `legacy === true`;
  - no `product_costs` row with `source='batch'`.
- [ ] **Step 2:** Run `node --test tests/rounds.api.test.js`. Expected: FAIL (no table batch_costs).
- [ ] **Step 3:** Write the migration and update the two upserts.
- [ ] **Step 4:** Run `npm test`. Expected: all pass (existing cost tests still upsert fine).
- [ ] **Step 5:** Commit: `Production rounds: tables for cost lines, outputs and cost source`.

### Task 2: Pure round maths (`server/rounds.js`)

**Files:**
- Create: `server/rounds.js`
- Test: `tests/rounds.test.js`

**Interfaces:**
- `roundCosts(lines, outputs) -> { byProduct: Map<product_id, round_cost>, problems: string[] }`
  - lines: `[{ amount, product_id|null }]`; outputs: `[{ product_id, good }]`.
  - Formula (spec A3): `shared/G + own_p/g_p`, computed exactly, one `Math.round`.
  - Problems:
    - a line pointing at a product not in outputs;
    - a product with own lines and `good = 0`;
    - `G = 0`.
- `averageCost({ before, old, received, roundCost }) -> int`: the spec A4 formula. Returns `roundCost` when
  `old == null || before <= 0`. Negative `before` is treated as 0.
- `costChain({ manual, receipts }) -> [{ product_id, effective_from, unit_cost, batch_ids, breakdown }]`
  - `manual`: `[{ product_id, effective_from, unit_cost }]` (source manual/shopify);
  - `receipts`: `[{ batch_id, product_id, date, before, received, roundCost }]`.
  - Per product, it walks receipts in `(date, batch_id)` order and merges same-day receipts into one step (spec A5):
    `before` from the lowest batch_id; received summed; roundCost = Σ(received·roundCost)/Σreceived, unrounded.
  - Each step's `old` is the latest of the previous step result and manual rows with `effective_from <= date`. On the
    same day, a manual row is *before* the step.
  - breakdown = `{ before, old, received, round_cost, batches: [ids] }`.

- [ ] **Step 1:** Write the tests with the spec's numbers:
```js
test('A3 Restock Dec 2026', () => {
  const lines = [3800000, 900000, 1000000, 252000].map((amount) => ({ amount, product_id: null })).concat([{ amount: 148000, product_id: 'black' }]);
  const { byProduct, problems } = roundCosts(lines, [{ product_id: 'black', good: 296 }, { product_id: 'white', good: 200 }]);
  assert.deepEqual(problems, []);
  assert.equal(byProduct.get('black'), 12500); assert.equal(byProduct.get('white'), 12000);
  assert.equal(296 * 12500 + 200 * 12000, 6100000);
});
test('A4 average', () => {
  assert.equal(averageCost({ before: 40, old: 11000, received: 296, roundCost: 12500 }), 12321);
  assert.equal(averageCost({ before: 0, old: 11000, received: 200, roundCost: 12000 }), 12000);
  assert.equal(averageCost({ before: 10, old: null, received: 5, roundCost: 9000 }), 9000);
  assert.equal(averageCost({ before: -7, old: 11000, received: 5, roundCost: 9000 }), 9000);
});
```
  Also add these tests:
  - `own lines with good 0 is a problem`;
  - `same-day receipts merge`: two receipts on 2026-12-15, before 40 @11000, received 100 @12000 and 50 @13000 →
    (40·11000 + 100·12000 + 50·13000)/190 = 2,290,000/190 = 12,052.63 → **12053**;
  - `later step averages from the earlier step`: step 1 → 12321 on 12-15; step 2 on 12-20, before 100, received 100
    @13000 → (100·12321 + 100·13000)/200 = **12660.5 → 12661**;
  - `manual row newer than the last step is the old cost`.
- [ ] **Step 2:** Run `node --test tests/rounds.test.js`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement the three functions.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** Commit: `Production rounds: cost per piece, average and same-day chain`.

### Task 3: Rounds API: lines, outputs, receive, recompute, payments

**Files:**
- Modify: `server/routes/ops.js` (the batches section L170–230); `server/routes/money.js` (accept `batch_cost_id`, ~L335–351).
- Create: `server/roundcost.js` (DB side: `recomputeProductCosts(t, productIds, fromDate)`).
- Test: `tests/rounds.api.test.js`

**Interfaces:**
- Consumes: Task 2 functions; `costAt` from `money.js`; `assertOpen` from `locks.js`.
- Produces endpoints (perms as today: `products:read` / `products:write`; money fields only with `money:read`):
  - `GET /batches`. Each round has `name, status, legacy, outputs[], costs[] (with paid, owed, overpaid per line),
    total_cost, cost_range: [min,max]|null, paid, owed`. Plus `suppliers[]` built from cost lines.
  - `POST /batches` with `{ name, status, ordered_at, expected_at, notes, outputs:[{product_id, planned, sizes?:[{variant_id, quantity}]}], costs:[{label, supplier, amount, product_id?}] }`.
    `sizes` fill `batch_items`.
  - `PATCH /batches/:id` with the same fields. Replacing `costs` or `outputs` on a received round runs the recompute.
  - `GET /batches/:id/receive-preview` → `[{ product_id, title, planned, stock_now, old_cost, prefill_before }]`.
    `prefill_before = max(0, Σ variant inventory)`, or 0 when no variant is tracked.
  - `POST /batches/:id/receive` with `{ received_at, outputs:[{product_id, good, before}], dry?: true }` →
    `{ rows:[{ product_id, round_cost, old, new_avg }], problems }`. `dry` writes nothing (used for the live preview).
  - `POST /batches/:id/unreceive` and `POST /batches/:id/use-for-cost` (legacy rounds: the owner gives `before` per output).
  - `DELETE /batches/:id`: a received, non-legacy round is refused ("Un-receive it first").
- `recomputeProductCosts(t, productIds, fromDate)`:
  1. Deletes `product_costs` rows `source='batch'` for those products with `effective_from >= fromDate`.
  2. Rebuilds them with `costChain` from all received, non-legacy rounds plus manual/shopify rows.
  3. Writes `batch_outputs.round_cost/new_avg`.
  4. Calls `assertOpen` for every date deleted or written. A failure throws, and the caller's `db.tx` rolls back.
  It is also called after `POST /products/:id/costs` and `DELETE /product-costs/:id` (manual edits move later averages).
- `costAt` tie-break: on equal `effective_from`, a `source='batch'` row wins. Change `money.js costAt` so its sort puts
  batch after manual on equal dates. This is a one-line comparator change; existing rows have no batch source, so
  nothing moves.
- Payments: `transactions.batch_cost_id` is accepted only on `kind='expense'`, must belong to `batch_id`, and sets
  `batch_id` when it is missing.

- [ ] **Step 1:** Write these API tests:
  - `create round with lines and outputs, receive → cost rows 12321 / 12000 on 2026-12-15`: Black has a manual cost
    11000 from 2026-11-01, the receive sends before 40;
  - `dry receive writes nothing`;
  - `before is what the owner sends, not the prefill`: Black has variant stock 336, the owner sends 40 → 12321;
  - `late cost line recomputes`: add Transport 4,960.00 for all after receiving → shared per piece 120 + 10 = 130.
    Black = 13000 + 500 = 13500 → avg (40·11000 + 296·13500)/336 = 4,436,000/336 = **13202.38 → 13202**. White **13000**;
  - `editing an earlier round moves a later round's average`;
  - `edit touching a closed month is refused and nothing changed`: close 2026-12 via the existing month-close
    endpoint, PATCH → 400 naming December 2026, `product_costs` unchanged;
  - `unreceive removes the batch rows and restores averages`;
  - `output product removed (product_id null) is skipped`;
  - `part-paid round keeps its full cost`: pay Fabric 10,000.00 → line owed 28,000.00, `total_cost` still 61,000.00;
  - `payments are not in P&L`: inventory category, P&L opex unchanged;
  - `owed per supplier sums lines across rounds`;
  - `same-day manual and batch: batch wins; manual still listed`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement the routes, `roundcost.js`, the `costAt` tie-break and the money.js `batch_cost_id` check.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit: `Production rounds: API, receive with preview, recompute and payments per cost line`.

### Task 4: Packs cost the sum of their pieces (`server/costs.js`)

**Files:**
- Create: `server/costs.js`
- Modify:
  - `server/money.js` (profitAndLoss sales ~L426 and gifts ~L409 branches);
  - `server/creators.js` (creatorTotals L30, missingCostProducts);
  - `server/routes/commerce.js` (loadPnlInputs adds the catalog; order list L175–184; products L222–244; missing-costs L260–269; influencers ~L421);
  - `server/routes/shopify.js` L34–54 (pack current cost).
- Test: `tests/costs.test.js`, plus a consistency test in `tests/rounds.api.test.js`.

**Interfaces:**
- `costContext({ costs, catalog, switchDate }) -> ctx`. `catalog` is the result of `pieces.js catalog()`;
  `switchDate` is the setting `cost_packs_from_pieces_from` (string date or null).
- `lineCost(item, date, ctx) -> { cost: int, units: int, missingUnits: int }`:
  - `units` = net units of the line (quantity − refunded).
  - If `switchDate && date >= switchDate` and the line opens into pieces (`expandPieces([item], …)` returns
    `source !== 'item'`): cost = Σ over pieces of `costAt(piece product, date) × piece units`. A piece with no product or
    no cost adds its units to `missingUnits` and 0 to cost.
  - Otherwise, today's rule: `costAt(item.product_id, date) × units`, or `missingUnits = units` when null.
- `profitAndLoss`, `creatorTotals` and `missingCostProducts` take an optional `ctx`. When it is given they use
  `lineCost`; without it they keep today's behaviour, so pure tests that pass only `costs` are unchanged.
  `cogs_missing_units` / `gifts_missing_units` add `missingUnits`. `missingCostProducts` reports the missing piece's
  product, or the raw piece text when unmatched.
- Setting: `cost_packs_from_pieces_from`. `bootstrap` sets it to `cairoDate()` once if it is absent (an existing DB at
  first run of this version; a fresh test DB gets today's date too).
  - `GET/PUT /settings/cost-switch` (`costs:write`). The PUT accepts `{ date, dry }`; `dry` returns P&L COGS before/after
    for each month from the earlier of the old and new date to today.
  - A non-dry PUT is refused if any month in that span is closed.

- [ ] **Step 1:** Write these tests:
  - `byo pack of 3 = 36642`: costs black 12321, white 12000; line properties Item 1..3 = Black, Black, White;
    date ≥ switch;
  - `before switch the pack's own cost is used`: pack own cost 30000;
  - `fixed pack = components × quantity for the size`;
  - `unmatched piece → missingUnits 1, cost of the other pieces only`;
  - `pack line with 0 pieces matched → missingUnits = pieces, cost 0, listed in missingCostProducts`;
  - `P&L, order list and creator totals agree on one order's cost` (API test: one order, three readers, the same 36642).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement `costs.js`, thread `ctx` through every call site listed above, and add the setting and endpoints.
- [ ] **Step 4:** Run `npm test`. Expected: all pass, including the old P&L and gift tests (which pass no ctx).
- [ ] **Step 5:** Commit: `Packs cost the sum of their pieces from a switch day; one cost helper everywhere`.

### Task 5: Couriers, governorates and the single fee function

**Files:**
- Create:
  - `server/migrations/017_couriers.sql`;
  - `server/governorates.js`;
  - `server/couriers.js`.
- Modify:
  - `server/ordermoney.js` (`plannedRows` uses `orderFee`; `feeFor`/`courierFee` stay exported as thin wrappers for the old tests);
  - `server/integrations/shopify.js` (sync `currentShippingPriceSet` → `orders.shipping_paid`, and `shippingAddress.provinceCode` → `orders.province_code`).
- Test: `tests/couriers.test.js`

**Interfaces:**
- Migration 017:
  - `couriers(id serial pk, name text unique not null, active bool default true, cod_fee_bp int not null default 0, notes text)`;
  - `courier_in_use(id serial pk, courier_id int not null references couriers, from_date date not null unique)`;
  - `courier_rates(id serial pk, courier_id int not null references couriers on delete cascade, gov text not null,
    delivery_fee bigint, return_fee bigint, effective_from date not null, unique(courier_id, gov, effective_from))`.
    `gov` is a key from `governorates.js` or `'other'`;
  - `governorate_aliases(text text pk, gov text not null)`;
  - `orders.shipping_paid bigint`, `orders.province_code text`;
  - seed: Accurate, in use from 2000-01-01, with rates cairo/giza 7500 and alexandria/damietta 12000 from 2000-01-01,
    no return fee. Bosta with `cod_fee_bp` 0, no rates, not in use.
  - The migration then copies the live `settings` value `order_money`:
    - `fees`/`other_fee` override the Accurate rows;
    - `bosta.fees`/`other_fee` become Bosta rates from `bosta.from`;
    - `bosta.cod_fee_bp` is set on Bosta;
    - if `bosta.from` is set, a Bosta `courier_in_use` row is added from that date.
    Done in SQL with `jsonb` functions, or in a one-time JS step in `bootstrap` guarded by a settings flag
    `couriers_migrated`. The builder picks one; the test covers the result.
- `governorates.js` exports `GOVERNORATES: [{ key, en, ar, codes:[…] }]`: all 27, plus Shopify's extra Egypt provinces
  mapped to theirs. `govOf(text, code, aliases) -> key|null`. It matches the code first, then normalised text (lowercase;
  strips "governorate", "محافظة", "ال", punctuation), then aliases.
- `couriers.js`:
  - `loadCourierData(q) -> data` (couriers, in-use, rates, aliases);
  - `courierFor(order, data) -> courier_id|null`: Bosta parcel → statement courier name → in use on the handover date;
  - `orderFee(order, data, { outcome }) -> { fee: int|null, delivery, cod, ret, courier_id, gov, reason }`:
    - outcome `'delivered'` → delivery_fee + `round(cash × cod_fee_bp / 10000)`;
    - outcome `'returned'` → return_fee;
    - the rate is the latest `effective_from <= handover` for (courier, gov), else (courier, 'other');
    - a statement fee for the order, when given in `order.statement_fee`, wins;
    - `fee:null` with reason `'no_rate' | 'no_gov' | 'no_courier'`.
- `plannedRows` keeps its signature. A caller passes the loaded data through `s._courierData`, and when that is absent
  it falls back to the settings fees. This keeps the old pure tests unchanged.

- [ ] **Step 1:** Write these tests:
  - `govOf`: "Cairo", "Cairo Governorate", "القاهرة", "محافظة القاهرة", code "EG-C" → cairo; "Giza" → giza;
    an unknown text → null; alias "Masr el gedida" → cairo;
  - `orderFee`: Accurate Cairo delivered = 7500; Bosta Cairo 6500 at 100 bp on 110500 → 6500 + 1105 = **7605**;
    a rate change on 2026-12-20 applies only to handover ≥ 2026-12-20; returned with no return fee → `fee:null, reason 'no_rate'`;
    a statement fee wins over the rate;
  - `migration copies settings`: set `order_money.fees.cairo = 8000` before bootstrap → the Accurate Cairo rate is 8000.
- [ ] **Step 2:** Run `node --test tests/couriers.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement them, then wire `syncOrderMoney` to load courier data once per run and pass it in.
- [ ] **Step 4:** Run `npm test`. Expected: all pass, and `order-money.test.js` and `bosta.test.js` are **unmodified** (`git diff --stat tests/` shows only new files).
- [ ] **Step 5:** Commit: `Couriers: dated prices per governorate, one fee function, Shopify shipping actually paid`.

### Task 6: Couriers API and shipping profit

**Files:**
- Modify: `server/routes/couriers.js`; `server/couriers.js` (pure `shippingProfit`).
- Test: `tests/couriers.test.js`

**Interfaces:**
- `shippingProfit(order, feeResult, outcome) -> { paid, cost, profit } | { unknown: true }`:
  - `paid = order.shipping_paid ?? order.shipping`;
  - delivered: `paid − fee`;
  - returned: `−fee`, with paid counted as 0;
  - `fee null → unknown`.
- Endpoints (`money:read` to view, `settings:manage` to change):
  - `GET /couriers` → couriers, in-use periods, a rates grid (`[{ gov, en, ar, per courier: { delivery_fee, return_fee, effective_from, history[] } }]`),
    `customers_pay` (the most common `shipping_paid` per gov over the last 60 days of sales), and `unmatched`
    (distinct order governorate texts with `govOf = null`, with order counts).
  - `POST /couriers` `{ name, cod_fee_pct }`; `PATCH /couriers/:id`.
  - `PUT /couriers/:id/rates` `{ gov, delivery_fee, return_fee, effective_from }`. `assertOpen(effective_from)`, then a
    re-run of order money (`syncOrderMoney`) so fees follow.
  - `POST /couriers/:id/in-use` `{ from_date }` (assertOpen).
  - `POST /governorate-aliases` `{ text, gov }`.
  - `GET /couriers/shipping-profit?from&to` → `{ totals: { delivered, paid, cost, profit, unknown_orders, unknown_paid },
    by_gov: [...], orders: [... worst first], with_courier: count, overcharged: [{ order, charged, agreed }] }`.
    It covers sales orders (`sqlSale`) placed in the range, and uses the outcome from `shipmentGroup` with `LATEST_COURIER_JOIN`.
    Overcharge = statement fee − rate fee > 100 piastres.

- [ ] **Step 1:** Write these tests (spec C3):
  - `+30.00` (paid 10500, Accurate Cairo 7500);
  - `+28.95` (Bosta 6500 + 1% of 110500);
  - `−75.00` free shipping;
  - `−75.00` returned with return fee 7500 set;
  - `unknown fee is excluded from totals and counted` (an order with gov "Atlantis": totals exclude it, `unknown_orders 1`);
  - `rate PUT in a closed month is refused`;
  - `overcharge listed when statement says 9000 and rate is 7500`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit: `Couriers: rates API, shipping profit per order and governorate, overcharge check`.

### Task 7: Production rounds UI (Products → Production, Products cost column)

**Files:**
- Modify: `src/pages/Products.jsx` (Production section L1218 on: AddBatch/EditBatch/PayBatch; the cost column and history).
- Create (if Products.jsx grows past ~1,700 lines): `src/pages/ProductsProduction.jsx`, moving the Production section there.

**Interfaces:**
- Consumes the Task 3 endpoints and Task 4 `/settings/cost-switch`.

- [ ] **Step 1:** Rounds list. Columns: name, status, pieces good/planned, total cost, cost per piece range, paid, owed.
  The four top tiles stay, with "owed to suppliers".
- [ ] **Step 2:** Round page (a modal or detail view, following the existing pattern):
  - Outputs, Cost lines (each with **Pay**) and Summary blocks;
  - the summary text follows spec A7 ("Shared 59,520 ÷ 496 pieces = 120.00 each");
  - Pay prefills supplier, owed amount and the inventory category, and sends `batch_cost_id`.
- [ ] **Step 3:** Receive dialog:
  - loads `receive-preview`; fields are good pieces and "already in stock" per product;
  - shows the hint "If you already added this round in Shopify, subtract it";
  - shows a live `dry` preview per product ("Black boxer: 110.00 → 123.21"), debounced 300 ms;
  - shows a one-line note that sales before this day used the older cost;
  - problems from the API are shown inline, and the button is disabled while there are problems.
- [ ] **Step 4:** Legacy rounds: the label "Received before automatic cost" and a "Use for cost" button that opens the same dialog.
- [ ] **Step 5:** Products cost column:
  - the source ("Round · <name>" / "typed" / "from Shopify");
  - a history list with the breakdown sum;
  - a "typed" row replaced by a round on the same day is shown as "replaced by round <name>";
  - a Products → Costs line shows the pack switch day with a change button (a dry before/after table, then save).
- [ ] **Step 6:** Run `npm run build`. Expected: success. Then a manual check on the local copy (`npm run dev`, sample
  data): create the spec's example round and confirm 125.00 / 120.00 and 123.21 on screen.
- [ ] **Step 7:** Commit: `Production rounds: screens, receive preview, pay per line, cost source on products`.

### Task 8: Couriers page, Settings link, automatic-money status

**Files:**
- Create: `src/pages/Couriers.jsx`
- Modify:
  - `src/App.jsx`: sidebar item `{ id: 'couriers', label: 'Couriers & rates', icon: 'truck', perm: 'money:read' }`
    after `courier`, and rename the existing `courier` label to "Shipments & COD";
  - `src/pages/AccountsOrderMoney.jsx` (replace the fee fields and the "Moving to Bosta" price fields with a link to Couriers; keep on/off, accounts and working days);
  - `src/pages/Overview.jsx` (one status line);
  - `server/routes/commerce.js` dashboard payload: add `order_money: { on, from, last_run_at }`, with `last_run_at` from `sync_runs` where integration = 'order_money'. If none are written, add that write in `syncOrderMoney`.

- [ ] **Step 1:** Couriers page:
  - courier cards (add courier, cash-collection %, in use from);
  - the rates grid: rows are governorates (English + Arabic), with delivery/return per courier and "What customers pay";
    a "loss" tag where cost > customers pay;
  - editing asks "From which day?" (default today) and lists the history;
  - an "Unmatched governorates" list with a picker.
- [ ] **Step 2:** Shipping profit section: a range picker like Reports, the tiles from the Task 6 totals ("N orders not
  included: fee unknown" with a link), a by-governorate table, an orders table worst-first, and an overcharges list.
- [ ] **Step 3:** Overview line: "Automatic order money: on since <date> · last run <time>", or "off" with a link.
- [ ] **Step 4:** Run `npm run build`, then a local check that the Cairo sample order shows +30.00.
- [ ] **Step 5:** Commit: `Couriers & rates page, shipping profit, automatic money status on Overview`.

### Task 9: End-to-end scenario and docs

**Files:**
- Modify: `tests/money-scenarios.test.js` (a new `test(...)` at the end, reusing its client and helpers);
  `docs/MONEY_RULES.md` (new section 8d "Production rounds and product cost", 8e "Couriers & rates"; update 8c fee
  source); `docs/OPERATIONS.md` (where rates live, the switch day).
- Spec E amendment: `docs/superpowers/specs/2026-12-01-delivered-profit-design.md`, a short "Amended 2026-12-11" block
  (costs from pieces, fees from `orderFee`, a shipping profit column).

- [ ] **Step 1:** Write the test `round → payments → sales → delivery: every number by hand`:
  1. Create the spec round (Black manual 110.00 from 2026-11-01).
  2. Pay Fabric 10,000 from owner A's pocket and Sewing 10,000 from the bank.
  3. Receive on 2026-12-15 with before 40/0.
  4. Make a Black single order (400.00 + 105.00 shipping, Cairo, COD) and a build-your-own pack of 3 (900.00 + 105.00, Cairo, COD) on 2026-12-20.
  5. Deliver both through a statement / Shopify delivered, with order money on and Accurate.
  Assert, as changes from the values read just before this test (other tests in the file use November):
  - P&L COGS for 2026-12 goes up by 12321 + 36642 = **48963** (489.63);
  - shipping profit of each = **3000**;
  - courier account: +50500 −7500 and +100500 −7500, then the transfers of 43000 and 93000 (spec 8c);
  - partner A's balance moves by 10,000 − 3,333.33 = **+6,666.67** (bank payment moves no partner);
  - P&L opex unchanged by the two payments.
- [ ] **Step 2:** Run it. Expected: PASS (if it fails, fix the code, not the expected numbers, unless the hand sum is wrong).
- [ ] **Step 3:** Write the docs. Every formula gets the worked example from the spec.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit: `Production rounds and couriers: end-to-end scenario and money rules`.

### Task 10: UI check, desktop and phone (spec F)

**Files:**
- Create: `scratchpad` scripts only (puppeteer-core from `../pack-stock-worker/node_modules`, Chrome at `/Applications/Google Chrome.app`), against `http://localhost:5181` with the local sample data.
- Modify: whatever pages and CSS the check finds broken (`src/pages/*.jsx`, `src/styles*.css`).

- [ ] **Step 1:** Script: log in locally, visit every sidebar page and every sub-page in `SUBPAGES`, and open each
  page's main dialogs, at 1440×900 and 390×844. For each, save a screenshot and measure
  `document.documentElement.scrollWidth > innerWidth`, any element cut off by its parent (`scrollWidth > clientWidth`
  on non-scrollers), tap targets < 44 px on phone, and console errors.
- [ ] **Step 2:** Look at every screenshot. Write `docs/ui-check-2026-12.md` as a table (page, size, problem, fix).
- [ ] **Step 3:** Fix each problem. Phone tables follow one pattern: the existing `Table` component gains a stacked
  label/value layout under 640 px, or a horizontal scroller with a visible edge fade. Pick one and use it everywhere.
- [ ] **Step 4:** Re-run the script. Expected: no sideways scroll, no cut-off elements, no console errors. Then save the after screenshots.
- [ ] **Step 5:** Run `npm test` and `npm run build`. Expected: all pass.
- [ ] **Step 6:** Commit: `UI check: desktop and phone fixes across every page`.

### Task 11: Reports & analytics: clearer UI (owners' request 2026-12-11)

**Files:**
- Modify: `src/pages/Reports.jsx` and its tabs (P&L, Monthly P&L, Sales analysis, Delivery times, Sales channels, Cash flow, Month close, Exports); shared chart/stat components in `src/components*` / `src/ui*` as found.

- [ ] **Step 1:** Audit each tab on desktop and phone (Task 10's script). For every chart and table, note what question
  it answers, and whether the answer is visible in 5 seconds. Apply the `dataviz` skill's checks: form, colour by job,
  one axis, legends, direct labels, hover tooltips, table view.
- [ ] **Step 2:** Write `docs/reports-ui-proposal.md`: the top problems with screenshots and the proposed change for each.
  Show it to the owners before building, and wait for their OK on the list.
- [ ] **Step 3:** Build the approved changes. House style is kept: black/white/grey, green = profit and red = loss
  always with a sign.
  - The P&L reads as a waterfall: sales → product cost → delivery → expenses → net.
  - Product cost and shipping profit from this plan show in the P&L and in the new Couriers numbers.
  - The numbers in tiles and tables are unchanged. This is a UI-only task, and a test asserts the same API payload.
- [ ] **Step 4:** Run `npm run build` and `npm test`, then re-run the screenshots (before/after).
- [ ] **Step 5:** Commit: `Reports: clearer charts, P&L waterfall, phone layout`.

---

## After the plan
- Deploy only when the owners say "deploy". Then:
  - curl `/api/auth/me` (expect 401);
  - read the Vercel logs;
  - POST to the Bosta webhook (expect 404 "not set up");
  - check the Couriers page shows the Accurate prices.
- The next plan is delivered profit (spec E), reading `lineCost` and `orderFee`.
