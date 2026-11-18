# IVY Admin — notes for AI assistants and developers

Private dashboard for IVY's owners. Live at https://admin.ivy-wear.com (Vercel project `ivy-admin`, team IVY).
Read `docs/OPERATIONS.md` (how it runs, publishing, troubleshooting) and, for anything about money,
`docs/MONEY_RULES.md` before changing code.

## Commands (run in `admin/`)
- `npm run dev`: local copy on http://localhost:5181, with its own data in `data/` (PGlite). The API restarts on `server/` edits and applies new migrations to local data at once.
- `npm test`: all tests must pass before publishing.
- `npx vercel deploy --prod`: publish (this folder is linked in `.vercel/`; not deployed from GitHub).

## Rules
- Order purposes live in `server/purpose.js`. New order queries should use the helpers in `server/purpose.js` (`sqlValid` / `sqlSale` / `sqlRevenue` / `sqlGift`; `sqlRevenue` is for future use). Exceptions that filter by hand: the shipments board excludes test and excluded orders and keeps cancelled-after-handover orders; mark-paid (Shopify orders) excludes cancelled only; abandoned-checkout recovery excludes test and cancelled; the customers list filters `purpose = 'sale'`. Keep any such query consistent with `purpose.js`.
- Money is integer piastres and shares are basis points. Never change how existing rows are split; balances are recomputed from all rows.
- Migrations: add a new numbered file in `server/migrations/`, additive only; never edit an applied one. It runs on the live database on the first request after publishing, and rollbacks don't undo it.
- Never put sample or test data into the live ledger; never run the browser test scripts against the live site.
- Never read or print `.env*` files or secret values; settings live in Vercel → Settings → Environment Variables.
- Any write to the live Shopify store needs a preview and an owner's confirm. Keep "Keep Shopify stock right" off while the Cloudflare pack-stock helper (`../pack-stock-worker`) runs.
- Uploads must stay under 4 MB (Vercel's 4.5 MB request limit); the browser shrinks photos in `src/lib.js`.
- On Vercel there is no long-running process: scheduled work goes through `server/routes/cron.js` (Bearer `CRON_SECRET`).
- Design: black, white and grey only, Helvetica, status never shown by colour alone, no browser pop-ups.
- Commit or push only when asked.
