import crypto from 'node:crypto';
import { Router } from 'express';
import { db } from '../db.js';
import { h, need, bad, notFound, v, audit, HttpError } from '../http.js';
import { sqlSale } from '../purpose.js';
import { getSecret, setSecret, getSetting } from '../settings.js';
import * as wa from '../integrations/whatsapp.js';
import * as courier from '../integrations/courier.js';

const r = Router();

r.get('/whatsapp', need('orders:read'), h(async () => {
  await wa.ensureDefaultTree();
  const c = await wa.credentials();
  const ship = await courier.credentials();
  const trees = await db.rows('select * from wa_trees order by kind, name');
  return {
    connected: !!c,
    display_phone: (await getSetting('whatsapp_display_phone', wa.DISPLAY_PHONE)) || wa.DISPLAY_PHONE,
    phone_number_id: c ? c.phone_number_id : null,
    courier: { connected: !!ship, url: ship?.url || null },
    trees,
  };
}));

r.get('/whatsapp/queue', need('orders:read'), h(async () => {
  const orders = await db.rows(
    `select o.id, o.name, o.customer_name, o.governorate, o.city, o.total, o.fulfillment_status, o.created_at, o.local_date, c.phone,
            (select status from wa_conversations w where w.order_id = o.id order by w.updated_at desc limit 1) as wa_status
     from orders o
     left join customers c on c.id = o.customer_id
     where ${sqlSale('o')}
       and coalesce(o.fulfillment_status, 'unfulfilled') in ('unfulfilled', 'partial', 'partially_fulfilled')
     order by o.created_at desc
     limit 250`,
  );
  return { orders };
}));

r.get('/whatsapp/trees', need('orders:read'), h(async () => {
  await wa.ensureDefaultTree();
  const trees = await db.rows('select * from wa_trees order by kind, name');
  return { trees };
}));

r.get('/whatsapp/trees/:id', need('orders:read'), h(async (req) => {
  const tree = await wa.loadTree(req.params.id);
  if (!tree) throw notFound('Tree not found');
  return { tree };
}));

r.post('/whatsapp/trees', need('orders:write'), h(async (req) => {
  const id = crypto.randomUUID();
  try {
    const tree = await wa.saveTree(id, {
      name: v.str(req.body, 'name', { required: true, max: 80 }),
      kind: v.oneOf(req.body, 'kind', ['confirmation', 'marketing'], { required: true }),
      active: v.bool(req.body, 'active', true),
      nodes: req.body.nodes,
    });
    await audit(req, 'create', 'wa_tree', id, { name: tree.name, kind: tree.kind });
    return { tree };
  } catch (e) { throw bad(e.message); }
}));

r.put('/whatsapp/trees/:id', need('orders:write'), h(async (req) => {
  const existing = await db.one('select id from wa_trees where id = $1', [req.params.id]);
  if (!existing) throw notFound('Tree not found');
  try {
    const tree = await wa.saveTree(req.params.id, {
      name: v.str(req.body, 'name', { required: true, max: 80 }),
      kind: v.oneOf(req.body, 'kind', ['confirmation', 'marketing'], { required: true }),
      active: v.bool(req.body, 'active', true),
      nodes: req.body.nodes,
    });
    await audit(req, 'update', 'wa_tree', req.params.id, { name: tree.name });
    return { tree };
  } catch (e) { throw bad(e.message); }
}));

r.delete('/whatsapp/trees/:id', need('orders:write'), h(async (req) => {
  const n = await db.query('delete from wa_trees where id = $1', [req.params.id]);
  if (!n.rowCount) throw notFound('Tree not found');
  await audit(req, 'delete', 'wa_tree', req.params.id);
  return { ok: true };
}));

r.post('/whatsapp/send', need('orders:read'), h(async (req) => {
  const treeId = v.str(req.body, 'tree_id', { required: true });
  const orderId = v.str(req.body, 'order_id');
  const phone = v.str(req.body, 'phone');
  try {
    const conv = await wa.startConversation({ treeId, orderId, phone });
    await audit(req, 'send', 'wa_conversation', conv.id, { tree_id: treeId, order_id: orderId });
    return { conversation: conv };
  } catch (e) { throw bad(e.message); }
}));

r.get('/whatsapp/conversations', need('orders:read'), h(async (req) => {
  const status = v.str(req.query, 'status');
  const rows = status
    ? await db.rows(
      `select w.*, o.name as order_name, o.customer_name from wa_conversations w
       left join orders o on o.id = w.order_id where w.status = $1 order by w.updated_at desc limit 200`,
      [status],
    )
    : await db.rows(
      `select w.*, o.name as order_name, o.customer_name from wa_conversations w
       left join orders o on o.id = w.order_id order by w.updated_at desc limit 200`,
    );
  return { conversations: rows };
}));

r.get('/whatsapp/conversations/:id', need('orders:read'), h(async (req) => {
  const conv = await wa.loadConversation(req.params.id);
  if (!conv) throw notFound('Conversation not found');
  return { conversation: conv };
}));

r.get('/whatsapp/webhook', h(async (req, res) => {
  const mode = String(req.query['hub.mode'] || '');
  const token = String(req.query['hub.verify_token'] || '');
  const challenge = String(req.query['hub.challenge'] || '');
  const c = await getSecret('whatsapp');
  if (mode === 'subscribe' && c?.verify_token && token === c.verify_token) {
    res.status(200).type('text/plain').send(challenge);
    return;
  }
  throw new HttpError(403, 'Webhook verify failed');
}));

r.post('/whatsapp/webhook', h(async (req) => {
  const c = await getSecret('whatsapp');
  if (c?.app_secret) {
    if (!wa.verifySignature(c.app_secret, req.get('x-hub-signature-256'), req.rawBody || Buffer.from(JSON.stringify(req.body || {})))) {
      throw bad('Bad webhook signature');
    }
  }
  const results = await wa.processWebhook(req.body);
  return { ok: true, results };
}));

r.put('/integrations/whatsapp', need('integrations:manage'), h(async (req) => {
  if (req.body.disconnect) { await setSecret('whatsapp', null); await audit(req, 'disconnect', 'integration', 'whatsapp'); return { ok: true }; }
  const c = {
    access_token: v.str(req.body, 'access_token', { required: true, max: 2000 }),
    phone_number_id: v.str(req.body, 'phone_number_id', { required: true, max: 40 }),
    waba_id: v.str(req.body, 'waba_id', { max: 40 }),
    app_secret: v.str(req.body, 'app_secret', { max: 200 }),
    verify_token: v.str(req.body, 'verify_token', { required: true, max: 80 }),
    display_phone: v.str(req.body, 'display_phone', { max: 30 }) || wa.DISPLAY_PHONE,
  };
  let info;
  try { info = await wa.testConnection(c); } catch (e) { throw bad(e.message); }
  await setSecret('whatsapp', c);
  await audit(req, 'connect', 'integration', 'whatsapp', { phone_number_id: c.phone_number_id });
  return { ok: true, phone: info };
}));

r.put('/integrations/courier_api', need('integrations:manage'), h(async (req) => {
  if (req.body.disconnect) { await setSecret('courier_api', null); await audit(req, 'disconnect', 'integration', 'courier_api'); return { ok: true }; }
  const url = v.str(req.body, 'url', { required: true, max: 500 });
  if (!/^https:\/\//i.test(url)) throw bad('Courier URL must start with https://');
  const c = {
    url,
    method: v.oneOf(req.body, 'method', ['POST', 'PUT'], { fallback: 'POST' }) || 'POST',
    auth_header: v.str(req.body, 'auth_header', { max: 80 }) || 'Authorization',
    auth_token: v.str(req.body, 'auth_token', { max: 1000 }),
    extra_json: req.body.extra_json && typeof req.body.extra_json === 'object' ? req.body.extra_json : null,
  };
  await setSecret('courier_api', c);
  await audit(req, 'connect', 'integration', 'courier_api', { url });
  return { ok: true };
}));

export default r;
