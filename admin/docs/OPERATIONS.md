# IVY Admin: how it runs, how to change it, how to publish

The single page to read before touching the live dashboard. Last checked: 9 November 2026.

- Live: **https://admin.ivy-wear.com** (also https://ivy-admin-gamma.vercel.app)
- Code: the `admin/` folder of this repository
- Publish a change: `cd admin && npm test && npx vercel deploy --prod`

---

## 1. What runs where

| Part | Service | Where to manage it |
|---|---|---|
| Screens + API | **Vercel**, team **IVY** (`ivy-92d7`), project **ivy-admin**, free (Hobby) plan, functions in Frankfurt (`fra1`), Node 22 | vercel.com → IVY → ivy-admin |
| Database | **Neon Postgres** (free), added through Vercel → Storage | Vercel → Storage → the Neon database (opens Neon) |
| Receipt files | **Vercel Blob**, **private** store, Frankfurt | Vercel → Storage → the Blob store |
| Recurring expenses | **Vercel Cron**, daily 03:00 UTC (05:00 or 06:00 Cairo) → `GET /api/cron/recurring` | Vercel → ivy-admin → Settings → Cron Jobs |
| Shopify sync | **cron-job.org** (free), every 15 minutes → `GET /api/cron/sync` with header `Authorization: Bearer <CRON_SECRET>` | cron-job.org → Cronjobs → "IVY Shopify sync" |
| Address | **Namecheap** DNS: `CNAME admin → 1ff4be67b347520a.vercel-dns-017.com` | Namecheap → ivy-wear.com → Advanced DNS |
| Pack stock in Shopify | The separate Cloudflare helper in `pack-stock-worker/` (not this dashboard) | See that folder's README |

Do not:
- **change the nameservers** of ivy-wear.com to Vercel's. They also serve the Shopify store. The one CNAME is all the dashboard needs.
- **turn on Products → Packs → "Keep Shopify stock right"** while the Cloudflare pack-stock helper runs. Both would take pack pieces off stock, so they would be counted twice.

### Settings in Vercel (Settings → Environment Variables)

| Name | What it is | Set by | If it changes |
|---|---|---|---|
| `DATABASE_URL` | Neon connection (pooled) | Neon connection (prefix `DATABASE`) | Redeploy |
| `BLOB_STORE_ID` | Which private Blob store holds receipts; Vercel signs the dashboard in by itself | Blob connection | Redeploy |
| `ADMIN_SECRET_KEY` | Locks the Shopify/Meta tokens saved in the database. **A copy is in the owners' password manager.** | You | Shopify and Meta show "not connected": paste their tokens again |
| `CRON_SECRET` | Key the scheduled calls must send | You | Put the same value in cron-job.org (`Bearer <value>`), then redeploy |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Only used to create the very first login on an empty database | You | Nothing (delete `ADMIN_PASSWORD` once you have signed in) |
| others (`PG…`, `POSTGRES_…`, `NEON_…`, `BLOB_WEBHOOK_PUBLIC_KEY`) | Added by the Neon/Blob connections; not used by the dashboard | Vercel | Nothing |

After changing any setting, **redeploy** (section 3). A running copy keeps the old values until then.

The Neon and Blob settings are also switched on for Preview. That is harmless, because the dashboard refuses to start anywhere except Production (`api/index.js`). Only production ever touches the real books.

---

## 2. Changing something

1. Run it on your computer: `cd admin && npm install && npm run dev` → http://localhost:5181.
   - Your local data is in `admin/data/` (its own database and receipts, never the live ones).
   - The local server restarts by itself when files in `server/` change. It also **applies new database changes to your local data immediately.**
2. Make the change.
3. **If the database needs a new table or column:**
   - Add a new file in `server/migrations/`, numbered after the last one (`012_what_it_does.sql`; the last one is `015_courier_parcels.sql`).
   - Never edit or rename a file that already exists there; it has already run on the live database.
   - Only add things (new tables, new nullable columns, new indexes). The live site applies the file once, on the first request after publishing.
   - A rollback (section 4) does **not** undo it, so the previous version must still work with it.
4. **If it touches money:** read [MONEY_RULES.md](MONEY_RULES.md) first. Add a worked example to `tests/partners.test.js`.
   - Never change how existing rows are split. Balances are recalculated from all rows, so that would rewrite history.
5. `npm test`: all tests must pass, currently 185.
6. Publish (section 3).

### Where things are

| What | Where |
|---|---|
| Vercel entry point (runs the Express app as a function, refuses previews, first-login setup) | `api/index.js` |
| Vercel settings: build, region, `/api` routing, daily cron, max run time 300 s, security headers | `vercel.json` |
| What never gets uploaded to Vercel (`data/`, `.env*`, tests) | `.vercelignore` |
| The server: routes, rules, database | `server/` (`app.js`, `routes/*.js`, `money.js`, `db.js`, `migrations/`) |
| Scheduled jobs + `/api/health` | `server/routes/cron.js` |
| Receipt storage (disk on a computer, private Blob on Vercel) | `server/storage.js` |
| Screens | `src/pages/*.jsx`, shared pieces in `src/ui.jsx`, API client and photo shrinking in `src/lib.js` |
| Tests | `tests/` (`deploy.test.js` covers the hosting parts) |
| WhatsApp confirmation trees (Meta Cloud API webhook) | `server/routes/whatsapp.js`, `docs/WHATSAPP.md`. Public POST `https://admin.ivy-wear.com/api/whatsapp/webhook` |
| Money rules | `docs/MONEY_RULES.md` |
| Courier prices, in-use days, governorate matches | Couriers & rates page (`src/pages/Couriers.jsx`); rules in `server/couriers.js`, `server/governorates.js` |
| Production rounds (cost lines, receive, average) | Products → Production (`src/pages/ProductsProduction.jsx`); rules in `server/roundcost.js` |
| Pack cost switch day | Products → Products → "Pack costs" card (setting `cost_packs_from_pieces_from`) |
| Full feature list | `PLAN.md` |

---

## 3. Publishing (deploying)

From the `admin/` folder on a computer that is signed in to Vercel (`npx vercel whoami` should say `hazemtarek2310`; if not, `npx vercel login`):

```bash
cd admin
npm test                    # all must pass
npx vercel deploy --prod    # builds on Vercel and goes live in about a minute
```

Then check:

```bash
curl https://admin.ivy-wear.com/api/health                # {"ok":true}
curl https://admin.ivy-wear.com/api/cron/sync             # {"error":"Not allowed"}  (correct: no key)
```

Then open the site and click through the page you changed.

After publishing this version, run one **full Shopify sync** once (Settings → Integrations → **Full re-sync**), so existing orders get their purposes and shipment statuses. The 15-minute sync only covers orders that Shopify changed since the last run.

- This folder is linked to the Vercel project in `admin/.vercel/`, which git ignores. On another computer, run `npx vercel link --project ivy-admin` once.
- Publishing uploads the code from this computer. It is **not** connected to GitHub, so pushing to GitHub publishes nothing.
- Never run `npx vercel deploy` without `--prod` expecting it to work. That makes a preview copy, which refuses to start.

---

## 4. When something goes wrong

| You see | Meaning | Fix |
|---|---|---|
| A page says "Missing in Vercel → Settings → Environment Variables: …" | A setting is missing | Add it (section 1), then redeploy |
| "This is a preview copy…" | You opened a preview address | Use admin.ivy-wear.com |
| "The server could not start. See the Vercel logs." | Database unreachable or a broken database change | Vercel → ivy-admin → Logs (free plan keeps only the last ~30–60 minutes, so look right away). Roll back if needed (below) |
| cron-job.org shows `401 Not allowed` | The key in cron-job.org ≠ `CRON_SECRET` | Header must be `Authorization` = `Bearer <CRON_SECRET>`. Unsure? Make a new one (section 5) |
| cron-job.org shows `503` | `CRON_SECRET` missing in Vercel | Add it, redeploy |
| A receipt "is too big" | Over 4 MB (Vercel's limit is 4.5 MB per request) | Photos shrink automatically; save the PDF smaller or photograph it |
| Shopify shows "not connected" after a change | `ADMIN_SECRET_KEY` changed, or a backup from another computer was restored | Paste the Shopify token again in Settings → Integrations |
| A new version broke something | — | Vercel → ivy-admin → **Deployments** → the previous one → **⋯ → Instant Rollback** (or `npx vercel rollback`; the free plan rolls back to the previous version only). Or fix the code and publish again. Database changes stay either way |
| admin.ivy-wear.com stops opening | DNS record removed/changed | Namecheap → Advanced DNS: `CNAME admin → 1ff4be67b347520a.vercel-dns-017.com`; Vercel → Settings → Domains should say Valid |

---

## 5. Routine jobs

| How often | What | How |
|---|---|---|
| Weekly | Download a backup | Settings → Backup → Download. It has every record and the names of the receipt files. Keep it private (it holds login data). |
| Monthly | Close last month | Reports → Month close |
| Monthly | Glance at cron-job.org history | Should be all `200` |
| Now and then | Full backup **with** receipt files | See README → Going live → Backups (`npm run hosted`). It needs a read-write token made on the Blob store page; delete the token afterwards. |
| If a key leaks | New `CRON_SECRET` | `openssl rand -hex 32` → update in Vercel and in cron-job.org → redeploy |
| If a key leaks | New Shopify token | Make a new token in Shopify, paste it in Settings → Integrations, delete the old one in Shopify |
| Never casually | Change `ADMIN_SECRET_KEY` | It disconnects Shopify and Meta (reconnect them afterwards) |

Restoring a backup **replaces everything** and signs everyone out. Through the website it works up to 4 MB; bigger files go through `npm run hosted`.

---

## 6. Free-plan limits to know

| Limit | Value | What happens when reached |
|---|---|---|
| Upload size | 4 MB per file | Clear message; photos are shrunk first |
| Function run time | 300 seconds | A very long Shopify full sync could stop; the 15-minute syncs are small |
| Vercel Cron | Once a day | That is why Shopify sync uses cron-job.org |
| Vercel logs | Last ~30–60 minutes | Check logs right after a problem |
| Neon database | About 0.5–1 GB, plus monthly compute hours | Plenty for years of IVY records. Check usage in Neon if it ever feels slow |
| Blob storage | About 1 GB on the free plan | Roughly 1,500+ shrunk receipt photos |
| Vercel Hobby terms | Meant for personal, non-commercial use | Moving to Vercel Pro (or another host) needs no code changes |

---

## 7. Order purposes: sales, gifts and friends & family

Every order has one purpose. Most are **sales**. The others leave the sales numbers and go to the right place in the money:

| Purpose (screen label) | Use it for | Shopify tag |
|---|---|---|
| Sale | Normal orders (the default) | none |
| Influencer | Free package to an influencer | `gift-influencer` |
| UGC | Free package to a UGC creator | `gift-ugc` |
| Giveaway | Prizes for a giveaway | `gift-giveaway` |
| Friends & family | Sold below the normal price to friends and family | `friends-family` |
| Other gift | Any other free order | `gift-other` |

The tags are case-insensitive. If an order has two of these tags, the first one in the order's tag list wins.

**Discount codes do the same job, so a tag isn't needed.** The dashboard looks at how the code starts (upper or lower case doesn't matter):

| Code starts with | Purpose | Example |
|---|---|---|
| `GIFT-UGC` | UGC | `GIFT-UGC-7Q2X` |
| `GIFT-INF` | Influencer | `GIFT-INF-K9M4` |
| `GIFT-GIVE` | Giveaway | `GIFT-GIVE-3TZ8` |
| `FF-` or `FRIENDS` | Friends & family | `FF-200` |
| any other `GIFT-` | Other gift | `GIFT-PRESS` |

A code with `SHIP` in it (a free-shipping code such as `FREE-SHIPPING`) is ignored here, so it can be used next to a gift code and never makes a normal order a gift. Normal codes for customers (for example `SARA10`, `GIFT10`) are not matched: only the starts above count.

**How an order gets its purpose**
1. A Shopify tag from the list above sets it. The next sync (every 15 minutes) picks it up.
2. Otherwise a gift discount code from the second list sets it, also when the customer typed the code at checkout. It also corrects an earlier "To classify" suggestion.
3. If there is no tag or gift code and every item is fully discounted (shipping isn't counted), the dashboard suggests **Other gift**. It is not decided yet: the order waits in **Orders → To classify** (the Overview shows how many). Open it and choose the real purpose.
4. Anything else is a **Sale**.
5. **Your choice wins.** Set it on the order (Orders → open the order → Purpose). A sync never changes it.
   - The suggestion in step 3 is only made the first time the dashboard sees an order. A later price change or refund does not change it.
   - Orders in a **closed month** never change. They do not appear in To classify, and a purpose change there is refused until the month is reopened.

**Creator links:** on the same order card, pick the creator (influencer) who received the gift. Their totals are on the **Influencers** card under Marketing.

Money rules for gifts and friends & family are in [MONEY_RULES.md](MONEY_RULES.md), section 8.

## 8. Shipments board (Courier & COD → Shipments)

The board shows where each order is, for orders from the last 60 days (order date). It covers real orders only (not test or excluded, and not cancelled unless the parcel had already gone out). Gift orders are on it too, marked with their purpose.

| Group | What it means | Stuck when |
|---|---|---|
| **Not shipped** | Not yet handed to the courier. Counts from the day the order was placed | 3 days or more |
| **With courier** | Handed over, not yet delivered or returned. Counts from the handover day | More than 5 days |
| **Delivered** | Delivered, from Shopify or from an imported statement | Never |
| **Returned** | Came back or failed, from an imported statement or Shopify, unless the courier statement or Shopify already says delivered. Also an order cancelled after it went out, or refunded in full (Shopify says refunded, or the refunds reach the total). A partial refund does not make it returned: the order keeps its courier or Shopify status | Never |

Where the information comes from:
- **Shopify.** Orders sync every 15 minutes. The Accurate Logistics app (in Shopify) creates the shipments and tracking numbers, so tracking numbers reach the board from Shopify. Whether Accurate also updates Shopify's delivery status is not yet known; the board uses that status if Shopify has one.
- **Accurate statements.** Import them in Courier & COD → Statements & COD. A statement says what the courier actually did (delivered, returned) and its fees.
- **Bosta (live).** Once Bosta is set up in Settings → Integrations → Bosta (paste the webhook address and secret into Bosta → Settings → API Integration), Bosta sends each parcel's status within minutes: delivered, returned, lost, and delivery problems with the reason and the number of tries (shown on the board). Parcels are matched to orders by the reference (the Shopify order number) or the tracking number; ones that arrive before their order are matched after the next Shopify sync. If Bosta stops reaching the dashboard, check the secret in Bosta matches the one in Settings ("New secret" changes it).
- **Which one counts:** when several exist, the newest wins (a Bosta update and a statement on the same day: the Bosta update). A statement dated on or after the Shopify update is the one shown. A statement also wins when Shopify has no status for the order, or no time for its status.

Each group's count is shown on the Shipments tab, above the list. The Overview warns about orders not shipped for 3 days or more, and about orders with the courier for more than 5 days, and links to the board.

Gifts stay in the **Not shipped** count like any other order, because they still need to be packed.

## 9. Prices, rounds and the pack switch day

- **Courier prices live on the Couriers & rates page** (sidebar). Each change asks from which day it applies, so past
  months do not move. Until a price is typed, the orders it affects show "fee unknown" and count nowhere.
- **Settings → order money no longer holds prices.** It keeps only the on/off switch, the InstaPay and courier accounts,
  and the working days. Do not look for fees there.
- **The pack switch day** is on Products → Products, "Pack costs", "Change the day". From that day a fixed or
  build-your-own pack costs the sum of its pieces. The screen shows P&L cost of goods for each affected month before
  and after; the change is refused if it would touch a closed month. It is set automatically on first run, so check it.
- **Production rounds** are on Products → Production. A round is received once, in one go. Receiving asks for the good
  pieces and the pieces already in stock; check the "already in stock" count if the round was also added in Shopify.

## 10. Rules that keep the money right

- Never put sample or test data into the live ledger. The browser test scripts are for local copies only, never the live site.
- Every expense says where its money came from; partner balances must always add up to 0.00 (Partners → Books check).
- Test everything on your computer first; the live site has no undo for data, only backups.
- Keep `npm test` green; add a test for every new kind of money movement.
