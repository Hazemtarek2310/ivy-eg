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
| All pages | phone | Inline links in text 16 px tall | Phone: text links get a 14 px hit area (`margin` cancels the layout) | Residual: 2 links, see below |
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

- Activity (Settings → Activity) shows the raw audit JSON, including `null` values. This is data display, not layout; "plain words" would need a new formatter. Not changed.
- Sample data: two sample batches have no outputs and show "No products" rows. Seed/sample artefact, not a UI bug.
- Phone: checkbox inputs are 13 px inside a 44 px label (label is the target); the "Packs" link in the restock banner is 35 px wide.
- Desktop Overview: a supply alert text is 2 px wider than its box. Not visible.
- Stat values on phone Cash flow and desktop Couriers measure 3–15 px wider than their tiles but stay on one line and inside the card.

## Commands

- `npm test`: 337 pass, 0 fail.
- `npm run build`: built.
- Owner audit after fixes: no sideways scroll, no console errors, no bad text except the Activity JSON above.
- Staff audit after fixes: no sideways scroll, no console or HTTP errors.
