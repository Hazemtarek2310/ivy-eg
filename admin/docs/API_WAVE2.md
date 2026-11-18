# API added in wave 2 (contracts for the pages)

All amounts are integer **piastres** in responses. When sending, send EGP strings (e.g. `"1500"`). Dates are `YYYY-MM-DD` (Cairo). Months are `YYYY-MM`.
Errors come back as `{ error }` with a friendly message; show it as it is. A `409` means the date is in a **closed month**.

## Month close (perm `books:close` to close, `books:reopen` = owner only to reopen, `reports:read` to list)
- `GET /locks` → `{ locks: [{ month, locked_by_name, locked_at, note, snapshot: <P&L object> }] }`
- `GET /locks/:month/check` → `{ month, from, to, pnl, pending: [{id,date,amount,description}], issues: [{ level: 'block'|'warn', text }], can_close }`
- `POST /locks` `{ month, note? }` → `{ ok, month }` (400 with a reason when it cannot close)
- `DELETE /locks/:month` → `{ ok }`

## Backup (perm `backup:manage`, owner only)
- `GET /backup` → downloads a JSON file (use a plain `<a href="/api/backup" download>` link).
- `GET /backup/status` → `{ last_backup_at, counts: { transactions, orders, products, attachments, users }, files }`
- `POST /backup/restore` multipart: `file` (the JSON) + `confirm` = `"RESTORE"` → `{ ok, tables: {name: rows}, files, sign_in_again: true }`. After success the session is gone: show a message, then `window.location.reload()`.
  Build the FormData yourself and call `api('/backup/restore', { method: 'POST', form: fd })` from `lib.js`.

## Production batches and factory payables
- `GET /batches` → `{ batches: [{ id, supplier, product_id, product_title, description, quantity, unit_cost, ordered_at, expected_at, received_at, status, notes, items: [{id, variant_id, label, quantity}], total, paid, pending_payments, payments, owed, overpaid }], suppliers: [{ supplier, batches, total, paid, owed }] | null, owed_total | null }`.
  `paid/owed/...` and `suppliers` are missing/null for roles without `money:read`.
- `POST /batches` `{ supplier, product_id?, description?, unit_cost, ordered_at?, expected_at?, status?, notes?, quantity }` **or** with `items: [{ variant_id, quantity }]` (then quantity = sum of items). Variants come from `GET /products` (`products[].variants[]` with `id`, `title`).
- `PATCH /batches/:id` any of `{ status, quantity, unit_cost, supplier, description, expected_at, notes, received_at, items }`.
- **Record a payment to the factory**: `POST /transactions` `{ kind: 'expense', batch_id, date, amount, category_id, account_id | partner_id, description }`. Use the category whose `pnl_type === 'inventory'` (named "Production (stock)") from `GET /categories`. Who paid: `GET /lookups` → `{ accounts, partners }`.

## Restock planner (perm `products:read`)
- `GET /restock?lead=&cover=&window=` (defaults from settings: lead 21, cover 30, window 30 days) →
  `{ lead, cover, window, summary: { urgent, suggest_units }, products: [{ product_id, title, image, stock, units, incoming_split, incoming_unsplit, suggest_total, worst, sizes: [{ variant_id, title, size, stock, units, velocity, incoming, target, suggest, days_left, status, mix }] }] }`
  `status`/`worst`: `out` (sold out and selling), `urgent` (runs out before a new batch could arrive), `soon` (within a week after that), `ok`, `idle` (no sales in the window), `out_idle`.
  `mix` = share of the product's units sold in that size (0–1): use it to suggest how to split a new batch.

## Supplies (packaging) (read `products:read`, write `products:write`)
- `GET /supplies` → `{ supplies: [{ id, name, unit, per_order, per_unit, unit_cost, low_at, active, counted: {date, quantity}|null, received_since, used_since, estimated, per_day, days_left, low, value, moves: [{id,date,kind,quantity,note}] }] }`
- `POST /supplies` `{ name, unit?, per_order, per_unit, unit_cost?, low_at?, stock?, date? }` (stock = starting count)
- `PATCH /supplies/:id` any of `{ name, unit, per_order, per_unit, unit_cost, low_at, active }`
- `POST /supplies/:id/moves` `{ kind: 'count'|'in'|'adjust', quantity, date?, note? }` — `count` = "I counted N today" (resets the estimate), `in` = received N, `adjust` = +/- N.
- `DELETE /supplies/:id`

## Reports
- `GET /reports/sales?from&to` (perm `orders:read`) → `{ orders, by_size, by_colour, by_product, by_type, size_grid: { sizes: [..], rows: [{ key, title, sizes: { M: 3, ... } }] }, by_weekday: [{key:'Sat'..'Fri', orders, revenue}], by_hour: [{key:0..23, orders, revenue}], by_governorate: [{ key, orders, revenue, aov, refund_rate }], customers: { new, returning, new_revenue, returning_revenue }, discounts: { with_code: {orders, revenue, aov}, without_code: {...} }, returns: { refunded_orders, refund_rate, refunded_amount, courier_returned, shipping_lost }, cancellations: { count, rate, reasons: [{key, n}] } }`.
  `by_size/by_colour/by_product/by_type` rows: `{ key, title?, units, sold, returned, revenue, return_rate }`.
- `GET /reports/cohorts?months=6` (perm `orders:read`) → `{ cohorts: [{ month, size, ltv, months: [{ offset, month, customers, rate }] }] }` (offset 0 = first month).
- `GET /reports/cashflow?year=` (perm `money:read`) → `{ year, months: [{ month, opening, sales, other_income, capital_in, expenses, stock_purchases, withdrawals, inflow, outflow, net, closing }] }`
- `GET /reports/forecast` (perm `money:read`) → `{ today, cash, courier_held, pending_cod, pending_cod_orders, factory_owed, daily_pace, horizons: [{ days: 30|60|90, until, recurring, recurring_items: [{description,date,amount}], factory_owed, known, at_pace }] }`
  `known` = cash + courier held + COD not yet collected − recurring due − factory owed. `at_pace` = cash + courier held + recent daily pace × days.

## Targets
- `GET /targets?month=YYYY-MM` (perm `reports:read`) → `{ month, days, elapsed, set, metrics: [{ key: 'revenue'|'orders'|'net_profit'|'ad_spend', target, actual, projected, progress, on_track }] }` (orders are counts, others piastres; ad_spend is a ceiling: on_track when projected ≤ target).
- `PUT /targets/:month` `{ revenue, orders, net_profit, ad_spend }` (perm `settings:manage`; empty string = no target) → same as GET.

## Daily summary
- `GET /digest?date=` (perm `dashboard:read`; default yesterday) → `{ date, orders, revenue, net_profit|null, ad_spend, top: [{title, units}], unfulfilled, pending, low_supplies, text }`. `text` is ready to share: `https://wa.me/?text=${encodeURIComponent(text)}`.

## Customers
- `GET /customers` rows now also have `blocked`, `tags`, `has_note`. `id` is the customer key (may start with `guest:`); always `encodeURIComponent` it in URLs.
- `GET /customers/:key` → `{ key, name, email, phone, whatsapp (url|null), governorate, city, stats: { orders, spent, cancelled, refunded, returned_shipments, first_order, last_order, aov }, orders: [{ id, name, local_date, total, refunded, financial_status, fulfillment_status, cancelled_at, units, discount_codes }], items: [{ title, variant_title, units }], note: { note, tags, blocked } }`
- `PATCH /customers/:key` `{ note?, tags?: string[], blocked?: boolean }` (perm `orders:write`)
- `GET /orders` rows now have `customer_blocked`.

## Settings
- `PUT /settings` also accepts `restock_lead_days`, `restock_cover_days` (whole numbers); `GET /settings` returns them and `last_backup_at`.

## Search
- `GET /search?q=` → `{ results: [{ type: 'order'|'customer'|'product'|'expense'|'money', id, title, sub?, amount?, link }] }` (link is a hash route without `#/`).
