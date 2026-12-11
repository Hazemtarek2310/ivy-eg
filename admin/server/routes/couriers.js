// Couriers: Bosta's webhook (live parcel status), its settings, and the couriers API (the Couriers page: couriers,
// dated rates per governorate, governorate aliases, shipping profit). See server/integrations/bosta.js and couriers.js.
import { Router } from 'express';
import { db } from '../db.js';
import { h, need, bad, v, audit, HttpError, range } from '../http.js';
import * as bosta from '../integrations/bosta.js';
import { assertOpen } from '../locks.js';
import { cairoDate } from '../money.js';
import { GOVERNORATES, OTHER, norm } from '../governorates.js';
import { couriersOverview, shippingProfitReport } from '../couriers.js';
import { syncOrderMoney } from '../ordermoney.js';

/**
 * POST /api/couriers/bosta/webhook. Mounted in app.js before the session and X-IVY-Admin checks: Bosta is not a
 * signed-in browser. It must send the secret from Settings in its Authorization header (set in Bosta → Settings →
 * API Integration → webhook). Replies quickly; a repeated or older event changes nothing.
 */
export async function bostaWebhook(req, res) {
  try {
    const s = await bosta.settings();
    if (!s?.webhook_secret) return res.status(404).json({ error: 'Bosta is not set up in the dashboard' });
    if (!bosta.secretOk(req.get('authorization'), s.webhook_secret)) return res.status(401).json({ error: 'Not allowed' });
    let r;
    try { r = await bosta.recordEvent(req.body); } catch (e) {
      if (/missing|Expected/.test(e.message)) return res.status(400).json({ error: e.message });
      throw e;
    }
    return res.json({ ok: true, saved: r.saved });
  } catch (e) {
    console.error('bosta webhook', e);
    return res.status(500).json({ error: 'Something went wrong on the server' });
  }
}

const r = Router();
const webhookUrl = (req) => `${req.protocol}://${req.get('host')}/api/couriers/bosta/webhook`;

// What the Settings card shows. The webhook secret is shown here (owners with integrations:manage only), because it
// has to be pasted into Bosta; the API key is never sent back.
r.get('/integrations/bosta', need('integrations:manage'), h(async (req) => {
  const s = await bosta.settings();
  return { ...(await bosta.overview()), webhook_url: webhookUrl(req), webhook_secret: s?.webhook_secret || null };
}));

r.put('/integrations/bosta', need('integrations:manage'), h(async (req) => {
  const action = v.oneOf(req.body, 'action', ['connect', 'new_secret', 'api_key', 'disconnect'], { required: true });
  const cur = (await bosta.settings()) || {};
  if (action === 'disconnect') {
    await bosta.saveSettings(null);
    await audit(req, 'disconnect', 'integration', 'bosta');
    return { ok: true };
  }
  if (action === 'api_key') {
    if (!cur.webhook_secret) throw bad('Set up the webhook first');
    const key = v.str(req.body, 'api_key', { max: 500 }) || null;
    await bosta.saveSettings({ ...cur, api_key: key });
    await audit(req, key ? 'set_api_key' : 'remove_api_key', 'integration', 'bosta');
    return { ok: true };
  }
  if (action === 'new_secret' && !cur.webhook_secret) throw new HttpError(400, 'Set up the webhook first');
  const next = { ...cur, webhook_secret: bosta.newSecret() };
  await bosta.saveSettings(next);
  await audit(req, action === 'connect' ? 'connect' : 'new_secret', 'integration', 'bosta');
  return { ok: true, webhook_url: webhookUrl(req), webhook_secret: next.webhook_secret };
}));

// ---- The couriers API (Couriers page). Viewing needs money:read; changes need settings:manage. ----
const GOV_KEYS = [...GOVERNORATES.map((g) => g.key), OTHER];
const idOf = (req) => { const id = Number(req.params.id); if (!Number.isInteger(id) || id < 1) throw bad('Not a courier'); return id; };
const piastres = (body, key) => {
  const p = v.money(body, key, { positive: false });
  if (p != null && p < 0) throw bad(`${key} cannot be negative`);
  return p;
};
const cashPct = (body, key) => {
  if (body[key] === undefined) return undefined;
  const pct = body[key] === '' || body[key] == null ? 0 : Number(body[key]);
  if (!Number.isFinite(pct) || pct < 0 || pct > 20) throw bad('The cash-collection fee must be a percentage between 0 and 20');
  return Math.round(pct * 100);
};
const courierOut = (c) => ({ id: c.id, name: c.name, active: c.active, cod_fee_pct: Number(c.cod_fee_bp) / 100, cod_fee_bp: Number(c.cod_fee_bp), notes: c.notes ?? null });
const courierRowOf = async (id) => {
  const c = await db.one('select id, name, active, cod_fee_bp, notes from couriers where id = $1', [id]);
  if (!c) throw new HttpError(404, 'Courier not found');
  return c;
};
async function assertNameFree(name, exceptId = null) {
  const clash = await db.one('select id from couriers where lower(name) = lower($1) and ($2::int is null or id <> $2)', [name, exceptId]);
  if (clash) throw bad(`There is already a courier called ${name}`);
}

r.get('/couriers', need('money:read'), h(async () => couriersOverview(cairoDate())));

r.get('/couriers/shipping-profit', need('money:read'), h(async (req) => shippingProfitReport(range(req, cairoDate()))));

r.post('/couriers', need('settings:manage'), h(async (req) => {
  const name = v.str(req.body, 'name', { required: true, max: 80 });
  await assertNameFree(name);
  const bp = cashPct(req.body, 'cod_fee_pct') ?? 0;
  const c = await db.one('insert into couriers(name, cod_fee_bp) values ($1, $2) returning id, name, active, cod_fee_bp, notes', [name, bp]);
  await audit(req, 'create', 'courier', c.id, { name, cod_fee_bp: bp });
  return { courier: courierOut(c) };
}));

r.patch('/couriers/:id', need('settings:manage'), h(async (req) => {
  const id = idOf(req);
  const cur = await courierRowOf(id);
  const name = req.body.name === undefined ? cur.name : v.str(req.body, 'name', { required: true, max: 80 });
  if (name !== cur.name) await assertNameFree(name, id);
  const bp = cashPct(req.body, 'cod_fee_pct') ?? Number(cur.cod_fee_bp);
  const active = req.body.active === undefined ? cur.active : v.bool(req.body, 'active', cur.active);
  const notes = req.body.notes === undefined ? cur.notes : v.str(req.body, 'notes', { max: 500 });
  const c = await db.one('update couriers set name = $2, cod_fee_bp = $3, active = $4, notes = $5 where id = $1 returning id, name, active, cod_fee_bp, notes', [id, name, bp, active, notes]);
  await audit(req, 'update', 'courier', id, { before: cur, after: c });
  return { courier: courierOut(c) };
}));

// A price from a day on. It is kept with its history (the old row stays for the days before). Refused for a closed month.
r.put('/couriers/:id/rates', need('settings:manage'), h(async (req) => {
  const id = idOf(req);
  await courierRowOf(id);
  const gov = v.oneOf(req.body, 'gov', GOV_KEYS, { required: true });
  const effective_from = v.date(req.body, 'effective_from', { required: true });
  await assertOpen(effective_from);
  // A key left out keeps the value already on this dated row; for a new row, the value of the rate in force before it.
  // Only an explicit null clears a price.
  const row = (await db.one('select delivery_fee, return_fee from courier_rates where courier_id = $1 and gov = $2 and effective_from = $3', [id, gov, effective_from]))
    ?? (await db.one('select delivery_fee, return_fee from courier_rates where courier_id = $1 and gov = $2 and effective_from <= $3 order by effective_from desc limit 1', [id, gov, effective_from]))
    ?? { delivery_fee: null, return_fee: null };
  const kept = (x) => (x == null ? null : Number(x));
  const delivery_fee = req.body.delivery_fee === undefined ? kept(row.delivery_fee) : piastres(req.body, 'delivery_fee');
  const return_fee = req.body.return_fee === undefined ? kept(row.return_fee) : piastres(req.body, 'return_fee');
  await db.query(`insert into courier_rates(courier_id, gov, delivery_fee, return_fee, effective_from) values ($1,$2,$3,$4,$5)
    on conflict (courier_id, gov, effective_from) do update set delivery_fee = excluded.delivery_fee, return_fee = excluded.return_fee`,
  [id, gov, delivery_fee, return_fee, effective_from]);
  await audit(req, 'update', 'courier_rate', `${id}:${gov}:${effective_from}`, { delivery_fee, return_fee });
  // Order money follows the new price (a no-op when order money is off or nothing changed).
  const status = await syncOrderMoney().catch((e) => ({ error: e.message }));
  return { ok: true, status };
}));

r.post('/couriers/:id/in-use', need('settings:manage'), h(async (req) => {
  const id = idOf(req);
  await courierRowOf(id);
  const from_date = v.date(req.body, 'from_date', { required: true });
  await assertOpen(from_date);
  await db.query('insert into courier_in_use(courier_id, from_date) values ($1, $2) on conflict (from_date) do update set courier_id = excluded.courier_id', [id, from_date]);
  await audit(req, 'update', 'courier_in_use', `${id}:${from_date}`);
  return { ok: true };
}));

// "This is…" picker for an unmatched governorate text. The text is stored as the orders carry it; a text that differs only
// in spelling or case from an earlier alias replaces it (the loader matches on norm(text)).
r.post('/governorate-aliases', need('settings:manage'), h(async (req) => {
  const text = v.str(req.body, 'text', { required: true, max: 200 });
  const gov = v.oneOf(req.body, 'gov', GOV_KEYS, { required: true });
  await db.tx(async (q) => {
    const same = (await q.query('select text from governorate_aliases')).rows.filter((a) => norm(a.text) === norm(text));
    for (const a of same) await q.query('delete from governorate_aliases where text = $1', [a.text]);
    await q.query('insert into governorate_aliases(text, gov) values ($1, $2)', [text, gov]);
  });
  await audit(req, 'create', 'governorate_alias', text, { gov });
  return { ok: true };
}));

export default r;
