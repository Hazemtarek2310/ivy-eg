# Delivered profit (Safi-style): design

Date: 2026-12-01 · Branch: `profit-and-couriers` · Status: proposed, waiting for the owners' OK

## Why
Cash-on-delivery brands lose money between "ordered" and "banked": returns, failed deliveries, courier fees, packaging.
The owners want to see what IVY really keeps, per day, per order, per product, and whether ads pay after returns.
(Inspired by mysafi.app; no AI advisor — owners declined it.)

## Decided
- **Next to, not instead of.** Overview, Reports → P&L and partner commission keep counting as they do today. The
  delivered numbers live in their own place (owners' call 2026-12-01: "next to" proposed, not objected).
- No AI advisor.
- Uses data already in the dashboard: Shopify orders, courier status (Shopify / statements / Bosta), courier
  fees (statements, automatic order money, price lists), product costs, supplies (packaging per order), Meta/TikTok spend,
  expenses.

## Where it shows
1. **Reports → "Delivered profit"** (new tab): range picker like the other reports.
   - Waterfall: Delivered sales → − product cost → − delivery → − returns & failed → − packaging → − ad spend →
     − fixed expenses → **Net profit**. Plus "Not settled yet": orders still with the courier or not shipped (count, value).
   - Tiles: True ROAS (and the ads platforms' own ROAS next to it), Break-even ROAS, headroom; Return rate;
     Cost per delivered order; Net profit per delivered order.
   - Daily table: Day · Orders · Delivered · Sales · Ad spend · Delivery · Returns · Net profit (red/green per row).
   - Orders table: every order of the range with its own profit (worst first), status, and why.
   - Returns by governorate and by product (rate, count, cost).
2. **Products & stock**: margin per product (delivered sales, product cost, delivery share, return rate, margin %),
   "Oversold" badge for variants below zero stock.
3. **Overview alerts** (links to the place to act): courier charged more than the agreed price; a governorate or
   product with a high return rate; ads losing money after returns (true ROAS under break-even, last 7 days);
   oversold variants.

## How each number is worked out (money in piastres, rounding only at display)
Orders counted: normal sales placed in the range (`purpose = 'sale'`, not test, not excluded) — the same set as the
P&L's order count. The basis is the **order date**, so ad spend and orders line up day by day.

Each order's outcome comes from `shipmentGroup` with the latest courier row (statement or Bosta, newest wins):
| Outcome | Sales | Product cost | Delivery | Returns & failed | Packaging |
|---|---|---|---|---|---|
| Delivered | net sales + shipping paid (total − refunds) | cost of the units (same cost history as the P&L) | the fee | — | per-order supplies |
| Returned / failed (handed over, came back, or cancelled/refunded after handover) | 0 | 0 (back in stock) | — | the courier's charge for a returned parcel (see open question) | lost |
| Lost / damaged (Bosta) | 0 | cost of the units (gone) | — | the fee | lost |
| With the courier / not shipped | "not settled yet" | — | — | — | — |
| Cancelled before handover | nothing | | | | |

- **The fee, in this order:** the courier statement's fee for that order (+ its return fee); else the automatic
  order-money fee row; else the price list (Accurate, or Bosta from its first day, incl. its cash-collection %).
  An order with no known fee is counted as 0 and flagged ("fee unknown"), never guessed.
- **Packaging:** each supply's `per_order × unit cost + per_unit × units × unit cost` (Products → Supplies). The
  "Packaging" expense category is then left out of fixed expenses so it is not counted twice.
- **Ad spend:** if ads are paid as expenses (Settings → ads cost source = expenses) the "Ads & marketing" expenses
  in the range; else Meta + TikTok spend from their APIs. Either way that category is not in fixed expenses.
- **Fixed expenses:** approved expenses in the range in opex categories, except Ads & marketing, Courier & delivery
  and Packaging (counted above). Inventory/stock purchases never (they reach profit through product cost).
- **True ROAS** = delivered sales ÷ ad spend. **Platforms' ROAS** = their reported purchase value ÷ spend.
- **Break-even ROAS** = delivered sales ÷ (delivered sales − product cost − delivery − returns & failed − packaging):
  the ROAS at which ads eat the whole margin. **Headroom** = true − break-even.
- **Return rate** = returned or failed ÷ (delivered + returned or failed + lost), orders handed over in the range.
- **Cost per delivered order** = (delivery + returns & failed + packaging) ÷ delivered orders.
- **Profit per order** = its sales − product cost − delivery − returns − packaging − its share of that day's ad spend
  (day's spend ÷ that day's orders). Fixed expenses are not spread over orders (shown once, at the bottom).
- **Daily net profit** = that day's orders' delivered profit − that day's ad spend − fixed expenses dated that day.
- **Courier overcharge** = statement fee for a delivered order − price-list fee > 1 EGP.
- **High return rate**: ≥ 10 orders handed over in the last 30 days and a rate ≥ 1.5× the brand's overall rate and ≥ 20%.

## Amended 2026-12-11
Built on `2026-12-11-production-rounds-and-couriers-design.md` (sections B, C, E). Three changes to the rules above:
- **Product cost** comes from the pieces: a single from its average cost (production rounds), a pack from the sum of its
  pieces from the switch day. Example: Black single 123.21 (12,321 piastres); pack of 3 366.42 (36,642).
- **Delivery and return fees** come from `orderFee` (statement fee, else the courier's dated price plus cash %, else
  "fee unknown"). The return fee is the courier's own, typed on the Couriers & rates page; until typed, a returned
  order is "fee unknown" and not counted as 0. The open question below is answered by that return fee.
- **Replaces "counted as 0"** in the Decided rules above: an order with no known fee is left out of every fee and
  profit total and flagged "fee unknown". Never 0.
- **Shipping profit column** added to the per-order table: shipping paid − delivery fee − cash % (delivered); −return
  fee (returned). Example: Cairo, paid 105.00, Accurate 75.00 → +30.00.

## Open question for the owners
- **What does the courier charge for a parcel that comes back?** (Accurate today, Bosta soon.) Options: the full
  delivery price, part of it, or nothing. This sets the "Returns & failed" line until statements give the real number.
  Default if unknown: the full delivery price (the usual rule in Egypt), editable in Settings.

## Not in this step
Per-campaign delivered ROAS (needs orders tied to campaigns; the orders' UTM data is partial), AI advisor, changes
to the existing P&L, Overview KPIs or commission.

## Tests that must exist
A worked example by hand for every line of the waterfall; returned costs no product; lost costs product; fee
precedence (statement > automatic row > price list); no double counting of packaging, courier fees or ads between
per-order lines and expenses; break-even and true ROAS on a hand example; daily rows add up to the range total;
an order with no fee is flagged; Bosta price applies only from its first day.
