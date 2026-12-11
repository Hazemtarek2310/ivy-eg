# Reports & P&L: how the numbers are shown (proposal for the owners)

Date: 11 December 2026. Status: waiting for your yes or no on the checklist at the end. Nothing has been built yet.

## What is wrong today

The Reports page holds the money story of the business, but it is hard to read quickly. The profit and loss is a long list where costs and profits look alike, so you have to read every line to find the net result. Product cost and shipping profit are either hidden inside one line or only on the Couriers page. Several charts show the same figures twice, some labels overlap, and on a phone the Cash flow and Monthly pages turn into very long lists of zeros. Money that is a profit is shown in green without a plus sign, which our own rule says it must have.

**No number changes.** Every total, every margin and every amount stays exactly as it is today. Only how it is laid out, labelled and shown changes. A test will check that the data sent by the server is identical before and after the change.

The screenshots we took are in the working folder `/private/tmp/claude-501/s/115083170581/scratchpad/shots/rep-before/owner/`. They use sample data for June to December 2026, including one loss month (August). The amounts in them are not your real amounts.

## The top problems, ranked

### 1. Profit and loss is a list, not a picture (Profit & loss tab)
- **What you see today:** a table with about 15 lines. Sales, discounts, cost and profit lines look the same size. Net profit is at the bottom. (`reports-desktop.png`, `reports-phone.png`)
- **Why it is hard:** you have to read every line to see where the money goes. Nothing shows the size of each cost against the sales.
- **Proposed change:** add a waterfall at the top of the tab. It is a row of bars that starts at sales and steps down: sales, minus product cost, minus delivery, minus expenses, then net profit. Each step is labelled with its amount. The full table stays under the picture for the detail.

```
[ Sales ]  [ Product cost ]  [ Delivery ]  [ Expenses ]  [ Net profit ]
 34,340     -17,044           -2,550        -7,000         +11,115 EGP
 |######|   |####|  falling    |#|  falling   |##|  falling   |###|  ends at the net result
```

### 2. Product cost and shipping profit are not visible in the P&L (Profit & loss tab)
- **What you see today:** one line "Product cost of items sold" and one line "Packaging & delivery" that mixes packaging with courier fees. Shipping profit (what each delivery earned or lost) is only on the Couriers page. (`reports-desktop.png`)
- **Why it is hard:** you cannot see the cost of the stock from production rounds, or whether delivery is paying for itself, without leaving the page.
- **Proposed change:** split the lines: "Product cost (from production rounds)", "Packaging", "Delivery (courier fees)". Under the P&L, add one line "Shipping profit" with a link to Couriers & rates. The figure comes from the same calculation the Couriers page already uses, so it matches that page.

```
Sales ............................ 34,340
  Product cost (production rounds) -17,044
  Packaging ........................  -2,550
  Delivery (courier fees) .........  (split from the old line)
= Gross profit ....................  +18,115
  Shipping profit (see Couriers) ...  +N
```

### 3. Profit in green has no plus sign (Profit & loss, Monthly, Cash flow, Month close)
- **What you see today:** gross profit, net profit and monthly profit numbers are green with no sign, for example "18,115 EGP". Losses are red with a minus sign. (`reports-desktop.png`, `reports-monthly-desktop.png`, `reports-close-desktop.png`)
- **Why it is hard:** our rule says green and red must always come with a sign or a word, so colour is never the only clue. Green positives do not meet that rule.
- **Proposed change:** add a plus sign to every positive profit, for example "+18,115 EGP". Keep the minus sign on losses. Use the same minus sign everywhere: today the margin column shows "-126.0%" with a plain hyphen, while the amounts use a proper minus.

### 4. Monthly tab fills up with empty months and has no values on the bars (Monthly tab)
- **What you see today:** January to May are rows of "0 EGP" that push the real months down. The bar chart shows no numbers; you have to hover to read a month. On a phone the table turns into a long list of cards and the month labels run together ("AugSept"). (`reports-monthly-desktop.png`, `reports-monthly-phone.png`)
- **Why it is hard:** the five empty months hide the real picture, and the bars cannot be read without hovering.
- **Proposed change:** hide months with no activity and show a single line "No activity: Jan to May" above the table. Put the net profit amount on each bar. Add a "Table" button under the chart, like the one the other charts already have. On a phone, show the labels for every second month.

### 5. Sales analysis is one very long page with a few hard-to-read parts (Sales analysis tab)
- **What you see today:** about 13 cards and charts in one column. The "Best hours" axis reads "10p11p" where two labels overlap. The customer cohort table is cut off at the right edge on a phone ("MO" is cut). Five summary tiles leave a gap on the second row. (`reports-sales-desktop.png`, `reports-sales-phone.png`)
- **Why it is hard:** it takes a long scroll to find the question you came with, and some parts are unreadable.
- **Proposed change:** group the cards under three headings: "What sold", "Who bought", "When they bought". Show every third hour on the hour axis. On a phone, show the cohort table as a horizontal swipe with a visible edge, or as a stacked list. Lay the summary tiles out in a full row.

```
WHAT SOLD      [Sales by size] [Best sellers] [Size x product] [Colours] [Packs vs singles]
WHO BOUGHT     [New vs returning] [Governorates] [Discount codes] [Cancellation reasons] [Cohorts]
WHEN THEY BOUGHT [Best days] [Best hours: 12a 3a 6a 9a 12p 3p 6p 9p]
```

### 6. Delivery repeats the same figures and mixes hours with days (Delivery tab)
- **What you see today:** the governorate figures appear once in a table and again in a bar chart "Median delivery by governorate". In one column, "Median ship time" shows "33 h" for one row and "2.0 days" in another. (`reports-delivery-desktop.png`, `reports-delivery-phone.png`)
- **Why it is hard:** the same story is told twice, and the units change within a column, so the values cannot be compared quickly.
- **Proposed change:** keep one view per question. Keep the bar chart for delivery days (the question "which governorate is slowest"), and move the rest into the table. Show each column in a single unit: hours under two days, and days from two days up, with the unit written in the column heading.

### 7. Cash flow starts with a forecast and ends in a very long table (Cash flow tab)
- **What you see today:** 12 forecast numbers come before the monthly picture. The monthly table has ten money columns. On a phone it becomes about 5,500 pixels of stacked cards, and eight of the twelve months are zeros. (`reports-cashflow-desktop.png`, `reports-cashflow-phone.png`)
- **Why it is hard:** the first question, "is there enough cash", is answered after a long scroll, and the monthly table has too many columns to compare.
- **Proposed change:** put three tiles first: cash in accounts, owed to factories, and expected cash in 90 days. Then the net cash chart. Then a monthly table with five columns: month, cash in, cash out, net, closing. The other columns (partner money, withdrawals, stock purchases) open from the month's row. Hide months with no activity, as in problem 4.

### 8. The tab bar and summary tiles are awkward on a phone (every tab)
- **What you see today:** the tab row runs off the right edge ("Delive…", "Expor…") with no sign that it scrolls. On the P&L, the three tiles leave one alone on the second row. (`reports-phone.png`, `reports-channels-phone.png`)
- **Why it is hard:** a tab that is cut off looks like it does not exist, and a lone tile looks unfinished.
- **Proposed change:** on a phone, scroll the tab row with the selected tab kept in view, and fade the right edge to show more is there. Lay the tiles out in one row of three where they fit, and as a full-width row otherwise.

### 9. Channels: the bars look almost the same (Channels tab)
- **What you see today:** the five channel bars are nearly the same length and show only the amount. The campaign table repeats the channel numbers. (`reports-channels-desktop.png`, `reports-channels-phone.png`)
- **Why it is hard:** you cannot see which channel earns the most share.
- **Proposed change:** add each channel's share of revenue to its bar label, for example "Facebook 22%". Merge the campaign table into the channel view with one "Share" column.

### 10. Charts have no table view and no clear labels (all chart pages)
- **What you see today:** the bar charts for months, weekdays, hours and sales by size show values only when you hover. Only the time-series charts have a "Table" button, and the Monthly and Cash flow bar charts do not. (`reports-sales-desktop.png`)
- **Why it is hard:** you cannot read a value on a phone, where there is no hover, and the printed page loses the numbers.
- **Proposed change:** add the same "Table" button to every chart, and show the value on each bar where there are fewer than about 12 bars.

## Phone layout (applies to every problem above)
- Money tables become a card per row with the label above the amount, as the Monthly tab does now.
- Tab row scrolls with a visible edge (problem 8).
- Charts keep their labels by skipping every second or third one, never by overlapping.
- Nothing is cut off at the right edge of the screen.
- Tap targets stay at least 44 px high. The phone audit found none below this today.

## Checklist for the owners (answer yes or no to each)

1. Profit & loss: add a waterfall picture (sales, product cost, delivery, expenses, net profit) above the table.
2. Profit & loss: split product cost, packaging and courier fees into separate lines.
3. Profit & loss: add a "Shipping profit" line that links to Couriers & rates.
4. Every page: add a plus sign to profit amounts, and use one minus sign everywhere.
5. Monthly: hide months with no activity and show a note instead.
6. Monthly: show net profit on each bar.
7. Sales analysis: group the cards into "What sold", "Who bought" and "When they bought".
8. Sales analysis: show every third hour on the hour chart, and fix the cut-off cohort table on a phone.
9. Delivery: remove the repeated bar chart and use one unit per column.
10. Cash flow: put the three key tiles first, then a five-column monthly table, with the other columns opening from each row.
11. Phone: scrolling tab row with a visible edge, and tiles laid out in rows of three.
12. Channels: show each channel's share of revenue, and merge the campaign table into the channel view.
13. Every chart: add a "Table" button, and show values on bars where there are few bars.

Once you answer, I will build only the items you say yes to, run the build and the tests (including the test that the data is identical), and take new screenshots before and after.
