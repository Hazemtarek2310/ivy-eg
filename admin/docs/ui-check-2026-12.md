# UI check, December 2026: desktop 1440×900 and phone 390×844

Checked on an in-memory local copy (same boot as the tests, built client, seeded through the API). No live site, no `admin/data`.
Seed includes long product, round, partner and courier names, 7-digit EGP amounts, Arabic governorate text, a null courier return fee, a closed month (November 2026), a staff user and a legacy round.

Screenshots: `/private/tmp/claude-501/s/115083170581/scratchpad/shots/` (`before/owner`, `after2/owner`, `after2/staff`, `after/flows`, `final/flows`).

## Pages checked

All 36 owner targets (sidebar pages and every sub-page in `src/App.jsx` `SUBPAGES` and tab lists) at both sizes, plus the staff user (72 target-size pairs). Dialogs: the round, pay, receive, change-date, edit-round, pack-switch and courier dialogs, as listed under "Flows".

## Problems and fixes

| Page | Size | Problem (before) | Fix | After |
|---|---|---|---|---|
| Couriers & rates | 1440 | A long courier name pushed the page to 1509 px wide (sideways scroll) | Card name and Edit button wrap (`.courier-card`) | 1440 / 1440, no sideways scroll |
| Couriers & rates | 1440 | Shipping profit values wrapped to two lines ("2,010.00 / EGP") | `.stat .value` is `white-space: nowrap` | One line, e.g. "+405.00 EGP" |
| Production rounds (Products → Production) | both | Owed amounts in red with no word or sign | Red Owed values read "… owed" (`owedText`) | "1,247,087 EGP owed" |
| All pages | phone | Buttons 30–41 px, fields 38 px, icon buttons 36 px, tabs 41 px, segmented chips 30 px | Phone (≤640 px): buttons and fields 44 px, tabs and chips 44 px, `.seg` min width 44 px | Only residuals listed below |
| All pages | phone | Inline text links 16 px tall (e.g. "Packs" link, 35 px wide) | Fix round 1 used a negative-margin hit area on every page link; replaced in Fix round 2 by `.tap-link` on banner and hint-line links only | Packs 44 × 44 px at 390 and 360, no overlap (see Fix round 2) |
| All tables | phone | Stacked layout switched at 600 px (brief says under 640 px) | Breakpoint 640 px in CSS and in `useIsPhone` | Same stacked pattern at 640 px |
| Reports (staff) | both | Staff opening a Reports URL (e.g. `#/reports/monthly`) saw Orders with the Reports sub-name, which requested `/api/orders/monthly` and got 404 | `App.jsx` passes `sub` only to the page the route names | No console or HTTP errors for staff |

## Table pattern chosen

Stacked label/value under 640 px, in the shared `Table` component (`table.t.stack` in `styles.css`). It already existed and is used by every table, so the change is one breakpoint, not a new pattern. A horizontal scroller would hide columns the owners need (amounts, owed, profit) behind a swipe. The fade is not needed because nothing is clipped.

## Deferred items (from earlier tasks)

- Owed red without a word: fixed (see table).
- Pay a line: pass at both sizes. Pay dialog prefills 1234567 (owed 1,234,567 EGP), Record payment, row shows Paid 1,234,567 EGP.
- Change received date, happy path: pass (toast "Received date changed").
- Change received date, closed month: pass. Toast "The new date was refused: November 2026 is closed…"; round stays received on 7 Dec 2026.
- Use for cost on a legacy round: pass. The cost-per-piece row reads exactly "Orange Tropical Society: 160.00 → 100.00" (checked on the line itself, not a page-wide match). Round total then 10,000 EGP.
- Pack-switch: Save disabled before "Check the change", enabled after; saved, card shows "From 1 Dec 2026".
- Edit round with Remove line: pass. "Labels" line removed, total 1,244,567 EGP.
- Staff view (no money:read): list, round and receive dialog contain no "EGP", no NaN/undefined/null; no Pay action shown.
- Shipping profit tile wrap at 1440: fixed.

## Residuals and concerns

- Sample data: two sample batches have no outputs and show "No products" rows. Seed/sample artefact, not a UI bug.
- Phone: checkbox inputs are 13 px inside a 44 px label (the label is the target). The audit still reports them as small; this is a known exception, not a missed target.
- Desktop and phone Overview: the supply alert line is 1–2 px wider than its box (pre-existing, not visible).
- Phone Overview and accounts: a few text spans are 4 px wider than their box (ellipsis-free labels); no page-level sideways scroll.
- Stat values stay on one line down to 360 px thanks to the container query (see Fix round 1).

## Fix round 1

Changes:
- Settings → Activity: raw audit JSON replaced by `Label: value` text (`plainKey`, `plainValue`, `preview` in `src/pages/Settings.jsx`). Money keys use the `money()` helper, `null` reads "not set", text is capped at 160 characters. Same data, no calculation change.
- Phone tap targets: text links (including the Packs link) are 44 × 44 px hit areas; buttons, inputs and tabs are 44 px (`src/styles.css`, `@media (max-width: 640px)`).
- `.stat .value`: nowrap only on desktop (641 px and up); tiles under 260 px wide drop to 22 px and may wrap (`@container (max-width: 260px)`); tiles get `min-width: 0` and `container-type: inline-size`.
- Duplicate `.courier-card .btn` rule merged into one desktop rule plus the phone 44 px override.

Stacked table buttons and phone modal (seen on screenshots, 390 and 360 px):
- Production → Owed rows stack label over value inside the card (390 and 360 px screenshots); no overlap or sideways scroll.
- The Pay dialog on 390 px fits the screen: the amount field shows "1234567" with "Owed on this line: 1,234,567 EGP", and Cancel and Record payment sit at the bottom. The description field truncates long text inside its box. I did not measure the Pay button height in the stacked rows separately; the 44 px rule covers `.btn`.

Audit results (owner, `scratchpad/aud-fix1b-owner.txt`, JSON `audit-fix1b-owner.json`):

| Page | 1440 | 390 | 360 |
|---|---|---|---|
| Overview | no sideways scroll; alert 2 px | no sideways scroll; alert 4 px | no sideways scroll; alert 4 px |
| Products → Production | ok | ok | ok |
| Couriers & rates | ok (7-digit values on one line) | ok | ok |
| Reports → Cash flow | ok | ok | ok |
| Accounts | ok | 13 px checkboxes; "Courier prices" span 4 px | same |
| Products → Packs | ok | 13 px checkboxes only | same |

Staff audit (`aud-fix1b-staff.txt`): no sideways scroll, no errors at 390 or 360.

Screenshots (`/private/tmp/claude-501/s/115083170581/scratchpad/shots/fix1b/`):
- `owner/` 360 and 390 for reports-cashflow, couriers, overview, products-production (suffix `-phone360.png`, `-phone.png`)
- `flows/` the Pay dialog (`flow-pay-dialog-phone.png`), legacy and edit flows, staff list and receive dialog
- `staff/`

Phone flow run (`flows-fix1b-phone.txt`): 16 checks, 14 pass. The 2 fails are known script issues, not app faults:
- "fabric row paid" looks for a single-line row; the stacked layout splits it (checked on screenshot).
- "staff page errors" catches the app's own anonymous `/api/auth/me` 401 on first load.

Commands:
- `npm run build`: built.
- `npm test`: see the Commands section below.

## Commands

- `npm test`: 337 pass, 0 fail.
- `npm run build`: built.
- Owner audit after fix round 1: no sideways scroll at 1440, 390 or 360; no console errors; only the checkbox and 4 px span notes above.
- Staff audit after fix round 1: no sideways scroll, no console or HTTP errors at 390 or 360.

## Fix round 2

Changes:
- Settings → Activity money: `PIASTRE_FIELDS` in `src/pages/Settings.jsx` is keyed by `entity.action`, not by key name. A key shows as money only for audit rows that write piastres. Evidence for each entry is in the comment above the map (file:line). The same key name is not safe alone: `net_profit` is piastres in `period.close_month` (books.js:55) but EGP as typed in `target.set_target` (insights.js:143, raw request body). Raw request-body audits are not listed, so their numbers show as plain numbers.
- Imports: `money` and `num` are imported at `src/pages/Settings.jsx:2`.
- Phone links: the broad `.banner a, .page a:not(.btn)` rule (negative margins) is removed. `.tap-link` (phone only, `src/styles.css:246`): inline-flex, min 44 × 44 px, padding 0 4px, no negative margin. Applied to banner and hint-line links only: App (temporary password banner), Products (Shopify banners, Packs hint), Settings (Packs match hint), Accounts (Courier prices hint), Overview (banner, alerts hints), Marketing, Reports, Orders, Courier. Buttons, nav links, table cells and contact links are not changed.

Activity evidence (server writers, by audit call):
| Key | Entity.action | File:line | Piastres? |
|---|---|---|---|
| net_profit | period.close_month | routes/books.js:55 (pnl from stored piastres, money.js:474) | yes |
| delivery_fee, return_fee | courier_rate.update | routes/couriers.js:131-136 (piastres() = v.money, couriers.js:70-73) | yes |
| amount | transaction.create | routes/money.js:434, 444 (t.amount from v.money, money.js:325) | yes |
| amount | transaction.distribution | routes/money.js:203, 219 (v.money) | yes |
| amount | recurring.create | routes/money.js:600-602 (returned row, v.money) | yes |
| unit_cost | product.set_cost | routes/commerce.js:298-314 (v.money or breakdown sum; returned row) | yes |
| net_profit | target.set_target | routes/insights.js:143 writes raw `b` | no (EGP as typed), dropped |
| amount | recurring.update | routes/money.js:608 writes req.body | no, dropped |
| unit_cost | supply.update | routes/books.js:239 writes b | no, dropped |
| unit_cost | batch.update | routes/ops.js:404 writes b | no, dropped |
| price, paid | none top-level | variant price (commerce.js:273) and paid are not written as top-level audit fields | dropped |

Not exercised live: a raw request-body row (e.g. `set_target`) was not seeded, so the plain-number path for those keys is shown only by the code.

Activity on screen (seeded courier rates, in-memory harness; `shots/fix2/activity/`):
- 1440: `courier_rate #3:cairo:2026-12-01` → "Return fee: not set · Delivery fee: 90.00 EGP"; `#1:cairo:2026-11-01` → "Return fee: 40.00 EGP · Delivery fee: 1,234,567.00 EGP"; `close_month period #2026-11` → "Net profit: 38,665.00 EGP"; `transaction #2` → "Kind: expense · Amount: 4,500.00 EGP · Status: approved".
- 390: same text, stacked under the When / Who / Action / What / Details labels.
- Screenshots: `/private/tmp/claude-501/s/115083170581/scratchpad/shots/fix2/activity/activity-desktop.png`, `…/activity-phone.png`. Text dump: `/private/tmp/claude-501/s/115083170581/scratchpad/activity-fix2.txt`.

Phone link rects (`scratchpad/overlap-fix2.txt`, 390 and 360, owner):
- Packs (products/restock): box 120,668 to 164,712 at 390 (44 × 44); 166,687 to 210,731 at 360 (44 × 44); no text overlap.
- Settings → Integrations (overview, products/packs, marketing): 154 × 44; no overlap.
- Switch it on in Cash & accounts (overview): 198 × 44; no overlap.
- Courier prices: Couriers & rates (accounts): 196 × 44; no overlap.
- Compare with ads (reports/channels): 122 × 44; no overlap.

Phone audit (`aud-fix2-owner.txt`, all owner targets at 390 and 360): before the min-width fix, the only short link was Packs at 43 × 44. After, no link under 44 px on any target. Links inside table cells are measured in the same audit and none are under 44 px in the stacked layout.

Not measured live: the Settings "Match them in Packs" hint (only shown when pack pieces are unmatched), the temporary-password banner (App.jsx:133, only for a temporary-password user), and the Overview "Add costs" hint (only when product costs are missing). They use the same rule; not seen in the seeded data.

Commands:
- `npm run build`: `✓ built`.
- `npm test`: `tests 337 / pass 337 / fail 0`.
