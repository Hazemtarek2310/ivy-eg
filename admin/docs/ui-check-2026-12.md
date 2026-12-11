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
| All pages | phone | Inline text links 16 px tall (e.g. "Packs" link, 35 px wide) | Phone: text links get a 44 × 44 px hit area with a negative margin so the layout does not move (`.banner a, .page a:not(.btn)`) | Packs and Courier prices links pass; audit flags only the 13 px checkboxes (see residuals) |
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
