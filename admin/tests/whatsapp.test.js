import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-wa-test-'));
process.env.DATA_DIR = tmp;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';

const { connect, db } = await import('../server/db.js');
const { createApp, bootstrap } = await import('../server/app.js');
const { setSecret } = await import('../server/settings.js');
const wa = await import('../server/integrations/whatsapp.js');
const courier = await import('../server/integrations/courier.js');

let server, base;
before(async () => {
  await connect({ memory: true });
  await bootstrap({ log: () => {} });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  const call = async (method, url, body, { headers = {} } = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body == null ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => null), text: res.status === 200 && url.includes('hub.challenge') ? await res.clone().text().catch(() => '') : null, res };
  };
  return {
    get: (u, o) => call('GET', u, null, o),
    post: (u, b, o) => call('POST', u, b, o),
    put: (u, b) => call('PUT', u, b),
    del: (u) => call('DELETE', u),
  };
}

const owner = client();

test('renderBody fills order placeholders', () => {
  const t = wa.renderBody('Hi {{customer_name}}, {{order_name}} {{total}} {{items}} {{governorate}}', {
    customer_name: 'Sara', name: '#1001', total: 25000, governorate: 'Cairo',
    items: [{ quantity: 2, title: 'Tee', variant_title: 'M' }],
  });
  assert.match(t, /Sara/);
  assert.match(t, /#1001/);
  assert.match(t, /250 EGP/);
  assert.match(t, /2× Tee \(M\)/);
  assert.match(t, /Cairo/);
});

test('phoneDigits normalises Egyptian mobiles', () => {
  assert.equal(wa.phoneDigits('+20 100 319 6335'), '201003196335');
  assert.equal(wa.phoneDigits('01003196335'), '201003196335');
  assert.equal(wa.phoneDigits('1003196335'), '201003196335');
});

test('validateTree rejects a confirmation tree without Confirm', () => {
  assert.throws(() => wa.validateTree({
    name: 'X', kind: 'confirmation',
    nodes: [{ id: 'a', is_root: true, body: 'Hi', choices: [{ label: 'Ok', action: 'end' }] }],
  }), /Confirm/);
});

test('webhook signature matches Meta HMAC', () => {
  const raw = Buffer.from('{"object":"whatsapp_business_account"}');
  const sig = `sha256=${crypto.createHmac('sha256', 'app-secret').update(raw).digest('hex')}`;
  assert.equal(wa.verifySignature('app-secret', sig, raw), true);
  assert.equal(wa.verifySignature('app-secret', 'sha256=dead', raw), false);
});

test('login and WhatsApp page seeds a confirmation tree', async () => {
  assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
  const r = await owner.get('/whatsapp');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.display_phone, '+20 100 319 6335');
  assert.equal(r.body.connected, false);
  assert.ok(r.body.trees.some((t) => t.kind === 'confirmation'));
  const vip = r.body.trees.find((t) => t.name === 'New drop — VIP');
  assert.ok(vip);
  assert.equal(vip.kind, 'marketing');
});

test('save a marketing tree and list it', async () => {
  const root = crypto.randomUUID();
  const r = await owner.post('/whatsapp/trees', {
    name: 'Ramadan offer', kind: 'marketing', active: true,
    nodes: [{
      id: root, is_root: true, body: 'Offer for {{customer_name}}',
      choices: [{ id: crypto.randomUUID(), label: 'Thanks', action: 'end' }],
    }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const list = await owner.get('/whatsapp/trees');
  assert.ok(list.body.trees.some((t) => t.name === 'Ramadan offer'));
});

test('invalid tree is 400', async () => {
  const r = await owner.post('/whatsapp/trees', { name: 'Bad', kind: 'confirmation', nodes: [] });
  assert.equal(r.status, 400);
});

test('Meta webhook verify: GET challenge without CSRF, POST without CSRF is allowed', async () => {
  await setSecret('whatsapp', {
    access_token: 'tok', phone_number_id: '123', verify_token: 'ivy-verify', app_secret: '',
  });
  const url = `${base}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=ivy-verify&hub.challenge=CHALLENGE`;
  const get = await fetch(url);
  assert.equal(get.status, 200);
  assert.equal(await get.text(), 'CHALLENGE');
  const bad = await fetch(`${base}/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=X`);
  assert.equal(bad.status, 403);
  const post = await fetch(`${base}/whatsapp/webhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ object: 'whatsapp_business_account', entry: [] }),
  });
  assert.equal(post.status, 200, await post.text());
});

test('confirm button creates a courier shipment and fulfills Shopify', async () => {
  const cust = await db.one("insert into customers(id, name, phone, source) values ('gid://shopify/Customer/1','Sara','01003196335','shopify') returning id");
  await db.query(
    `insert into orders(id, name, created_at, local_date, financial_status, fulfillment_status, total, customer_id, customer_name, governorate, city, source, purpose)
     values ('gid://shopify/Order/9','#1009', now(), current_date, 'pending', 'unfulfilled', 19900, $1, 'Sara', 'Cairo', 'Nasr City', 'shopify', 'sale')`,
    [cust.id],
  );
  await db.query("insert into order_items(id, order_id, title, variant_title, quantity, price) values ('i1','gid://shopify/Order/9','Tee','M',1,19900)");

  await setSecret('shopify', { shop: 'ivy-test.myshopify.com', access_token: 'shpat_fake' });
  await setSecret('courier_api', { url: 'https://courier.test/create', method: 'POST', auth_token: 'ckey' });
  await setSecret('whatsapp', { access_token: 'tok', phone_number_id: 'pnid', verify_token: 'ivy-verify' });

  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), body: opts.body, method: opts.method, headers: opts.headers });
    if (String(url).includes('graph.facebook.com')) {
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.out' }] }), text: async () => '{}' };
    }
    if (String(url).includes('courier.test')) {
      return { ok: true, status: 200, json: async () => ({ tracking_number: 'ACC-1' }), text: async () => '{"tracking_number":"ACC-1"}' };
    }
    if (String(url).includes('myshopify.com')) {
      const q = JSON.parse(opts.body).query || '';
      if (q.includes('fulfillmentOrders')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              order: {
                id: 'gid://shopify/Order/9',
                fulfillmentOrders: {
                  nodes: [{
                    id: 'gid://shopify/FulfillmentOrder/1', status: 'OPEN',
                    lineItems: { nodes: [{ id: 'gid://shopify/FulfillmentOrderLineItem/1', remainingQuantity: 1 }] },
                  }],
                },
              },
            },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: { fulfillmentCreate: { fulfillment: { id: 'gid://shopify/Fulfillment/1', status: 'SUCCESS' }, userErrors: [] } } }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };

  const trees = (await owner.get('/whatsapp/trees')).body.trees;
  const treeId = trees.find((t) => t.kind === 'confirmation').id;
  const conv = await wa.startConversation({ treeId, orderId: 'gid://shopify/Order/9', fetchImpl });
  assert.equal(conv.status, 'open');
  assert.ok(calls.some((c) => String(c.url).includes('/messages')));

  const choice = await db.one('select * from wa_choices where node_id = $1 and action = $2', [conv.node_id, 'confirm']);
  const results = await wa.processWebhook({
    entry: [{ changes: [{ value: { messages: [{
      from: '201003196335', id: 'wamid.in1', type: 'interactive',
      interactive: { button_reply: { id: choice.id, title: 'Confirm order' } },
    }] } }] }],
  }, fetchImpl);

  assert.equal(results[0].status, 'confirmed');
  assert.equal(results[0].courier_ok, true);
  assert.equal(results[0].courier_ref, 'ACC-1');
  assert.equal(results[0].shopify_ok, true);
  const order = await db.one('select fulfillment_status, tracking_number from orders where id = $1', ['gid://shopify/Order/9']);
  assert.equal(order.fulfillment_status, 'fulfilled');
  assert.equal(order.tracking_number, 'ACC-1');
  assert.ok(calls.some((c) => String(c.url).includes('courier.test')));
  const thanks = await db.one("select body from wa_messages where conversation_id = $1 and direction = 'out' order by created_at desc limit 1", [conv.id]);
  assert.match(thanks.body, /Thank you/);
  assert.match(thanks.body, /4 working days/);
});

test('decline records the conversation and does not fulfill', async () => {
  await db.query(
    `insert into orders(id, name, created_at, local_date, fulfillment_status, total, customer_id, customer_name, source, purpose)
     values ('gid://shopify/Order/8','#1008', now(), current_date, 'unfulfilled', 10000, 'gid://shopify/Customer/1', 'Sara', 'shopify', 'sale')`,
  );
  const fetchImpl = async (url, opts = {}) => {
    if (String(url).includes('graph.facebook.com')) {
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.out2' }] }), text: async () => '{}' };
    }
    if (String(url).includes('myshopify.com')) {
      return {
        ok: true, status: 200,
        json: async () => ({ data: { orderCancel: { job: { id: 'gid://shopify/Job/1' }, userErrors: [], orderCancelUserErrors: [] } } }),
      };
    }
    throw new Error(`unexpected ${url} ${opts.method || ''}`);
  };
  const trees = (await owner.get('/whatsapp/trees')).body.trees;
  const treeId = trees.find((t) => t.kind === 'confirmation').id;
  const conv = await wa.startConversation({ treeId, orderId: 'gid://shopify/Order/8', phone: '01000000001', fetchImpl });
  const choice = await db.one('select * from wa_choices where node_id = $1 and action = $2', [conv.node_id, 'decline']);
  const results = await wa.processWebhook({
    entry: [{ changes: [{ value: { messages: [{
      from: conv.phone, id: 'wamid.in-dec', type: 'interactive',
      interactive: { button_reply: { id: choice.id, title: 'Not this order' } },
    }] } }] }],
  }, fetchImpl);
  assert.equal(results[0].status, 'declined');
  const order = await db.one('select fulfillment_status, cancelled_at, cancel_reason from orders where id = $1', ['gid://shopify/Order/8']);
  assert.equal(order.fulfillment_status, 'unfulfilled');
  assert.ok(order.cancelled_at);
  assert.equal(order.cancel_reason, 'customer');
  const thanks = await db.one("select body from wa_messages where conversation_id = $1 and direction = 'out' order by created_at desc limit 1", [conv.id]);
  assert.match(thanks.body, /Thank you/);
  assert.match(thanks.body, /cancelled/);
});

test('courier payload uses EGP not piastres', () => {
  const body = courier.shipmentBody({
    id: 'gid://shopify/Order/9', name: '#1009', customer_name: 'Sara', phone: '201003196335',
    governorate: 'Cairo', city: 'Nasr City', total: 19900, items: [{ title: 'Tee', quantity: 1 }],
  });
  assert.equal(body.total_egp, '199.00');
  assert.equal(body.order_name, '#1009');
});
