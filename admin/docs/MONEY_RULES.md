# Money between the partners: the rules

How the dashboard decides who owes whom, how to record every real situation, and how to check the numbers
yourself. Every rule here is enforced in `server/money.js` and tested in `tests/partners.test.js`,
`tests/partners.api.test.js` and, for gifts, friends & family and creators (section 8), `tests/gifts.test.js`.

All amounts are Egyptian pounds (EGP). Inside the system they are stored as whole piastres (1 EGP = 100
piastres), so no amount is ever rounded by accident.

## 1. The one rule

**Whatever the partners put into the brand, or take out of it, must in the end follow the shares.**
With three equal partners (33.33% each = exactly one third), everyone must have put in the same.

Three kinds of things count as a partner putting money in or taking it out:

| What happened | How it counts for that partner |
|---|---|
| They paid a brand expense **from their own pocket** (personal card, personal InstaPay, cash) | + put in |
| They **put money into a brand account** (bank, cash box, InstaPay) | + put in |
| They **took money out** of the brand (profit payout, paid back, took cash for themselves) | − taken out |

Every one of those is shared by the shares on its date. For each movement:

```
change in a partner's balance = what they put in (or −took out) − their share of it
```

A partner's **balance** is the sum of those changes, plus or minus payments made directly between partners.

- **Ahead** (positive): the others owe them.
- **Behind** (negative): they owe the others.
- All balances always add up to exactly **0.00**: what one is owed is exactly what the others owe.

**Expenses paid from a brand account do not change anyone's balance.** That money already belonged to
everyone, so it is shared automatically.

## 2. Worked examples (check them with a calculator)

Three partners, one third each.

**Meta ads 3,000 paid by Partner 1 with their own card.**
Partner 1 put in 3,000. Each partner's share is 1,000.
Partner 1: +3,000 − 1,000 = **+2,000** (ahead). Partners 2 and 3: 0 − 1,000 = **−1,000** each.

**Partner 1 puts 30,000 into the bank.**
Partner 1: +30,000 − 10,000 = **+20,000**. Partners 2 and 3: **−10,000** each.
On their cards: "Still to put in to match the others: **30,000**".

**Split expense: Meta ads 3,000 = 2,000 from Partner 1's pocket + 1,000 from the bank.**
Only the 2,000 from the pocket is a contribution. Partner 1: +2,000 − 666.67 = **+1,333.33**.
Partners 2 and 3: **−666.67** each. The bank goes down 1,000. Profit sees one expense of 3,000.

**Partner 1 takes 5,000 out of the cash box for themselves.**
Partner 1: −5,000 + 1,666.67 = **−3,333.33** (behind). Partners 2 and 3: **+1,666.67** each.

**Profit payout of 9,000 split by shares** (3,000 each): nobody's balance changes.

## 3. Evening up: three ways

The Partners page shows all three, with exact amounts. Pick one, do it for real, then press **Record as done**.

| Way | What happens | Example: Meta ads 3,000 paid by Partner 1 |
|---|---|---|
| **Put money into the brand** | Partners who are behind deposit into a brand account until everyone has put in the same | Partners 2 and 3 each put 3,000 into the bank |
| **The brand pays back** | A brand account pays the partners who are ahead | The bank pays Partner 1 3,000 |
| **Pay each other** | Partners pay each other directly; brand accounts don't change | Partners 2 and 3 each pay Partner 1 1,000 |

All three end with every balance at exactly 0.00. Only record one of them: if you record two, the
dashboard does not hide it. The partner who was paid twice simply shows as behind.

How the amounts are worked out:
- "Put money in": each partner deposits `their share of the total − their balance`. The total is chosen so
  the partner furthest ahead deposits nothing, and round numbers stay round (30,000, not 29,999.99).
- "The brand pays back": each partner receives `their balance + their share of the total`. The partner
  furthest behind receives nothing. The account must have enough money in the books.
- "Pay each other": the fewest payments, largest debts first.

The screen sends back exactly the amounts it showed. If anything was recorded in between, the server
refuses ("The balances changed…") and shows the new amounts, so nobody records based on old numbers.

## 4. How to record real situations

| Situation | Record it as |
|---|---|
| A partner paid a brand cost with their own card or cash | Expense → Where the money came from: **A partner's own pocket** |
| A cost was paid partly by a partner and partly from a brand account | Expense → **Split** → one line per source; the lines must add up to the total |
| A partner put money into the brand bank or cash box | Cash & accounts → money put in (capital in) |
| The brand paid a partner back for something they paid | Partners → Even up → The brand pays back (or Cash & accounts → withdrawal, type "Reimbursement") |
| A partner took brand money for themselves | Cash & accounts → withdrawal, type "Drawings" |
| A customer paid into a partner's **personal** InstaPay | Two steps: record the sale into an account (e.g. InstaPay), then a withdrawal from that account to that partner. They are now holding brand money, so their balance goes down. |
| Profit is shared out | Partners → Profit distribution |
| One partner paid another back directly | Partners → Even up → Pay each other → Record this one |
| A new partner joins, or shares change | Partners → Change shares, with the date it starts. Earlier movements keep the old split. |

Expenses waiting for approval count **nowhere** (not in balances, accounts or profit) until another
owner approves them. The balance cards show what would change ("Waiting for approval").

## 5. Rounding: where a piastre goes

Splitting 100.00 three ways gives 33.34 + 33.33 + 33.33. The parts always add up exactly to the
total (largest remainder method, exact integer maths). When the shares are equal, the extra piastre
**rotates** between partners (it depends on the entry's number), so over many entries nobody always pays
it. Tested: 300 splits of 1.00 EGP leave each partner exactly 100.00.

Rows recorded together (a split expense, an even-up round, a profit payout) share a group and are split
**once, as one movement**. That keeps evening up and profit payouts exact to the piastre.

## 6. The books check (Partners page)

| Check | Means |
|---|---|
| Partner balances add up to exactly 0.00 | Nothing was lost or created |
| Every partner statement ends on the balance shown | Each statement explains its card exactly |
| Every expense says where its money came from | Exactly one account or one partner per part |
| Split and grouped entries are consistent | All parts share date, kind, category and approval state |
| No brand account is below zero | Otherwise money coming in wasn't recorded, or an opening balance is missing |
| Nothing is waiting for approval | Waiting expenses are not counted yet |

"Problem" means the numbers can't be trusted until it's fixed. "Check" means a person should look.

## 7. The partner statement

Every movement that changed a partner's balance, with:

| Column | Meaning |
|---|---|
| Amount | The whole movement (e.g. the full expense, incl. parts paid from brand accounts) |
| They put in / took out | What this partner put in (+) or took out (−) |
| Their share | Their part of what everyone put in or took out in that movement |
| Change | Put in / took out − share |
| Balance | Line above + change |

It starts with an **opening balance** (everything before the chosen dates), so the closing balance always
equals the balance on the partner's card. Print it from the page.

## 8. Gifts, friends & family and creators

Not every order is a sale. Each order has a **purpose**, set by its Shopify tag, by a rule, or by you. See
[OPERATIONS.md](OPERATIONS.md) (Order purposes) for the tags and how to change one.

| Purpose | What it is | Where its money goes |
|---|---|---|
| **Sale** (the default) | A normal sale | Revenue, cost of goods, orders, average order |
| **Friends & family** | A real sale at a lower price | Revenue and cost of goods, with the sub-line "of which friends & family". Not in the average order |
| **Gift** (influencer, UGC, giveaway, other gift) | Not a sale, not an order | **Gifts & seeding**, its own operating cost line |

Gift rules:
- **Product cost** of the gifted pieces (at the cost on the order date) goes to Gifts & seeding, not to cost of
  goods. Profit still falls by that amount.
- **Courier fees** on the imported Accurate statement for that gift also go to Gifts & seeding. The statement's
  fee is booked as the expense category **Courier & delivery**, which the P&L shows under **Packaging & delivery**
  (direct costs). That is the line they leave. A courier expense moved to an operating category leaves that line
  instead. If the statement line is in an inventory or excluded category, nothing moves.
- If the recipient **paid shipping**, that money reduces the gift's cost. It never shows as revenue.
- A **cancelled gift** has no product cost (nothing was given), but its courier fees still count, for example a
  return fee.
- **Refunded pieces** of a gift have no cost.
- **Product cost on a date** is the latest cost entered on or before that date. Orders before a product's **first** cost use that first cost (costs are usually entered after the first sales). A product with no cost at all is listed as missing.
- Gifted pieces with **no product cost** are listed on Products & stock as a warning.

Worked example 1: a gift of 2 pieces that each cost 105 EGP, with a 60 EGP courier fee on the statement.

| Line | EGP |
|---|---|
| Product cost: 2 × 105 | 210 |
| Courier fee on the statement | 60 |
| **Gifts & seeding** | **270** |
| Revenue | 0 |

The order is not counted as an order. Net profit falls by 270.

Worked example 2: a friends & family order. Pieces that cost 105 in total are sold for 200, no shipping.

| Line | EGP |
|---|---|
| Revenue | 200 |
| Cost of goods sold | 105 |
| **Profit** | **95** |

The average order value of normal sales does not change, because friends & family orders are left out of it.

Creators (influencers and UGC creators):
- Once a creator has **linked gift orders or expenses**, their **total cost** = the product cost of their gift
  orders + the courier fees on those gifts − the shipping the recipients paid on those gifts + the approved
  expenses linked to them. Cancelled gifts add no shipping income, as in the P&L (their courier fees still count).
- A creator's **sales** = normal sales made with their discount code. Gifts and friends & family never count.
- **Return** = sales ÷ total cost. This applies once the creator has linked gifts or expenses.
- Before that, the card uses the cost and fee typed on the creator by hand: total cost = cost + fee, and
  return = sales ÷ (cost + fee).
- For a creator with nothing linked yet, the return shows "—" until their discount code has sales, or when the
  hand-typed cost plus fee is 0.
- Product-cost figures (product cost, shipping fees, total cost, and the return of creators with linked gifts or
  expenses) are shown only to roles that can see costs. Everyone who can see Marketing still sees the sales and
  the hand-typed figures, as before.

| Situation | How to record it |
|---|---|
| Free package to an influencer, UGC creator or giveaway winner | In Shopify: a discount that takes off the full price, plus free shipping. Add the tag `gift-influencer`, `gift-ugc` or `gift-giveaway`. Then link the creator on the order (Orders → open the order → Purpose). |
| Any other free gift | Shopify: same discount. Tag `gift-other`. |
| Gift with no tag | If every item is fully discounted (shipping isn't counted), it is suggested as "other gift" and waits in **To classify**. Choose its purpose there; your choice is kept. |
| A UGC or influencer fee you pay | Expenses → new expense → category **Influencers & gifting** → **Creator (optional)** field (for people who can see Marketing; it appears once at least one creator exists). Approve it as usual. |
| Friends & family order | In Shopify: a partial discount, tag `friends-family`. Or choose "Friends & family" on the order. |

The automatic suggestion only ever applies to an order the first time the dashboard sees it. A later price change,
refund or sync never changes a purpose by itself. A purpose you set by hand is never overwritten. Nothing dated
in a closed month changes, and a purpose change there is refused, the same as any other change to a closed month.

## 8b. IVY partners: commission on a creator's code

A partner (a creator in Marketing → Influencers with a discount code) can earn a commission on the sales made with
their code. The rate is set per partner (Marketing → IVY partners → edit), stored in basis points (10% = 1000).

| Rule | Detail |
|---|---|
| Which orders | Sale orders whose discount codes include the partner's code (any letter case). Test and excluded orders never. |
| Sales of an order | Products after discounts, minus refunds, **without delivery**: `subtotal − discounts − refunded`, never below 0. The same number as the Revenue column on the Discount codes tab. |
| When it is earned | Only when the order is **delivered and paid**: delivered by the shipments-board rules (Shopify delivery status or a courier statement) and Shopify says paid (or partially refunded). Placed, with the courier, delivered-not-paid, returned and cancelled orders earn nothing. |
| Rounding | Commission is worked out per order, rounded half up to the piastre, then added up, so the statement adds up line by line. |
| Period | Orders are grouped by their order date. A January order delivered in February shows in January's statement once it is paid. |
| Balance ("Owed now") | All dates: commission earned on every delivered & paid order − approved payouts. Negative means the partner was paid ahead (for example after a refund); it comes off the next payout. |
| Payouts | Recorded as an ordinary **expense** in the **Partner commission** category, linked to the partner ("Record payout" opens the expense form filled in). Approval, who paid it and the owners' balances follow sections 1–6 like any expense. Waiting expenses show as "waiting for approval" and do not lower the balance. The category is found by a fixed key, so renaming it is safe. |
| Statement PDF | Lists only delivered & paid orders, with customers as first name + last initial (no phone or address). |

Worked example (10% commission, code SARA10):

| Order | Sales | Status | Commission |
|---|---|---|---|
| #1 | 1,000 − 100 discount = 900.00 | Delivered & paid | 90.00 |
| #2 | 500 − 50 − 100 refunded = 350.00 | Delivered & paid (partly refunded) | 35.00 |
| #3 | 900.00 | With the courier | 0 (90.00 if it arrives and is paid) |
| #4 | 900.00 | Returned | 0 |

Earned: 125.00. After a payout of 100.00 is approved, owed now is 25.00. Tested in `tests/partner-deals.test.js`.

## 8c. Automatic order money (Cash & accounts)

When switched on, the dashboard records what orders do to the brand's accounts by itself (`server/ordermoney.js`,
run after every Shopify sync and by the scheduled sync). Only orders paid or delivered **after the switch-on
moment** count: older ones were already counted through imported courier statements.

| Order | Recorded | Account |
|---|---|---|
| Payment method "InstaPay", Shopify says paid | Sale on the order date: total − refunds | InstaPay account (CIB InstaPay) |
| Cash on delivery, delivered (Shopify delivery or courier statement) | Sale on the delivery date: total − refunds (the courier holds it) | Courier (COD held) |
| same | Courier delivery fee (expense, Courier & delivery): the courier's price for the governorate on the handover day, from the Couriers & rates page (section 8e). Accurate Cairo 75 | Courier (COD held) |
| same, N working days after delivery (Friday and Saturday not counted; N = 3) | Transfer of the rest (sale − fee) | Courier → InstaPay account |

Worked example: a Cairo order of 1,105 EGP delivered on Thursday 19 Nov. Courier +1,105 and −75 fee on 19 Nov;
on Tuesday 24 Nov 1,030 moves to CIB InstaPay. The courier account is back to 0; CIB InstaPay is up 1,030; the
75 is a delivery cost in profit.

- Each part is recorded once (reference `auto:<order>:<part>`, unique). Every run compares with the order: a refund
  lowers the sale, a cancelled order loses its rows. Gifts, test and excluded orders are never recorded.
- Nothing dated in a closed month is added, changed or removed.
- These rows cannot be edited or deleted by hand; they follow the order. Switching off keeps what was recorded.
- A courier statement import records only statuses for orders handled here, and money only for the others.
- Unknown fee (no price for the governorate, an unmatched or ambiguous governorate text, or a courier with no price yet):
  no fee is taken off, the order is flagged, and the fee is never counted as 0. The next run adds the fee once a price
  exists. See 8e.
- Sales recorded here only move account balances. Revenue and profit still come from the orders themselves.
- The fee comes from the Couriers & rates page (section 8e), not from Settings. Settings → order money keeps only
  the on/off switch, the two accounts and the working days.
- Tested in `tests/order-money.test.js` and `tests/couriers.test.js`; the round → delivery numbers are in
  `tests/money-scenarios.test.js` (section 8d and 8e examples).

**Bosta.** Bosta's price is the one in force on the handover day, from the day Bosta is marked "in use" on the Couriers
& rates page. Bosta's fee for an area + its cash-collection % of the cash (InstaPay orders pay no cash %). Example: Cairo
65 EGP, 1%, order 1,105 EGP → fee 65 + 11.05 = 76.05, transfer 1,028.95. Before Bosta's day, Bosta parcels show
"fee unknown" (section 8e).

**Bosta live status** (`server/integrations/bosta.js`, Settings → Integrations → Bosta). Bosta's webhook sends each
parcel's status; it is stored in `courier_parcels` and only decides an order's delivery status (shipments board,
the delivery date used here, partner commission), together with statements: whichever is newer wins
(`LATEST_COURIER_JOIN` in `server/shipments.js`). It never records money by itself. Customer-return and exchange
parcels never undo a delivery; lost or damaged parcels stay "with the courier", marked lost. Tested in
`tests/bosta.test.js`.

## 8d. Production rounds and product cost (Products → Production)

A **production round** is one batch of making: for example "Restock Dec 2026". It has **cost lines** (the bills:
fabric, straps, sewing, labels, transport, a dye for one product only…) and the **pieces it makes**. Each cost line is
typed once, as the price agreed. Paying a bill is recorded with **Pay** on that line; the payment never changes the
cost, it only shows what is still owed.

- **The round's cost is its cost lines.** Payments do not add to it. A round paid only in part still has its full
  cost; a line paid too much shows "overpaid", and the extra is not added to cost.
- **Cost per piece.** Shared lines are split over all good pieces; a line for one product only is split over that
  product's good pieces.

  ```
  shared per piece   = shared lines ÷ all good pieces
  cost per piece     = shared per piece + that product's own lines ÷ its good pieces
  ```

  Worked example, "Restock Dec 2026": Fabric 38,000.00, Straps & elastic 9,000.00, Sewing 10,000.00, Labels & tags
  2,520.00 (all products), Black dye extra 1,480.00 (Black only). Total 61,000.00. Black: 296 good pieces. White:
  200 good pieces.
  - shared per piece = 59,520.00 ÷ 496 = **120.00**
  - Black = 120.00 + 1,480.00 ÷ 296 = 120.00 + 5.00 = **125.00**
  - White = **120.00**
  - Check: 296 × 125.00 + 200 × 120.00 = 37,000.00 + 24,000.00 = **61,000.00**, the total of the lines.

- **Good pieces, not planned pieces.** Defective pieces make the good ones cost more, which is the true cost.
- **The new average when the round is received.** The product's average is blended with the pieces already on the
  shelf, using the number the owner confirmed as "already in stock before the round":

  ```
  new average = (pieces before × old cost + good pieces × cost per piece) ÷ (pieces before + good pieces)
  ```

  Worked example, received 15 Dec 2026: Black had 40 pieces before, at 110.00 → (40 × 110.00 + 296 × 125.00) ÷ 336
  = 41,400.00 ÷ 336 = 123.21 (exactly 123.2142…; stored as 12,321 piastres). White had none before, so its new
  average is 120.00.
- **Pieces before the round** are filled in from Shopify's stock and can be changed. Negative stock counts as 0.
  If the round is already added in Shopify, subtract it there first, or the count is too high.
- **Received in one go.** A round is marked received once, when everything has arrived. Pieces sold before that day
  keep the older cost. The Receive window shows the new average before you save it.
- **Same day.** Two rounds received on the same day for one product count as one step. A round cost and a typed
  cost on the same day: the round wins; the typed one is kept and shown as replaced.
- **Changes go forward.** Editing a received round, deleting it, or adding a late bill (transport that arrives later)
  recalculates every later average of those products, in date order. Nothing is half-changed: if a closed month would
  change, the whole edit is refused and the month is named (for example "December 2026 is closed").
- **Undoing.** Un-receive removes the round's averages and puts the older cost back. A received round cannot be
  cancelled or deleted until it is un-received.
- **Old batches.** Rounds received before this change show "Received before automatic cost". Their cost is the one
  already typed in. Press **Use for cost** to make a round count, after the usual checks.
- **A product with no good pieces** cannot be received if it has its own bill. The message names the product.
- **Products that never come from a round** (accessories, old stock) keep a typed cost, labelled "typed".

**Packs cost the sum of their pieces (from the switch day).** A fixed pack or a build-your-own pack has no cost of its
own. From the switch day (Products → Products, the "Pack costs" card, "Change the day"), its cost is the sum of its pieces' costs on the
order date. Before the switch day, each order keeps the cost it had, so past months do not move.

Worked example, build-your-own pack of 3 ordered 20 Dec 2026, with Black, Black and White picked:
12,321 + 12,321 + 12,000 = 36,642 piastres = **366.42**. Sold at 900.00: gross profit on the line = 900.00 − 366.42 =
**533.58**.

- **A piece with no match, or with no cost yet,** makes that line "missing cost". It adds nothing to the cost total:
  it is left out and flagged as missing cost, and its units are listed separately so the gap is visible. It is never
  treated as a cost of 0.
- **Changing the switch day** shows the cost of production for each affected month before and after, and is refused
  if it would change a closed month.

**Round to the piastre.** Every stored amount is rounded once, half up, to whole piastres. The totals above are exact.

Example in cost of goods (P&L), one Black single and one pack of 3 in December 2026: 123.21 + 366.42 = **489.63**.

## 8e. Couriers & rates (Couriers & rates page)

**Couriers.** Each courier has a name, a cash-collection % (the fee on the cash it collects, for cash-on-delivery
orders), its delivery price for each governorate, a return fee, and the day it started being used. Accurate is
already set up and in use since before our records begin, with Cairo and Giza 75.00 and Alexandria and Damietta 120.00 and no return fee yet.
Bosta is set up, not yet in use. More couriers can be added at any time.

**Prices are dated.** Changing a price asks from which day it applies (default today). The old price is kept. A
price applies to orders handed to the courier on or after its day. A price in a closed month cannot be entered.

**Which courier an order used:** the courier's own parcel record (Bosta) or statement first; otherwise the courier in
use on the handover day (the Shopify fulfilment date, else the delivery date).

**The fee for an order, in this order:**
1. The courier's statement fee for that order (plus its return fee if it came back).
2. Else the price in force on the handover day for that courier and governorate, plus the cash-collection % of the
   cash collected (cash-on-delivery, delivered orders only).
3. Else **fee unknown**. The order is flagged and left out of every fee and shipping-profit total. Totals say
   "N orders not included: fee unknown", with a link to the price to fill in.

Worked example, Bosta, Cairo 65.00, 1% cash fee, order 1,105.00 delivered: 65.00 + 1% × 1,105.00 (= 11.05) = **76.05**.
InstaPay orders pay no cash-collection %: the same order paid by InstaPay costs 65.00.

**Shipping profit** (on each order and for a range):

```
shipping profit = shipping the customer paid − delivery fee − cash-collection fee     (delivered)
                = − return fee                                                         (returned or failed)
```

- Cairo, customer paid 105.00, Accurate 75.00 → **+30.00**.
- Cairo, customer paid 105.00, Bosta 65.00 + 1% of 1,105.00 (11.05) → 105.00 − 76.05 = **+28.95**.
- Free shipping (0.00 paid), Accurate Cairo → **−75.00**, shown in red as a loss, with the word "loss".
- Returned parcel, Accurate return fee 75.00 → **−75.00**. No return fee typed → "fee unknown", not counted.
- Still with the courier: listed, with no profit yet.

**Unknown governorate text.** Shopify's Egypt governorates, and 6th of October (counted as Giza) and Helwan (counted as
Cairo), are matched by name in English and Arabic. Text that names one governorate is matched. Text that names two
(for example "Cairo Giza") is flagged until an owner picks the governorate once; the choice is remembered for next
time. Orders from unmatched text show as "governorate unknown" until then.

**The "loss" tag on the rates grid.** It compares the courier's delivery price with what customers usually pay for
that governorate (the most common shipping charge in the last 60 days). The cash-collection % is not in that
comparison; it is counted order by order in shipping profit.

**Overcharge check.** A courier statement fee more than 1.00 EGP above the price is listed ("charged 90.00, agreed
75.00").

**When changes take effect.** A new price applies at once. Changing the days a courier is in use, a governorate
match, or a cash-collection % applies at the next sync (the Shopify sync runs every 15 minutes).

**Returns.** A return fee is unknown until it is typed on the Couriers page. A returned order with no return fee is
"fee unknown", not 0.

**Automatic order money** (8c) takes its fees from this page, so the fee and the shipping profit always agree.

## 9. For developers: where things are

| What | Where |
|---|---|
| All the rules (pure functions, no database) | `server/money.js`: `allocate`, `partnerEntries`, `partnerBalances`, `partnerStatement`, `evenUpPlan`, `bestEvenUp`, `settleUp`, `checkBooks`, `profitAndLoss` (gift and friends & family rules), `isGiftOrder`, `countsAsSale`, `countsInRevenue` |
| Order purposes: tags, automatic rule, classification, SQL filters | `server/purpose.js`: `PURPOSES`, `TAG_PURPOSE`, `classifyOrder`, `classifyOrders`, `sqlValid`, `sqlSale`, `sqlRevenue`, `sqlGift` |
| Creator totals and missing-cost products (pure) | `server/creators.js`: `creatorTotals`, `missingCostProducts`; route `GET /influencers`, `GET /products/missing-costs` in `server/routes/commerce.js` |
| Shipments board (pure rules and the query) | `server/shipments.js`: `shipmentGroup`, `shipmentRow`, `shipmentBoard`, `stuckWithCourier`, `STATUS_GROUP`, `STUCK_DAYS`; route `GET /shipments` in `server/routes/ops.js` |
| Purpose and creator edits | `PATCH /orders/:id` in `server/routes/commerce.js` (refuses closed months with 409); To classify list `GET /orders?status=to_classify` |
| Purpose columns, creator link on orders, shipment status | Migration `010_gifts_shipments.sql`; index for the board `011_courier_shipments_order_index.sql` |
| Gift and friends & family screens | `src/pages/Overview.jsx` and `src/pages/Reports.jsx` (the "of which" sub-lines) |
| Screens | `src/pages/Orders.jsx` (To classify tab, purpose card), `src/pages/Courier.jsx` (Shipments tab), `src/pages/Products.jsx` (missing-cost warning), `src/pages/Overview.jsx` (gift and stuck alerts) |
| Gift, friends & family, creator and expense-link tests | `tests/gifts.test.js` |
| Shipments board tests | `tests/shipments.test.js` |

Partner money:

| What | Where |
|---|---|
| Routes | `server/routes/money.js`: `GET /partners`, `GET /partners/:id/statement`, `POST /partners/even-up`, `POST /settle-up`, `POST /distributions`, split expenses in `POST/PATCH/DELETE /transactions` and `/approve` |
| Grouped rows | `transactions.group_id` (migration `008_money_groups.sql`); subtypes `split`, `top_up`, `pay_back`, `profit` |
| Screens | `src/pages/Partners.jsx` (Even up, balances, books check, statement), `src/pages/Expenses.jsx` (where the money came from, split) |
| Worked examples + 3,000 random histories | `tests/partners.test.js` |
| End-to-end through the API | `tests/partners.api.test.js` |

The random-history test checks, for 3,000 seeded random histories (2 to 5 partners, equal and unequal
shares, share changes, split expenses, grouped payouts, pending, rejected and deleted rows):
- balances sum to exactly 0;
- the order rows arrive in doesn't matter;
- pending, rejected and deleted rows change nothing;
- each balance equals its parts, and every statement ends on it (any date range);
- each of the three ways to even up brings everyone to exactly 0;
- every split is within one piastre of the exact share;
- account balances and profit match an independent count.

The tests were also checked by planting three deliberate bugs in the calculations; each was caught.

Rules for changing this code:
- Never change how existing rows are split without a migration plan. Balances are recalculated from all
  rows every time, so a rule change rewrites history.
- Keep `server/money.js` free of database access, and add a worked example to `tests/partners.test.js`
  for every new kind of movement. Gift and friends & family examples go in `tests/gifts.test.js`.
- New order queries should use the helpers in `server/purpose.js` (`sqlValid`, `sqlSale`, `sqlRevenue`, `sqlGift`; `sqlRevenue` is there for future use). These are the exceptions, which filter by hand:
  - the shipments board excludes test and excluded orders by hand, and keeps cancelled orders that were handed over first;
  - mark-paid (Shopify orders) excludes cancelled orders only;
  - abandoned-checkout recovery excludes test and cancelled orders;
  - the customers list filters `purpose = 'sale'` directly.
  Keep any such query consistent with `purpose.js`.
- `npm test` must stay green.
