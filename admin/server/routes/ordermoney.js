// Automatic order money: settings, what the courier holds now, and a manual run. See server/ordermoney.js.
import { Router } from 'express';
import { db } from '../db.js';
import { h, need, bad, v, audit } from '../http.js';
import { orderMoneySettings, saveOrderMoneySettings, syncOrderMoney } from '../ordermoney.js';
import { copyOrderMoneyToCouriers } from '../couriers.js';

const r = Router();

r.get('/order-money', need('money:read'), h(async () => {
  const settings = await orderMoneySettings();
  const accounts = await db.rows('select id, name, kind, active from accounts order by name');
  const status = settings.on ? await syncOrderMoney({ dry: true }).catch((e) => ({ error: e.message })) : null; // a preview: reading never writes
  const totals = await db.one(`select coalesce(sum(amount) filter (where subtype = 'instapay'), 0)::bigint instapay,
      coalesce(sum(amount) filter (where subtype = 'cod'), 0)::bigint cod, coalesce(sum(amount) filter (where subtype = 'courier_fees'), 0)::bigint fees,
      coalesce(sum(amount) filter (where subtype = 'courier_payout'), 0)::bigint payouts
    from transactions where reference like 'auto:%' and deleted_at is null`);
  return { settings, accounts, status, totals };
}));

r.put('/order-money/settings', need('money:write'), h(async (req) => {
  const cur = await orderMoneySettings();
  const b = req.body;
  const fee = (x) => { if (x === '' || x == null) return null; const n = Math.round(Number(x) * 100); if (!Number.isFinite(n) || n < 0 || n > 1e8) throw bad('Fees must be amounts in EGP'); return n; };
  const next = { ...cur };
  if (b.instapay_account_id !== undefined) next.instapay_account_id = v.int(b, 'instapay_account_id');
  if (b.courier_account_id !== undefined) next.courier_account_id = v.int(b, 'courier_account_id');
  if (b.fees) next.fees = Object.fromEntries(['cairo', 'giza', 'alexandria', 'damietta'].map((k) => [k, b.fees[k] === undefined ? cur.fees[k] : fee(b.fees[k])]));
  if (b.other_fee !== undefined) next.other_fee = fee(b.other_fee);
  if (b.bosta) {
    const x = b.bosta, cb = cur.bosta || {};
    const from = x.from === undefined ? cb.from : (x.from === '' || x.from == null ? null : v.date(x, 'from'));
    const pct = x.cod_fee_pct === undefined ? null : (x.cod_fee_pct === '' || x.cod_fee_pct == null ? 0 : Number(x.cod_fee_pct));
    if (pct != null && (!Number.isFinite(pct) || pct < 0 || pct > 20)) throw bad('The cash-collection fee must be a percentage between 0 and 20');
    next.bosta = {
      from,
      fees: Object.fromEntries(['cairo', 'giza', 'alexandria', 'damietta'].map((k) => [k, x.fees?.[k] === undefined ? (cb.fees?.[k] ?? null) : fee(x.fees[k])])),
      other_fee: x.other_fee === undefined ? (cb.other_fee ?? null) : fee(x.other_fee),
      cod_fee_bp: pct == null ? (cb.cod_fee_bp || 0) : Math.round(pct * 100),
    };
  }
  if (b.working_days !== undefined) next.working_days = v.int(b, 'working_days', { min: 0, max: 30 });
  if (b.on !== undefined) {
    const on = b.on === true || b.on === 'true';
    if (on && (!next.instapay_account_id || !next.courier_account_id)) throw bad('Choose the InstaPay account and the courier account first');
    if (on && next.instapay_account_id === next.courier_account_id) throw bad('The InstaPay account and the courier account must be different');
    // Switching on starts now: earlier orders were already counted through the courier statements.
    if (on && !cur.on) next.from = new Date().toISOString();
    next.on = on;
  }
  await saveOrderMoneySettings(next);
  // Kept for old API callers and tests (bosta.test.js sends the fee fields here): the fee and Bosta blocks still go into
  // the courier tables when sent. The settings screen no longer sends them; Couriers & rates edits the prices.
  await db.tx((q) => copyOrderMoneyToCouriers(next, q, { accurate: !!b.fees || b.other_fee !== undefined, bosta: !!b.bosta }));
  await audit(req, 'update', 'settings', 'order_money', { before: cur, after: next });
  const status = next.on ? await syncOrderMoney().catch((e) => ({ error: e.message })) : null;
  return { settings: next, status };
}));

r.post('/order-money/run', need('money:write'), h(async () => {
  try { return await syncOrderMoney(); } catch (e) { throw bad(e.message); }
}));

export default r;
