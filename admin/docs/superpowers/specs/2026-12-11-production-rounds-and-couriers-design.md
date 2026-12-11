# Production rounds, automatic product cost, couriers & rates: design

Date: 2026-12-11 · Branch: `profit-and-couriers` (continues it) · Status: approved by the owners 2026-12-11 (rounds are received in one go; return fees unknown for now)

## Why
The three owners (Hazem, Mohamed, Seif) want the dashboard to do the bookkeeping by itself. The only thing typed by hand
should be the expenses they pay. Everything else should follow from Shopify and from what they record about production:
- **Product cost (COGS)** is typed by hand on Products today, once for each single and again for each pack. They want it
  to come from the restock round itself: what the round cost, and how many good pieces it produced.
- **Courier charges** are a hidden list of 4 governorates inside Settings. They want a courier page with every
  governorate's price. Every order should then show what the customer paid for shipping against what the courier
  charged, for example Cairo: customer paid 105, courier charged 75, so +30.
- They asked for **every number to be checked**. Each formula below has a worked example. The same numbers must appear
  as a test.

## Goals
1. A **production round** (the UI name for a batch) has a name, several cost lines (fabric, straps, sewing, labels,
   transport…) and the pieces it produced. When it is received, the dashboard works out the cost per piece and the new
   average cost per product, and profit uses it from that day. No cost is typed per product.
2. **Packs cost the sum of their pieces**, worked out from what is inside (fixed packs and build-your-own), so a pack
   needs no cost of its own.
3. A **Couriers** page lists couriers, each with its price per governorate (all of Egypt), its return fee and its
   cash-collection %. The prices are dated, so a price change does not rewrite the past.
4. **Shipping profit** for each order and for a date range: shipping the customer paid − the courier's charge, by
   governorate.
5. The automatic order money (already live) and the approved delivered-profit design read these new sources. They
   keep no copies of their own.
6. A full UI check of every page on desktop and phone, with the fixes (section F).

## Non-goals
- No change to how partner balances, splits, commission or month-close work.
- Pushing costs back to Shopify's "cost per item" is not in this step. It would be a write to the live store; offer it later.
- Per-size cost differences: every size of a product costs the same.
- Stock counting moves no Shopify inventory. Receiving a round does not add stock in Shopify. The owners do that in
  Shopify as today; the pack-stock helper keeps running.
- No AI advisor.

## Anti-goals (would be a failure even if it "works")
- **The owners type the same money twice**, for example the fabric price as a cost line and again as an expense.
- **History moves silently.** A closed month's profit changes, or past months move without the owners being shown before/after.
- **A missing cost or fee is counted as 0.** It must be flagged, never guessed. Profit must never look higher because
  something is unknown.
- **Orders, Reports → P&L, Overview and partner commission disagree** about the cost of the same order.

## Constraints (from the project)
- Money is integer piastres. Shares are basis points. Rounding happens once, where stated below.
- Migrations are additive (next is `016_…`). Applied migrations are never edited.
- Nothing dated in a closed month (`period_locks`) is created, changed or removed. The server refuses with the month named.
- No test data in the live ledger. UI checks run on the local copy only.
- Design: black/white/grey, with green = profit and red = loss (2026-11-21 rule), status never shown by colour alone,
  Helvetica, no browser pop-ups.

## Approaches considered
**Cost method** (owners picked on 2026-12-11: *average*):
- **Average (picked):** the new round's cost is blended with the pieces still on the shelf. It is accurate, there is one
  number per product per day, and it fits the existing dated cost history.
- Oldest-first: the most exact, but it needs a per-round stock ledger that drifts from Shopify's counts. Rejected.
- Switch on arrival: the simplest, but leftover cheaper or dearer stock is costed wrongly until it sells. Rejected.

**Where the computed cost lives:**
- **Write it into the existing dated cost history (`product_costs`) (picked).** Every place that reads cost today
  (P&L, order profit, gifts, commission, missing-cost warning, Shopify cost import screen) picks it up with no second code path.
- A separate cost table read in parallel would double every call site and invite disagreement. Rejected.

**Pack cost:**
- **Sum of pieces from a switch day (picked).** It is automatic and correct for build-your-own packs, and history before
  the day does not move.
- Keep typing pack costs: this is the manual work the owners want gone. Rejected.
- Recompute all history from pieces: it moves past months. Rejected unless the owners ask after seeing before/after.

---

## A. Production rounds

### A1. What a round holds
| Part | Fields |
|---|---|
| Round | name (required, e.g. "Restock Dec 2026"), status (`ordered` → `in_production` → `received`, or `cancelled`), ordered / expected / received dates, notes |
| Outputs: what it makes | product (required); per size optional; **planned** pieces; on receiving, **good pieces received** and **pieces of this product already in stock before the round** |
| Cost lines: what it costs | label (Fabric, Straps & elastic, Sewing, Labels & tags, Packaging, Transport, Other: free text allowed), supplier, amount (the line's total in EGP), **applies to**: all outputs (default) or one product |
| Payments | expenses already link to a round (`transactions.batch_id`). New: a payment can also point at one cost line, so "owed" shows per line and per supplier |

The supplier moves from the round to each cost line, because one round often has several suppliers (fabric shop,
elastic shop, sewing workshop).

### A2. One source of truth for the money (no double typing)
- A **cost line is the bill**: the price agreed for that part of the round, typed once.
- A **payment is money leaving an account or a pocket**: recorded with **Pay** on that line. The form is prefilled with
  the line's supplier, the amount still owed and the category "Stock & production" (`pnl_type = inventory`, so it never
  enters P&L directly). The owner only picks who paid and from where, which is a real manual expense, as they want.
- **The round's cost comes from its cost lines, never from the payments.** A part-paid round still has its full cost.
  An overpaid line is shown as "overpaid", not added to cost.
- Builder: also accept a cost line with no supplier, and a payment made before the line exists. In that case, attach the payment to the round only.

### A3. Cost per piece for a round
For each output product *p* (received good pieces `g_p`; `G` = sum of `g_p` over all outputs):
```
shared   = sum of cost lines that apply to all outputs
own_p    = sum of cost lines that apply only to product p
round_cost_p (per piece) = shared / G + own_p / g_p
```
- Pieces are **good pieces received**, not planned. Defective pieces raise the cost of the good ones, which is the true cost.
- A product with `g_p = 0` gets no cost row. If it has its own lines, the round cannot be marked received; the
  message names the product and asks for a count or the line to be moved to "all".
- Computed in exact fractions. **One rounding per stored value:** round half up to whole piastres.

**Worked example: "Restock Dec 2026"**
| Cost line | Applies to | Amount |
|---|---|---|
| Fabric | all | 38,000.00 |
| Straps & elastic | all | 9,000.00 |
| Sewing | all | 10,000.00 |
| Labels & tags | all | 2,520.00 |
| Black dye extra | Black boxer | 1,480.00 |
| **Total** | | **61,000.00** |

Outputs: Black boxer, planned 300, **296 good**. White boxer, planned 200, **200 good**. G = 496.
- shared per piece = 59,520 / 496 = **120.00**
- Black: 120.00 + 1,480 / 296 = 120.00 + 5.00 = **125.00**
- White: **120.00**
- Check: 296 × 125 + 200 × 120 = 37,000 + 24,000 = **61,000.00** = the total of the lines ✓

### A4. Average cost when the round is received
For each output product *p* on the received date *d*:
```
before_p  = pieces of p already in stock before the round (confirmed by the owner, ≥ 0)
old_p     = the product's cost in effect on d before this round (costAt), or none
new_avg_p = (before_p × old_p + g_p × round_cost_p) / (before_p + g_p)
          = round_cost_p   when old_p is none or before_p = 0
```
- **`before_p` is prefilled, then confirmed by the owner** in the Receive dialog. The prefill is the sum of the product's
  synced Shopify stock over its variants, negatives counted as 0. The dialog warns: "If you already added this round in
  Shopify, subtract it". Products whose stock Shopify doesn't track start at 0. The value is stored on the output.
- `new_avg_p` is written as a dated cost row: product *p*, from date *d*, `source = 'batch'`, `batch_id`. The breakdown
  stores `{ before, old, received, round_cost }` so the Products cost history can show the sum.

**Worked example (continued)**: received 2026-12-15.
- Black boxer: 40 pieces before at 110.00 → (40 × 110.00 + 296 × 125.00) / 336 = (4,400 + 37,000) / 336 = 41,400 / 336
  = 123.2142… → **123.21**. In piastres: 4,140,000 / 336 = 12,321.43 → **12,321**.
- White boxer: 0 before → **120.00**.

**Received in one go (owners, 2026-12-11).** A round is marked received once, when everything has arrived. There
are no partial receipts. Pieces sold before that day use the cost in effect then (the older average). The Receive
dialog says so in one line.

### A5. Same-day, edits, deletes, closed months
- **One cost row per product per day** (the existing unique key).
- Rounds received the same day for the same product are **one step**: their `before` is the one the owner confirmed on
  the earliest round, and their pieces and costs add up.
- A batch row and a manual row on the same day: the batch row wins. The manual row is kept and shown as "replaced by round …".
- **Recompute chain.** Editing a received round (lines, good pieces, `before`, received date), deleting it, adding a
  late cost line (e.g. the transport bill comes later), or adding, editing or deleting a manual cost row recomputes every
  batch-sourced cost row of the affected products **from the earliest affected date on, in date order**. Each step's
  `old_p` is the result of the step before, or a manual row if that is newer.
- **Closed months.** If any cost row that would change has a date in a closed month, the whole edit is refused with the
  month named ("December 2026 is closed; reopen it to change this round"). Nothing is half applied (one transaction).
- Cancelling a received round is refused. Un-receive it first, which removes its cost rows (same closed-month rule).

### A6. Existing batches
- The migration turns each existing batch into a round: the name is its description, or "<supplier> · <ordered date>".
  It gets one cost line "Factory" = quantity × unit cost (supplier = the batch's supplier), and its output is the linked
  product with the same per-size split.
- **Existing received batches write no cost rows.** Their cost is already in the hand-typed history. They show
  "Received before automatic cost". An owner can press "Use for cost" on one, which runs A4 for it with the usual checks.

### A7. Screens (Products → Production)
- **List of rounds**: name, status, pieces (good / planned), total cost, cost per piece range (e.g. "120.00–125.00"),
  paid / owed. Top tiles keep: rounds open, pieces on the way, value on order, owed to suppliers.
- **Round page**: three blocks.
  - Outputs: product, sizes, planned, good, before, cost per piece, new average.
  - Cost lines: label, supplier, applies to, amount, paid, owed, with a **Pay** button per line.
  - Summary sum:
    ```
    Shared 59,520 ÷ 496 pieces = 120.00 each
    Black boxer +1,480 ÷ 296 = 5.00 → 125.00
    ```
- **Receive dialog**: per product, good pieces (per size optional) and "already in stock", prefilled. It shows a live
  preview of the new average before saving, e.g. "Black boxer: 110.00 → 123.21".
- **Typed cost stays as an override** for products that never come from a round (accessories, old stock). It is labelled
  "typed" and follows A5 (a round on the same day wins; later rounds average from it).
- **Products page**: the cost column shows where the cost came from ("Round · Restock Dec 2026" / "typed"). The history
  lists rounds with their breakdown.
- **Phone**: the round page stacks the three blocks. The tables become label/value rows (see section F).

## B. Packs cost the sum of their pieces
- From a **switch day** (setting `cost.packs_from_pieces_from`, stored automatically as the Cairo date of the first run
  of the new version if empty; shown on Products → Costs and editable by an owner, with a before/after of P&L COGS for
  the affected months before saving; refused if it would move a closed month), the product cost of an
  order line is the sum of its pieces' costs on the order date, using `expandPieces`:
  - **Single:** the same as today.
  - **Fixed pack:** its components × quantity, for the ordered size.
  - **Build-your-own:** the picked pieces.
- **A piece that cannot be matched, or has no cost, makes that line "missing cost".** The line adds 0 to COGS and its
  units are counted in `cogs_missing_units`; the existing warning shows. It is never priced as 0 silently.
- **Before the switch day**, lines keep today's rule (the pack product's own typed cost), so past months do not move.
- **Every reader of cost switches together**, through one helper (e.g. `lineCost(item, date, ctx)`). It returns
  `{ cost, missingUnits }`. Call sites:
  - `profitAndLoss` (sales and gifts branches) in `money.js`;
  - the per-order profit on Orders (`routes/commerce.js`);
  - `creators.js` (commission and gift costs);
  - `missingCostProducts`;
  - the Products page cost and margin (a pack shows its pieces' sum);
  - the Shopify cost import screen (`routes/shopify.js`, which already sums fixed-pack components).
- **Worked example.** Pack of 3, build-your-own, ordered 2026-12-20, picked Black, Black, White:
  12,321 + 12,321 + 12,000 = **36,642** piastres = **366.42 EGP**. Sold at 900.00:
  gross profit on the line = 900.00 − 366.42 = **533.58**.

## C. Couriers & rates

### C1. Data
- **Courier:** name, active, cash-collection fee (basis points of the cash collected), notes. Seed **Accurate** and **Bosta**.
- **Couriers can be added at any time** (owners are talking to another courier company, 2026-12-11), each with its
  own prices, return fees and "in use from" day. No courier is hard-coded beyond the seed.
- **Return fees are unknown today** (owners, 2026-12-11): returned orders are "fee unknown" (C2.3) until typed.
- **Seed data**: Accurate with today's 4 prices (Cairo/Giza 75, Alexandria/Damietta 120) and no return fee; Bosta with
  whatever `bosta` settings hold (empty today). Missing prices are typed by the owners on the Couriers page; until then
  those orders are "fee unknown". Bosta's "in use from" is the existing `bosta.from` (empty = not in use).
- **Rate:** courier, governorate, delivery fee, return fee (what they charge when a parcel comes back), `effective_from`.
  An "Other governorates" row is allowed as the fallback.
- **Which courier an order used:**
  - a Bosta parcel matched to it (`courier_parcels`);
  - else a courier statement row (`courier_statements.courier`);
  - else the courier **in use** on the handover date. Each courier has "in use from" dates; today Accurate, and Bosta
    from `bosta.from` once set.
- **Governorates:** all of Shopify's Egypt provinces (27 governorates, plus any extra Shopify lists such as 6th of October
  or Helwan, mapped to their governorate). Each has an English and an Arabic name and its Shopify province code.
  Order text is matched by those. Text that matches nothing is listed on the Couriers page with a "This is…" picker,
  saved as an alias like the piece aliases. Until it is mapped, its orders are flagged "governorate unknown".

### C2. The fee for an order (one function used everywhere)
In this order:
1. The courier statement's fee for that order (+ its return fee if it came back).
2. Else the rate on the handover date for that courier and governorate, plus the cash-collection % of the cash collected
   (delivered cash-on-delivery orders only).
3. Else **unknown**: the order is flagged and **left out of every fee and shipping-profit total** (never counted as 0).
   Totals show beside them "N orders not included: fee unknown" with a link to fix the rate. Automatic order money keeps
   today's rule (no fee row, order flagged) until a rate exists; the next run then adds the fee.

Handover date = the Shopify fulfilment date, else the delivery date (as today).

- **Rounding:** the cash-collection fee is rounded half up to whole piastres, then added.
- **Migration proof:** today's `order_money.fees` / `other_fee` and the `bosta` block move into rates:
  - Accurate from 2000-01-01;
  - Bosta from `bosta.from`, with `cod_fee_bp`.

  `ordermoney.js` and the shipments code read the new function. **The existing `order-money` and `bosta` tests must
  pass unchanged** (the same fees to the piastre). The old settings keys are kept but no longer read.

### C3. Shipping profit
```
shipping_paid   = what the customer actually paid for shipping after shipping discounts (builder: confirm which Shopify
                  field holds that, e.g. the shipping lines' discounted price; if orders.shipping is before discounts,
                  sync the discounted figure into a new column and use it here, leaving revenue as it is)
shipping_profit = shipping_paid − delivery fee − cash-collection fee              (delivered)
                = − return fee                                                    (returned or failed: the customer paid nothing)
```
- Cairo, 105 paid, Accurate 75: **+30.00**.
- Cairo, 105 paid, Bosta 65 + 1% of 1,105.00 (11.05): 105 − 76.05 = **+28.95**.
- Free shipping (0 paid), Cairo Accurate: **−75.00**, shown as a loss (red, with a minus sign and the word "loss").
- Returned parcel, with a return fee of 75 set for that courier: **−75.00**. No return fee set → "fee unknown" (C2.3).
- Orders not delivered or returned yet are not counted, but are listed as "still with the courier".

### C4. Couriers page (new page in the sidebar, "Couriers"; the current Courier board stays as "Shipments")
- **Courier cards:** name, in use from, cash-collection %, active.
- **Rates table:** a governorate per row; delivery fee and return fee per courier side by side. Editing a price asks "from
  which day?" (default today) and keeps the old one in history. A **"What customers pay"** column shows the most common
  shipping charged on that governorate's orders in the last 60 days. Rows where the courier costs more than customers
  pay are marked "loss".
- **Shipping profit for a range:**
  - tiles: delivered orders, shipping paid, courier cost, shipping profit, fee unknown (count);
  - a table by governorate: orders, average paid, average cost, profit;
  - a table by order, worst first.
- **Unmatched governorates** list with the mapping picker.
- **Overcharge check:** a statement fee more than the rate by over 1.00 EGP is listed ("charged 90, agreed 75").
- The **Settings → order money** fee fields are replaced by a link to this page.

## D. Automatic money: what changes
It already exists and is live (Settings → Automatic order money, `docs/MONEY_RULES.md` 8c):
- **InstaPay:** recorded when paid.
- **Cash on delivery:** recorded **only when delivered**, never at "fulfilled" (which means handed to the courier, before
  money exists). Then the courier fee is taken off, and the transfer is recorded N working days later.

Changes:
1. The fee comes from C2.
2. Overview shows a line "Automatic order money: on since <date> · last run <time>", or a clear "off" with a link, so
   the owners can see it is working.
3. Factory and supplier payments stay manual expenses (that is what the owners allowed) but are faster through the
   cost-line **Pay** button (A2).

## E. Delivered profit (approved 2026-12-01)
Built after A–C, as designed in `2026-12-01-delivered-profit-design.md`, with these amendments:
- Product cost comes from section B (pieces).
- Delivery and return fees come from C2. The open "what does a returned parcel cost" question is answered by each courier's return fee.
- Its per-order table gains a shipping-profit column (C3).

## F. UI check, desktop and phone
On the local copy only (sample data), at **1440×900** and **390×844**, for every page, tab and dialog:
- no sideways scroll, nothing cut off, long names wrap;
- tables become readable on phone (stacked rows or a horizontal scroller with a visible hint);
- tap targets ≥ 44 px; dialogs fit the screen and their buttons are reachable with the keyboard open;
- loading, empty and error states exist and read well;
- amounts aligned, minus signs shown, green/red always with a sign or word;
- keyboard focus visible; no browser pop-ups.

Each problem gets a screenshot, a fix, and a screenshot after. The result is a short list for the owners: what was
wrong, where, and what changed.

## Tests that must exist (each with the numbers above)
- **A3:** the "Restock Dec 2026" example: 120.00 / 125.00, and the lines add back to 61,000.00 exactly.
- **A4:** 110.00 + 40 → 123.21 (12,321 piastres). An output with 0 before → its round cost. No prior cost → its round cost.
  Negative Shopify stock prefills 0.
- **A5:**
  - two rounds on the same day are combined into one step;
  - a batch row and a manual row on the same day: the batch row wins;
  - editing an earlier round recomputes the later average;
  - a late cost line recomputes;
  - an edit touching a closed month is refused and nothing changes;
  - un-receive removes the rows.
- **A2:**
  - a part-paid round has its full cost;
  - "owed" per line and per supplier;
  - payments never enter P&L (inventory category).
- **B:**
  - the pack of 3 = 366.42 and the line's gross profit = 533.58;
  - a fixed pack = components × quantity;
  - an unmatched piece → missing cost, not 0;
  - before the switch day the pack's typed cost is used;
  - P&L, Orders and commission give the same cost for the same order.
- **C:**
  - the fee precedence (statement > rate > unknown);
  - Bosta 65 + 1% of 1,105.00 = 76.05;
  - a rate change applies only from its date;
  - unknown governorate → flagged;
  - the migration keeps every existing order-money and Bosta test green unchanged.
- **C3:** +30.00, +28.95, −75.00 (free shipping), −75.00 (returned).
- **End-to-end** (`money-scenarios.test.js` style): create a round, pay two lines from different owners, receive it, sell
  a single Black and a build-your-own pack of 3, deliver both through Accurate in Cairo at 105 shipping. Then check:
  - P&L COGS = 123.21 + 366.42 = 489.63;
  - the shipping profit of each order = +30.00;
  - account and partner balances move only by the two payments and the automatic order money.

## Left to the builder
Table and column names. The exact phone layout per table. How the recompute is batched. Where the governorate list
lives (a JSON file is fine). How "in use from" is stored. The wording of messages, within the house style (plain words, no jargon).
