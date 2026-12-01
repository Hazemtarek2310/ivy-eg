// Bosta (courier): live parcel status through Bosta's webhook. Read-only towards Bosta: the dashboard never creates,
// changes or cancels deliveries. Status only; money comes from automatic order money and statement uploads.
// Docs: https://docs.bosta.co/docs/how-to/get-delivery-status-via-webhook/ (payload fields and state codes).
// See docs/superpowers/specs/2026-12-01-bosta-courier-design.md.
import crypto from 'node:crypto';
import { db } from '../db.js';
import { getSecret, setSecret } from '../settings.js';
import { cairoDate } from '../money.js';

export const COURIER = 'Bosta';

// Bosta state codes (from Bosta's "Bosta States" table).
export const STATES = {
  10: 'Pickup requested', 11: 'Waiting for route', 20: 'Route assigned', 21: 'Picked up from business', 22: 'Picking up from customer',
  23: 'Picked up from customer', 24: 'Received at warehouse', 25: 'Fulfilled', 30: 'In transit between hubs', 40: 'Picking up',
  41: 'Out for delivery', 45: 'Delivered', 46: 'Returned to business', 47: 'Exception', 48: 'Terminated', 49: 'Cancelled',
  60: 'Returned to stock', 100: 'Lost', 101: 'Damaged', 102: 'Investigation', 103: 'Awaiting your action', 104: 'Archived', 105: 'On hold',
};
// Bosta exception codes (forward and return legs).
export const EXCEPTIONS = {
  1: 'Customer not at the address', 2: 'Customer changed the address', 3: 'Customer asked for another day', 4: 'Cancelled: customer wanted to open the parcel',
  5: 'Address or phone unclear', 6: 'Cancelled at your request', 7: 'Customer not answering', 8: 'Customer refused the parcel',
  12: 'Address outside Bosta coverage', 13: 'Address not clear', 14: 'Wrong phone number',
  20: 'Return: your address changed', 21: 'Return: you asked for another day', 22: 'Return: your address or phone unclear', 23: 'Return: you were not answering',
  24: 'Return: you refused it', 25: 'Return: you were not at the address', 26: 'Order damaged', 27: 'Empty order', 28: 'Order incomplete',
  29: 'Order does not belong to you', 30: 'Order opened when it should not be', 100: 'Bad weather', 101: 'Suspicious customer',
};
// Parcel types that are a customer sending something back (never change whether the order itself was delivered).
const RETURN_TYPES = new Set(['CUSTOMER_RETURN_PICKUP', 'EXCHANGE', 'SIGN_AND_RETURN', '25', '30']);
// States that mean the courier has had the parcel.
const PICKED_UP = new Set([21, 23, 24, 30, 41, 45, 46, 47, 60, 100, 101]);

/**
 * Pure: a parcel's group from its type, state and whether the courier ever had it.
 * Forward parcels (SEND, cash collection, RTO leg): delivered | returned | lost | not_shipped | with_courier.
 * Customer returns / exchanges: customer_return (on its way back) | customer_return_done.
 */
export function parcelGroup(type, state, pickedUp) {
  const t = String(type ?? '').toUpperCase();
  const s = Number(state);
  if (RETURN_TYPES.has(t)) return s === 46 ? 'customer_return_done' : 'customer_return';
  if (s === 45) return 'delivered';
  if (s === 46 || s === 60) return 'returned';
  if (s === 100 || s === 101) return 'lost';
  if (!pickedUp && [10, 11, 20, 48, 49].includes(s)) return 'not_shipped';
  return 'with_courier';
}
export const isForward = (type) => !RETURN_TYPES.has(String(type ?? '').toUpperCase());

const num = (x) => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));

/** Pure: Bosta's webhook body -> a clean event, or throws with a reason. Money becomes piastres. */
export function normalizeEvent(b) {
  if (!b || typeof b !== 'object') throw new Error('Expected a JSON object');
  const tracking = b.trackingNumber == null ? '' : String(b.trackingNumber).trim();
  if (!tracking || tracking.length > 64) throw new Error('trackingNumber is missing');
  const state = num(b.state);
  if (state == null || !Number.isInteger(state)) throw new Error('state is missing');
  const ms = num(b.timeStamp);
  const at = ms != null && ms > 1e12 && ms < 1e13 ? new Date(ms) : new Date();
  const cod = num(b.cod);
  const ref = b.businessReference == null ? null : String(b.businessReference).trim().slice(0, 120) || null;
  return {
    tracking, state, type: b.type == null ? null : String(b.type).slice(0, 40), business_reference: ref,
    cod: cod == null ? null : Math.round(cod * 100), attempts: num(b.numberOfAttempts),
    exception_code: num(b.exceptionCode), exception_reason: b.exceptionReason == null ? null : String(b.exceptionReason).slice(0, 300),
    event_at: at.toISOString(),
  };
}

/** Find the order a parcel belongs to: the business reference as the order name/number/id, else the tracking number. */
async function findOrder(q, ref, tracking) {
  if (ref) {
    const digits = ref.replace(/^#/, '');
    const row = (await q.query(`select id from orders where name = $1 or name = $2 or id = $3 or id = $4 order by created_at desc limit 1`,
      [ref, `#${digits}`, ref, `gid://shopify/Order/${digits}`])).rows[0];
    if (row) return row.id;
  }
  const row = (await q.query('select id from orders where tracking_number = $1 order by created_at desc limit 1', [tracking])).rows[0];
  return row?.id ?? null;
}

/**
 * Save one webhook event. Idempotent: an event that is not newer than the stored one changes nothing.
 * Returns { saved: boolean, group, order_id }.
 */
export async function recordEvent(body) {
  const e = normalizeEvent(body);
  return db.tx(async (t) => {
    const cur = (await t.query('select * from courier_parcels where courier = $1 and tracking = $2 for update', [COURIER, e.tracking])).rows[0];
    if (cur && new Date(cur.event_at).getTime() >= Date.parse(e.event_at)) return { saved: false, group: cur.grp, order_id: cur.order_id };
    const type = e.type ?? cur?.type ?? null;
    const pickedUp = !!cur?.picked_up || PICKED_UP.has(e.state);
    const grp = parcelGroup(type, e.state, pickedUp);
    const ref = e.business_reference ?? cur?.business_reference ?? null;
    const orderId = cur?.order_id ?? await findOrder(t, ref, e.tracking);
    const vals = [COURIER, e.tracking, ref, orderId, type, isForward(type), e.state, grp, pickedUp, e.attempts ?? cur?.attempts ?? null,
      e.state === 47 ? e.exception_code : null, e.state === 47 ? e.exception_reason : null, e.cod ?? cur?.cod ?? null, e.event_at, cairoDate(e.event_at), JSON.stringify(body)];
    await t.query(`insert into courier_parcels(courier, tracking, business_reference, order_id, type, forward, state_code, grp, picked_up, attempts,
        exception_code, exception_reason, cod, event_at, event_date, raw)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      on conflict (courier, tracking) do update set business_reference = excluded.business_reference, order_id = excluded.order_id, type = excluded.type,
        forward = excluded.forward, state_code = excluded.state_code, grp = excluded.grp, picked_up = excluded.picked_up, attempts = excluded.attempts,
        exception_code = excluded.exception_code, exception_reason = excluded.exception_reason, cod = excluded.cod, event_at = excluded.event_at,
        event_date = excluded.event_date, raw = excluded.raw, updated_at = now()
      where courier_parcels.event_at < excluded.event_at
      returning id`, vals);
    // Two first events for a new parcel at once: the database keeps the newer one, whatever order they commit in.
    return { saved: true, group: grp, order_id: orderId };
  });
}

/** Match parcels that arrived before their order (run after each Shopify sync). Returns how many were matched. */
export async function matchParcels() {
  const rows = await db.rows('select id, tracking, business_reference from courier_parcels where order_id is null and courier = $1', [COURIER]);
  let n = 0;
  for (const p of rows) {
    const id = await findOrder(db, p.business_reference, p.tracking);
    if (id) { await db.query('update courier_parcels set order_id = $1 where id = $2 and order_id is null', [id, p.id]); n++; }
  }
  return n;
}

// ---- Connection settings (encrypted): { webhook_secret, api_key? } ----
export const newSecret = () => crypto.randomBytes(24).toString('base64url');
export async function settings() { return (await getSecret('bosta')) || null; }
export async function saveSettings(s) { await setSecret('bosta', s); }

/** Constant-time check of the webhook's Authorization header against the stored secret. */
export function secretOk(given, secret) {
  if (!secret || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given.trim().replace(/^bearer\s+/i, '')).digest();
  const b = crypto.createHash('sha256').update(secret).digest();
  return crypto.timingSafeEqual(a, b);
}

/** What the Settings card shows: counts, last event, recent parcels, problems. */
export async function overview() {
  const s = await settings();
  const counts = await db.one(`select count(*)::int parcels, count(*) filter (where order_id is null)::int unmatched,
      count(*) filter (where grp = 'lost')::int lost, count(*) filter (where state_code = 47)::int exceptions, max(updated_at) last_event_at
    from courier_parcels where courier = $1`, [COURIER]);
  const recent = await db.rows(`select p.tracking, p.business_reference, p.order_id, o.name as order_name, p.type, p.state_code, p.grp, p.attempts,
      p.exception_code, p.exception_reason, p.cod, p.event_at
    from courier_parcels p left join orders o on o.id = p.order_id where p.courier = $1 order by p.event_at desc limit 25`, [COURIER]);
  return {
    connected: !!s?.webhook_secret, has_api_key: !!s?.api_key, ...counts,
    recent: recent.map((x) => ({ ...x, state: STATES[x.state_code] || `State ${x.state_code}`, exception: x.exception_code != null ? (EXCEPTIONS[x.exception_code] || x.exception_reason) : null })),
  };
}
