# IVY Admin: frontend conventions (read before writing a page)

Stack: React 19 + Vite, plain CSS (`src/styles.css`). No new npm packages.
Each page is `src/pages/<Name>.jsx` with a default export `function <Name>({ sub })`.
`sub` is the part of the URL after the page (e.g. `#/settings/users` gives `sub = "users"`); use it for tabs.

## Imports you must use (do not re-implement)
- `src/lib.js`: `api, get, post, put, patch, del, upload, useApi, money, moneyShort, toEgp, num, pct, ratio, today, addDays, fmtDate, fmtDay, fmtTime, monthName, presetRange, qs, usePref, notifyChanged, navigate, KIND_LABEL, ACCOUNT_KIND_LABEL, PNL_TYPE_LABEL`
- `src/ui.jsx`: `Icon, Card, Stat, Btn, Badge, Banner, Empty, Loading, ErrorBox, Field, Input, Textarea, Select, MoneyInput, Seg, Tabs, RangePicker, resolveRange, Modal, Table, Money, PageActions, useToast, useConfirm, useSession`
- `src/charts.jsx`: `TimeChart, HBars, MonthBars, Heatmap, Columns, Progress, ShareBar, Sparkline`
  - `Heatmap({ rows: [{key,label,values}], columns, format, label })` one measure, grey ramp, values printed in cells (size × product, cohorts).
  - `Columns({ rows: [{key,label,value,title?,sub?}], format, axisFormat, label })` vertical bars for weekdays/hours; the top value is drawn black.
  - `Progress({ value, target, projected, format, label, invert })` toward a target (invert = a ceiling such as ad spend).
  - `ShareBar({ parts: [{key,label,value}], format, label })` part-to-whole for 2–4 parts.
  - `Sparkline({ values, label })` tiny trend in a stat tile.
Read those three files first. Read `src/pages/Overview.jsx` as the reference page.

## Rules
- **Look**: the brand is strictly black, white and light grey, Helvetica. Never write a colour (no hex, rgb or named colours, no inline `color`/`background`). Use the existing classes and components; status shows with `<Badge tone="good|warn|bad|info">` plus words, never colour alone. Motion is global (cards, modals, toasts, tabs animate by CSS); do not add your own animations.
- **API contracts for wave 2 are in `docs/API_WAVE2.md`.** Use exactly those endpoints and fields.
- **Money**: the API sends and stores integer **piastres** (1 EGP = 100). Display with `money(p)`. When SENDING amounts, send EGP as a string from the input (e.g. `"1250.50"`), the server converts. To prefill an edit form use `toEgp(p)`.
- **Dates**: business dates are `YYYY-MM-DD` strings (Cairo). Default a new record's date to `today()`.
- **Data loading**: `const { data, error, loading, reload } = useApi('/path' + qs({...}))`. Show `<Loading/>` while loading and no data, `<ErrorBox error={error} onRetry={reload}/>` on error, `<Empty/>` when the list is empty (with a helpful sentence and an action button).
- **Writes**: `try { await post(...); toast('Saved'); reload(); notifyChanged(); } catch (e) { toast(e.message, 'bad'); }`. Disable the submit button while saving. Server error messages are user-friendly; show them as they are.
- **Delete**: always `if (!(await confirm('Delete this expense?'))) return;` with `const confirm = useConfirm();`.
- **Permissions**: `const { can } = useSession();` hide buttons the role cannot use (`can('expenses:write')`, `can('money:write')`, `can('costs:read')`, etc. Full list in `server/auth.js` ROLES). The server also enforces them.
- **Page actions** (range picker, "Add" button) go in the top bar: `<PageActions>...</PageActions>`.
- **Layout**: wrap sections in `<Card title="..">`. Grids: `className="grid g2|g3|g4"`. Rows: `className="row"`. Forms: `<form className="form cols2">` with `<Field label="..">` and `full` for full-width fields. Modals: `<Modal title onClose footer={<><Btn onClick={close}>Cancel</Btn><Btn kind="primary" type="submit" form="formId">Save</Btn></>}>`.
- **Tables**: use `<Table columns rows/>`; set `align: 'r'` and `sort` on numeric columns; amounts right aligned.
- **Charts**: only `TimeChart` (one y-axis, never two scales), `HBars`, `MonthBars`. Series colours come automatically in fixed order. Do not pick hex colours for data.
- **Text**: plain, short English. Sentence case for labels and buttons. Explain jargon in a `hint` (e.g. COGS = product cost of the items sold).
- **Accessibility**: every input inside `<Field label>`; icon-only buttons need `aria-label`; tables need header labels.
- **Mobile**: the layout must work at 390px wide (grids collapse automatically; keep tables in `.table-wrap`).
- No `localStorage` except through `usePref` for small UI preferences.
- Do not edit `src/ui.jsx`, `src/lib.js`, `src/charts.jsx`, `src/styles.css`, `src/App.jsx` or anything in `server/`. If you need a missing helper, write it locally in your page file.

## Check before you finish
Run `cd "/Users/hazemtarek/Documents/Work/Local Brands/IVY/Website/ivy-eg/admin" && npx vite build 2>&1 | tail -15` and fix every error. A dev server is already running at http://localhost:5181 (API 5180) with sample data (sign in owner@ivy-wear.com / test-owner-pass-1), so do NOT start another one. Never read any `.env` file.
