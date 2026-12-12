// Shipments board: which orders are not shipped, with the courier, delivered or returned.
// Status rules (Shopify displayStatus, courier statements, order fields), the stuck thresholds, the API and the dashboard count.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-shipments-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';

const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { cairoDate } = await import('../server/money.js');
const { mapDetails } = await import('../server/integrations/shopify.js');
const { STATUS_GROUP, shipmentGroup, shipmentRow } = await import('../server/shipments.js');

const today = cairoDate();
const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
// Noon in Cairo on a given day, so the Cairo date is the same whatever the summer offset.
const noonOn = (d) => `${d}T12:00:00+02:00`;

// ---------------- Pure rules ----------------
test('STATUS_GROUP: delivered and picked up, returned, everything else with the courier', () => {
  assert.equal(STATUS_GROUP.delivered, 'delivered');
  assert.equal(STATUS_GROUP.picked_up, 'delivered');
  for (const s of ['failure', 'not_delivered', 'canceled']) assert.equal(STATUS_GROUP[s], 'returned', s);
  const withCourier = ['in_transit', 'out_for_delivery', 'attempted_delivery', 'confirmed', 'label_printed', 'label_purchased', 'label_voided', 'ready_for_pickup', 'fulfilled', 'submitted', 'marked_as_fulfilled'];
  for (const s of withCourier) {
    assert.equal(STATUS_GROUP[s], 'with_courier', `map entry ${s}`);
    const g = shipmentGroup({ shipment_status: s, shipment_status_at: noonOn(today), fulfilled_at: noonOn(today), fulfillment_status: 'fulfilled' });
    assert.equal(g.group, 'with_courier', s);
  }
  assert.equal(Object.keys(STATUS_GROUP).length, 16);
  assert.equal(shipmentGroup({ shipment_status: 'some_new_status', shipment_status_at: noonOn(today) }).group, 'with_courier', 'unknown status');
});

test('shipmentGroup: each Shopify status maps to its group', () => {
  const at = { shipment_status_at: noonOn(today), fulfilled_at: noonOn(today) };
  assert.equal(shipmentGroup({ ...at, shipment_status: 'delivered' }).group, 'delivered');
  assert.equal(shipmentGroup({ ...at, shipment_status: 'not_delivered' }).group, 'returned');
  assert.equal(shipmentGroup({ ...at, shipment_status: 'in_transit' }).group, 'with_courier');
  assert.equal(shipmentGroup({ delivered_at: noonOn(today), shipment_status: 'in_transit' }).group, 'delivered', 'a delivered_at beats the status');
});

test('newer source wins: statement on 6 Nov vs Shopify in_transit stamped 8 Nov', () => {
  const row = { statement_date: '2026-11-06', status: 'delivered' };
  const g = shipmentGroup({ shipment_status: 'in_transit', shipment_status_at: noonOn('2026-11-08'), fulfilled_at: noonOn('2026-11-05') }, row);
  assert.deepEqual([g.group, g.source], ['with_courier', 'shopify']);
});

test('newer source wins: statement on 8 Nov beats Shopify in_transit stamped 6 Nov', () => {
  const row = { statement_date: '2026-11-08', status: 'delivered' };
  const g = shipmentGroup({ shipment_status: 'in_transit', shipment_status_at: noonOn('2026-11-06'), fulfilled_at: noonOn('2026-11-05') }, row);
  assert.deepEqual([g.group, g.source], ['delivered', 'statement']);
});

test('newer source wins: compares with shipment_status_at only; delivered_at without a status is no status', () => {
  // delivered_at 5 Nov, status stamped 8 Nov, statement 6 Nov: the Shopify status is newer, so Shopify decides.
  const a = shipmentGroup({ delivered_at: noonOn('2026-11-05'), shipment_status: 'delivered', shipment_status_at: noonOn('2026-11-08') }, { statement_date: '2026-11-06', status: 'returned' });
  assert.deepEqual([a.group, a.source], ['delivered', 'shopify']);
  // delivered_at set but no status yet (before the first re-sync): the statement decides.
  const b = shipmentGroup({ delivered_at: noonOn('2026-11-05') }, { statement_date: '2026-11-06', status: 'returned' });
  assert.deepEqual([b.group, b.source], ['returned', 'statement']);
});

test('newer source wins: on the same date the statement wins; no Shopify status means the statement decides', () => {
  const g1 = shipmentGroup({ shipment_status: 'in_transit', shipment_status_at: noonOn('2026-11-06'), fulfilled_at: noonOn('2026-11-05') }, { statement_date: '2026-11-06', status: 'returned' });
  assert.deepEqual([g1.group, g1.source], ['returned', 'statement']);
  const g2 = shipmentGroup({ fulfilled_at: noonOn('2026-11-05'), fulfillment_status: 'fulfilled' }, { statement_date: '2026-11-07', status: 'pending_review' });
  assert.deepEqual([g2.group, g2.source], ['with_courier', 'statement']);
});

test('shipmentGroup: refund or cancel after handover is returned; unshipped is not shipped; the rest follows the order', () => {
  const created = noonOn(addDays(today, -10));
  assert.equal(shipmentGroup({ created_at: created, fulfillment_status: 'unfulfilled' }).group, 'not_shipped');
  // A partial refund keeps the status the order has (here: still with the courier). A full refund is returned.
  assert.equal(shipmentGroup({ created_at: created, fulfillment_status: 'fulfilled', fulfilled_at: noonOn(addDays(today, -4)), refunded: 500, total: 1000 }).group, 'with_courier', 'partial refund');
  assert.equal(shipmentGroup({ created_at: created, fulfillment_status: 'fulfilled', fulfilled_at: noonOn(addDays(today, -4)), refunded: 1000, total: 1000 }).group, 'returned', 'full refund');
  assert.equal(shipmentGroup({ created_at: created, fulfillment_status: 'fulfilled', fulfilled_at: noonOn(addDays(today, -4)), refunded: 0, total: 1000, financial_status: 'refunded' }).group, 'returned', 'Shopify status refunded');
  assert.equal(shipmentGroup({ created_at: created, fulfillment_status: 'fulfilled', fulfilled_at: noonOn(addDays(today, -4)), refunded: 500, total: 1000, financial_status: 'partially_refunded' }).group, 'with_courier', 'Shopify partial refund');
  assert.equal(shipmentGroup({ created_at: created, fulfillment_status: 'fulfilled', fulfilled_at: noonOn(addDays(today, -4)), cancelled_at: noonOn(addDays(today, -3)) }).group, 'returned');
  assert.equal(shipmentGroup({ created_at: created, fulfillment_status: 'partially_fulfilled', fulfilled_at: noonOn(addDays(today, -4)) }).group, 'with_courier');
});

test('precedence: a handed-over order later cancelled is returned even with a Shopify status; a refund after a delivered status stays delivered', () => {
  const base = { created_at: noonOn(addDays(today, -12)), fulfilled_at: noonOn(addDays(today, -10)), fulfillment_status: 'fulfilled' };
  const cancelled = shipmentGroup({ ...base, shipment_status: 'in_transit', shipment_status_at: noonOn(addDays(today, -9)), cancelled_at: noonOn(addDays(today, -8)) });
  assert.equal(cancelled.group, 'returned');
  assert.equal(cancelled.since, new Date(noonOn(addDays(today, -8))).toISOString(), 'since is the cancel time');
  const row = shipmentRow({ ...base, id: 'p', name: '#p', local_date: today, total: 1, purpose: 'sale', shipment_status: 'confirmed', shipment_status_at: noonOn(addDays(today, -9)), cancelled_at: noonOn(addDays(today, -8)) }, null, today);
  assert.equal(row.group, 'returned');
  assert.equal(row.stuck, false, 'returned is never stuck');
  const refunded = shipmentGroup({ ...base, shipment_status: 'delivered', shipment_status_at: noonOn(addDays(today, -9)), refunded: 500 });
  assert.equal(refunded.group, 'delivered');
});

test('shipmentRow: unshipped 3 days or more is stuck (same as the Overview); 2 days is not', () => {
  const o = (days) => ({ id: 'x', name: '#1', local_date: addDays(today, -days), created_at: noonOn(addDays(today, -days)), fulfillment_status: 'unfulfilled', total: 1000, purpose: 'sale' });
  const four = shipmentRow(o(4), null, today);
  assert.deepEqual([four.group, four.days, four.stuck], ['not_shipped', 4, true]);
  const three = shipmentRow(o(3), null, today);
  assert.deepEqual([three.days, three.stuck], [3, true]);
  const two = shipmentRow(o(2), null, today);
  assert.deepEqual([two.days, two.stuck], [2, false]);
});

test('shipmentRow: fulfilled 6 days ago with no status is with the courier and stuck; 5 days is not', () => {
  const o = (days) => ({ id: 'y', name: '#2', local_date: addDays(today, -days), created_at: noonOn(addDays(today, -days - 1)), fulfillment_status: 'fulfilled', fulfilled_at: noonOn(addDays(today, -days)), total: 1000, purpose: 'sale' });
  const six = shipmentRow(o(6), null, today);
  assert.deepEqual([six.group, six.days, six.stuck, six.source], ['with_courier', 6, true, 'order']);
  const five = shipmentRow(o(5), null, today);
  assert.deepEqual([five.group, five.days, five.stuck], ['with_courier', 5, false]);
});

test('shipmentRow: delivered and returned are never stuck', () => {
  const base = { id: 'z', name: '#3', local_date: addDays(today, -20), created_at: noonOn(addDays(today, -20)), fulfilled_at: noonOn(addDays(today, -19)), total: 1000, purpose: 'sale' };
  assert.equal(shipmentRow({ ...base, delivered_at: noonOn(addDays(today, -15)) }, null, today).stuck, false);
  assert.equal(shipmentRow({ ...base, shipment_status: 'not_delivered', shipment_status_at: noonOn(addDays(today, -15)) }, null, today).group, 'returned');
});

test('mapDetails: the latest fulfilment by createdAt gives the status, lowercased, and its updatedAt', () => {
  const d = mapDetails({
    id: 'gid://shopify/Order/7',
    fulfillments: [
      { createdAt: '2026-11-02T09:00:00Z', updatedAt: '2026-11-03T09:00:00Z', deliveredAt: null, displayStatus: 'DELIVERED', trackingInfo: [] },
      { createdAt: '2026-11-06T09:00:00Z', updatedAt: '2026-11-07T08:00:00Z', deliveredAt: null, displayStatus: 'IN_TRANSIT', trackingInfo: [{ company: 'Accurate', number: 'B2' }] },
    ],
  });
  assert.equal(d.shipment_status, 'in_transit');
  assert.equal(d.shipment_status_at, '2026-11-07T08:00:00Z');
  const none = mapDetails({ id: 'gid://shopify/Order/8', fulfillments: [] });
  assert.deepEqual([none.shipment_status, none.shipment_status_at], [null, null]);
});

// ---------------- API and dashboard ----------------
let server, base;
before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  const call = async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b) };
}
const owner = client();

async function order(id, o) {
  const row = { id, name: `#${id}`, created_at: noonOn(o.local_date ?? today), local_date: today, subtotal: 50000, total: 50000, source: 'shopify', fulfillment_status: 'unfulfilled', ...o };
  const cols = Object.keys(row);
  await db.query(`insert into orders(${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
}

test('setup: sign in and seed orders for every group', async () => {
  assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  const d4 = addDays(today, -4), d6 = addDays(today, -6), d2 = addDays(today, -2);
  await order('s:not-shipped', { local_date: d4, created_at: noonOn(d4), customer_name: 'Omar', governorate: 'Cairo' });
  await order('s:fresh-unshipped', { local_date: today, created_at: noonOn(today), customer_name: 'Mona', governorate: 'Giza' });
  await order('s:courier-stuck', { local_date: d6, created_at: noonOn(d6), fulfillment_status: 'fulfilled', fulfilled_at: noonOn(d6), tracking_company: 'Accurate', tracking_number: 'T-6', customer_name: 'Ali' });
  await order('s:courier-ok', { local_date: d2, created_at: noonOn(d2), fulfillment_status: 'fulfilled', fulfilled_at: noonOn(d2), shipment_status: 'in_transit', shipment_status_at: noonOn(d2) });
  await order('s:delivered', { local_date: d6, created_at: noonOn(d6), fulfillment_status: 'fulfilled', fulfilled_at: noonOn(d6), delivered_at: noonOn(addDays(today, -1)) });
  await order('s:statement-returned', { local_date: d6, created_at: noonOn(d6), fulfillment_status: 'fulfilled', fulfilled_at: noonOn(d6) });
  await order('s:cancelled-unfulfilled', { local_date: d6, created_at: noonOn(d6), cancelled_at: noonOn(d2) });
  await order('s:cancelled-after-handover', { local_date: d6, created_at: noonOn(d6), fulfillment_status: 'fulfilled', fulfilled_at: noonOn(d6), cancelled_at: noonOn(d2) });
  await order('s:test', { local_date: d4, created_at: noonOn(d4), test: true });
  await order('s:gift', { local_date: d4, created_at: noonOn(d4), purpose: 'ugc', purpose_source: 'manual', customer_name: 'Creator' });
  await order('s:old', { local_date: addDays(today, -90), created_at: noonOn(addDays(today, -90)) });
  const st = await db.one("insert into courier_statements(courier, statement_date, payout) values ('Accurate', $1, 0) returning id", [addDays(today, -1)]);
  await db.query("insert into courier_shipments(statement_id, order_name, order_id, tracking, status, fee, return_fee, date) values ($1, '#s:statement-returned', 's:statement-returned', 'R-1', 'returned', 0, 0, $2)", [st.id, addDays(today, -1)]);
  // Two statement rows for the same order: the newer one (in transit) is the latest, so the older 'delivered' is ignored.
  const older = await db.one("insert into courier_statements(courier, statement_date, payout) values ('Accurate', $1, 0) returning id", [addDays(today, -30)]);
  await db.query("insert into courier_shipments(statement_id, order_name, order_id, tracking, status, fee, return_fee, date) values ($1, '#s:courier-stuck', 's:courier-stuck', 'T-6', 'delivered', 0, 0, $2)", [older.id, addDays(today, -30)]);
  const newer = await db.one("insert into courier_statements(courier, statement_date, payout) values ('Accurate', $1, 0) returning id", [addDays(today, -3)]);
  await db.query("insert into courier_shipments(statement_id, order_name, order_id, tracking, status, fee, return_fee, date) values ($1, '#s:courier-stuck', 's:courier-stuck', 'T-6', 'in transit', 0, 0, $2)", [newer.id, addDays(today, -3)]);
});

test('GET /shipments: counts over the window, rows, stuck flags, gift purpose and the group filter', async () => {
  const r = await owner.get('/shipments');
  assert.equal(r.status, 200);
  const { counts, rows } = r.body;
  const byId = Object.fromEntries(rows.map((x) => [x.id, x]));
  assert.equal(byId['s:not-shipped'].group, 'not_shipped');
  assert.equal(byId['s:not-shipped'].stuck, true);
  assert.equal(byId['s:fresh-unshipped'].stuck, false);
  assert.equal(byId['s:courier-stuck'].group, 'with_courier', 'the latest statement row (in transit) decides, not the older delivered one');
  assert.equal(byId['s:courier-stuck'].stuck, true);
  assert.equal(byId['s:courier-stuck'].tracking_number, 'T-6');
  assert.equal(byId['s:courier-ok'].stuck, false);
  assert.equal(byId['s:delivered'].group, 'delivered');
  assert.equal(byId['s:statement-returned'].group, 'returned');
  assert.equal(byId['s:cancelled-after-handover'].group, 'returned');
  assert.equal(byId['s:gift'].purpose, 'ugc');
  assert.equal(byId['s:gift'].group, 'not_shipped');
  assert.equal(byId['s:gift'].stuck, true);
  assert.ok(!byId['s:cancelled-unfulfilled'], 'cancelled before any handover is not on the board');
  assert.ok(!byId['s:test'], 'test orders are not on the board');
  assert.ok(!byId['s:old'], 'orders outside the default 60 days are not on the board');
  assert.deepEqual(counts, { not_shipped: 3, with_courier: 2, delivered: 1, returned: 2, stuck: 3 });
  const filtered = await owner.get('/shipments?group=with_courier');
  assert.equal(filtered.status, 200);
  assert.deepEqual(filtered.body.rows.map((x) => x.group), ['with_courier', 'with_courier']);
  assert.deepEqual(filtered.body.counts, counts, 'counts are for the whole window, not the filter');
  assert.equal((await owner.get('/shipments?group=nope')).status, 400);
  assert.equal((await owner.get('/shipments?from=2026-13-40')).status, 400);
});

test('GET /shipments: needs sign in', async () => {
  const anon = client();
  assert.equal((await anon.get('/shipments')).status, 401);
});

test('dashboard: stuck_with_courier counts orders with the courier for more than 5 days', async () => {
  const d = (await owner.get('/dashboard')).body;
  assert.equal(d.stuck_with_courier, 1);
});

test('saveDetails stores the Shopify shipment status and when it changed', async () => {
  const { saveDetails } = await import('../server/integrations/shopify.js');
  await order('s:detail', { local_date: today, created_at: noonOn(today), fulfillment_status: 'fulfilled', fulfilled_at: noonOn(today) });
  await saveDetails({ id: 's:detail', note: null, attributes: null, journey: null, fulfilled_at: noonOn(today), delivered_at: null, tracking_company: null, tracking_number: null, risk: null, shipment_status: 'out_for_delivery', shipment_status_at: '2026-11-09T09:30:00Z' });
  const row = await db.one('select shipment_status, shipment_status_at from orders where id = $1', ['s:detail']);
  assert.equal(row.shipment_status, 'out_for_delivery');
  assert.equal(new Date(row.shipment_status_at).toISOString(), '2026-11-09T09:30:00.000Z');
});
