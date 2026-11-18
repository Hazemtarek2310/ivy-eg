# Changelog

Newest first. Add a line for every release: what changed, why, and anything owners must do.

## 2.0: the screen in Shopify admin (8 Nov 2026, deploy pending)

**New**
- The screen: Shopify admin → Apps → IVY pack stock (`/app`). Tabs: Overview, Needs a look, History, Settings.
- `/api/*` for the screen, protected by Shopify session tokens (`src/auth.js`).
- Settings on the screen (`settings` key) override `wrangler.toml`: mode (Live / Paused; Preview only
  before going live), start time, refund rule.
- Pause: orders queue up and are handled on resume. Resume returns to the mode used before the pause.
- History of every accepted change (`move:` keys), filled in once from the old log, for the Overview.
- Actions: Try again, I fixed it by hand (ignore this order), Stock did / didn't change.

**Safety**
- Refund decisions are frozen per refund line, so changing the refund rule never moves old stock.
- The hourly sweep looks at every order updated in the last 48 h. Before, it only looked at orders
  created after the start, so moving the start later hid orders that had already been changed.
- No browser pop-ups (they may be blocked inside the admin frame).

**Owners must**
- `npm run deploy`, then release a Dev Dashboard version with App URL `…/app`, embedded, and the
  same 6 scopes.

## 1.1: fixes before going live (8 Nov 2026)

- A webhook arriving while its order was being processed could wait until the hourly sweep. Fixed
  with a token on `dirty:` keys.
- The client secret is always required (it checks webhook signatures).
- README: move the start time when going from preview to live.

## 1.0: first live version (8 Nov 2026, live from 15:00 Cairo)

- Webhooks: orders create / update / cancel / edit, refunds create. Signature check. One Durable
  Object queue.
- Reconciles each order to a target and sends only the difference with `inventoryAdjustQuantities
  @idempotent`. Writes the request before sending and resends the exact request after a lost reply.
- Cancellations put every boxer back; refunds marked restocked put that pack back; order edits that
  remove a pack put it back.
- Preview mode (`DRY_RUN`), `START_AT`, `REFUND_RESTOCK`; orders tagged `pack-stock-check` when a person
  is needed; hourly sweep and webhook re-registration.
