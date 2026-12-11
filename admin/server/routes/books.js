// Month close, backup & restore, and packaging supplies.
import { Router } from 'express';
import multer from 'multer';
import { db } from '../db.js';
import { h, need, bad, notFound, v, audit } from '../http.js';
import { cairoDate, monthRange } from '../money.js';
import { sqlValid } from '../purpose.js';
import { setSetting, getSetting } from '../settings.js';
import { SESSION_COOKIE } from '../auth.js';
import * as storage from '../storage.js';
import { pnl, packContext } from './commerce.js';

const r = Router();
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// ---------------- Month close ----------------
r.get('/locks', need('reports:read'), h(async () => {
  const locks = await db.rows('select l.*, u.name as locked_by_name from period_locks l left join users u on u.id = l.locked_by order by month desc');
  // Shopify can still change old orders (late refunds, cancellations), so show today's figure next to the one saved at closing.
  const pre = await packContext();
  for (const l of locks) { const { from, to } = monthRange(l.month); l.current_net_profit = (await pnl(from, to, pre)).net_profit; }
  return { locks };
}));

/** What closing a month would freeze, and anything that should be fixed first. */
r.get('/locks/:month/check', need('books:close'), h(async (req) => {
  const month = req.params.month;
  if (!MONTH_RE.test(month)) throw bad('Month must be YYYY-MM');
  return closeCheck(month);
}));
async function closeCheck(month) {
  const { from, to } = monthRange(month);
  // A split expense is several rows with one group_id: it is listed and counted once, and a receipt on any of its rows counts.
  const pending = await db.rows(`select min(id) as id, min(date) as date, sum(amount)::bigint as amount, min(description) as description from transactions
    where deleted_at is null and status = 'pending' and date between $1 and $2 group by coalesce(group_id, id::text) order by 2`, [from, to]);
  const noReceipt = (await db.one(`select count(distinct coalesce(t.group_id, t.id::text))::int n from transactions t where t.deleted_at is null and t.kind = 'expense' and t.status = 'approved' and t.date between $1 and $2
    and t.subtype is distinct from 'courier_fees' and t.subtype is distinct from 'recurring'
    and not exists (select 1 from attachments a join transactions g on g.id = a.transaction_id where g.id = t.id or (t.group_id is not null and g.group_id = t.group_id))`, [from, to])).n;
  const p = await pnl(from, to);
  const issues = [];
  if (pending.length) issues.push({ level: 'block', text: `${pending.length} expense${pending.length > 1 ? 's are' : ' is'} still waiting for approval. Approve or reject ${pending.length > 1 ? 'them' : 'it'} first.` });
  if (p.cogs_missing_units) issues.push({ level: 'warn', text: `${p.cogs_missing_units} units sold have no product cost, so profit is overstated.` });
  if (noReceipt) issues.push({ level: 'warn', text: `${noReceipt} expense${noReceipt > 1 ? 's have' : ' has'} no receipt attached.` });
  if (to >= cairoDate()) issues.push({ level: 'warn', text: 'This month has not ended yet.' });
  return { month, from, to, pnl: p, pending, issues, can_close: !issues.some((i) => i.level === 'block') };
}

r.post('/locks', need('books:close'), h(async (req) => {
  const month = String(req.body.month || '');
  if (!MONTH_RE.test(month)) throw bad('Month must be YYYY-MM');
  if (await db.one('select 1 from period_locks where month = $1', [month])) throw bad('That month is already closed');
  const check = await closeCheck(month);
  if (!check.can_close) throw bad(check.issues.find((i) => i.level === 'block').text);
  await db.query('insert into period_locks(month, locked_by, note, snapshot) values ($1,$2,$3,$4)', [month, req.user.id, v.str(req.body, 'note'), JSON.stringify(check.pnl)]);
  await audit(req, 'close_month', 'period', month, { net_profit: check.pnl.net_profit });
  return { ok: true, month };
}));

r.delete('/locks/:month', need('books:reopen'), h(async (req) => {
  const row = await db.one('delete from period_locks where month = $1 returning month', [req.params.month]);
  if (!row) throw notFound('That month is not closed');
  await audit(req, 'reopen_month', 'period', row.month, { reason: v.str(req.body || {}, 'reason') });
  return { ok: true };
}));

// ---------------- Backup & restore ----------------
// Everything except login sessions. Receipts are included as base64. Connected integration
// secrets stay encrypted, so restoring them on another machine needs the same secret key.
const SKIP = new Set(['sessions', 'schema_migrations', 'login_attempts']);

async function tableOrder() {
  const tables = (await db.rows("select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'")).map((x) => x.table_name).filter((t) => !SKIP.has(t));
  const deps = await db.rows(`select tc.table_name child, ccu.table_name parent from information_schema.table_constraints tc
    join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and ccu.table_schema = tc.table_schema
    where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'public'`);
  // Parents before children (topological order).
  const left = new Set(tables), out = [];
  while (left.size) {
    const ready = [...left].filter((t) => !deps.some((d) => d.child === t && d.parent !== t && left.has(d.parent)));
    if (!ready.length) throw new Error('Circular table links');
    for (const t of ready.sort()) { out.push(t); left.delete(t); }
  }
  return out;
}

// On Vercel the receipts live in the private Blob store, which keeps them safe on its own, and a
// function cannot send hundreds of MB. There the file has every record plus the list of receipt
// names; for a copy that also holds the receipt files, download the backup from your computer
// (README → Going live → Backups).
const receiptsInFile = () => !process.env.VERCEL;

export async function makeBackup({ includeUploads = true } = {}) {
  const order = await tableOrder();
  const tables = {};
  for (const t of order) tables[t] = await db.rows(`select * from "${t}"`);
  const names = await storage.list();
  const uploads = {};
  if (includeUploads) for (const name of names) uploads[name] = (await storage.read(name)).toString('base64');
  const migrations = (await db.rows('select name from schema_migrations order by name')).map((x) => x.name);
  return { app: 'ivy-admin', version: 1, created_at: new Date().toISOString(), migrations, tables, uploads, uploads_included: includeUploads, upload_names: names };
}

/** Same content as makeBackup, written to the response piece by piece so a big backup never sits in memory twice. */
async function streamBackup(res, { includeUploads }) {
  const created_at = new Date().toISOString();
  const migrations = (await db.rows('select name from schema_migrations order by name')).map((x) => x.name);
  const names = await storage.list();
  const counts = { tables: 0, files: 0 };
  res.write(`{"app":"ivy-admin","version":1,"created_at":${JSON.stringify(created_at)},"migrations":${JSON.stringify(migrations)},"tables":{`);
  let first = true;
  for (const t of await tableOrder()) {
    res.write(`${first ? '' : ','}${JSON.stringify(t)}:${JSON.stringify(await db.rows(`select * from "${t}"`))}`);
    first = false; counts.tables++;
  }
  res.write('},"uploads":{');
  first = true;
  if (includeUploads) for (const name of names) {
    res.write(`${first ? '' : ','}${JSON.stringify(name)}:${JSON.stringify((await storage.read(name)).toString('base64'))}`);
    first = false; counts.files++;
  }
  res.write(`},"uploads_included":${includeUploads},"upload_names":${JSON.stringify(names)}}`);
  res.end();
  return { created_at, ...counts };
}

r.get('/backup', need('backup:manage'), h(async (req, res) => {
  const includeUploads = receiptsInFile();
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="ivy-admin-backup-${cairoDate()}.json"`);
  res.setHeader('Cache-Control', 'no-store');
  const done = await streamBackup(res, { includeUploads });
  await setSetting('last_backup_at', done.created_at);
  await audit(req, 'backup', 'backup', null, { tables: done.tables, files: done.files, receipts_in_file: includeUploads });
}));

r.get('/backup/status', need('backup:manage'), h(async () => {
  const counts = {};
  for (const t of ['transactions', 'orders', 'products', 'attachments', 'users']) counts[t] = (await db.one(`select count(*)::int n from ${t}`)).n;
  return { last_backup_at: await getSetting('last_backup_at', null), counts, files: (await storage.list()).length, receipts_in_file: receiptsInFile(), hosted: !!process.env.VERCEL };
}));

/** Replace every table with the backup's rows, then move each id counter past the restored ids. */
export async function restoreBackup(b) {
  if (!b || b.app !== 'ivy-admin' || !b.tables || typeof b.tables !== 'object') throw bad('This is not an IVY Admin backup file');
  const current = new Set((await db.rows('select name from schema_migrations')).map((x) => x.name));
  const unknown = (b.migrations || []).filter((m) => !current.has(m));
  if (unknown.length) throw bad('This backup is from a newer version of IVY Admin. Update the app first.');
  const order = await tableOrder();
  const counts = {};
  await db.tx(async (t) => {
    await t.query(`truncate ${order.map((x) => `"${x}"`).join(', ')} restart identity cascade`);
    for (const table of order) {
      const rows = Array.isArray(b.tables[table]) ? b.tables[table] : [];
      counts[table] = rows.length;
      if (!rows.length) continue;
      const cols = (await t.query('select column_name, data_type, is_nullable from information_schema.columns where table_schema = $1 and table_name = $2', ['public', table])).rows;
      const use = cols.filter((c) => c.column_name in rows[0]);
      const list = use.map((c) => `"${c.column_name}"`).join(', ');
      // A JSON null in a NOT NULL jsonb column (e.g. a setting switched off) must come back as JSON null, not SQL NULL.
      const sel = use.map((c) => (c.data_type === 'jsonb' && c.is_nullable === 'NO' ? `coalesce("${c.column_name}", 'null'::jsonb)` : `"${c.column_name}"`)).join(', ');
      for (let i = 0; i < rows.length; i += 500) {
        const chunk = rows.slice(i, i + 500).map((row) => Object.fromEntries(use.map((c) => [c.column_name, row[c.column_name]])));
        await t.query(`insert into "${table}" (${list}) select ${sel} from json_populate_recordset(null::"${table}", $1::json)`, [JSON.stringify(chunk)]);
      }
    }
    const serials = (await t.query("select table_name, column_name from information_schema.columns where table_schema = 'public' and column_default like 'nextval%'")).rows;
    for (const s of serials) {
      await t.query(`select setval(pg_get_serial_sequence('"${s.table_name}"', '${s.column_name}'), coalesce((select max("${s.column_name}") from "${s.table_name}"), 0) + 1, false)`);
    }
  });
  let files = 0;
  for (const [name, data] of Object.entries(b.uploads || {})) { await storage.put(name, Buffer.from(String(data), 'base64')); files++; }
  return { tables: counts, files };
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 300 * 1024 * 1024, files: 1 } });
r.post('/backup/restore', need('backup:manage'), (req, res, next) => upload.single('file')(req, res, (err) => (err ? next(bad(err.message)) : next())), h(async (req, res) => {
  if (req.body.confirm !== 'RESTORE') throw bad('Type RESTORE to confirm');
  if (!req.file) throw bad('Choose a backup file');
  let parsed;
  try { parsed = JSON.parse(req.file.buffer.toString('utf8')); } catch { throw bad('The file is not valid JSON'); }
  const result = await restoreBackup(parsed);
  // Users and sessions were replaced, so everyone signs in again.
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  return { ok: true, ...result, sign_in_again: true };
}));

// ---------------- Supplies (packaging) ----------------
/**
 * Estimated stock = last count + received/adjusted since that count − estimated use since that count.
 * Use = orders × per_order + units × per_unit, from counted orders dated after the count.
 */
export async function suppliesStatus(today = cairoDate()) {
  const [supplies, moves] = await Promise.all([db.rows('select * from supplies order by name'), db.rows('select * from supply_moves order by date, id')]);
  const since30 = new Date(`${today}T00:00:00Z`); since30.setUTCDate(since30.getUTCDate() - 29);
  const from30 = since30.toISOString().slice(0, 10);
  const usage = async (from) => db.one(`select count(*)::int orders, coalesce(sum((select sum(quantity - refunded_quantity) from order_items i where i.order_id = o.id)),0)::int units
    from orders o where o.local_date > $1 and o.local_date <= $2 and ${sqlValid('o')}`, [from, today]);
  const last30 = await db.one(`select count(*)::int orders, coalesce(sum((select sum(quantity - refunded_quantity) from order_items i where i.order_id = o.id)),0)::int units
    from orders o where o.local_date >= $1 and o.local_date <= $2 and ${sqlValid('o')}`, [from30, today]);
  const out = [];
  for (const s of supplies) {
    const mv = moves.filter((m) => m.supply_id === s.id);
    const lastCount = [...mv].reverse().find((m) => m.kind === 'count');
    const after = lastCount ? mv.filter((m) => m.id !== lastCount.id && (m.date > lastCount.date || (m.date === lastCount.date && m.id > lastCount.id))) : mv;
    const base = (lastCount?.quantity || 0) + after.reduce((x, m) => x + m.quantity, 0);
    const startDate = lastCount?.date || (mv[0]?.date ? prevDay(mv[0].date) : today);
    const u = await usage(startDate);
    const used = Math.round(u.orders * Number(s.per_order) + u.units * Number(s.per_unit));
    const estimated = base - used;
    const perDay = (last30.orders * Number(s.per_order) + last30.units * Number(s.per_unit)) / 30;
    out.push({ ...s, per_order: Number(s.per_order), per_unit: Number(s.per_unit), counted: lastCount ? { date: lastCount.date, quantity: lastCount.quantity } : null,
      received_since: after.filter((m) => m.kind === 'in').reduce((x, m) => x + m.quantity, 0), used_since: used, estimated,
      per_day: Math.round(perDay * 10) / 10, days_left: perDay > 0 ? Math.max(0, Math.floor(estimated / perDay)) : null,
      low: s.low_at != null && estimated <= s.low_at, value: s.unit_cost != null ? Math.max(0, estimated) * s.unit_cost : null, moves: mv.slice(-10).reverse() });
  }
  return out;
}
const prevDay = (d) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); };

r.get('/supplies', need('products:read'), h(async () => ({ supplies: await suppliesStatus() })));
r.post('/supplies', need('products:write'), h(async (req) => {
  const b = req.body;
  const num = (k) => { const x = b[k] == null || b[k] === '' ? 0 : Number(b[k]); if (!Number.isFinite(x) || x < 0 || x > 100) throw bad(`${k} must be a number from 0 to 100`); return x; };
  const row = await db.one('insert into supplies(name, unit, per_order, per_unit, unit_cost, low_at) values ($1,$2,$3,$4,$5,$6) returning *',
    [v.str(b, 'name', { required: true, max: 80 }), v.str(b, 'unit', { max: 20 }) || 'pcs', num('per_order'), num('per_unit'), v.money(b, 'unit_cost', { allowZero: true }), v.int(b, 'low_at', { min: 0 })]);
  if (b.stock != null && b.stock !== '') await db.query("insert into supply_moves(supply_id, date, kind, quantity, note, created_by) values ($1,$2,'count',$3,'Starting count',$4)", [row.id, v.date(b, 'date') || cairoDate(), v.int(b, 'stock', { min: 0 }), req.user.id]);
  await audit(req, 'create', 'supply', row.id, { name: row.name });
  return row;
}));
r.patch('/supplies/:id', need('products:write'), h(async (req) => {
  const cur = await db.one('select * from supplies where id = $1', [req.params.id]);
  if (!cur) throw notFound('Supply not found');
  const b = req.body;
  const num = (k) => { if (b[k] === undefined) return cur[k]; const x = Number(b[k] || 0); if (!Number.isFinite(x) || x < 0 || x > 100) throw bad(`${k} must be a number from 0 to 100`); return x; };
  const row = await db.one('update supplies set name=$1, unit=$2, per_order=$3, per_unit=$4, unit_cost=$5, low_at=$6, active=$7 where id=$8 returning *',
    [v.str(b, 'name', { max: 80 }) ?? cur.name, v.str(b, 'unit', { max: 20 }) ?? cur.unit, num('per_order'), num('per_unit'),
      b.unit_cost === undefined ? cur.unit_cost : v.money(b, 'unit_cost', { allowZero: true }), b.low_at === undefined ? cur.low_at : v.int(b, 'low_at', { min: 0 }), v.bool(b, 'active', cur.active), cur.id]);
  await audit(req, 'update', 'supply', row.id, b);
  return row;
}));
r.post('/supplies/:id/moves', need('products:write'), h(async (req) => {
  const s = await db.one('select id from supplies where id = $1', [req.params.id]);
  if (!s) throw notFound('Supply not found');
  const kind = v.oneOf(req.body, 'kind', ['count', 'in', 'adjust'], { required: true });
  const quantity = v.int(req.body, 'quantity', { required: true, min: kind === 'adjust' ? -1_000_000 : 0 });
  const row = await db.one('insert into supply_moves(supply_id, date, kind, quantity, note, created_by) values ($1,$2,$3,$4,$5,$6) returning *',
    [s.id, v.date(req.body, 'date') || cairoDate(), kind, quantity, v.str(req.body, 'note'), req.user.id]);
  await audit(req, kind, 'supply', s.id, row);
  return row;
}));
r.delete('/supplies/:id', need('products:write'), h(async (req) => { await db.query('delete from supplies where id = $1', [req.params.id]); await audit(req, 'delete', 'supply', req.params.id); return { ok: true }; }));

export default r;
