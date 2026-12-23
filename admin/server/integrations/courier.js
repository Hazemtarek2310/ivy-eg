// Generic HTTP courier: POST a JSON payload when a customer confirms an order.
import { getSecret } from '../settings.js';

export async function credentials() {
  const c = await getSecret('courier_api');
  if (!c?.url) return null;
  return c;
}

function egp(p) {
  if (p == null) return null;
  return (Number(p) / 100).toFixed(2);
}

export function shipmentBody(order, extra = {}) {
  return {
    order_id: order.id,
    order_name: order.name,
    customer_name: order.customer_name || null,
    phone: order.phone || null,
    governorate: order.governorate || null,
    city: order.city || null,
    total_egp: egp(order.total),
    items: order.items || [],
    confirmed_at: new Date().toISOString(),
    ...extra,
  };
}

export async function createShipment(order, extra = {}, fetchImpl = fetch) {
  const c = await credentials();
  if (!c) return { skipped: true, reason: 'Courier API is not connected' };
  const method = (c.method || 'POST').toUpperCase();
  const headers = { 'Content-Type': 'application/json', ...(c.extra_headers || {}) };
  if (c.auth_token) headers[c.auth_header || 'Authorization'] = c.auth_value_prefix
    ? `${c.auth_value_prefix}${c.auth_token}`
    : (c.auth_header === 'Authorization' || !c.auth_header ? `Bearer ${c.auth_token}` : c.auth_token);
  const body = JSON.stringify({ ...shipmentBody(order, extra), ...(c.extra_json || {}) });
  const res = await fetchImpl(c.url, { method, headers, body: method === 'GET' ? undefined : body });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!res.ok) {
    const msg = (json && (json.error || json.message)) || text.slice(0, 300) || `Courier error ${res.status}`;
    throw new Error(String(msg));
  }
  const ref = json?.tracking_number || json?.tracking || json?.id || json?.reference || json?.awb || null;
  return { ok: true, ref: ref == null ? null : String(ref), raw: json };
}
