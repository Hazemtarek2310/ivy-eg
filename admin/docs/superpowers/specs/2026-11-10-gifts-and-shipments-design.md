# Gift orders, friends & family, creator costs, and the shipments board

Status: agreed with the owner in chat on 10 November 2026. For the IVY admin dashboard (`admin/`), which runs live at
admin.ivy-wear.com. Read `docs/OPERATIONS.md` and `docs/MONEY_RULES.md` first.

## Why

IVY sends free packages to influencers and UGC creators, runs giveaways, and sometimes sells to friends and
family below the normal price. All of these go through Shopify as normal orders, so the dashboard currently counts
them as ordinary sales. That makes the sales numbers wrong in two directions: free orders inflate the order count
and the discounts and drag down the average order, while their product cost is buried in "cost of goods sold" instead
of showing as marketing spend. The owners want every package's real cost to land in the right place, and creator
fees recorded as expenses tied to the creator.

Separately, IVY now ships with **Accurate Logistics** (installed as a Shopify app; "Flottex" in the owner's words).
The owners want to see at a glance what is not shipped yet, what is with the courier, what is delivered and what
came back.

## How the owners work (facts, not assumptions)

- A gift is created in Shopify as a normal order with a discount that removes the full price, plus free shipping.
- Shopify takes the pieces off stock by itself. Build Your Own pack pieces are handled by the separate Cloudflare
  pack-stock helper. **The dashboard must not change Shopify stock for any of this.**
- A friends-and-family order is a Shopify order with a partial discount, e.g. pieces that cost 105 sold for 200.
- The Accurate Logistics Shopify app creates the shipments, so tracking numbers reach Shopify. No delivery has
  happened yet, so it is **unknown** whether the app also sets Shopify's delivery status (Delivered, In transit…).
- Accurate sends statements that the dashboard can already import (Courier & COD → Import statement, CSV).
- No public Accurate API documentation could be found. The owner may ask Accurate for one later.

## Goals

1. **Order purpose.** Every order has a purpose: `sale` (default), `influencer`, `ugc`, `giveaway`,
   `friends_family`, `other_gift`.
   - **Automatic suggestion:** an order whose items are fully discounted (total after discounts = 0, ignoring
     shipping) is flagged as an unclassified gift and listed for one-click classification. The owner agreed to this.
   - **Shopify tags** set the purpose directly: `gift-influencer`, `gift-ugc`, `gift-giveaway`, `friends-family`,
     `gift-other`. Treat the match as case-insensitive.
   - **Manual choice** on the order page wins over everything and is never overwritten by a sync.
   - An order can be linked to an influencer/creator record.
2. **Money for gifts** (`influencer`, `ugc`, `giveaway`, `other_gift`):
   - These orders are not sales. They are out of order counts, revenue, average order value, sales analysis,
     customer stats, targets and the daily summary.
   - Their product cost (cost history at the order date, as for sales; refunded quantities excluded) is a
     **marketing cost**, shown in the P&L as its own operating line **"Gifts & seeding"**. It lowers net profit; it is
     no longer in COGS.
   - Courier fees recorded for that order on an imported statement (`fee` + `return_fee`) also move into
     "Gifts & seeding", out of "Courier & delivery".
   - Missing product costs are reported, as they are for sales today ("X gifted pieces have no cost").
3. **Money for friends & family:** these orders count as real sales in revenue, COGS and profit. In the P&L they show
   as a sub-line under revenue, **"of which friends & family"**. Average order value, sales analysis and the customer
   stats use normal sales only, so friends & family don't pull them down.
4. **Creators:** influencer records can be linked to orders and to expenses.
   - Expenses get an optional link to a creator. A UGC or influencer fee is an expense (category "Influencers &
     gifting") linked to the creator.
   - Each creator's card shows the total cost (product cost of linked gift orders + their shipping fees + linked
     expenses), the sales from their discount code, and the return (sales ÷ total cost).
   - The existing manual `cost` and `fee` fields on influencers are kept for old records, but once a record has
     linked orders or expenses, the computed figures replace them on the card.
5. **Missing costs:** Products & stock shows a clear warning listing products with sales or gifts but no cost, with a
   link to set it. The cost editor and "use Shopify's cost per item" already exist.
6. **Shipments board** (new tab in Courier & COD). It covers Shopify orders that are not cancelled and not test:
   - **Not shipped yet:** unfulfilled, with its age. Flag orders older than 3 days (matches the existing overview check).
   - **With courier:** fulfilled, not delivered and not returned, showing days since handover, tracking number and
     courier. Flag orders past 5 days.
   - **Delivered:** Shopify says delivered (`delivered_at` set, or fulfillment status DELIVERED), or an imported
     statement says delivered.
   - **Returned / failed:** an imported statement says returned, or Shopify's fulfillment status is FAILURE or
     similar, or the order is refunded/cancelled after fulfilment.
   - Gift orders appear too, marked with their purpose.
   - When Shopify and a statement disagree, the newer information wins. A statement row beats a Shopify status from
     before the statement's date.
   - Counts per group appear on the Courier & COD page header and on the Overview "Needs attention" card, which
     shows orders stuck with the courier.
7. **Store the Shopify delivery status.** The details sync already asks Shopify for each fulfillment's
   `displayStatus` but does not keep it (only the order-level status is kept). Keep the latest one per order, so the board works the moment the Accurate app turns out to update it.

## Non-goals

- No changes to Shopify stock, orders or discounts from the dashboard for this feature.
- No direct connection to Accurate's systems yet. Design the board so a later status source can be added beside
  Shopify and statements without rework; build nothing for it now.
- No creation of gift orders from the dashboard (they are made in Shopify).
- No new approval rules: expenses keep the existing approval flow.

## Anti-goals (would make this a failure even if it works)

- Any gift's product cost disappears from profit entirely (counted in neither COGS nor Gifts & seeding).
- Partner balances, accounts or month-close totals change for past closed months. Purpose changes on orders dated in
  a closed month must be refused, like other writes into closed months.
- Sample data mixed into the real ledger.
- A sync overwriting an owner's manual purpose.

## Constraints

- Money in integer piastres; P&L tests must show the totals still add up: revenue − COGS − direct costs − opex
  (including Gifts & seeding) = net profit.
- New database changes only as a new additive migration (`009` is the last; next is `010_…`). Live database: the
  migration runs on the first request after deploy.
- Server-side permission checks as today: orders:write to set purpose, marketing:write for creator links,
  expenses:write for expense links.
- Design rules: black/white/grey, Helvetica, status never by colour alone, no browser pop-ups. Must work on phones;
  tables already stack into cards there.
- Keep `npm test` green; add tests for every new money rule, including a worked example: gift of 2 pieces costing
  105 each, shipping fee 60 → Gifts & seeding 270, revenue 0, order not counted; friends & family order, pieces cost
  105, sold for 200 → revenue 200, COGS 105, profit 95, and AOV of normal sales unchanged.
- Deploy with `npx vercel deploy --prod` only after the owner confirms.

## Decisions on the builder's questions (the designer's calls, not the owner's)

1. **History and closed months.** Purpose is stored on each order (new column), so past figures only change when a
   purpose changes. Automatic suggestions and Shopify tags set the purpose for every order, old or new, but **never**
   for an order dated in a closed month; a manual change there is refused (409), like other closed-month writes.
   There is no separate backfill step: the next sync/classification pass covers existing orders in open months.
   (Today the live site has no Shopify orders and no closed months, so nothing historical moves.)
2. **Delivery status.** Store the **per-fulfillment** `displayStatus` of the most recent fulfillment, with that
   fulfillment's `updatedAt`/`deliveredAt` time, as new order columns (e.g. `shipment_status`,
   `shipment_status_at`). The order-level `displayFulfillmentStatus` already in `fulfillment_status` stays as it is.
   The details sync that already reads fulfillments fills them.
3. **What counts as a gift.** Auto-suggest only when **every item** is fully discounted (item total after discounts
   = 0). Partly free orders stay sales unless the owner sets a purpose. If a gift recipient paid shipping, that
   shipping income reduces the gift's cost in Gifts & seeding, never shows as revenue. A later refund or price
   change never changes a purpose by itself.
4. **Cancelled gifts** drop out like cancelled sales: no product cost (nothing was given). Courier fees recorded for
   them (e.g. a return fee) still count in Gifts & seeding.
5. **One creator per order and per expense** (a nullable `influencer_id` column on each). A creator can have many
   orders and many expenses.
6. **Creator sales** = orders with purpose `sale` that used the creator's discount code (the existing rule on the
   Marketing page). Gift and friends & family orders never count as the creator's sales. Return = those sales ÷ the
   creator's total cost.

## Left to the builder

- Exact screen layout of the classification list, the creator card and the shipments board, within the design rules.
- Exact list of Shopify fulfillment statuses mapped to each board group.
- Where in the order detail page the purpose control sits.
- Whether the "unclassified gifts" list lives on Orders, Marketing, or both (with one source of truth).
