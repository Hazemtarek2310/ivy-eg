import { Router } from 'express';
import crypto from 'node:crypto';
import multer from 'multer';
import { db } from '../db.js';
import { h, need, bad, notFound, v, audit, HttpError } from '../http.js';
import { can } from '../auth.js';
import {
  partnerBalances, partnerEntries, partnerStatement, settleUp, accountBalances, allocate, cairoDate, monthOf, planAt,
  bestEvenUp, evenUpPlan, seedOf, checkBooks, toPiastres,
} from '../money.js';
import * as storage from '../storage.js';
import { getSetting } from '../settings.js';
import { assertOpen, assertNotBeforeClose, lockedMonths } from '../locks.js';

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: storage.MAX_BYTES, files: 5 } });

export async function loadPlans() {
  const plans = await db.rows('select id, effective_from, note from share_plans order by effective_from');
  const items = await db.rows('select plan_id, partner_id, bp from share_plan_items');
  return plans.map((p) => ({ ...p, items: items.filter((i) => i.plan_id === p.id).map(({ partner_id, bp }) => ({ partner_id, bp })) }));
}
const liveTx = () => db.rows('select * from transactions where deleted_at is null');

// ---------------- Partners & share plans ----------------
// The rules are in server/money.js and docs/MONEY_RULES.md.

/** Random group ids, enough that every leftover-piastre rotation is tried (bestEvenUp picks the nearest-exact one). */
function groupIds(n) {
  const out = [], seen = new Set();
  for (let i = 0; i < 300 && (seen.size < n || out.length < 6); i++) {
    const g = crypto.randomUUID();
    if (!seen.has(seedOf(g) % n) || out.length < 6) { seen.add(seedOf(g) % n); out.push(g); }
  }
  return out;
}
const publicBalance = ({ net_exact, ...b }) => b;
const DIRECTIONS = { in: { kind: 'capital_in', subtype: 'top_up', note: 'Even up: put money into the brand' }, out: { kind: 'withdrawal', subtype: 'pay_back', note: 'Even up: the brand pays back' } };

async function partnerState() {
  const [partners, plans, txs, accounts] = await Promise.all([db.rows('select * from partners order by id'), loadPlans(), liveTx(), db.rows('select * from accounts order by id')]);
  return { partners, plans, txs, accounts };
}

r.get('/partners', need('money:read'), h(async () => {
  const { partners, plans, txs, accounts } = await partnerState();
  if (!plans.length) {
    return { partners, plans, balances: partners.map((p) => ({ partner_id: p.id, name: p.name, net: 0, pending_change: 0 })), settle: [], even_up: null,
      checks: checkBooks({ transactions: txs, accounts, plans, partners }) };
  }
  const balances = partnerBalances(txs, plans, partners);
  const withPending = partnerBalances(txs, plans, partners, { includePending: true });
  for (const b of balances) b.pending_change = (withPending.find((x) => x.partner_id === b.partner_id)?.net ?? b.net) - b.net;
  const date = cairoDate();
  const plan = planAt(plans, date);
  const n = plan.items.filter((i) => i.bp > 0).length || 1;
  const even_up = { date, in: bestEvenUp(balances, plan, 'in', groupIds(n)), out: bestEvenUp(balances, plan, 'out', groupIds(n)) };
  return { partners, plans, balances: balances.map(publicBalance), settle: settleUp(balances), even_up,
    checks: checkBooks({ transactions: txs, accounts, plans, partners }) };
}));

// One partner's statement: every movement that changed their balance, with their part and a running balance.
r.get('/partners/:id/statement', need('money:read'), h(async (req) => {
  const id = Number(req.params.id);
  const { partners, plans, txs, accounts } = await partnerState();
  const partner = partners.find((p) => p.id === id);
  if (!partner) throw notFound('Partner not found');
  if (!plans.length) return { partner, opening: 0, closing: 0, lines: [], totals: { paid: 0, share: 0, effect: 0 } };
  const from = req.query.from ? String(req.query.from) : null, to = req.query.to ? String(req.query.to) : null;
  const st = partnerStatement(partnerEntries(txs, plans), id, { from, to });
  const pName = new Map(partners.map((p) => [p.id, p.name])), aName = new Map(accounts.map((a) => [a.id, a.name]));
  const cats = new Map((await db.rows('select id, name from categories')).map((c) => [c.id, c.name]));
  const byId = new Map(txs.map((t) => [t.id, t]));
  const lines = st.lines.map((l) => {
    const rows = l.ids.map((x) => byId.get(x)).filter(Boolean);
    return {
      ...l,
      category_name: l.category_id ? cats.get(l.category_id) || null : null,
      from_name: l.from_partner_id ? pName.get(l.from_partner_id) : null,
      to_name: l.to_partner_id ? pName.get(l.to_partner_id) : null,
      sources: rows.map((t) => ({ partner_id: t.partner_id, account_id: t.account_id, name: t.kind === 'expense' && t.account_id ? aName.get(t.account_id) : pName.get(t.partner_id), amount: t.amount })),
    };
  });
  return { partner, from, to, opening: st.opening, closing: st.closing, totals: st.totals, lines };
}));

// Even up: record the deposits ('in') or pay-backs ('out') shown on the Partners page.
// The client sends back exactly what it was shown (group_id + amounts); the server works it out again and
// refuses if anything changed in between, so nobody records amounts based on old numbers.
r.post('/partners/even-up', need('money:write'), h(async (req) => {
  const direction = v.oneOf(req.body, 'direction', ['in', 'out'], { required: true });
  const date = v.date(req.body, 'date', { required: true });
  const account_id = v.int(req.body, 'account_id', { required: true });
  const group_id = v.str(req.body, 'group_id', { required: true, max: 64 });
  if (!/^[0-9a-f-]{36}$/.test(group_id)) throw bad('Invalid group id');
  await assertOpen(date);
  const { partners, plans, txs, accounts } = await partnerState();
  if (!plans.length) throw bad('Set up the share plan first');
  const account = accounts.find((a) => a.id === account_id && a.active);
  if (!account) throw bad('Choose an active account');
  if (txs.some((t) => t.group_id === group_id)) throw bad('This was already recorded');
  const plan = evenUpPlan(partnerBalances(txs, plans, partners), planAt(plans, date), seedOf(group_id), direction);
  if (!plan.possible) throw bad(plan.reason);
  if (!plan.parts.length) throw bad('Everyone is already even');
  const sent = Array.isArray(req.body.parts) ? req.body.parts.map((p) => `${Number(p.partner_id)}:${Number(p.amount)}`).sort().join(',') : '';
  if (sent !== plan.parts.map((p) => `${p.partner_id}:${p.amount}`).sort().join(',')) {
    throw new HttpError(409, 'The balances changed since this was shown. Look at the new amounts and confirm again.');
  }
  if (direction === 'out') {
    const bal = accountBalances([account], txs)[0].balance;
    if (bal < plan.total) throw bad(`${account.name} has ${(bal / 100).toFixed(2)} EGP in the books, less than ${(plan.total / 100).toFixed(2)}. Record the money that came in first, or choose another account.`);
  }
  const d = DIRECTIONS[direction];
  const note = v.str(req.body, 'note', { max: 300 }) || d.note;
  const ids = await db.tx(async (t) => {
    const out = [];
    for (const p of plan.parts) {
      out.push((await t.query(`insert into transactions(kind, subtype, date, amount, partner_id, account_id, description, group_id, created_by, approved_by, approved_at)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,now()) returning id`, [d.kind, d.subtype, date, p.amount, p.partner_id, account_id, note, group_id, req.user.id])).rows[0].id);
    }
    return out;
  });
  await audit(req, 'even_up', 'transaction', ids.join(','), { direction, account_id, group_id, parts: plan.parts });
  return { ids, total: plan.total, parts: plan.parts };
}));

r.post('/partners', need('money:write'), h(async (req) => {
  const name = v.str(req.body, 'name', { required: true, max: 100 });
  const p = await db.one('insert into partners(name, email, phone) values ($1,$2,$3) returning *', [name, v.str(req.body, 'email'), v.str(req.body, 'phone')]);
  await audit(req, 'create', 'partner', p.id, { name });
  return p;
}));

r.patch('/partners/:id', need('money:write'), h(async (req) => {
  const cur = await db.one('select * from partners where id = $1', [req.params.id]);
  if (!cur) throw notFound('Partner not found');
  const p = await db.one('update partners set name=$1, email=$2, phone=$3, active=$4 where id=$5 returning *',
    [v.str(req.body, 'name', { max: 100 }) ?? cur.name, req.body.email === undefined ? cur.email : v.str(req.body, 'email'),
      req.body.phone === undefined ? cur.phone : v.str(req.body, 'phone'), v.bool(req.body, 'active', cur.active), cur.id]);
  await audit(req, 'update', 'partner', p.id, req.body);
  return p;
}));

// Body: { effective_from, note, items: [{partner_id, percent}] } percents must sum to 100.
r.post('/share-plans', need('money:write'), h(async (req) => {
  const effective_from = v.date(req.body, 'effective_from', { required: true });
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  if (!items.length) throw bad('Add at least one partner to the share plan');
  const parsed = items.map((i) => ({ partner_id: Number(i.partner_id), bp: Math.round(Number(i.percent) * 100) }));
  if (parsed.some((i) => !Number.isInteger(i.partner_id) || !Number.isFinite(i.bp) || i.bp < 0)) throw bad('Each share needs a partner and a percent');
  if (new Set(parsed.map((i) => i.partner_id)).size !== parsed.length) throw bad('A partner appears twice');
  const total = parsed.reduce((s, i) => s + i.bp, 0);
  // Shares are proportions: 33.33 + 33.33 + 33.33 is accepted and splits exactly in thirds.
  if (Math.abs(total - 10000) > parsed.length) throw bad(`Shares must add up to 100% (now ${(total / 100).toFixed(2)}%)`);
  await assertNotBeforeClose(effective_from, 'A share change');
  const id = await db.tx(async (t) => {
    const ex = (await t.query('select id from share_plans where effective_from = $1', [effective_from])).rows[0];
    if (ex) await t.query('delete from share_plans where id = $1', [ex.id]);
    const p = (await t.query('insert into share_plans(effective_from, note) values ($1,$2) returning id', [effective_from, v.str(req.body, 'note')])).rows[0];
    for (const i of parsed.filter((x) => x.bp > 0)) await t.query('insert into share_plan_items(plan_id, partner_id, bp) values ($1,$2,$3)', [p.id, i.partner_id, i.bp]);
    return p.id;
  });
  await audit(req, 'create', 'share_plan', id, { effective_from, items: parsed });
  return { id };
}));

r.delete('/share-plans/:id', need('money:write'), h(async (req) => {
  const n = (await db.one('select count(*)::int n from share_plans')).n;
  if (n <= 1) throw bad('Keep at least one share plan');
  const plan = await db.one('select effective_from from share_plans where id = $1', [req.params.id]);
  if (plan) await assertNotBeforeClose(plan.effective_from, 'Removing this share plan');
  await db.query('delete from share_plans where id = $1', [req.params.id]);
  await audit(req, 'delete', 'share_plan', req.params.id);
  return { ok: true };
}));

// Settle up: records the suggested (or given) transfers between partners.
r.post('/settle-up', need('money:write'), h(async (req) => {
  const date = v.date(req.body, 'date') || cairoDate();
  await assertOpen(date);
  const transfers = Array.isArray(req.body.transfers) ? req.body.transfers : null;
  let list = transfers;
  if (!list) {
    const [partners, plans, txs] = await Promise.all([db.rows('select * from partners'), loadPlans(), liveTx()]);
    list = settleUp(partnerBalances(txs, plans, partners));
  }
  if (!list.length) throw bad('Everyone is already settled');
  const ids = [];
  for (const t of list) {
    const amount = Number(t.amount);
    if (!Number.isInteger(amount) || amount <= 0) throw bad('Invalid transfer amount');
    const row = await db.one(`insert into transactions(kind, subtype, date, amount, partner_id, to_partner_id, description, created_by)
      values ('settlement','settle_up',$1,$2,$3,$4,$5,$6) returning id`, [date, amount, t.from_partner_id, t.to_partner_id, v.str(req.body, 'note') || 'Settle up', req.user.id]);
    ids.push(row.id);
  }
  await audit(req, 'settle_up', 'transaction', ids.join(','), { transfers: list });
  return { ids };
}));

// Profit distribution: splits an amount by the share plan and records one withdrawal per partner.
r.post('/distributions', need('money:write'), h(async (req) => {
  const date = v.date(req.body, 'date', { required: true });
  const amount = v.money(req.body, 'amount', { required: true });
  const account_id = v.int(req.body, 'account_id', { required: true });
  await assertOpen(date);
  const plans = await loadPlans();
  if (!plans.length) throw bad('Set up the share plan first');
  // One group, shared as one movement: each partner takes exactly their part, so balances do not move.
  const group_id = crypto.randomUUID();
  const parts = allocate(amount, planAt(plans, date).items.filter((i) => i.bp > 0), seedOf(group_id));
  const ids = [];
  await db.tx(async (t) => {
    for (const [pid, amt] of parts) {
      if (amt <= 0) continue;
      ids.push((await t.query(`insert into transactions(kind, subtype, date, amount, partner_id, account_id, description, group_id, created_by, approved_by, approved_at)
        values ('withdrawal','profit',$1,$2,$3,$4,$5,$6,$7,$7,now()) returning id`, [date, amt, pid, account_id, v.str(req.body, 'note') || 'Profit distribution', group_id, req.user.id])).rows[0].id);
    }
  });
  await audit(req, 'distribution', 'transaction', ids.join(','), { amount, date });
  return { ids, parts: Object.fromEntries(parts) };
}));

// ---------------- Accounts ----------------
const ACCOUNT_KINDS = ['bank', 'instapay', 'wallet', 'cash', 'courier', 'card', 'other'];
r.get('/accounts', need('money:read'), h(async () => {
  const [accounts, txs] = await Promise.all([db.rows('select a.*, p.name as holder_name from accounts a left join partners p on p.id = a.holder_partner_id order by a.id'), liveTx()]);
  const balances = accountBalances(accounts, txs);
  return { accounts: balances, total: balances.filter((a) => a.active).reduce((s, a) => s + a.balance, 0) };
}));
r.post('/accounts', need('money:write'), h(async (req) => {
  const a = await db.one(`insert into accounts(name, kind, holder_partner_id, opening_balance, opening_date) values ($1,$2,$3,$4,$5) returning *`,
    [v.str(req.body, 'name', { required: true, max: 100 }), v.oneOf(req.body, 'kind', ACCOUNT_KINDS, { required: true }), v.int(req.body, 'holder_partner_id'),
      v.money(req.body, 'opening_balance', { positive: false }) ?? 0, v.date(req.body, 'opening_date')]);
  await audit(req, 'create', 'account', a.id, { name: a.name });
  return a;
}));
r.patch('/accounts/:id', need('money:write'), h(async (req) => {
  const cur = await db.one('select * from accounts where id = $1', [req.params.id]);
  if (!cur) throw notFound('Account not found');
  const a = await db.one('update accounts set name=$1, kind=$2, holder_partner_id=$3, opening_balance=$4, active=$5 where id=$6 returning *',
    [v.str(req.body, 'name', { max: 100 }) ?? cur.name, v.oneOf(req.body, 'kind', ACCOUNT_KINDS, { fallback: cur.kind }),
      req.body.holder_partner_id === undefined ? cur.holder_partner_id : v.int(req.body, 'holder_partner_id'),
      req.body.opening_balance === undefined ? cur.opening_balance : v.money(req.body, 'opening_balance', { positive: false, allowZero: true }) ?? 0,
      v.bool(req.body, 'active', cur.active), cur.id]);
  await audit(req, 'update', 'account', a.id, req.body);
  return a;
}));

// ---------------- Categories & vendors ----------------
r.get('/categories', need('expenses:read'), h(async () => ({ categories: await db.rows('select * from categories order by sort, name') })));
r.post('/categories', need('settings:manage'), h(async (req) => {
  const c = await db.one('insert into categories(name, color, pnl_type, monthly_budget) values ($1,$2,$3,$4) returning *',
    [v.str(req.body, 'name', { required: true, max: 60 }), v.str(req.body, 'color') || '#6b7280', v.oneOf(req.body, 'pnl_type', ['opex', 'inventory', 'cogs', 'excluded'], { fallback: 'opex' }), v.money(req.body, 'monthly_budget')]);
  await audit(req, 'create', 'category', c.id, { name: c.name });
  return c;
}));
r.patch('/categories/:id', need('settings:manage'), h(async (req) => {
  const cur = await db.one('select * from categories where id = $1', [req.params.id]);
  if (!cur) throw notFound('Category not found');
  const c = await db.one('update categories set name=$1, color=$2, pnl_type=$3, monthly_budget=$4, active=$5 where id=$6 returning *',
    [v.str(req.body, 'name', { max: 60 }) ?? cur.name, v.str(req.body, 'color') ?? cur.color, v.oneOf(req.body, 'pnl_type', ['opex', 'inventory', 'cogs', 'excluded'], { fallback: cur.pnl_type }),
      req.body.monthly_budget === undefined ? cur.monthly_budget : v.money(req.body, 'monthly_budget'), v.bool(req.body, 'active', cur.active), cur.id]);
  await audit(req, 'update', 'category', c.id, req.body);
  return c;
}));
// Names only (no balances) so staff can choose who paid an expense.
r.get('/lookups', need('expenses:read'), h(async () => ({
  accounts: await db.rows('select id, name, kind, active from accounts order by id'),
  partners: await db.rows('select id, name, active from partners order by id'),
})));
r.get('/vendors', need('expenses:read'), h(async () => ({ vendors: await db.rows('select * from vendors order by name') })));
r.post('/vendors', need('expenses:write'), h(async (req) => {
  const name = v.str(req.body, 'name', { required: true, max: 100 });
  const ex = await db.one('select * from vendors where lower(name) = lower($1)', [name]);
  if (ex) return ex;
  return db.one('insert into vendors(name, kind, phone, notes) values ($1,$2,$3,$4) returning *', [name, v.str(req.body, 'kind'), v.str(req.body, 'phone'), v.str(req.body, 'notes')]);
}));

// ---------------- Transactions (the ledger) ----------------
const KINDS = ['expense', 'income', 'sale', 'capital_in', 'withdrawal', 'settlement', 'transfer'];
const MONEY_KINDS = KINDS.filter((k) => k !== 'expense');

function permFor(kind, write) {
  if (kind === 'expense') return write ? 'expenses:write' : 'expenses:read';
  return write ? 'money:write' : 'money:read';
}

r.get('/transactions', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const kinds = (req.query.kind ? String(req.query.kind).split(',') : KINDS).filter((k) => KINDS.includes(k));
  const allowed = kinds.filter((k) => can(req.user, permFor(k, false)));
  if (!allowed.length) throw new HttpError(403, 'Your role cannot see these transactions');
  const where = ['t.deleted_at is null', 't.kind = any($1)'];
  const p = [allowed];
  const add = (sql, val) => { p.push(val); where.push(sql.replaceAll('?', `$${p.length}`)); };
  if (req.query.from) add('t.date >= ?', req.query.from);
  if (req.query.to) add('t.date <= ?', req.query.to);
  if (req.query.category_id) add('t.category_id = ?', Number(req.query.category_id));
  if (req.query.partner_id) add('(t.partner_id = ? or t.to_partner_id = ?)', Number(req.query.partner_id));
  if (req.query.account_id) add('(t.account_id = ? or t.to_account_id = ?)', Number(req.query.account_id));
  if (req.query.status) add('t.status = ?', req.query.status);
  if (req.query.q) add("(coalesce(t.description,'') || ' ' || coalesce(t.notes,'') || ' ' || coalesce(vn.name,'') || ' ' || coalesce(t.reference,'')) ilike ?", `%${req.query.q}%`);
  const limit = Math.min(Number(req.query.limit) || 500, 2000);
  const rows = await db.rows(`select t.*, c.name as category_name, c.color as category_color, vn.name as vendor_name,
      a.name as account_name, ta.name as to_account_name, pa.name as partner_name, tp.name as to_partner_name,
      cu.name as created_by_name, au.name as approved_by_name,
      (select count(*)::int from attachments at where at.transaction_id = t.id) as attachments
    from transactions t
    left join categories c on c.id = t.category_id left join vendors vn on vn.id = t.vendor_id
    left join accounts a on a.id = t.account_id left join accounts ta on ta.id = t.to_account_id
    left join partners pa on pa.id = t.partner_id left join partners tp on tp.id = t.to_partner_id
    left join users cu on cu.id = t.created_by left join users au on au.id = t.approved_by
    where ${where.join(' and ')} order by t.date desc, t.id desc limit ${limit}`, p);
  return { transactions: rows, total: rows.reduce((s, x) => s + x.amount, 0) };
}));

async function readTx(req, cur = {}) {
  const b = req.body;
  const kind = cur.kind || v.oneOf(b, 'kind', KINDS, { required: true });
  const pick = (k, fn) => (b[k] === undefined ? cur[k] ?? null : fn());
  const t = {
    kind,
    subtype: pick('subtype', () => v.str(b, 'subtype', { max: 40 })),
    date: pick('date', () => v.date(b, 'date', { required: true })),
    amount: pick('amount', () => v.money(b, 'amount', { required: true })),
    description: pick('description', () => v.str(b, 'description', { max: 300 })),
    category_id: pick('category_id', () => v.int(b, 'category_id')),
    vendor_id: pick('vendor_id', () => v.int(b, 'vendor_id')),
    account_id: pick('account_id', () => v.int(b, 'account_id')),
    to_account_id: pick('to_account_id', () => v.int(b, 'to_account_id')),
    partner_id: pick('partner_id', () => v.int(b, 'partner_id')),
    to_partner_id: pick('to_partner_id', () => v.int(b, 'to_partner_id')),
    reference: pick('reference', () => v.str(b, 'reference', { max: 100 })),
    notes: pick('notes', () => v.str(b, 'notes', { max: 2000 })),
    batch_id: pick('batch_id', () => v.int(b, 'batch_id')),
    batch_cost_id: pick('batch_cost_id', () => v.int(b, 'batch_cost_id')),
    influencer_id: pick('influencer_id', () => v.int(b, 'influencer_id')),
  };
  if (!t.date) throw bad('date is required');
  if (!t.amount) throw bad('amount is required');
  // Shape rules, with friendly messages (the database also enforces them).
  if (kind === 'expense') {
    if (!!t.account_id === !!t.partner_id) throw bad('Choose who paid: a business account or a partner');
    if (!t.category_id) throw bad('Choose a category');
  }
  if (['capital_in', 'withdrawal'].includes(kind) && (!t.partner_id || !t.account_id)) throw bad('Choose the partner and the account');
  if (kind === 'settlement' && (!t.partner_id || !t.to_partner_id || t.partner_id === t.to_partner_id)) throw bad('Choose two different partners');
  if (kind === 'transfer' && (!t.account_id || !t.to_account_id || t.account_id === t.to_account_id)) throw bad('Choose two different accounts');
  if (['income', 'sale'].includes(kind) && !t.account_id) throw bad('Choose the account the money went into');
  if (!['expense'].includes(kind)) t.category_id = kind === 'income' ? t.category_id : null;
  if (kind !== 'expense') { t.batch_id = null; t.batch_cost_id = null; }
  // Clearing the round (batch_id sent as null) clears the cost line too: a line is never kept on a round it is not part of.
  if (b.batch_id !== undefined && t.batch_id == null) t.batch_cost_id = null;
  if (t.batch_id && !(await db.one('select id from batches where id = $1', [t.batch_id]))) throw bad('That production batch does not exist');
  if (t.batch_cost_id) {
    // A payment on a cost line of a round: the line must belong to the round (or the round is taken from the line).
    const line = await db.one('select id, batch_id from batch_costs where id = $1', [t.batch_cost_id]);
    if (!line) throw bad('That cost line does not exist');
    if (t.batch_id && t.batch_id !== line.batch_id) throw bad('That cost line belongs to another production round');
    t.batch_id = line.batch_id;
  }
  if (kind !== 'expense') t.influencer_id = null; // only expenses are linked to a creator
  if (t.influencer_id && !(await db.one('select id from influencers where id = $1', [t.influencer_id]))) throw bad('Creator not found');
  return t;
}

async function needsApproval(req, t) {
  if (t.kind !== 'expense') return false;
  if (req.user.role === 'staff') return true;
  const threshold = await getSetting('approval_threshold', null);
  return threshold != null && t.amount >= threshold;
}

/**
 * Where an expense's money came from, when it is split: [{ account_id | partner_id, amount }], at least 2.
 * Each source is exactly one brand account or one partner; no source twice; the parts add up to the total.
 */
function readSources(body, total) {
  const list = body.sources;
  if (!Array.isArray(list) || !list.length) return null;
  if (list.length > 10) throw bad('An expense can have at most 10 sources');
  const seen = new Set();
  const out = list.map((x, i) => {
    const account_id = x.account_id ? Number(x.account_id) : null, partner_id = x.partner_id ? Number(x.partner_id) : null;
    if (!!account_id === !!partner_id) throw bad(`Source ${i + 1}: choose a brand account or a partner`);
    if ((account_id && !Number.isInteger(account_id)) || (partner_id && !Number.isInteger(partner_id))) throw bad(`Source ${i + 1}: invalid choice`);
    let amount;
    try { amount = toPiastres(x.amount); } catch { throw bad(`Source ${i + 1}: invalid amount`); }
    if (amount <= 0) throw bad(`Source ${i + 1}: the amount must be more than zero`);
    const key = account_id ? `a${account_id}` : `p${partner_id}`;
    if (seen.has(key)) throw bad('The same source appears twice. Put its amounts together.');
    seen.add(key);
    return { account_id, partner_id, amount };
  });
  const sum = out.reduce((s2, x) => s2 + x.amount, 0);
  if (total != null && sum !== total) throw bad(`The sources add up to ${(sum / 100).toFixed(2)} EGP but the expense is ${(total / 100).toFixed(2)} EGP`);
  return out;
}
const sameSources = (a, b) => JSON.stringify(a.map((x) => [x.account_id || null, x.partner_id || null, x.amount]).sort()) === JSON.stringify(b.map((x) => [x.account_id || null, x.partner_id || null, x.amount]).sort());
const groupRows = (gid) => db.rows('select * from transactions where group_id = $1 and deleted_at is null order by id', [gid]);

/** Write an expense's rows: update existing rows in order, add rows for extra sources, remove the rest (never the first, which holds the receipts). */
async function writeExpenseRows(t, rows, common, sources, status, approvedBy, approvedAt, userId) {
  const group_id = sources.length > 1 ? (rows.find((x) => x.group_id)?.group_id || crypto.randomUUID()) : null;
  const subtype = group_id ? 'split' : (common.subtype === 'split' ? null : common.subtype);
  const out = [];
  for (const [i, src] of sources.entries()) {
    const vals = [subtype, common.date, src.amount, common.description, common.category_id, common.vendor_id, src.account_id, src.partner_id, common.reference, common.notes, status, approvedBy, approvedAt, common.batch_id, group_id, common.influencer_id ?? null, common.batch_cost_id ?? null];
    if (rows[i]) {
      out.push((await t.query(`update transactions set subtype=$1, date=$2, amount=$3, description=$4, category_id=$5, vendor_id=$6, account_id=$7, partner_id=$8, reference=$9, notes=$10,
          status=$11, approved_by=$12, approved_at=$13, batch_id=$14, group_id=$15, influencer_id=$16, batch_cost_id=$17, updated_at=now() where id=$18 returning *`, [...vals, rows[i].id])).rows[0]);
    } else {
      out.push((await t.query(`insert into transactions(kind, subtype, date, amount, description, category_id, vendor_id, account_id, partner_id, reference, notes, status, approved_by, approved_at, batch_id, group_id, influencer_id, created_by, batch_cost_id)
          values ('expense',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) returning *`, [...vals.slice(0, 16), userId, common.batch_cost_id ?? null])).rows[0]);
    }
  }
  for (const extra of rows.slice(sources.length)) await t.query('update transactions set deleted_at = now() where id = $1', [extra.id]);
  return out;
}

r.post('/transactions', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const kind = v.oneOf(req.body, 'kind', KINDS, { required: true });
  if (!can(req.user, permFor(kind, true))) throw new HttpError(403, 'Your role cannot record this');
  if (kind === 'expense' && Array.isArray(req.body.sources) && req.body.sources.length > 1) {
    // A split expense: one expense, several sources, recorded as rows that share a group_id.
    const total = req.body.amount === undefined || req.body.amount === '' ? null : v.money(req.body, 'amount', { required: true });
    const sources = readSources(req.body, total);
    const t = await readTx({ ...req, body: { ...req.body, amount: sources.reduce((x, y) => x + y.amount, 0), amount_unit: 'piastres', account_id: sources[0].account_id, partner_id: sources[0].partner_id } });
    await assertOpen(t.date);
    const status = (await needsApproval(req, t)) ? 'pending' : 'approved';
    const ok = status === 'approved';
    const rows = await db.tx((tx) => writeExpenseRows(tx, [], t, sources, status, ok ? req.user.id : null, ok ? new Date().toISOString() : null, req.user.id));
    await audit(req, 'create', 'transaction', rows.map((x) => x.id).join(','), { kind, amount: t.amount, status, group_id: rows[0].group_id, sources });
    return { ...rows[0], amount: t.amount, group_id: rows[0].group_id, rows };
  }
  const t = await readTx(req);
  await assertOpen(t.date);
  const status = (await needsApproval(req, t)) ? 'pending' : 'approved';
  const row = await db.one(`insert into transactions(kind, subtype, date, amount, description, category_id, vendor_id, account_id, to_account_id, partner_id, to_partner_id, reference, notes, status, created_by, approved_by, approved_at, batch_id, influencer_id, batch_cost_id)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) returning *`,
  [t.kind, t.subtype, t.date, t.amount, t.description, t.category_id, t.vendor_id, t.account_id, t.to_account_id, t.partner_id, t.to_partner_id, t.reference, t.notes,
    status, req.user.id, status === 'approved' ? req.user.id : null, status === 'approved' ? new Date().toISOString() : null, t.batch_id, t.influencer_id, t.batch_cost_id]);
  await audit(req, 'create', 'transaction', row.id, { kind: t.kind, amount: t.amount, status });
  return row;
}));

r.patch('/transactions/:id', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const cur = await db.one('select * from transactions where id = $1 and deleted_at is null', [req.params.id]);
  if (!cur) throw notFound('Transaction not found');
  if (String(cur.reference || '').startsWith('auto:')) throw bad('This was recorded automatically from an order. It follows the order by itself; change the order in Shopify, or switch off Automatic order money in Cash & accounts.');
  if (!can(req.user, permFor(cur.kind, true))) throw new HttpError(403, 'Your role cannot edit this');
  if (req.user.role === 'staff' && (cur.created_by !== req.user.id || cur.status !== 'pending')) throw new HttpError(403, 'Staff can only edit their own pending expenses');
  if (cur.kind === 'expense' && (cur.group_id || (Array.isArray(req.body.sources) && req.body.sources.length > 1))) return editSplitExpense(req, cur);
  if (cur.group_id && req.body.date !== undefined && req.body.date !== cur.date) throw bad('This was recorded together with other partners\' rows. Delete it and record it again to change the date.');
  const t = await readTx(req, cur);
  await assertOpen(cur.date, t.date);
  // Editing must not bypass approval: a changed amount or payer is checked again, and a rejected expense goes back to pending.
  let status = cur.status, approvedBy = cur.approved_by, approvedAt = cur.approved_at;
  const changed = t.amount !== cur.amount || t.account_id !== cur.account_id || t.partner_id !== cur.partner_id;
  if (cur.kind === 'expense' && (cur.status === 'rejected' || (cur.status === 'approved' && changed && await needsApproval(req, t)))) {
    status = 'pending'; approvedBy = null; approvedAt = null;
  }
  const row = await db.one(`update transactions set subtype=$1, date=$2, amount=$3, description=$4, category_id=$5, vendor_id=$6, account_id=$7, to_account_id=$8, partner_id=$9, to_partner_id=$10, reference=$11, notes=$12,
      status=$14, approved_by=$15, approved_at=$16, batch_id=$17, influencer_id=$18, batch_cost_id=$19, updated_at=now()
    where id=$13 returning *`, [t.subtype, t.date, t.amount, t.description, t.category_id, t.vendor_id, t.account_id, t.to_account_id, t.partner_id, t.to_partner_id, t.reference, t.notes, cur.id, status, approvedBy, approvedAt, t.batch_id, t.influencer_id, t.batch_cost_id]);
  await audit(req, 'update', 'transaction', cur.id, { before: cur, after: row });
  return row;
}));

/** Edit an expense that is (or becomes) split between several sources. The whole expense changes together. */
async function editSplitExpense(req, cur) {
  const rows = cur.group_id ? await groupRows(cur.group_id) : [cur];
  const oldSources = rows.map((x) => ({ account_id: x.account_id, partner_id: x.partner_id, amount: x.amount }));
  const oldTotal = oldSources.reduce((s2, x) => s2 + x.amount, 0);
  let sources = oldSources;
  if (Array.isArray(req.body.sources) && req.body.sources.length) {
    const total = req.body.amount === undefined || req.body.amount === '' ? null : v.money(req.body, 'amount', { required: true });
    sources = readSources(req.body, total);
  } else {
    const b = req.body;
    const amountChanged = b.amount !== undefined && b.amount !== '' && v.money(b, 'amount') !== oldTotal;
    const payerChanged = (b.account_id !== undefined && (b.account_id ? Number(b.account_id) : null) !== (rows[0].account_id ?? null))
      || (b.partner_id !== undefined && (b.partner_id ? Number(b.partner_id) : null) !== (rows[0].partner_id ?? null));
    if (amountChanged || (rows.length > 1 && payerChanged)) throw bad('This expense is split between several sources. Change the sources instead.');
  }
  const total = sources.reduce((s2, x) => s2 + x.amount, 0);
  const primary = rows[0];
  const t = await readTx({ ...req, body: { ...req.body, amount: total, amount_unit: 'piastres', account_id: sources[0].account_id, partner_id: sources[0].partner_id } }, primary);
  await assertOpen(cur.date, t.date);
  let status = primary.status, approvedBy = primary.approved_by, approvedAt = primary.approved_at;
  const changed = total !== oldTotal || !sameSources(sources, oldSources);
  if (primary.status === 'rejected' || (primary.status === 'approved' && changed && await needsApproval(req, t))) { status = 'pending'; approvedBy = null; approvedAt = null; }
  const out = await db.tx((tx) => writeExpenseRows(tx, rows, t, sources, status, approvedBy, approvedAt, req.user.id));
  await audit(req, 'update', 'transaction', rows.map((x) => x.id).join(','), { before: rows, after: out });
  return { ...out[0], amount: total, rows: out };
}

r.delete('/transactions/:id', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const cur = await db.one('select * from transactions where id = $1 and deleted_at is null', [req.params.id]);
  if (!cur) throw notFound('Transaction not found');
  if (String(cur.reference || '').startsWith('auto:')) throw bad('This was recorded automatically from an order. It follows the order by itself; change the order in Shopify, or switch off Automatic order money in Cash & accounts.');
  if (!can(req.user, permFor(cur.kind, true))) throw new HttpError(403, 'Your role cannot delete this');
  if (req.user.role === 'staff' && (cur.created_by !== req.user.id || cur.status !== 'pending')) throw new HttpError(403, 'Staff can only delete their own pending expenses');
  await assertOpen(cur.date);
  if (cur.kind === 'expense' && cur.group_id) { // a split expense is deleted as a whole
    const rows = await groupRows(cur.group_id);
    await db.query('update transactions set deleted_at = now() where group_id = $1 and deleted_at is null', [cur.group_id]);
    await audit(req, 'delete', 'transaction', rows.map((x) => x.id).join(','), rows);
    return { ok: true, deleted: rows.length };
  }
  await db.query('update transactions set deleted_at = now() where id = $1', [cur.id]);
  await audit(req, 'delete', 'transaction', cur.id, cur);
  return { ok: true };
}));

r.post('/transactions/:id/approve', need('expenses:approve'), h(async (req) => {
  const cur = await db.one('select * from transactions where id = $1 and deleted_at is null', [req.params.id]);
  if (!cur) throw notFound('Transaction not found');
  if (cur.status !== 'pending') throw bad('This expense is not waiting for approval');
  await assertOpen(cur.date);
  const decision = v.oneOf(req.body, 'decision', ['approved', 'rejected'], { required: true });
  const allUsers = (await db.one("select count(*)::int n from users where active and role in ('owner','partner')")).n;
  if (cur.created_by === req.user.id && allUsers > 1) throw new HttpError(403, 'Another owner must approve your own expense');
  if (cur.group_id) await db.query("update transactions set status=$1, approved_by=$2, approved_at=now() where group_id=$3 and deleted_at is null and status = 'pending'", [decision, req.user.id, cur.group_id]);
  else await db.query('update transactions set status=$1, approved_by=$2, approved_at=now() where id=$3', [decision, req.user.id, cur.id]);
  await audit(req, decision === 'approved' ? 'approve' : 'reject', 'transaction', cur.id);
  return { ok: true };
}));

// ---------------- Attachments ----------------
r.post('/transactions/:id/attachments', (req, res, next) => upload.array('files', 5)(req, res, (err) => {
  if (err?.code === 'LIMIT_FILE_SIZE') return next(bad(`Each file must be ${storage.MAX_LABEL} or smaller. Photos are shrunk automatically; for a large PDF, save it smaller first.`));
  if (err) return next(bad(err.message));
  next();
}), h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const cur = await db.one('select * from transactions where id = $1 and deleted_at is null', [req.params.id]);
  if (!cur) throw notFound('Transaction not found');
  if (!can(req.user, permFor(cur.kind, true))) throw new HttpError(403, 'Your role cannot attach files here');
  await assertOpen(cur.date);
  if (!req.files?.length) throw bad('Choose a file');
  const out = [];
  for (const f of req.files) {
    const mime = storage.sniff(f.buffer);
    if (!mime || !storage.ALLOWED_MIME[mime]) throw bad(`${f.originalname}: only JPG, PNG, WEBP, HEIC or PDF files`);
    const stored = await storage.save(f.buffer, mime);
    out.push(await db.one('insert into attachments(transaction_id, filename, stored_name, mime, size, uploaded_by) values ($1,$2,$3,$4,$5,$6) returning id, filename, mime, size',
      [cur.id, f.originalname.slice(0, 200), stored, mime, f.size, req.user.id]));
  }
  await audit(req, 'attach', 'transaction', cur.id, { files: out.map((f) => f.filename) });
  return { attachments: out };
}));

r.get('/transactions/:id/attachments', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const cur = await db.one('select kind from transactions where id = $1', [req.params.id]);
  if (!cur) throw notFound();
  if (!can(req.user, permFor(cur.kind, false))) throw new HttpError(403, 'Your role cannot see this');
  return { attachments: await db.rows('select id, filename, mime, size, created_at from attachments where transaction_id = $1 order by id', [req.params.id]) };
}));

r.get('/attachments/:id', h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const a = await db.one('select a.*, t.kind from attachments a join transactions t on t.id = a.transaction_id where a.id = $1', [req.params.id]);
  if (!a) throw notFound('File not found');
  if (!can(req.user, permFor(a.kind, false))) throw new HttpError(403, 'Your role cannot see this');
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(a.filename)}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(await storage.read(a.stored_name));
}));

r.delete('/attachments/:id', h(async (req) => {
  if (!req.user) throw new HttpError(401, 'Sign in required');
  const a = await db.one('select a.*, t.kind, t.date from attachments a join transactions t on t.id = a.transaction_id where a.id = $1', [req.params.id]);
  if (!a) throw notFound('File not found');
  if (!can(req.user, permFor(a.kind, true))) throw new HttpError(403, 'Your role cannot delete this');
  await assertOpen(a.date);
  await db.query('delete from attachments where id = $1', [a.id]);
  await storage.remove(a.stored_name);
  await audit(req, 'delete', 'attachment', a.id, { filename: a.filename });
  return { ok: true };
}));

// ---------------- Recurring expenses ----------------
r.get('/recurring', need('expenses:read'), h(async () => ({
  recurring: await db.rows(`select r.*, c.name as category_name, p.name as partner_name, a.name as account_name
    from recurring r left join categories c on c.id = r.category_id left join partners p on p.id = r.paid_by_partner_id left join accounts a on a.id = r.account_id order by r.id`),
})));
r.post('/recurring', need('expenses:write'), h(async (req) => {
  const b = req.body;
  const partner = v.int(b, 'paid_by_partner_id'), account = v.int(b, 'account_id');
  if (!!partner === !!account) throw bad('Choose who pays: a business account or a partner');
  const start = String(b.start_month || monthOf(cairoDate()));
  if (!/^\d{4}-\d{2}$/.test(start)) throw bad('start_month must be YYYY-MM');
  const row = await db.one(`insert into recurring(description, category_id, amount, day_of_month, paid_by_partner_id, account_id, vendor_id, start_month, end_month)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`, [v.str(b, 'description', { required: true }), v.int(b, 'category_id', { required: true }), v.money(b, 'amount', { required: true }),
    v.int(b, 'day_of_month', { min: 1, max: 28 }) ?? 1, partner, account, v.int(b, 'vendor_id'), start, b.end_month || null]);
  await audit(req, 'create', 'recurring', row.id, row);
  return row;
}));
r.patch('/recurring/:id', need('expenses:write'), h(async (req) => {
  const row = await db.one('update recurring set active = $1 where id = $2 returning *', [v.bool(req.body, 'active', true), req.params.id]);
  if (!row) throw notFound();
  await audit(req, 'update', 'recurring', row.id, req.body);
  return row;
}));

/** Create the month's recurring expenses up to today. Safe to run many times. */
export async function generateRecurring(today = cairoDate(), userId = null) {
  const list = await db.rows('select * from recurring where active');
  const locked = await lockedMonths();
  let created = 0;
  for (const rec of list) {
    let month = rec.last_generated ? nextMonth(rec.last_generated) : rec.start_month;
    while (month <= monthOf(today) && (!rec.end_month || month <= rec.end_month)) {
      const date = `${month}-${String(rec.day_of_month).padStart(2, '0')}`;
      if (date > today) break;
      if (locked.has(month)) { // a closed month is skipped, never written into
        await db.query('update recurring set last_generated = $1 where id = $2', [month, rec.id]);
        month = nextMonth(month);
        continue;
      }
      // Lock the row and check again: if two runs overlap (a cron and a click), the month is still added only once.
      const added = await db.tx(async (t) => {
        const fresh = (await t.query('select last_generated from recurring where id = $1 for update', [rec.id])).rows[0];
        if (fresh?.last_generated && fresh.last_generated >= month) return false;
        await t.query(`insert into transactions(kind, subtype, date, amount, description, category_id, vendor_id, account_id, partner_id, recurring_id, created_by, approved_by, approved_at)
          values ('expense','recurring',$1,$2,$3,$4,$5,$6,$7,$8,$9,$9,now())`, [date, rec.amount, rec.description, rec.category_id, rec.vendor_id, rec.account_id, rec.paid_by_partner_id, rec.id, userId]);
        await t.query('update recurring set last_generated = $1 where id = $2', [month, rec.id]);
        return true;
      });
      if (added) created += 1;
      month = nextMonth(month);
    }
  }
  return created;
}
const nextMonth = (m) => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };

r.post('/recurring/run', need('expenses:write'), h(async (req) => ({ created: await generateRecurring(cairoDate(), req.user.id) })));

export default r;
