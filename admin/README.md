# IVY Admin

The private dashboard for running IVY: sales, profit, expenses, partners, cash, courier COD, marketing, stock and planning.
See [PLAN.md](PLAN.md) for the full feature list.

## Run it on your computer

```bash
cd admin
npm install
npm run dev
```

- Open **http://localhost:5181**.
- On the very first run, the terminal prints the owner email and a one-time password. Sign in with them, then change the password in **Settings → Security**.
  - To choose the login yourself instead, start with `ADMIN_EMAIL=you@ivy-wear.com ADMIN_PASSWORD='a-long-password' npm run dev`.
- Your data lives in `admin/data/`: the database, receipts and the encryption key. Git ignores this folder.
- Back it up from **Settings → Backup**: one file with every record and receipt. The overview reminds you when the last backup is more than a week old.
- Press **Ctrl K** (⌘ K on a Mac) anywhere to search orders, customers, products and expenses, or to jump to a page.

## First steps

1. In **Partners**, rename Partner 1, 2 and 3, then set the real shares under **Change shares**.
2. In **Cash & accounts**, set each account's opening balance.
3. In **Settings → Integrations**, connect Shopify. The steps are on that page.
4. In **Products & stock**, add the cost of every product, so profit is real.
5. Start recording expenses. For each one, say where the money came from: a brand account, a partner's own pocket, or split between several.
   How partner balances, evening up and statements work: [docs/MONEY_RULES.md](docs/MONEY_RULES.md).
6. In **Products & stock → Supplies**, add your boxes, bags and cards with a starting count.
7. On the **Overview**, set this month's targets.
8. At the start of each month, close the previous month in **Reports → Month close**.

To explore before connecting Shopify, use **Settings → Integrations → Load sample data**.
- Sample data only adds orders, products and ads.
- It never touches expenses or partner money.
- Remove it with one click.

## Connecting Shopify

Create a custom app for your store in the **Shopify Dev Dashboard** (dev.shopify.com); since 2026 new custom apps are made there, and an app made earlier under Settings → Apps → Develop apps still works. The exact steps are on **Settings → Integrations**. Give it these Admin API permissions:

| Permission | What it unlocks here |
|---|---|
| `read_orders` | Orders, where buyers came from, delivery times, Shopify's risk check, abandoned checkouts |
| `read_all_orders` | Orders older than 60 days (Shopify hides them otherwise) |
| `read_products`, `read_inventory` | Products, stock and Shopify's "Cost per item" |
| `read_customers` | Customer names and phone numbers |
| `write_orders` (optional) | "Mark paid in Shopify" after a courier statement |
| `write_discounts` (optional) | "Create code in Shopify" for influencers |
| `write_inventory` (optional) | Take pieces sold in packs off the real products' stock (Products → Packs → Keep Shopify stock right) |

While the server runs and Shopify is connected, it syncs every 15 minutes (`SHOPIFY_SYNC_MINUTES` to change, 0 to stop). On a serverless host such as Vercel, call `POST /api/integrations/shopify/sync` from a cron job instead.

Paste the token in **Settings → Integrations**, then open **Connection check** to see exactly what your store sends and which features are allowed. Every change written to Shopify is previewed first, needs a confirm click, is logged, and is never sent twice.

**Packs:** a Build Your Own Pack reaches Shopify as one item with the chosen pieces as notes. The dashboard opens packs into the real pieces for sizes, colours and restock. Set what is inside each fixed pack (Essential Basics and Cotton Candy pack of 2) once in **Products → Packs**. Because a pack is one item, Shopify does not take its pieces off the real products' stock by itself. Turn on **Keep Shopify stock right** on that page (needs `write_inventory`) and the dashboard does it for every pack order from that moment: pieces come off when the order arrives and go back when it is cancelled or a refund is restocked. It starts off; run it once by hand (preview, then apply) before switching it to automatic. Each change carries a Shopify idempotency key and is recorded, so it is never applied twice. Note: without `read_all_orders`, cancellations on orders older than 60 days never reach the dashboard, so their pieces are not put back.

## Tests

```bash
npm test
```

There are 185 tests:
- Money rules: share splits, rounding, settling up, profit and loss, and Cairo dates.
- Gifts, friends & family and shipments (`tests/gifts.test.js`, `tests/shipments.test.js`): order purposes and Shopify tags, the gift and friends & family money worked examples, creator totals and expense creator links, missing-cost products, and the Shipments board groups and stuck rules.
- Partner money (`tests/partners.test.js`, `tests/partners.api.test.js`): worked examples you can check by hand,
  split expenses, the three ways to even up, statements, the books check, and 3,000 random histories that must
  always add up exactly. See [docs/MONEY_RULES.md](docs/MONEY_RULES.md).
- Analytics rules: restock suggestions, size and colour breakdowns, Cairo weekday and hour, cash flow and recurring due dates.
- Hosting (`tests/deploy.test.js`): scheduled jobs refuse calls without the key, recurring expenses are added once even when two runs overlap, the sign-in limit is kept in the database, receipts never fall back to a vanishing disk on Vercel, and the Vercel entry point refuses to start without its settings.
- The API:
  - roles, approvals, receipts, courier import, recurring costs and two-factor login;
  - Shopify and Meta mapping against recorded API responses;
  - every write into a closed month refused;
  - backup and restore round trip;
  - factory payments, supplies, targets, the daily summary, customer notes, search and the forecast;
  - packs opened into pieces, abandoned checkouts, delivery times, channels, costs from Shopify, the connection check, and changes written back to Shopify (against a fake Shopify, checking exactly what is sent and that nothing is sent twice).

## Going live at admin.ivy-wear.com (Vercel, free plans)

**It is live.** For how it is set up now, how to change it, publish, roll back and fix problems, read [docs/OPERATIONS.md](docs/OPERATIONS.md). The steps below are how it was set up, for doing it again from scratch.

| Part | Where it runs |
|---|---|
| The screens and the API | Vercel (`api/index.js` runs the same Express app as a function; `vercel.json` has the settings) |
| Database | Neon Postgres, connected through Vercel → Storage, region Frankfurt |
| Receipts | A **private** Vercel Blob store, connected through Vercel → Storage. Nothing is public; only signed-in owners can open a receipt |
| Recurring expenses | Vercel Cron, every day at 03:00 UTC → `/api/cron/recurring` |
| Shopify sync | cron-job.org (free), every 15 minutes → `/api/cron/sync` (Vercel's free plan only runs crons once a day) |

What changes compared with running on your computer:
- One upload can be at most 4.5 MB on Vercel. Photos are shrunk in the browser before upload (a 15 MB photo becomes under 1 MB); a PDF must be 4 MB or smaller.
- The backup downloaded from the website holds every record but not the receipt files (they stay in the Blob store). For one file with everything, see **Backups** below.
- Scheduled jobs only run when called with `Authorization: Bearer <CRON_SECRET>`.

### Steps

1. In Terminal: `cd admin`, then `npx vercel login`, then `npx vercel` (answer: link to a new project named `ivy-admin`; it finds the settings in `vercel.json`). The first deploy shows "not set up" until the next steps are done.
2. In vercel.com → the project → **Storage**:
   - **Create → Neon (Postgres)**, region **Frankfurt (eu-central-1)**, free plan, connect it to the project for **Production only**, and keep the default variable prefix. This adds `DATABASE_URL` (the pooled connection, which is the right one).
   - **Create → Blob**, access **Private**, connect it for **Production only**. This adds `BLOB_READ_WRITE_TOKEN`.
3. **Settings → Environment Variables**, all for **Production only** (never Preview, so unfinished code can never touch the real books):

   | Name | Value |
   |---|---|
   | `ADMIN_SECRET_KEY` | `openssl rand -hex 32`. Keep a copy in a password manager: without the same key, Shopify and Meta must be connected again. |
   | `CRON_SECRET` | `openssl rand -hex 32` |
   | `ADMIN_EMAIL` | the first owner's email |
   | `ADMIN_PASSWORD` | a long password for the first sign-in |

   Do **not** set `NODE_ENV`; Vercel handles it.
4. `npx vercel --prod`. Open the `.vercel.app` address it prints and sign in.
5. **Settings → Domains** → add `admin.ivy-wear.com`. In Namecheap → **Advanced DNS**, add the record Vercel shows (CNAME, host `admin`, value like `cname.vercel-dns.com`, or the one Vercel names). Wait for the padlock.
6. In cron-job.org, create a job: URL `https://admin.ivy-wear.com/api/cron/sync`, every 15 minutes, request header `Authorization` = `Bearer <your CRON_SECRET>`. Its history should show `200`.
7. Sign in, then **Settings → Security**: change the password and turn on two-factor sign-in. You can then delete `ADMIN_PASSWORD` from Vercel (it is only used when there is no user yet).
8. **Settings → Integrations**: connect Shopify with a fresh token and run a first sync.

After that, updates are just `npx vercel --prod` from `admin/` (new database changes apply themselves, once, on the first request).

### Backups

- **From the website**: Settings → Backup → Download. Every record, plus the names of the receipt files.
- **Everything, including the receipt files** (and restoring a big backup): run the dashboard on your computer against the live database.
  1. Create `admin/.env.production.local` (git and Vercel both ignore it) with three lines: `DATABASE_URL=...` (from the Neon database page), `ADMIN_SECRET_KEY=...` (from your password manager) and `BLOB_READ_WRITE_TOKEN=...`.
     The receipt store only lets the live site in by default. For this token, open Vercel → Storage → your Blob store and create a read-write token there. Delete it again when you no longer need it.
  2. Stop the normal `npm run dev` if it is running (they share the same ports). Then `npm run hosted`, and open http://localhost:5181 and sign in with your live login.
  3. Settings → Backup → Download (or Restore). Close it with Ctrl C when done.
  It talks to the same live database and file store, so treat it like the live site.

### Moving what you set up on this computer to the live site (optional)

On the computer copy, Settings → Backup → Download. Then start `npm run hosted` (above) and restore that file there. Shopify will show as not connected (it was locked with this computer's key): connect it again with a fresh token. From then on, use only the live site.
