# IVY Admin Dashboard: Plan

A private dashboard at **admin.ivy-wear.com** where the IVY owners run the business: sales, profit, expenses, stock, marketing, and the money between partners. It is built for 3 owners today, and adding partners, investors or staff later should not need a rebuild.

---

## 1. Modules

### 1.1 Overview (home screen)
- Today, this week and this month: sales, orders, net profit, average order value, and orders waiting to ship.
- Charts: sales over time, profit over time, and spend against revenue.
- Alerts: low stock, an expense waiting for approval, a courier payout overdue, ads spending with no sales.
- A quick "Add expense" button.

### 1.2 Sales and orders (from Shopify)
- Every order with status (paid, COD pending, fulfilled, returned, cancelled), governorate, items, shipping and discount.
- Filters by date, status, governorate and product, plus search.
- Breakdowns by product, colour, size, pack against single items, and governorate.
- Returns and cancellations: count, rate, reason, and the money lost on returned shipping.

### 1.3 Products, costs and profit
- Cost per product, broken down: garment, printing or embroidery, label, packaging, bag and card.
- A cost history, so profit on old orders uses the cost at that time.
- Profit per order, product and pack.
- Margin percentage, and the products ranked from best to worst margin.

### 1.4 Stock and production
- Production batches: factory, quantity, unit cost, date ordered and date received, and the amount paid against the amount owed to the factory.
- Raw materials: fabric, packaging boxes and labels.
- Stock levels from Shopify, the value of the stock, and how many days of stock remain at the current sales rate.
- Reorder suggestions.

### 1.5 Expenses
- Categories: ads, photo shoots, models, production, packaging, courier, tools and subscriptions, salaries, rent, gifting or influencers, and other.
- Each expense records the amount, date, category, **who paid**, the payment method, a receipt photo or PDF, and a note.
- Recurring expenses (monthly tools, salaries) are added automatically.
- Optional approval: an expense above X EGP needs a second owner to approve it.
- Budgets per category per month, with a warning when one runs over.

### 1.6 Partners and capital (the "who pays, who owes" part)
- Partners, each with an ownership percentage that has an **effective date**, so it can change when someone joins or shares change.
- **Capital in:** money a partner puts into the business.
- **Paid on behalf of the business:** an expense a partner paid from their own pocket. The business owes it back.
- **Withdrawals and profit payouts:** money a partner takes out.
- **Balances:** each partner's fair share compared with what they actually paid or took. It shows a "who owes who" summary with the fewest transfers needed to settle.
- **Settle up:** record a transfer between partners, or from the business to a partner. The history is kept.
- **Profit distribution:** at month end, net profit is split by share, and you choose whether to pay it out or keep it in the business.
- **Partner statement:** a per-partner page and PDF of everything they put in, paid and took.

Example: an ads bill of 3,000 EGP that Partner A paid alone. Each partner's share is 1,000, so B and C each owe A 1,000. This is unless the business repays A from its own cash, which you record as a settlement.

### 1.7 Cash and accounts
- The places money sits: bank, InstaPay, Vodafone Cash, cash held by each partner, and **the courier**, which holds COD money until it pays out.
- Every sale, expense and settlement moves money in or out of one of these places.
- You see the real cash position at any moment.

### 1.8 Courier and COD reconciliation
- For each shipment: the COD amount expected, the amount collected, the courier fee, and returns.
- Matches courier payouts to orders, so you see what the courier still owes you.
- Covers the delivery fee you charge (105 or 135 EGP) against what the courier charges you.

### 1.9 Marketing
- **Meta Ads (Facebook and Instagram):** spend, reach, clicks, cost per purchase and ROAS, per campaign and per day.
- **TikTok Ads**, if you use them: the same metrics.
- **Instagram:** follower growth and post and reel performance.
- **Real ROAS:** ad spend compared with Shopify sales and profit for the same days, not just Meta's own number.
- Influencer and gifting tracker: who, what was sent, its cost, the code used, and the sales it brought.
- Discount code performance.

### 1.10 Customers
- Repeat customers, lifetime value, top customers, and new against returning.
- A governorate map.
- Customers who returned or refused delivery more than once, flagged as COD risk.

### 1.11 Planning
- A calendar of drops, shoots, content and campaigns.
- A task list with an owner and a due date for each task.

### 1.12 Reports
- Monthly profit and loss.
- Cash flow.
- Partner statements.
- Expense breakdown.
- Product profitability.
- Export to Excel and PDF.

### 1.13 Team and security
- Login for each owner, and later staff.
- Roles: Owner (everything), Partner (everything except settings), Staff (orders, stock and expenses only, with no partner money), Viewer (read only).
- An activity log of who added, edited or deleted what.
- Two-factor login.

### 1.14 Notifications
- A daily summary by email or WhatsApp: yesterday's sales, profit, ad spend and alerts.
- Instant alerts for low stock, a large expense, and an approval needed.

---

### 1.15 Added in wave 2
- **Month close:** a closed month cannot be changed until an owner reopens it, and its P&L is saved at closing. Closing is refused while expenses still wait for approval.
- **Backup and restore:** one file with every record and receipt. Restore replaces all the data and signs everyone out.
- **Factory payments:** each production batch shows paid against owed. Payments are expenses linked to the batch, and suppliers are summarised.
- **Restock planner:** for each size, stock, sales per day, days left, incoming and the suggested reorder. A batch can be created from the suggestion.
- **Supplies:** boxes, bags and cards. Stock is estimated from counts, deliveries and orders since the last count. A low supply raises an alert.
- **Cash flow and forecast:** monthly cash in and out. Expected cash in 30, 60 and 90 days, after recurring costs, factory debt and COD still to collect.
- **Sales analysis:**
  - size, colour, packs against single items;
  - size × product heatmap;
  - best days and hours (Cairo time);
  - governorates, discount codes;
  - returns, cancellations and shipping lost on returns;
  - new against returning, and monthly customer cohorts.
- **Targets:** monthly revenue, orders, profit and an ad spend limit, with progress and a projected end of month.
- **Daily summary:** yesterday's numbers as text to send on WhatsApp.
- **Customer CRM:** a page per customer with notes, tags, a COD block flag (shown on their orders) and a WhatsApp link.
- **Search:** Ctrl K anywhere.
- **Brand look:** black, white and light grey, Helvetica, the IVY logo and favicon, and motion based on transitions.dev patterns.

### 1.16 Added in wave 3: deeper Shopify connection
- **Packs opened into pieces:** sizes, colours, best sellers and restock count every piece inside a pack. Fixed pack contents are set once. Unmatched pieces can be matched by hand.
- **Pack insights:** which products and sizes are picked in Build Your Own packs, the most common combinations, and a suggested pack cost from its pieces.
- **Stock gap:** pieces sold in packs, which Shopify does not take off the real products' stock by itself (unless the owners do it by hand or with a bundles app).
- **Abandoned checkouts:** a recovery list with a ready WhatsApp message and the checkout link, marked contacted, and recognised as recovered when the customer orders later.
- **Delivery times:** hours to ship, days to deliver, by governorate and courier.
- **Sales channels:** where buyers came from (Instagram, Facebook, TikTok, Google, direct) and UTM campaigns, from Shopify's own visit data.
- **Order detail:** delivery dates, tracking number, where the buyer came from, Shopify's risk check and the order note.
- **Costs from Shopify:** import "Cost per item" into the cost history.
- **Connection check:** permissions granted, shop details, locations, payment methods and line notes actually seen.
- **Keep Shopify stock right (option 3):** pieces sold in packs come off the real products' stock in Shopify, and go back on cancellations and restocked refunds. Off by default, starts from the moment it is switched on, preview first, automatic only after one manual run, idempotency key per change.
- **Writes to Shopify** (optional, previewed, logged, never repeated):
  - mark COD orders paid after a courier statement;
  - create influencer discount codes.

## 2. Integrations

| Service | What we get | What you need to do | Notes |
|---|---|---|---|
| **Shopify Admin API** | Orders, products, stock, customers, refunds, discounts | Shopify admin: Settings → Apps → Develop apps → create an app with read scopes → copy the token | The theme token can't do this, so it needs its own token. Near real time through webhooks |
| **Meta Marketing API** | Ad spend, ROAS, campaigns, daily insights | A Meta Business account, a system user with `ads_read` on the IVY ad account | Free. Read only, so ads can't be changed by the dashboard |
| **Instagram Graph API** | Followers, post and reel insights | The existing Instagram token, with an insights permission added | Already partly set up for the storefront |
| **TikTok Business API** | TikTok ad spend and results | A TikTok Ads account and a developer app | Only if you run TikTok ads |
| **Google Analytics 4** | Visitors, conversion rate, traffic sources | GA4 on the store, and a service account | Optional |
| **Courier** | Shipment status, COD collected, payouts | Ask the courier whether they have an API | If they don't, we import their Excel statement |
| **Bank, InstaPay, Vodafone Cash** | Transactions | None | No public APIs in Egypt, so these are entered manually or imported from a statement |
| **WhatsApp Cloud API** or email | Daily summary and alerts | A Meta WhatsApp Business number, or just email | Email is the simplest start |

All API keys stay on the server and are never sent to the browser.

---

## 3. Technology (as built)

- **Front end:** React and Vite. Works on phones, with light and dark mode, in the IVY black and white style.
- **Server:** Node.js (Express). Every role permission is checked on the server, not only hidden in the screens.
- **Database:** **Postgres**.
  - On your computer it runs inside the app (PGlite), so there's nothing to install.
  - In production you set `DATABASE_URL` to a hosted Postgres (Neon or Supabase). The same SQL runs on both.
  - Money is stored in piastres (whole numbers), so there are no rounding errors.
  - Dates are counted in Cairo time, with daylight saving handled.
- **Logins:**
  - Email and password (scrypt hashing), two-factor codes from an authenticator app, and 14-day sessions in secure cookies.
  - Repeated wrong attempts are blocked, and requests from other websites are refused (CSRF protection).
  - Every change is written to the activity log.
- **Receipts:**
  - Uploaded files are checked by their actual content, not just the file name, so a renamed file can't pass as a receipt. JPG, PNG, WEBP, HEIC and PDF are accepted, up to 10 MB each.
  - They're stored on disk locally. Production needs an object store (Vercel Blob, Cloudflare R2 or S3), and the storage code is built so it can be swapped.
- **Integration secrets** (Shopify and Meta tokens) are encrypted in the database (AES-256-GCM) and never sent to the browser.
- **Hosting:** Vercel or any Node host, plus a hosted Postgres, at `admin.ivy-wear.com` through a CNAME record in Namecheap.
- **Tests:**
  - Money rules: shares, rounding, settling up, profit and loss, and Cairo dates.
  - The full API: roles, approvals, receipts, the Shopify and Meta mapping (against sample API responses), courier import, recurring costs and two-factor login.
  - Browser checks of every page.
  - Run them with `npm test`.

---

## 4. Build phases

| Phase | What's included | Result |
|---|---|---|
| **1. Foundation** | Login and roles, layout, Shopify connection, orders and the Sales overview | You can see live sales |
| **2. Money** | Product costs, expenses with receipts and "who paid", profit and the monthly profit and loss | You know your real profit |
| **3. Partners** | Shares, capital, withdrawals, balances, settle-up, profit distribution, statements | No more "who owes who" arguments |
| **4. Cash and courier** | Cash accounts, COD reconciliation, courier statement import | You know where every pound is |
| **5. Marketing** | Meta Ads, Instagram, real ROAS, influencer tracker | You know which ads make money |
| **6. Stock and production** | Batches, factory payments, materials, reorder suggestions | Fewer stock-outs, and factory debts tracked |
| **7. Extras** | Customers, planning calendar, reports export, notifications, activity log | Day-to-day comfort |

Each phase works on its own and is tested before the next one starts. Phases 1 to 3 are the core.

---

## 5. Decisions needed from the owners

1. **Shares:** is it 33.33% each? Has anyone put in more starting capital that should be counted?
2. **Past data:** do we enter expenses and capital from before launch, so the balances start correct?
3. **Approvals:** should an expense above a set amount need a second owner to approve it? Which amount?
4. **Courier:** which company is it (the Accurate logistics rates), and do they have an API or send an Excel statement?
5. **Ads:** are you on Meta only, or TikTok too? Who has admin on the Meta Business account?
6. **Product costs:** do you have the cost of each piece, including packaging?
7. **Cash locations:** where does the money sit today (bank, InstaPay, a partner holding cash)?
8. **Notifications:** do you want the daily summary by email or WhatsApp?
