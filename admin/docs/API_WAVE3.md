# API added in wave 3: deeper Shopify connection (contracts for the pages)

Same rules as `API_WAVE2.md`: amounts are integer **piastres** in responses; send EGP strings; dates `YYYY-MM-DD` (Cairo). Errors are `{ error }` with a friendly message.

Background the pages must explain in plain words:
- On the IVY store, a **Build Your Own Pack** is ONE cart line; the chosen pieces travel as notes ("Item 1: Black Essential Basics (Black / M)"). **Fixed packs** ("Essential Basics - Pack of 2", sold by size S/M/L) carry no list of contents, so the owners set it once here.
- The dashboard now **opens packs into real pieces** for sizes, colours, products and restock. Shopify does **not** reduce the real products' stock for pieces sold in packs, so Shopify's stock is too high by those pieces.

## Packs (read `products:read`, write `products:write`)
- `GET /packs?from&to` (default last 90 days) →
  `{ from, to,
     packs: [{ id, title, kind: 'byo'|'fixed', variants: [{id,title}], components: [{ id, component_product_id, title, quantity }], current_cost|null, suggested_cost|null, packs_sold, pieces_sold }],
     mix: { pieces, packs, by_product: [{key,title,units}], by_variant: [{key,title,variant_title,size,units,matched}], combos: [{key, n}], unmatched: [{key, title, units}] },
     stock_gap: [{ variant_id, title, variant_title, size, units, shopify_stock|null }],
     aliases: [{ text, variant_id, variant_title, product_title }],
     products: [{ id, title, variants: [{id,title}] }] }`  (products = non-pack products, for choosing contents/aliases)
  - `suggested_cost`: fixed = sum of the parts' current costs; byo = average cost of the pieces actually chosen per pack. To apply it, `POST /products/:id/costs { effective_from, unit_cost: "<EGP>" }` (existing endpoint; needs `costs:write`; a closed month gives 409).
  - `unmatched` keys start with `?` followed by the raw text, e.g. `?Old Name (Black / M)`; the raw text is `key.slice(1)`.
- `PUT /packs/:productId/components` `{ components: [{ component_product_id, quantity }] }` → `{ ok, components }` (replaces the list; empty list clears it).
- `POST /packs/aliases` `{ text, variant_id }` → `{ ok }` (maps an unmatched piece text to a size). `DELETE /packs/aliases?text=<text>` → `{ ok }`.

## Costs from Shopify ("Cost per item" in Shopify; needs `costs:read` / `costs:write`)
- `GET /products/shopify-costs` → `{ products: [{ product_id, title, shopify_cost, varies, current_cost|null, differs }] }` (empty until Shopify is synced with read_inventory).
- `POST /products/import-shopify-costs` `{ effective_from, product_ids?: [] }` → `{ imported }` (writes cost history rows; 409 if the date is on or before a closed month).

## Abandoned checkouts (read `orders:read`, mark contacted `orders:write`, message template `settings:manage`)
- `GET /abandoned?from&to` (default last 30 days) → `{ from, to, template, summary: { total, recovered, open, open_value, contacted, rate }, checkouts: [{ id, name, created_at, completed_at, url, subtotal, total, customer_name, email, phone, governorate, city, items: [{title, variant_title, quantity, price, properties}], items_text, discount_codes, recovered, recovered_order|null, whatsapp|null, contacted_at|null, contacted_by_name|null, contact_note }] }`
  - `whatsapp` is a ready `https://wa.me/...?...` link with the message filled in (null when recovered or no phone).
- `PATCH /abandoned/:id` `{ contacted: true|false, note? }` (encodeURIComponent the id).
- `PUT /abandoned/template` `{ template }` — placeholders `{name}`, `{items}`, `{total}`, `{link}`; `{link}` is required.

## Delivery times (perm `orders:read`)
- `GET /reports/fulfillment?from&to` → `{ has_data, summary: { orders, shipped, delivered, ship_hours|null (median hours from order to shipped), within_24h|null (0–1), delivery_days|null (median days shipped→delivered) }, by_governorate: [{ key, orders, shipped, ship_hours, delivered, delivery_days }], by_courier: [same] }`

## Sales channels from Shopify's visit data (perm `orders:read`)
- `GET /reports/channels?from&to` → `{ orders, with_data, channels: [{key, orders, revenue}], campaigns: [{key, orders, revenue}], landing_pages: [{key, orders, revenue}], days_to_convert|null }`
  - When `with_data` is 0, explain: "Shopify adds where each buyer came from to new orders once the store is connected (it needs the read_orders permission)."

## Order detail extras
- `GET /orders/:id` → `order` now may include `journey` ({ first, last: { source, type, referrer, landing, at, utm: {source, medium, campaign} }, days }), `fulfilled_at`, `delivered_at`, `tracking_company`, `tracking_number`, `risk` ('accept'|'investigate'|'cancel'|null), `note`, `attributes` (object).

## Connection check (perm `integrations:manage`)
- `GET /integrations/shopify/inspect?refresh=1` → `{ connected, live: { shop: { name, currencyCode, ianaTimezone, myshopifyDomain, plan: { publicDisplayName } }, scopes: [..], locations: [{id,name,isActive,fulfillsOnlineOrders}]|null, checked_at }|null, live_error|null,
   features: [{ feature, scopes: [..], ok: true|false|null }],
   local: { orders: { n, first, last, with_journey, with_fulfillment, with_details }, gateways: [{name,n}], line_property_keys: [{key,n}], order_attribute_keys: [{key,n}], sources: [{source,n}], variants_with_cost, abandoned, last_sync: { started_at, ok, stats, error }|null },
   unmatched_pieces: [...], notes: [string] }`
  - Feature names to show in plain words: orders "Orders", all_orders "Orders older than 60 days", products "Products", inventory "Stock", customers "Customer names and phones", abandoned "Abandoned checkouts", costs "Cost per item", mark_paid "Mark COD orders paid (writes to Shopify)", discount_codes "Create discount codes (writes to Shopify)".

## Changes written back to Shopify (perm `integrations:manage`; ALWAYS preview first, then confirm)
- `GET /shopify/actions` → `{ actions: [{ id, action, key, status: 'done'|'failed', request, response, user_name, created_at }] }`
- `POST /shopify/actions/mark-paid` `{ statement_id, dry_run: true }` → `{ dry_run: true, orders: [{id, name, total}], skipped }`; then `{ statement_id, dry_run: false }` → `{ results: [{ name, key, status: 'done'|'failed'|'skipped', reason? }] }`. 400 explains missing permissions.
- `POST /shopify/actions/discount` `{ influencer_id, percent, code?, dry_run: true }` → `{ dry_run: true, input: { code, title, ... } }`; with `dry_run: false` → `{ key, status: 'done'|'failed'|'skipped', reason? }`.
