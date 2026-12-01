# Bosta courier connection: design

Date: 2026-12-01 · Branch: `profit-and-couriers` · Status: agreed in chat ("let's start", "moving to bosta")

## Why
IVY is moving from Accurate Logistics to Bosta. The owners want live parcel results (delivered, returned, failed
attempts, cash collected) in admin.ivy-wear.com, as groundwork for Safi-style profit features (phase 2, designed
separately). The dashboard stays read-only towards Bosta, as it is towards Shopify, Meta and TikTok.

## Facts this rests on
- No Bosta account yet, no key, switch date unknown, Bosta prices unknown (owner answers, 2026-12-01).
- Bosta's Shopify app ("Bosta Fulfillment") updates Shopify fulfilment status, so delivered/returned keeps reaching
  the dashboard through the existing Shopify path. Bosta adds speed, exception reasons, attempts, COD and returns.
- Documented by Bosta: API keys (Read Only scope = GET only), `Authorization: <key>` header, the webhook payload
  (`_id, trackingNumber, state, type, cod, timeStamp, isConfirmedDelivery, deliveryPromiseDate, exceptionReason,
  exceptionCode, businessReference, numberOfAttempts`), state codes 10–105, a custom auth header on the webhook.
- Not documented (reference page is client-rendered): the list/search endpoint, the GET response shape, fee fields,
  COD settlement endpoints. So: **webhook first; no polling against guessed paths** until a real key confirms them.

## Approaches considered
1. **Webhook into a new `courier_parcels` table, merged into the existing "latest courier status" (chosen).** Status
   only; money keeps coming from automatic order money and statement uploads. One place decides an order's status.
2. Write live events into `courier_shipments` as fake statements. Rejected: statement rows carry fees and money and
   are summed in reports; live rows would invite double counting and break "a statement = an upload".
3. Poll Bosta's list endpoint. Deferred: path and shape unverified without a key.

## Design
- **Migration 015** (additive): `courier_parcels` (courier, tracking unique per courier, business_reference, order_id,
  type, state_code, grp, attempts, exception_code/reason, cod, event_at, raw jsonb, updated_at).
- **Status mapping by type and state** (pure function, tested):
  - forward parcel (SEND, FXF_SEND, cash collection): 45 → delivered; 46/60 → returned (RTO); 100/101 → lost
    (courier's loss, counted as neither); 48/49 before pickup (no 21/24/30/41 seen) → not shipped; otherwise with courier.
  - RTO type 46 → returned (failed delivery came back).
  - CRP / EXCHANGE / customer-return parcels never change the order's delivery group; they are listed as customer returns.
- **Latest status per order**: the newest of (latest statement row, latest forward parcel event as a Cairo date) feeds
  `shipmentGroup` everywhere it is fed today (shipments board, automatic order money, partner commission). Readers that
  sum statement fees stay on statements only.
- **Webhook** `POST /api/couriers/bosta/webhook`: outside the session and `X-IVY-Admin` checks (that path only);
  header `Authorization` must equal a secret the dashboard generates (constant-time compare); small body limit;
  idempotent (older `timeStamp` ignored); unknown parcels stored and matched later by `businessReference` against the
  order name/number, or tracking number against `orders.tracking_number`, after each Shopify sync.
- **Settings → Integrations → Bosta card**: webhook URL + secret to paste into Bosta (Settings → API Integration →
  webhook), "make a new secret", optional Read Only API key (stored encrypted, kept for later polling), last event
  time and counts.
- **Courier prices with a switch date** (Cash & accounts → Automatic order money): today's fees are Accurate's.
  Add "Bosta from <date>" with its own fees (same areas + everywhere else) and a COD fee %. An order uses Bosta's
  list when it was handed over on/after that date. Blank Bosta prices → the order is flagged "no fee" (existing rule),
  never guessed. No date set → nothing changes.

## Non-goals (this step)
Creating Bosta deliveries, polling, COD settlement import from Bosta's API, changing how Overview/Reports count sales,
other couriers' APIs. Profit features are phase 2.

## Tests that must exist
Forged/missing secret rejected · duplicate and out-of-order events change nothing · parcel before its order is matched
later · a CRP parcel does not overwrite delivered · lost/damaged is its own group · COD counted once: Bosta-delivered
with order money on posts COD once, a later statement for the same order posts no COD; with order money off a parcel
posts nothing · fee uses Bosta's list only on/after the switch date.

## Left to the builder
Column names, UI wording within the house style (black/white/grey, Helvetica, status never by colour alone).
