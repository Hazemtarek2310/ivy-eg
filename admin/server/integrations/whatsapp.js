// WhatsApp Cloud API: send interactive trees and handle confirm / decline replies.
import crypto from 'node:crypto';
import { db } from '../db.js';
import { getSecret } from '../settings.js';
import * as shopify from './shopify.js';

export const phoneDigits = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  if (!d) return null;
  if (d.startsWith('20')) return d;
  if (d.startsWith('0')) return `20${d.slice(1)}`;
  if (d.length === 10 && d.startsWith('1')) return `20${d}`;
  return d;
};
import * as courier from './courier.js';

export const GRAPH = 'https://graph.facebook.com/v21.0';
export const DISPLAY_PHONE = '+20 100 319 6335';

export const thanksConfirm = (order) => `Thank you. Your order${order?.name ? ` ${order.name}` : ''} is confirmed and will arrive in 4 working days.`;
export const thanksDecline = (order) => `Thank you. Your order${order?.name ? ` ${order.name}` : ''} will be cancelled.`;

export const VIP_CODE = 'IVYVIP';

export const DEFAULT_CONFIRM = {
  name: 'Order confirmation',
  kind: 'confirmation',
  active: true,
  nodes: [
    {
      id: 'root',
      is_root: true,
      body: 'Hi {{customer_name}}, this is IVY. Please confirm order {{order_name}} ({{total}}) for {{items}}. Delivery to {{governorate}}.',
      choices: [
        { label: 'Confirm order', action: 'confirm', next_node_id: 'thanks_yes' },
        { label: 'Not this order', action: 'decline', next_node_id: 'thanks_no' },
      ],
    },
    {
      id: 'thanks_yes',
      is_root: false,
      body: 'Thank you. Your order {{order_name}} is confirmed and will arrive in 4 working days.',
      choices: [],
    },
    {
      id: 'thanks_no',
      is_root: false,
      body: 'Thank you. Your order {{order_name}} will be cancelled.',
      choices: [],
    },
  ],
};

export const DEFAULT_VIP_DROP = {
  name: 'New drop — VIP',
  kind: 'marketing',
  active: true,
  nodes: [
    {
      id: 'root',
      is_root: true,
      body: 'Hi {{customer_name}}, IVY’s new drop is live. You’re on the VIP list — tap below for your exclusive discount code.',
      choices: [
        { label: 'Get my code', action: 'next', next_node_id: 'code' },
        { label: 'Not now', action: 'end' },
      ],
    },
    {
      id: 'code',
      is_root: false,
      body: `Your VIP code is ${VIP_CODE}. Use it at checkout on ivy-wear.com. Thank you for being with IVY.`,
      choices: [
        { label: 'Thanks', action: 'end' },
      ],
    },
  ],
};

export async function credentials() {
  const c = await getSecret('whatsapp');
  if (!c?.access_token || !c?.phone_number_id) return null;
  return c;
}

export async function testConnection(c, fetchImpl = fetch) {
  const res = await fetchImpl(`${GRAPH}/${c.phone_number_id}?fields=display_phone_number,verified_name,quality_rating`, {
    headers: { Authorization: `Bearer ${c.access_token}` },
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error?.message || `WhatsApp refused (${res.status})`);
  return { display_phone_number: j.display_phone_number, verified_name: j.verified_name, quality_rating: j.quality_rating };
}

export function verifySignature(appSecret, header, rawBody) {
  if (!appSecret) return true;
  const want = `sha256=${crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(String(header || ''));
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function renderBody(template, order = {}) {
  const items = Array.isArray(order.items)
    ? order.items.map((i) => `${i.quantity || 1}× ${i.title}${i.variant_title ? ` (${i.variant_title})` : ''}`).join(', ')
    : (order.items_text || '');
  const total = order.total == null ? '' : `${(Number(order.total) / 100).toFixed(Number(order.total) % 100 ? 2 : 0)} EGP`;
  const map = {
    customer_name: order.customer_name || 'there',
    order_name: order.name || '',
    total,
    items: items || 'your items',
    governorate: order.governorate || '',
    city: order.city || '',
    phone: order.phone || '',
  };
  return String(template || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (map[k] != null ? String(map[k]) : ''));
}

export function validateTree(tree) {
  if (!tree?.name) throw new Error('Give the tree a name');
  if (!['confirmation', 'marketing'].includes(tree.kind)) throw new Error('Kind must be confirmation or marketing');
  const nodes = tree.nodes || [];
  if (!nodes.length) throw new Error('Add at least one message');
  const roots = nodes.filter((n) => n.is_root);
  if (roots.length !== 1) throw new Error('Mark exactly one message as the first message');
  const ids = new Set(nodes.map((n) => n.id));
  if (ids.size !== nodes.length) throw new Error('Each message needs its own id');
  let hasConfirm = false;
  for (const n of nodes) {
    if (!String(n.body || '').trim()) throw new Error('Every message needs text');
    const choices = n.choices || [];
    if (choices.length > 3) throw new Error('WhatsApp allows at most 3 buttons on a message');
    for (const ch of choices) {
      const label = String(ch.label || '').trim();
      if (!label) throw new Error('Every button needs a label');
      if (label.length > 20) throw new Error(`Button "${label}" is longer than 20 characters`);
      if (!['next', 'confirm', 'decline', 'end'].includes(ch.action)) throw new Error(`Unknown button action: ${ch.action}`);
      if (ch.action === 'confirm') hasConfirm = true;
      if (ch.action === 'next' && (!ch.next_node_id || !ids.has(ch.next_node_id))) throw new Error(`Button "${label}" must point to another message`);
      if ((ch.action === 'confirm' || ch.action === 'decline') && ch.next_node_id && !ids.has(ch.next_node_id)) {
        throw new Error(`Button "${label}" points to a message that is not in this tree`);
      }
    }
  }
  if (tree.kind === 'confirmation' && !hasConfirm) throw new Error('A confirmation tree needs a Confirm order button');
  return true;
}

export async function loadTree(id) {
  const tree = await db.one('select * from wa_trees where id = $1', [id]);
  if (!tree) return null;
  const nodes = await db.rows('select * from wa_nodes where tree_id = $1 order by sort, id', [id]);
  const choices = nodes.length
    ? await db.rows('select * from wa_choices where node_id = any($1::text[]) order by sort, id', [nodes.map((n) => n.id)])
    : [];
  const byNode = {};
  for (const ch of choices) (byNode[ch.node_id] ||= []).push(ch);
  return { ...tree, nodes: nodes.map((n) => ({ ...n, choices: byNode[n.id] || [] })) };
}

export async function saveTree(id, tree) {
  validateTree(tree);
  const nodes = tree.nodes.map((n, i) => ({
    ...n,
    id: n.id || crypto.randomUUID(),
    sort: i,
    is_root: !!n.is_root,
    choices: (n.choices || []).map((ch, j) => ({ ...ch, id: ch.id || crypto.randomUUID(), sort: j })),
  }));
  const idMap = {};
  for (const n of tree.nodes) if (n.id) idMap[n.id] = n.id;
  for (const n of nodes) idMap[n.id] = n.id;
  await db.tx(async (t) => {
    const existing = await t.query('select id from wa_trees where id = $1', [id]);
    if (existing.rows[0]) {
      await t.query('update wa_trees set name=$2, kind=$3, active=$4, updated_at=now() where id=$1', [id, tree.name, tree.kind, tree.active !== false]);
      await t.query('delete from wa_nodes where tree_id = $1', [id]);
    } else {
      await t.query('insert into wa_trees(id, name, kind, active) values ($1,$2,$3,$4)', [id, tree.name, tree.kind, tree.active !== false]);
    }
    for (const n of nodes) {
      await t.query('insert into wa_nodes(id, tree_id, body, sort, is_root) values ($1,$2,$3,$4,$5)', [n.id, id, n.body, n.sort, n.is_root]);
    }
    for (const n of nodes) {
      for (const ch of n.choices) {
        const next = (ch.next_node_id && ['next', 'confirm', 'decline'].includes(ch.action))
          ? (idMap[ch.next_node_id] || ch.next_node_id)
          : null;
        await t.query('insert into wa_choices(id, node_id, label, action, next_node_id, sort) values ($1,$2,$3,$4,$5,$6)',
          [ch.id, n.id, String(ch.label).trim().slice(0, 20), ch.action, next, ch.sort]);
      }
    }
  });
  return loadTree(id);
}

function withFreshIds(def) {
  const idMap = Object.fromEntries((def.nodes || []).map((n) => [n.id, crypto.randomUUID()]));
  return {
    ...def,
    nodes: def.nodes.map((n) => ({
      ...n,
      id: idMap[n.id],
      choices: (n.choices || []).map((ch) => ({
        ...ch,
        id: crypto.randomUUID(),
        next_node_id: ch.next_node_id ? idMap[ch.next_node_id] : '',
      })),
    })),
  };
}

export async function ensureDefaultTree() {
  for (const def of [DEFAULT_CONFIRM, DEFAULT_VIP_DROP]) {
    const exists = await db.one('select id from wa_trees where name = $1', [def.name]);
    if (!exists) {
      await saveTree(crypto.randomUUID(), withFreshIds(def));
      continue;
    }
    if (def.name !== DEFAULT_CONFIRM.name) continue;
    const tree = await loadTree(exists.id);
    const bodies = (tree.nodes || []).map((n) => n.body || '').join('\n');
    if (!/4 working days/i.test(bodies) || !/will be cancelled/i.test(bodies)) {
      await saveTree(exists.id, withFreshIds(def));
    }
  }
}

export async function orderContext(orderId) {
  const o = await db.one(
    `select o.id, o.name, o.customer_name, o.governorate, o.city, o.total, o.fulfillment_status, c.phone
     from orders o left join customers c on c.id = o.customer_id where o.id = $1`,
    [orderId],
  );
  if (!o) return null;
  const items = await db.rows('select title, variant_title, quantity from order_items where order_id = $1', [orderId]);
  return { ...o, items };
}

async function sendGraph(payload, fetchImpl = fetch) {
  const c = await credentials();
  if (!c) throw new Error('WhatsApp is not connected. Add the Cloud API token in Settings → Integrations.');
  const res = await fetchImpl(`${GRAPH}/${c.phone_number_id}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error?.message || `WhatsApp send failed (${res.status})`);
  return j;
}

function interactivePayload(to, body, choices) {
  if (!choices.length) return { to, type: 'text', text: { body } };
  return {
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: body.slice(0, 1024) },
      action: {
        buttons: choices.slice(0, 3).map((ch) => ({
          type: 'reply',
          reply: { id: ch.id, title: String(ch.label).slice(0, 20) },
        })),
      },
    },
  };
}

export async function sendNode({ conversationId, node, order, phone, fetchImpl = fetch }) {
  const to = phoneDigits(phone);
  if (!to) throw new Error('This order has no phone number');
  const text = renderBody(node.body, order || {});
  const sent = await sendGraph(interactivePayload(to, text, node.choices || []), fetchImpl);
  const waId = sent.messages?.[0]?.id || null;
  await db.query(
    'insert into wa_messages(id, conversation_id, direction, body, wa_id, payload) values ($1,$2,$3,$4,$5,$6)',
    [crypto.randomUUID(), conversationId, 'out', text, waId, JSON.stringify(sent)],
  );
  await db.query('update wa_conversations set node_id=$2, last_wa_message_id=$3, updated_at=now() where id=$1',
    [conversationId, node.id, waId]);
  return sent;
}

export async function startConversation({ treeId, orderId, phone, fetchImpl = fetch }) {
  const tree = await loadTree(treeId);
  if (!tree || !tree.active) throw new Error('That message tree is not active');
  const order = orderId ? await orderContext(orderId) : null;
  if (orderId && !order) throw new Error('Order not found');
  const to = phoneDigits(phone || order?.phone);
  if (!to) throw new Error('Need a phone number');
  const root = tree.nodes.find((n) => n.is_root);
  if (!root) throw new Error('This tree has no first message');
  const id = crypto.randomUUID();
  await db.query(
    `insert into wa_conversations(id, phone, order_id, tree_id, node_id, status) values ($1,$2,$3,$4,$5,'open')`,
    [id, to, orderId || null, treeId, root.id],
  );
  await sendNode({ conversationId: id, node: root, order, phone: to, fetchImpl });
  return loadConversation(id);
}

export async function loadConversation(id) {
  const conv = await db.one('select * from wa_conversations where id = $1', [id]);
  if (!conv) return null;
  const messages = await db.rows('select * from wa_messages where conversation_id = $1 order by created_at', [id]);
  return { ...conv, messages };
}

async function sendText(to, body, conversationId, fetchImpl) {
  const sent = await sendGraph({ to, type: 'text', text: { body } }, fetchImpl);
  await db.query(
    'insert into wa_messages(id, conversation_id, direction, body, wa_id, payload) values ($1,$2,$3,$4,$5,$6)',
    [crypto.randomUUID(), conversationId, 'out', body, sent.messages?.[0]?.id || null, JSON.stringify(sent)],
  );
}

export async function confirmOrder(conv, fetchImpl = fetch) {
  const order = conv.order_id ? await orderContext(conv.order_id) : null;
  if (!order) throw new Error('This conversation is not tied to an order');
  let courierOk = false, courierRef = null, courierError = null;
  let shopifyOk = false, shopifyError = null;
  try {
    const ship = await courier.createShipment(order, {}, fetchImpl);
    if (ship.skipped) courierError = ship.reason;
    else { courierOk = true; courierRef = ship.ref; }
  } catch (e) {
    courierError = e.message;
  }
  try {
    await shopify.fulfillOrder(order.id, {
      trackingCompany: courierRef ? 'Courier' : undefined,
      trackingNumber: courierRef || undefined,
    }, fetchImpl);
    shopifyOk = true;
  } catch (e) {
    shopifyError = e.message;
  }
  await db.query(
    `insert into wa_shipments(id, conversation_id, order_id, courier_ok, courier_ref, courier_error, shopify_ok, shopify_error)
     values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [crypto.randomUUID(), conv.id, order.id, courierOk, courierRef, courierError, shopifyOk, shopifyError],
  );
  const status = shopifyOk || courierOk ? 'confirmed' : 'error';
  const err = [courierError, shopifyError].filter(Boolean).join(' · ') || null;
  await db.query("update wa_conversations set status=$2, error=$3, updated_at=now() where id=$1", [conv.id, status, err]);
  return { status, courier_ok: courierOk, courier_ref: courierRef, courier_error: courierError, shopify_ok: shopifyOk, shopify_error: shopifyError };
}

export async function declineOrder(conv, fetchImpl = fetch) {
  const order = conv.order_id ? await orderContext(conv.order_id) : null;
  let cancelError = null;
  if (order) {
    if (await shopify.credentials()) {
      try {
        await shopify.cancelOrder(order.id, fetchImpl);
      } catch (e) {
        cancelError = e.message;
        await db.query(
          `update orders set cancelled_at = coalesce(cancelled_at, now()), cancel_reason = coalesce(cancel_reason, 'customer'), updated_at = now() where id = $1`,
          [order.id],
        );
      }
    } else {
      await db.query(
        `update orders set cancelled_at = coalesce(cancelled_at, now()), cancel_reason = coalesce(cancel_reason, 'customer'), updated_at = now() where id = $1`,
        [order.id],
      );
    }
  }
  await db.query("update wa_conversations set status='declined', error=$2, updated_at=now() where id=$1", [conv.id, cancelError]);
  return { status: 'declined', cancel_error: cancelError };
}

async function sendChoiceFollowUp(conv, choice, fetchImpl, fallback) {
  const order = conv.order_id ? await orderContext(conv.order_id) : null;
  try {
    if (choice.next_node_id) {
      const nodeRow = await db.one('select * from wa_nodes where id = $1', [choice.next_node_id]);
      if (nodeRow) {
        const nextChoices = await db.rows('select * from wa_choices where node_id = $1 order by sort', [choice.next_node_id]);
        await sendNode({
          conversationId: conv.id,
          node: { ...nodeRow, choices: nextChoices },
          order,
          phone: conv.phone,
          fetchImpl,
        });
        return;
      }
    }
    await sendText(conv.phone, fallback(order), conv.id, fetchImpl);
  } catch { /* inbound already recorded */ }
}

function incomingFromPayload(body) {
  const out = [];
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      for (const msg of change.value?.messages || []) {
        const from = phoneDigits(msg.from);
        let choiceId = null, text = null;
        if (msg.type === 'interactive' && msg.interactive?.button_reply) {
          choiceId = msg.interactive.button_reply.id;
          text = msg.interactive.button_reply.title;
        } else if (msg.type === 'button') {
          choiceId = msg.button?.payload;
          text = msg.button?.text;
        } else if (msg.type === 'text') {
          text = msg.text?.body;
        }
        out.push({ from, waId: msg.id, choiceId, text, raw: msg });
      }
    }
  }
  return out;
}

function matchTextAction(text, choices) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return null;
  const confirm = choices.find((c) => c.action === 'confirm');
  const decline = choices.find((c) => c.action === 'decline');
  if (confirm && /^(yes|y|ok|okay|confirm|confirmed|ايوه|أيوه|تأكيد|اكد|أكد)$/i.test(t)) return confirm;
  if (decline && /^(no|n|cancel|stop|decline|لا|الغى|ألغى)$/i.test(t)) return decline;
  const byLabel = choices.find((c) => String(c.label).trim().toLowerCase() === t);
  return byLabel || null;
}

export async function processWebhook(body, fetchImpl = fetch) {
  const msgs = incomingFromPayload(body);
  const results = [];
  for (const msg of msgs) {
    if (!msg.from) continue;
    const seen = await db.one('select 1 from wa_messages where wa_id = $1', [msg.waId]);
    if (seen) { results.push({ skipped: 'duplicate' }); continue; }
    const conv = await db.one(
      `select * from wa_conversations where phone = $1 and status = 'open' order by updated_at desc limit 1`,
      [msg.from],
    );
    if (!conv) { results.push({ skipped: 'no conversation' }); continue; }
    await db.query(
      'insert into wa_messages(id, conversation_id, direction, body, wa_id, payload) values ($1,$2,$3,$4,$5,$6)',
      [crypto.randomUUID(), conv.id, 'in', msg.text || null, msg.waId, JSON.stringify(msg.raw)],
    );
    const choices = await db.rows('select * from wa_choices where node_id = $1 order by sort', [conv.node_id]);
    const choice = (msg.choiceId && choices.find((c) => c.id === msg.choiceId)) || matchTextAction(msg.text, choices);
    if (!choice) { results.push({ conversation_id: conv.id, unmatched: true }); continue; }
    if (choice.action === 'confirm') {
      const out = await confirmOrder(conv, fetchImpl);
      await sendChoiceFollowUp(conv, choice, fetchImpl, thanksConfirm);
      results.push({ conversation_id: conv.id, ...out });
    } else if (choice.action === 'decline') {
      const out = await declineOrder(conv, fetchImpl);
      await sendChoiceFollowUp(conv, choice, fetchImpl, thanksDecline);
      results.push({ conversation_id: conv.id, ...out });
    } else if (choice.action === 'end') {
      await db.query("update wa_conversations set status='closed', updated_at=now() where id=$1", [conv.id]);
      results.push({ conversation_id: conv.id, status: 'closed' });
    } else if (choice.action === 'next' && choice.next_node_id) {
      const nodeRow = await db.one('select * from wa_nodes where id = $1', [choice.next_node_id]);
      const nextChoices = await db.rows('select * from wa_choices where node_id = $1 order by sort', [choice.next_node_id]);
      const order = conv.order_id ? await orderContext(conv.order_id) : null;
      await sendNode({
        conversationId: conv.id,
        node: { ...nodeRow, choices: nextChoices },
        order,
        phone: conv.phone,
        fetchImpl,
      });
      results.push({ conversation_id: conv.id, status: 'open', node_id: choice.next_node_id });
    }
  }
  return results;
}
