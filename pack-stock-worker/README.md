# IVY pack stock helper

When a customer buys a **Build Your Own Pack**, Shopify only records one "pack" item. The boxers inside
are text on the order, so Shopify never lowers their stock. This small helper fixes that, automatically:

- **Order placed:** each chosen boxer (e.g. Black Essential Basics, M) comes off Shopify stock.
- **Order cancelled:** every boxer in the pack goes back.
- **Refund marked "Restock items":** that pack's boxers go back. Refunds without restock change nothing.
- **Order edited to remove a pack:** its boxers go back.

It runs on Cloudflare's free plan and needs no one to open a dashboard. The store's theme is unchanged.
Owners can watch and control it in Shopify admin → **Apps → IVY pack stock**.

| Read this | When |
|---|---|
| This README | Setting it up the first time, and using it day to day |
| [docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md) | How the whole thing works: flows, files, stored data, safety rules, Shopify calls |
| [docs/EDITING.md](docs/EDITING.md) | Changing it: tests, releasing a version, rollback, common edits, troubleshooting |
| [CHANGELOG.md](CHANGELOG.md) | What changed in each version |

## How it stays safe

- **Never twice.** Every stock change has a unique key that Shopify remembers for 24 hours. If a reply is
  lost, the exact same request is sent again and Shopify ignores the repeat.
- **One order at a time.** A cancellation sends several notifications at once. They are queued and handled
  one by one, and each time the helper re-reads the order and sends only the difference.
- **Only after the start.** Orders placed before `START_AT` are never touched, even if cancelled later.
- **When unsure, it asks.** An unknown boxer, a boxer without stock tracking, a change Shopify refused, or a
  change interrupted for more than a day: the order gets the tag **`pack-stock-check`** in Shopify and
  nothing is guessed. Filter orders by that tag to see them.
- **Hourly check.** Every hour it re-checks orders changed in the last two days (in case a notification
  never arrived) and re-registers its webhooks if Shopify removed them.
- **Preview first.** It starts with `DRY_RUN = "true"`: it shows what it would do and changes nothing.

Use only one way of fixing pack stock. Keep the dashboard's "Keep Shopify stock right" off and stop
correcting pack stock by hand once this is live.

## Set up (about 20 minutes)

### 1. Shopify app (an owner, in the Shopify Dev Dashboard)

1. Go to **dev.shopify.com** and create an app (e.g. "IVY pack stock") in the same organization as the store.
2. In the app's version settings, give it these permissions:
   `read_orders, write_orders, read_products, read_inventory, write_inventory, read_locations`
   (`write_orders` is only used to add the `pack-stock-check` tag.)
3. Orders count as "protected customer data" in Shopify. If the app settings offer **Protected customer data
   access**, select it (level 1 is enough: the helper never reads names, emails, phones or addresses).
   For a private app this needs no review.
4. Release the version and install the app on the IVY store.
5. Copy the app's **Client ID** and **Client secret**. Keep the secret private.

The app must be in the **same Shopify organization as the store**. Otherwise the helper can't sign in:
`/setup` fails with a sign-in error (`shop_not_permitted`). If that happens, stop and send the error
message; don't try other workarounds.

### 2. Cloudflare (free account)

```sh
cd pack-stock-worker
npm install
npx wrangler login
npx wrangler secret put SHOPIFY_CLIENT_ID      # paste the Client ID
npx wrangler secret put SHOPIFY_CLIENT_SECRET  # paste the Client secret
npx wrangler secret put ADMIN_KEY              # any long random text (at least 16 characters). Keep it.
```

In `wrangler.toml`, set `SHOP` to the store's `.myshopify.com` address. Leave `DRY_RUN = "true"`.
Set `START_AT` to now, with the time zone, e.g. `"2026-11-10T09:00:00+02:00"`. Then:

```sh
npm run deploy           # prints the helper's address, e.g. https://ivy-pack-stock.<you>.workers.dev
curl -X POST https://ivy-pack-stock.<you>.workers.dev/setup -H "Authorization: Bearer <ADMIN_KEY>"
```

`/setup` registers the webhooks and lists the store's locations. Put the location's id
(`gid://shopify/Location/...`) in `LOCATION_ID` and run `npm run deploy` again.

### 3. Preview, then switch on

1. Place a **real** cash-on-delivery order for a 3-pack (don't use a test payment method).
2. Look at what it would do:
   `curl https://ivy-pack-stock.<you>.workers.dev/status -H "Authorization: Bearer <ADMIN_KEY>"`
   The log should say, for example, `Black Essential Basics (Black / M) -1` for each boxer you chose.
   Then cancel that preview order in Shopify.
3. If it's right, go live: set `DRY_RUN = "false"` **and move `START_AT` to the go-live time** (now), then
   deploy. Moving the start matters: orders from the preview period were never changed by the helper, and
   if someone corrected them by hand they must not be taken off a second time.
4. Place another 3-pack order and check, in Shopify, that each chosen boxer's stock went down. Do not skip
   this: if `LOCATION_ID` is wrong, Shopify accepts the change at that location and the sellable stock stays
   the same.
5. **Cancel** that order with "Restock items" ticked. The boxers' stock should go back up.
6. **Refund test:** place a pack order, then refund it with "Restock items" ticked. Check `/status` and the
   boxers' stock. If the stock did **not** go back, Shopify is not marking pack refunds as restocked
   (the pack product doesn't track stock). In that case set `REFUND_RESTOCK = "always"` and deploy.
   Then **every** refunded pack puts its boxers back, with or without "Restock items". If a refunded boxer
   is damaged and can't be sold again, lower its stock by hand in Shopify after the refund.

## The screen in Shopify admin

Shopify admin → **Apps → IVY pack stock** opens the helper's screen. Everyone with access to the app in
Shopify can use it; there is no separate password (Shopify signs each request, and the helper checks it).

- **Overview:** pack orders, boxers taken off and put back, per day, most-picked boxers and sizes (7/30/90 days).
- **Needs a look:** orders the helper did not handle, with the reason. "Try again" (after fixing a product
  name or stock tracking), "I fixed it by hand" (the helper leaves that order alone from then on), and, for
  an interrupted change, "Stock did change" / "Stock didn't change".
- **History:** the last 100 events with links to the orders.
- **Settings:** Live / Paused (and Preview, only before going live), the start time, and the refund rule.
  - Going from Preview to Live moves the start to now. Once live, Preview is not offered: it would skip real
    orders and cancellations. Use Paused to stop for a while.
  - An earlier start needs an extra confirm.
  - Paused keeps orders waiting and handles them on resume.
  - A refund-rule change only applies to new refunds; each refund keeps the rule it was first handled with.
  - The stock location is not changeable here; changing it after boxers were taken off would make stock drift.

Settings saved on the screen take priority over `wrangler.toml` from then on; the screen says where each
one comes from. A later `npm run deploy` does not undo them.

### Turning the screen on (one time, an owner in the Dev Dashboard)

1. dev.shopify.com → the **IVY pack stock** app → **Versions** → **Create a version**.
2. **App URL:** `https://ivy-pack-stock.ivy-wear.workers.dev/app`, and tick **Embed app in Shopify admin**.
3. **Scopes:** exactly the same six as before:
   `read_orders, write_orders, read_products, read_inventory, write_inventory, read_locations`.
   Changing them would make Shopify ask to approve the app again.
4. **Release**. Then open Shopify admin → **Apps** → **IVY pack stock**.

## Owner routes (Terminal)

All need `Authorization: Bearer <ADMIN_KEY>`; without it they answer "not found".

| Route | What it does |
|---|---|
| `GET /status` | Settings, orders that need a look, and the last 100 stock changes |
| `POST /setup` | Registers the webhooks at this address and lists the locations |
| `POST /run` | Re-checks recent orders now (the same as the hourly check) |
| `POST /resolve` | Body `{"orderId":"gid://shopify/Order/...","applied":true}` after checking an interrupted change in Shopify: `true` if the stock did change, `false` if not |

## Settings (`wrangler.toml`)

`START_AT`, `DRY_RUN` and `REFUND_RESTOCK` are only the starting values: once changed on the screen, the
screen's value wins.

| Setting | Meaning |
|---|---|
| `SHOP` | The store's `.myshopify.com` address |
| `LOCATION_ID` | The Shopify location whose stock is changed |
| `START_AT` | Switch-on time. Empty = off. Earlier orders are never touched |
| `DRY_RUN` | `"true"` = preview only. `"false"` = change stock |
| `REFUND_RESTOCK` | `"flag"` = only refunds marked restocked put boxers back. `"always"` = every refund does |

Secrets (`wrangler secret put`): `SHOPIFY_CLIENT_ID`, `SHOPIFY_CLIENT_SECRET`, `ADMIN_KEY`.
`SHOPIFY_ACCESS_TOKEN` can replace the client id, but the **client secret is always required**: it is
what proves each webhook really came from Shopify.

## How boxers are matched

The pack builder writes each boxer as `Item 1 = "Black Essential Basics (Black / M)"`. The helper matches
that to the product titled "Black Essential Basics" with the variant "Black / M". Once matched, an
order's boxers are remembered, so renaming a product later moves nothing. If the theme also writes a
hidden `_vid 1` (the variant id), that is used first.

## Tests

```sh
npm test              # 57 unit tests: planning, retries, cancellations, refunds, signatures, sign-in, settings, overview
npm run test:runtime  # 10 checks in Cloudflare's real runtime against a fake Shopify
npm run test:screen   # 32 browser checks of the screen (needs Chrome); screenshots in test/e2e/shots/
npm run test:all      # all of the above
npm run check         # builds the Worker exactly as Cloudflare will run it, without deploying
```

Releasing a new version, rollback and common edits: [docs/EDITING.md](docs/EDITING.md).

## Limits

- Webhooks only arrive while the app is installed. The hourly check covers orders changed in the last 48 hours.
- The free plan allows 100,000 requests a day, far more than the store needs.
- Shopify keeps a change's key for 24 hours. A change interrupted for longer is never resent; the order is
  tagged `pack-stock-check` for a person to look at.
