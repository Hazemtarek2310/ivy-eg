# Gift Orders, Creators and Shipments Board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every Shopify order a purpose (sale, gift types, friends & family) so gifts leave the sales numbers and their cost lands in a "Gifts & seeding" P&L line, link creators to orders and expenses, warn about missing product costs, and add a shipments board for Accurate Logistics deliveries.

**Architecture:** Additive migration `010` adds purpose, creator links and shipment status columns. Pure rules live in new small modules (`server/purpose.js`, `server/shipments.js`, `server/creators.js`) and in `profitAndLoss` (`server/money.js`); routes and the Shopify sync call them. Screens extend existing pages (Orders, Reports, Overview, Marketing, Expenses, Products, Courier).

**Tech Stack:** Node 22 ESM, Express 5, Postgres (PGlite locally / Neon live), React 19 + Vite, `node --test`.

**Spec:** `admin/docs/superpowers/specs/2026-11-10-gifts-and-shipments-design.md` (read it; its "Decisions" section is binding).

## Global Constraints

- Work only in `admin/`. All paths below are relative to `admin/`.
- Money is integer piastres. Purposes are exactly: `sale`, `influencer`, `ugc`, `giveaway`, `friends_family`, `other_gift`. Gift purposes = `influencer`, `ugc`, `giveaway`, `other_gift`.
- Shopify tags (case-insensitive): `gift-influencer`→influencer, `gift-ugc`→ugc, `gift-giveaway`→giveaway, `friends-family`→friends_family, `gift-other`→other_gift.
- P&L line name: **"Gifts & seeding"**; revenue sub-line: **"of which friends & family"**.
- Thresholds: not shipped flagged after **3 days**; with courier flagged after **5 days**.
- Never change Shopify stock, orders or discounts. Never write purposes into closed months (refuse manual changes with 409 via `assertOpen`; automatic passes skip them).
- A `manual` purpose is never overwritten by sync or auto-classification.
- Design: black/white/grey, Helvetica, status never by colour alone, no browser pop-ups (`useConfirm`/`useToast` from `src/ui.jsx`), must work at 390 px (tables already stack via `Table`).
- Migration: new file `server/migrations/010_gifts_shipments.sql`, additive only.
- **Do not commit.** The owner commits on request; "Commit" steps are replaced by running `npm test`.
- Never run browser scripts against admin.ivy-wear.com; never read `.env*` files. Deploy only after the owner confirms.

## Review Focus

1. An order whose discount equals the subtotal **and** has paid shipping → still a gift; the shipping income lowers Gifts & seeding, never revenue (Task 2 test `gift with paid shipping`).
2. A gift order that is later cancelled → product cost drops out, but a return fee on its statement still counts in Gifts & seeding (Task 2 test `cancelled gift keeps courier fee`).
3. Sync runs after an owner set a purpose by hand, or the order is in a closed month → purpose unchanged (Task 1 tests `manual purpose survives sync`, `closed month untouched`).
4. Orders with no `purpose` value (rows from older code or sample data) → treated as `sale` everywhere (Task 2 test `missing purpose counts as sale`).
5. Statement says delivered on 6 Nov but Shopify status `in_transit` stamped 8 Nov (or the reverse) → newer wins (Task 5 test `newer source wins`).

---

### Task 1: Order purpose: schema, classification, setting it

**Files:**
- Create: `server/migrations/010_gifts_shipments.sql`, `server/purpose.js`, `tests/gifts.test.js`
- Modify: `server/integrations/shopify.js` (after orders are saved in `syncShopify`), `server/routes/commerce.js:115-157` (`GET /orders`, `PATCH /orders/:id`), `server/sample.js` (nothing to change unless inserts list columns explicitly)

**Interfaces:**
- Produces (SQL): `orders.purpose text not null default 'sale' check (purpose in (...6 values))`, `orders.purpose_source text not null default 'default' check (purpose_source in ('default','auto','tag','manual'))`, `orders.influencer_id int references influencers(id) on delete set null`, `orders.shipment_status text`, `orders.shipment_status_at timestamptz`, `transactions.influencer_id int references influencers(id) on delete set null`, index `orders_purpose on orders(purpose)`.
- Produces (`server/purpose.js`): `PURPOSES: string[]`, `GIFT_PURPOSES: string[]`, `TAG_PURPOSE: Record<string,string>`, `classifyOrder(order: {tags, subtotal, discounts}) -> { purpose, source: 'tag'|'auto'|'default' }`, `async classifyOrders(orderIds?: string[]) -> { changed: number }` (updates rows where `purpose_source <> 'manual'` and the order's month is not closed; no ids = all orders), SQL fragment helpers `sqlValid(a='o')`, `sqlSale(a='o')`, `sqlRevenue(a='o')`, `sqlGift(a='o')` returning strings such as `not o.test and not o.excluded and o.cancelled_at is null and o.purpose = 'sale'`.
- Produces (API): `PATCH /orders/:id` body may contain any of `{ excluded, exclude_reason, purpose, influencer_id }`; only present keys are updated; setting `purpose` sets `purpose_source='manual'`. `GET /orders?status=gifts|to_classify|friends_family` (`to_classify` = `purpose_source='auto'`). Order rows include `purpose, purpose_source, influencer_id`.

- [ ] **Step 1: Write failing tests** in `tests/gifts.test.js` (own in-memory server like `tests/partners.api.test.js`):
  - `classifyOrder`: tags `['Gift-UGC']` → `{purpose:'ugc', source:'tag'}`; subtotal 50000, discounts 50000, no tags → `{purpose:'other_gift', source:'auto'}`; subtotal 50000, discounts 30000 → `{purpose:'sale', source:'default'}`; subtotal 0 (no items) → `sale/default`; tag wins over full discount.
  - API `manual purpose`: insert order (source 'manual', subtotal=discounts=21000, local_date today) → `classifyOrders()` makes it `other_gift/auto`; `PATCH {purpose:'influencer'}` → 200, `purpose_source='manual'`; `classifyOrders()` again → still `influencer`.
  - `closed month untouched`: order dated in a month inserted into `period_locks` → `classifyOrders()` leaves `sale/default`; `PATCH {purpose:'ugc'}` → 409.
  - `PATCH {purpose:'nope'}` → 400; `PATCH {excluded:true}` alone leaves purpose unchanged; `GET /orders?status=to_classify` lists only auto ones.
- [ ] **Step 2:** `node --test tests/gifts.test.js` → FAIL (module/columns missing).
- [ ] **Step 3:** Write the migration and `server/purpose.js`. `classifyOrder`: tag match first; else `subtotal > 0 && subtotal - discounts <= 0` → auto `other_gift`; else `sale/default`. `classifyOrders` loads closed months with `lockedMonths()` from `server/locks.js`. Call `classifyOrders(savedIds)` at the end of `syncShopify` (after the order upserts, outside per-order transactions) and once inside `loadSample()` after sample orders are inserted.
- [ ] **Step 4:** Rework `PATCH /orders/:id` to partial updates (validate `purpose` with `v.oneOf(..., PURPOSES)`, `influencer_id` with `v.int` and existence check, keep `assertOpen(local_date)` and the audit row) and add the `GET /orders` filters.
- [ ] **Step 5:** `npm test` → all pass (existing 128 + new).

### Task 2: Money rules: sales vs revenue vs gifts in the P&L and everywhere else

**Files:**
- Modify: `server/money.js:361-412` (`countsInAnalytics`, `profitAndLoss`), `server/routes/commerce.js:13-23` (`loadPnlInputs`), the SQL call sites listed below, `server/pieces.js:15-19`
- Test: `tests/gifts.test.js` (pure P&L cases), `tests/money.test.js` (existing P&L test must still pass unchanged)

**Interfaces:**
- Consumes: `GIFT_PURPOSES`, `sqlValid/sqlSale/sqlRevenue` from Task 1.
- Produces (`server/money.js`): `isValidOrder(o)`, `countsAsSale(o)` (purpose missing ⇒ 'sale'), `countsInRevenue(o)` (sale or friends_family), `isGiftOrder(o)` (gift purpose; ignores cancellation), `countsInAnalytics = countsAsSale` (kept for existing imports).
- Produces: `profitAndLoss({ orders, items, costs, transactions, categories, shipments = [], from, to })` where `shipments` rows are `{ order_id, fee, return_fee, statement_date }`. New result fields: `friends_family_revenue`, `friends_family_orders`, `gifts_cost`, `gifts_product_cost`, `gifts_courier_fees`, `gifts_shipping_income`, `gifts_orders`, `gifts_missing_units`. Rules:
  - `orders`, `units`, `aov` count **sales only**; `gross_sales/discounts/refunds/shipping_income/revenue/cogs` include sales **and** friends & family; `friends_family_revenue` is the friends & family part of `revenue`.
  - Gift orders in range that are valid: product cost (cost at order date × (quantity − refunded)) → `gifts_product_cost`; their `shipping` → `gifts_shipping_income`; units with no cost → `gifts_missing_units`. Not counted in revenue, cogs, orders.
  - Shipments whose `statement_date` is in range and whose order is a gift (cancelled or not): `fee + return_fee` → `gifts_courier_fees`, and the same amount is **subtracted from `direct_costs`** (it was booked there by the statement import).
  - `gifts_cost = gifts_product_cost + gifts_courier_fees − gifts_shipping_income`; it is added to `opex` and appears in `opex_by_category` as `{ category_id: 'gifts', name: 'Gifts & seeding', color: '#111111', amount: gifts_cost }` when non-zero.
  - Identity must hold: `net_profit = revenue − cogs − direct_costs − opex`.
- `loadPnlInputs` also loads `select s.order_id, s.fee, s.return_fee, st.statement_date from courier_shipments s join courier_statements st on st.id = s.statement_id where st.statement_date between $1 and $2`, plus the gift orders those shipments point to even when dated outside the range (needed to know their purpose).

- [ ] **Step 1: Write failing tests** (pure, in `tests/gifts.test.js`), product cost 10500 per piece:
  - `gift order`: 2 pieces, subtotal 60000, discounts 60000, purpose influencer; shipment fee 6000 in range → `gifts_cost 27000`, `revenue 0`, `orders 0`, `cogs 0`, `direct_costs` reduced by 6000 vs the same inputs without the gift purpose.
  - `friends & family`: 1 piece cost 10500 sold for subtotal 30000 discounts 10000 (=20000) → `revenue 20000`, `cogs 10500`, `friends_family_revenue 20000`, `orders 0`, `aov` unchanged by adding it next to a normal 50000 sale (`aov 50000`, `orders 1`).
  - `gift with paid shipping`: gift with shipping 5000 → `gifts_shipping_income 5000`, revenue excludes it.
  - `cancelled gift keeps courier fee`: cancelled gift + return_fee 3000 → `gifts_product_cost 0`, `gifts_courier_fees 3000`.
  - `missing purpose counts as sale`: order object without `purpose` behaves exactly like today.
  - `identity`: for each case `net_profit === revenue - cogs - direct_costs - opex`.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3:** Implement in `server/money.js` and `loadPnlInputs`.
- [ ] **Step 4:** Switch the raw SQL filters (`not test and not excluded and cancelled_at is null`) to the helpers. Rule: **sales/customer/marketing analytics → `sqlSale`; money in → `sqlRevenue`; stock, supplies use, fulfilment and courier operations → `sqlValid`.**
  - `sqlSale`: `routes/insights.js:28,38,152` (customers' first order, cohorts, daily-summary top products), `routes/commerce.js:235,238` (customers), `:308` (marketing revenue), `:315` (discount codes), `:337` (influencer code sales), `routes/shopify.js:248` (channels), `analytics.js:75` (use `countsAsSale`).
  - `sqlRevenue`: none beyond the P&L (keep the list explicit; the forecast at `insights.js:92` stays `sqlValid`, gifts have no COD).
  - `sqlValid`: `routes/books.js:196,198` (supplies use), `routes/commerce.js:64,79,169` (unfulfilled counts, restock velocity), `routes/insights.js:153`, `routes/shopify.js:210` (delivery times), `routes/ops.js:117`, `pieces.js` (add option `purpose: 'sale'|'valid'`, default `'valid'`; the sales-analysis callers `insights.js:30` and `shopify.js:32` pass `'sale'`, restock callers keep `'valid'`).
- [ ] **Step 5:** `npm test` → all pass.

### Task 3: Screens for purpose and the P&L lines

**Files:** Modify `src/pages/Orders.jsx` (order detail + list filters), `src/pages/Reports.jsx:76-110` (P&L table), `src/pages/Overview.jsx:78-90` (profit summary + Needs attention).

**Interfaces:** Consumes Task 1 API and Task 2 P&L fields.

- [ ] **Step 1:** Orders list: add filter tabs "Gifts" (`status=gifts`) and "To classify (N)" (`status=to_classify`); show a purpose badge (word, not colour) on gift and friends & family rows.
- [ ] **Step 2:** Order detail: a "What this order was" `Seg`/select with the six purposes (labels: Sale, Influencer, UGC, Giveaway, Friends & family, Other gift) and, for gift purposes, an optional creator select (from `GET /influencers`); saving calls `PATCH /orders/:id`; a 409 shows the server message.
- [ ] **Step 3:** Reports P&L and Overview profit summary: under Revenue add `of which friends & family` (only when non-zero); "Gifts & seeding" appears through `opex_by_category`; under it a faint note when `gifts_missing_units > 0`: "N gifted pieces have no product cost". Overview "Needs attention": "N gift orders to classify" linking to `#/orders` with the To classify tab when count > 0 (count from `GET /dashboard`, add `to_classify` there).
- [ ] **Step 4:** `npm run build` succeeds; local check at 1280 px and 390 px with sample data (throwaway `DATA_DIR`, port 5190) that an auto-gift appears under To classify and moves after choosing Influencer, and the P&L shows Gifts & seeding.

### Task 4: Creators: links, totals, and the missing-costs warning

**Files:**
- Create: `server/creators.js`
- Modify: `server/routes/commerce.js:334-354` (`/influencers`), `server/routes/money.js` (expense create/edit accepts `influencer_id`; split expenses store it on every row of the group), `src/pages/Marketing.jsx:168+` (InfluencersTab), `src/pages/Expenses.jsx` (expense modal), `server/routes/commerce.js` products section + `src/pages/Products.jsx` (warning)
- Test: `tests/gifts.test.js`

**Interfaces:**
- Produces: `creatorTotals({ influencer, giftOrders, items, costs, shipments, expenses, codeSales }) -> { gift_orders, product_cost, shipping_fees, fees_paid, total_cost, sales, orders, roi }` (pure; `roi = total_cost ? sales / total_cost : null`; `fees_paid` = approved, non-deleted expenses linked to the creator; `sales` = `codeSales` revenue from `sqlSale` orders using the code).
- Produces (API): `GET /influencers` adds those fields per creator plus `linked: boolean` (has linked orders or expenses); when `linked`, the UI shows computed totals instead of the old manual `cost`/`fee`. Expense bodies accept optional `influencer_id` (must exist). `GET /products/missing-costs -> { products: [{ product_id, title, units_sold, units_gifted }] }` for products with valid order units in the last 365 days and no cost at the order date.
- [ ] **Step 1: Failing tests:** `creatorTotals` with 1 gift order (2 pieces × 10500, fee 6000), one approved UGC fee expense 150000, code sales 300000 → `total_cost 177000`, `roi ≈ 1.6949`; a pending or deleted expense is ignored. API: expense with unknown `influencer_id` → 400; `GET /products/missing-costs` lists a product sold without cost and not one with a cost.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement. **Step 4:** UI: creator card shows Gifts sent, Product cost, Shipping, Fees paid, Total cost, Sales from code, Return (e.g. "1.69×"); expense modal gets "Creator (optional)" select; Products & stock shows a banner "N products have sales or gifts but no cost" listing them with a link to each product's cost editor. **Step 5:** `npm test` + `npm run build` pass.

### Task 5: Shipments board

**Files:**
- Create: `server/shipments.js`, `tests/shipments.test.js`
- Modify: `server/integrations/shopify.js:217-252` (`detailsQuery` adds `updatedAt` to fulfillments; `mapDetails` returns `shipment_status`, `shipment_status_at`; `saveDetails` writes them), `server/routes/ops.js` (new `GET /shipments`), `server/routes/commerce.js` (`/dashboard` adds `stuck_with_courier`), `src/pages/Courier.jsx` (new "Shipments" tab), `src/pages/Overview.jsx` (attention line), `tests/fixtures/shopify.json` only if a details fixture needs `displayStatus`

**Interfaces:**
- Produces: `STATUS_GROUP` map — `delivered, picked_up` → `delivered`; `failure, not_delivered, canceled` → `returned`; every other Shopify `displayStatus` (`in_transit, out_for_delivery, attempted_delivery, confirmed, label_printed, label_purchased, label_voided, ready_for_pickup, fulfilled, submitted, marked_as_fulfilled`) → `with_courier`.
- Produces: `shipmentGroup(order, latestStatementRow?) -> { group: 'not_shipped'|'with_courier'|'delivered'|'returned', since: ISO string|null, source: 'shopify'|'statement'|'order' }`. Rules: if a statement row exists and its `statement_date` ≥ date of `shipment_status_at` (or there is no Shopify status) → its `status` decides (`delivered`/`returned`, other values → with_courier); else Shopify `delivered_at` → delivered; else `shipment_status` via `STATUS_GROUP`; else fulfilled (`fulfillment_status` fulfilled/partially_fulfilled or `fulfilled_at`) → with_courier; refunded or cancelled after `fulfilled_at` → returned; else not_shipped. `since` = handover time (`fulfilled_at`) for with_courier, order `created_at` for not_shipped.
- Produces (API): `GET /shipments?group=&from=&to=` → `{ counts: { not_shipped, with_courier, delivered, returned, stuck }, rows: [{ id, name, local_date, customer_name, governorate, total, purpose, group, days, stuck, tracking_company, tracking_number, source }] }`; orders: `sqlValid` plus cancelled-after-fulfilment ones; `stuck` = not_shipped > 3 days or with_courier > 5 days; default range last 60 days; permission `orders:read`.
- [ ] **Step 1: Failing tests** (`tests/shipments.test.js`): each `STATUS_GROUP` case; `newer source wins` both directions; unfulfilled 4 days old → not_shipped & stuck; fulfilled 6 days ago, no status → with_courier & stuck; `mapDetails` on a node with two fulfillments picks the latest by `createdAt` and lowercases `displayStatus`; API returns counts and filters by group.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement server parts. **Step 4:** UI: Courier & COD gets a "Shipments" tab first, with a `Seg` of the four groups showing counts, a "Stuck only" toggle, and a `Table` (Order, Date, Customer, Governorate, Total, Purpose, Status, Days, Tracking); stuck rows show the word "Stuck". Overview Needs attention: "N orders with the courier for more than 5 days" when > 0. **Step 5:** `npm test` + `npm run build` pass.

### Task 6: Docs, full check, hand-off

**Files:** Modify `docs/MONEY_RULES.md` (new section "Gifts, friends & family and creators" with the worked examples from Task 2), `docs/OPERATIONS.md` (Shipments board + order purposes + tags list), `README.md` (test count), `CLAUDE.md` (one rule line: purposes and the three SQL helpers).

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2:** `npm test` → all pass; `npm run build` → success.
- [ ] **Step 3:** Local browser pass on a throwaway copy (sample data, port 5190, never the live site) at 1280 px and 390 px: classify an auto-gift, see Gifts & seeding in Reports, open a creator card, open the Shipments tab; no sideways scroll, no page errors.
- [ ] **Step 4:** Stop and ask the owner before `npx vercel deploy --prod`. After deploy: `curl https://admin.ivy-wear.com/api/health` → `{"ok":true}`.
