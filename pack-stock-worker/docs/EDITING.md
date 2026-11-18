# Editing the IVY pack stock helper

How to change it, test it, release a new version, and undo a release. Read
[HOW_IT_WORKS.md](HOW_IT_WORKS.md) first, especially **section 5 (Safety rules)**.

> **This helper changes real stock on the live store.** Every change goes through:
> tests → build check → deploy → check `/status` → watch the logs. Never skip the tests.

---

## 1. Set up your computer (once)

```sh
cd "/Users/hazemtarek/Documents/Work/Local Brands/IVY/Website/ivy-eg/pack-stock-worker"
npm install          # wrangler (Cloudflare) and puppeteer-core (browser checks)
npx wrangler login   # log in as ivyweareg@gmail.com (the account that owns the helper)
```

Needs Node 20+ and Google Chrome (for the screen check; or set `CHROME_PATH`).

---

## 2. The tests

| Command | What it checks | Time |
|---|---|---|
| `npm test` | 57 unit tests: planning, queue, retries, cancellations, refunds, signatures, session tokens, settings, overview | ~1 s |
| `npm run test:runtime` | 10 checks in Cloudflare's **real** runtime (`wrangler dev`) against a fake Shopify: webhooks, queue, alarms, lost replies, cron | ~30 s |
| `npm run test:screen` | 32 browser checks of the screen (Chrome): every tab and button, no pop-ups, black/white only, phone width. Screenshots go to `test/e2e/shots/` | ~45 s |
| `npm run test:all` | all three | ~1.5 min |
| `npm run check` | builds the Worker exactly as Cloudflare would, without deploying | ~5 s |

Nothing in the tests touches the real store. `test/fake.js` is a fake Shopify that keeps stock counts,
remembers idempotency keys (and refuses a reused key with a different body), and can "lose" a reply.

**Look at the screenshots** after any screen change. The checks can't judge layout.

**Write the test first** for any behaviour change: make it fail, then fix the code. When you change a
safety rule's code, break it on purpose once and confirm a test fails.

---

## 3. Release a new version (checklist)

1. `npm run test:all`: everything passes.
2. `npm run check`: builds.
3. `npm run deploy`. Cloudflare keeps the previous version for rollback.
4. Check it's still live (use your admin key):
   ```sh
   curl https://ivy-pack-stock.ivy-wear.workers.dev/status -H "Authorization: Bearer YOUR_ADMIN_KEY"
   ```
   It should show `"ok": true`, the right `"mode"`, and `"waiting": 0` after a minute.
5. Open Shopify admin → Apps → IVY pack stock and look at it.
6. For changes to the stock logic, watch the live log while the next pack orders come in:
   `npm run logs` (Ctrl+C to stop).
7. Add a line to [CHANGELOG.md](../CHANGELOG.md).
8. Commit to git.

You only need a **new Dev Dashboard app version** when you change the **permissions (scopes)**, the
**App URL**, or the **embed** setting. Code changes, including screen changes, only need `npm run deploy`.

---

## 4. Undo a release (rollback)

```sh
npx wrangler deployments list          # newest first, with version ids
npx wrangler rollback <version-id>     # go back to that version
```

- Rollback changes the **code** only. Stored data stays, so a rollback is safe as long as the newer
  version only **added** storage keys (rule: never rename or remove keys).
- If a release took boxers off wrongly, first **Pause** on the screen. Then roll back and fix the stock by
  hand for the orders listed in History.

---

## 5. Common edits

### 5.1 Change text, layout or design on the screen

- File: `src/app.js`.
  - `CSS`: all styles. Colours are tokens at the top (`--ink`, `--line`, …); keep to black, white and greys.
  - `client(C)`: the browser code. One render function per tab: `renderOverview`, `renderLook`,
    `renderHistory`, `renderSettings`; plus `renderStatus` for the top bar.
  - `appHtml(env)`: the HTML shell (header, tabs).
- Rules for `client()`:
  - It is sent to the browser **as text** (`client.toString()`), so it **can't use imports** or anything
    outside the function. Pass values in through `C`.
  - Build elements with `h(tag, attrs, ...children)`. It uses `textContent`, so product names can't
    inject HTML. Don't use `innerHTML` with data.
  - No `alert()` or `confirm()`: use `ask(row, question, yesLabel, onYes)` and `showError(msg)`.
  - Every `/api` call goes through `api()`, which gets a fresh session token each time.
  - The line `var __name = …` in `appHtml` must stay. Cloudflare's build wraps functions in `__name()`,
    and the browser needs that shim.
- Logo: `src/logo.js` (data URL). To replace it, make a PNG about 160 px wide and base64 it into that file.
- Test: `npm run test:screen`, then look at `test/e2e/shots/*.png`. Deploy. No Dev Dashboard change needed.

### 5.2 Add a number or chart to the Overview

1. `src/ledger.js` → `overview(days)`: compute it from `moves` (each has `at`, `order`,
   `changes[{label, delta}]`) and add it to the returned object.
2. `src/app.js` → `renderOverview()`: show it (`stat(...)` for a tile).
3. Test: add assertions to the "overview counts …" test in `test/screen.test.js` and to
   `test/e2e/screen.mjs`.
4. Keep it fast: only list the period (`storage.list({ prefix: 'move:', start: … })`), never all history.
   The free plan allows about 10 ms of CPU per request.

### 5.3 Add a setting to the screen

1. `src/ledger.js` → `config()`: read it from `settings` (with a fallback in `wrangler.toml` if useful).
2. `src/ledger.js` → `updateSettings()`: validate it (`throw new Refusal('…', 400)`); write it to `s`;
   add a note for the log.
3. `src/app.js` → `renderSettings()`: add a `field` with `choice(...)` or an input, and call
   `/api/settings` with `PUT`.
4. Tests in `test/screen.test.js`. **Ask yourself:** can changing this setting later move stock that was
   already handled? If yes, freeze the old decision like `refunds` does (see 5.6).

### 5.4 The theme's pack builder changes

The helper depends on the cart line properties written by `theme/assets/pack-builder.js`:

| Property | Required | Meaning |
|---|---|---|
| `_pack` | yes (or any `Item N`) | marks the line as a Build Your Own pack |
| `Item 1`, `Item 2`, … | yes | `"<Product title> (<Variant title>)"`, e.g. `Black Essential Basics (Black / M)` |
| `_vid 1`, `_vid 2`, … | optional | the variant id; when present it is used instead of the text |

- **Renaming these properties** in the theme → update `packLine()` in `src/plan.js` **in the same
  release**, and add a test in `test/plan.test.js`.
- **Recommended improvement: add `_vid N`.** In `pack-builder.js`, inside the loop that writes
  `props['Item ' + (i + 1)]`, add `props['_vid ' + (i + 1)] = s.variant.id;`. The helper already reads it;
  matching then survives product renames in the middle of an order. It's a theme change, so preview it
  in a theme preview before publishing.
- **A new boxer design or colour:** nothing to change. Its sizes need **Track quantity** on in Shopify.

### 5.5 Fixed 2-packs (not handled today)

Fixed packs ("Essential Basics - Pack of 2") have their own stock in Shopify and no `Item N` lines, so the
helper ignores them. If you ever make them from single boxers when an order comes in, either:
- recreate them with Shopify's free **Bundles** app (it handles component stock itself), or
- teach `packLine()` to return fixed contents for those products, plus tests. Never do both.

### 5.6 Change how refunds or cancellations count

- Logic: `planOrder()` in `src/plan.js` (see HOW_IT_WORKS 4.4).
- **Old orders must not move.** If the new rule would give a different answer for refunds or orders
  already handled, store the old decision first, the way `refunds` does. Decisions are made once and
  kept; new code only decides new things.
- Add tests in `test/plan.test.js`, plus a ledger test that switches the rule and asserts stock moves once.

### 5.7 Webhook topics

- The list is `TOPICS` in `src/ledger.js`. Adding one: append it, deploy, then run
  `curl -X POST …/setup -H "Authorization: Bearer YOUR_ADMIN_KEY"`. The hourly sweep also adds missing ones.
- Its read permission must be in the app's scopes (see 5.8).
- Removing one: remove it from `TOPICS`, then delete the subscription (GraphQL
  `webhookSubscriptionDelete`) or it keeps arriving, which is harmless.

### 5.8 Change permissions (scopes)

1. dev.shopify.com → IVY pack stock → **Versions → Create a version**.
2. Keep App URL `https://ivy-pack-stock.ivy-wear.workers.dev/app` and **Embed app in Shopify admin** ticked.
3. Edit the scopes, then **Release**. The store owner must **approve** the new permissions in Shopify admin.
4. Update the list in `README.md` and `docs/HOW_IT_WORKS.md` (sections 8 and 11).

### 5.9 Update the Shopify API version (before October 2027)

1. `src/shopify.js` → `API_VERSION`.
2. Read Shopify's changelog for every call in HOW_IT_WORKS section 8, especially
   `inventoryAdjustQuantities` (idempotency, `changeFromQuantity`), refunds fields, and `orders`
   search syntax.
3. `npm run test:all`, deploy, then watch `npm run logs` and `/status` through the next few pack orders.
4. In the Dev Dashboard version, set **Webhooks API version** to the same version.

### 5.10 Rotate secrets

| Secret | How | Notes |
|---|---|---|
| Admin key | `openssl rand -hex 24`, then `npx wrangler secret put ADMIN_KEY` | Instant. The old key stops working. |
| Client secret | Dev Dashboard → app → Settings → rotate; then `npx wrangler secret put SHOPIFY_CLIENT_SECRET` | Shopify can take **up to an hour** to sign webhooks with the new secret. Webhooks rejected meanwhile are retried by Shopify, and the hourly sweep catches up. |

Never put secrets in `wrangler.toml`, the repo, or a chat. `.dev.vars` is git-ignored and the e2e
harness refuses to run if one already exists.

### 5.11 Change the stock location (avoid)

Boxers already taken off at the old location would be put back at the new one on a cancellation, so
stock drifts. If you must:
1. **Pause** on the screen.
2. Wait until nothing recent can still be cancelled or refunded, or plan to fix those by hand.
3. Set `LOCATION_ID` in `wrangler.toml`, `npm run deploy`.
4. Set the **start** to now on the screen, then **Resume**.

### 5.12 Change the hourly check

`wrangler.toml` → `[triggers] crons`. The free plan allows 5 cron triggers per account. The look-back
window is `SWEEP_HOURS` (48) in `src/ledger.js`.

---

## 6. Storage and Durable Object rules

- **Never rename** the class `PackStock`, the binding `PACK`, the object name `main`, or the migration
  tag `v1`. Changing any of them starts an empty object, and the live records are lost.
- **Never rename or remove storage keys** (`order:`, `dirty:`, `flag:`, `move:`, `log`, `settings`,
  `origin`). Add new keys instead. Old records may lack new fields, so code must treat a missing field as
  "not decided yet" (see how `refunds` is handled).
- A **new** Durable Object class needs a new `[[migrations]]` entry with a new tag (`v2`,
  `new_sqlite_classes = [...]`). Don't edit the `v1` entry.

---

## 7. Try things locally (no real store)

```sh
npm run test:runtime     # starts wrangler dev + fake Shopify, runs checks, stops
```

To poke around by hand, copy what `test/e2e/harness.mjs` does: start the fake Shopify, then
`npx wrangler dev` with `--var SHOPIFY_BASE_URL:http://127.0.0.1:8798` and test-only secrets in
`.dev.vars`. **Never put real secrets in `.dev.vars`**, and delete it afterwards.

---

## 8. Troubleshooting

| You see | Likely cause | Fix |
|---|---|---|
| Stock didn't change for a pack order | Paused, or not set up (`/status` → `missing`), or the order is in "Needs a look" | Check the top bar and the Needs a look tab |
| `/status` shows `"waiting"` above 0 for long | Shopify unreachable or refusing | `npm run logs`; check History for "Will retry" |
| History says "Stock changed" but Shopify stock is the same | Wrong `LOCATION_ID` | `POST /setup` lists the locations; fix `wrangler.toml`; deploy |
| Order tagged `pack-stock-check` | unknown boxer name, stock tracking off, refused by Shopify, or a change interrupted for over a day | See the reason in Needs a look; fix the product, then **Try again**, or fix stock by hand, then **I fixed it by hand** |
| Webhooks rejected with 401 (`npm run logs`) | Client secret changed in the Dev Dashboard but not in Cloudflare | `npx wrangler secret put SHOPIFY_CLIENT_SECRET` |
| `/setup` says sign-in failed / `shop_not_permitted` | App not in the store's organization, or wrong client id/secret | Check the Dev Dashboard app and the secrets |
| The screen says "Open this from Shopify" | Opened directly in the browser | Open it via Shopify admin → Apps |
| The screen says "Not signed in" | Session token rejected (wrong client id/secret, or wrong `SHOP`) | Check the secrets and `SHOP` |
| Refunded pack didn't come back | The refund wasn't marked restocked | Use rule **Every refund** on the screen, or fix by hand |

**Live log:** `npm run logs` streams the helper's requests and errors as they happen.
