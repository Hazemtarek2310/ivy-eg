// Sample Shopify-side data so the dashboard can be explored before Shopify is connected.
// Everything here is marked source = 'sample' and is removed with one click. It never touches
// the money ledger (expenses, partners, accounts), which is always real.
import { db } from './db.js';
import { saveOrder, saveProduct } from './integrations/shopify.js';
import { cairoDate } from './money.js';
import { classifyOrders } from './purpose.js';

// Mirrors the real IVY store: singles are Color / Size (S, M, L); fixed packs are sold by size;
// build-your-own packs are one Default Title variant whose pieces travel as "Item N" line properties.
const SINGLES = [
  ['black-essential', 'Black Essential Basics', 'Black', 35000, 14000], ['white-essential', 'White Essential Basics', 'White', 35000, 14000],
  ['candy-pink', 'Pink Cotton Candy', 'Pink', 35000, 15000], ['candy-blue', 'Blue Cotton Candy', 'Baby Blue', 35000, 15000],
  ['orange-tropical', 'Orange Tropical Society', 'Orange', 38000, 16000],
];
const FIXED = [
  ['pack-2-essential', 'Essential Basics - Pack of 2', 60000, ['black-essential', 'white-essential']],
  ['pack-2-candy', 'Cotton Candy - Pack of 2', 60000, ['candy-pink', 'candy-blue']],
];
const BYO = [['pack-3', 'Build Your Own Pack (3 Pack)', 80000, 3], ['pack-4', 'Build Your Own Pack (4 Pack)', 100000, 4]];
const SIZES = ['S', 'M', 'L'];
const GOVS = [['Cairo', 10500, 0.45], ['Giza', 10500, 0.3], ['Alexandria', 13500, 0.17], ['Damietta', 13500, 0.08]];
const NAMES = ['Omar Hassan', 'Youssef Adel', 'Karim Mostafa', 'Ahmed Samir', 'Mohamed Tarek', 'Ali Fathy', 'Hassan Nabil', 'Mahmoud Ezz', 'Ziad Khaled', 'Seif Amr', 'Mostafa Gamal', 'Hazem Wael', 'Adham Sherif', 'Marwan Ashraf', 'Yassin Hany',
  'Omar Fawzy', 'Khaled Reda', 'Amr Salah', 'Tarek Nour', 'Ramy Said', 'Sherif Lotfy', 'Nour Hamdy', 'Hany Zaki', 'Fady Samy', 'Mina Adel', 'Bassel Emad', 'Galal Magdy', 'Islam Fouad', 'Waleed Atef', 'Kareem Ayman'];
const SOURCES = [['instagram', 'social', 'ig', 'drop01'], ['facebook', 'paid', 'facebook', 'retargeting'], ['tiktok', 'social', null, null], ['direct', 'direct', null, null], ['google', 'search', null, null]];

function rng(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }
const addDaysIso = (d, k) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); };
const phoneOf = (name) => `010${String(Math.abs([...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7))).padStart(8, '0').slice(0, 8)}`;

export async function loadSample() {
  await clearSample();
  const rand = rng(20261107);
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const cost = {};
  for (const [h, title, color, price, c] of SINGLES) {
    const id = `sample:${h}`; cost[id] = c;
    await saveProduct({ product: { id, title, handle: h, status: 'active', product_type: 'boxer', tags: ['sample'], image: null },
      variants: SIZES.map((sz) => ({ id: `${id}:${sz}`, product_id: id, title: `${color} / ${sz}`, sku: `${h}-${sz}`.toUpperCase(), price, inventory: Math.floor(rand() * 35) + 3 })) }, 'sample');
  }
  for (const [h, title, price] of FIXED) {
    const id = `sample:${h}`;
    await saveProduct({ product: { id, title, handle: h, status: 'active', product_type: 'boxer', tags: ['sample'], image: null },
      variants: SIZES.map((sz) => ({ id: `${id}:${sz}`, product_id: id, title: sz, sku: `${h}-${sz}`.toUpperCase(), price, inventory: Math.floor(rand() * 20) + 5 })) }, 'sample');
  }
  for (const [h, title, price] of BYO) {
    const id = `sample:${h}`;
    await saveProduct({ product: { id, title, handle: h, status: 'active', product_type: 'boxer', tags: ['sample'], image: null },
      variants: [{ id: `${id}:default`, product_id: id, title: 'Default Title', sku: null, price, inventory: null }] }, 'sample');
  }
  // Sample assumption for fixed packs (on the real store the owners set this in Products → Packs).
  for (const [h, , , parts] of FIXED) for (const part of parts) await db.query('insert into pack_components(pack_product_id, component_product_id, quantity) values ($1,$2,1)', [`sample:${h}`, `sample:${part}`]);
  const costRows = [...SINGLES.map(([h, , , , c]) => [`sample:${h}`, c]), ...FIXED.map(([h, , , parts]) => [`sample:${h}`, parts.reduce((s, x) => s + cost[`sample:${x}`], 0) + 1000]), ...BYO.map(([h, , , n]) => [`sample:${h}`, n * 14500 + 1500])];
  for (const [id, c] of costRows) {
    await db.query("insert into product_costs(product_id, effective_from, unit_cost, breakdown, note) values ($1,'2026-01-01',$2,$3,'Sample cost')",
      [id, c, JSON.stringify({ garment: Math.round(c * 0.75), packaging: Math.round(c * 0.15), label: c - Math.round(c * 0.75) - Math.round(c * 0.15) })]);
    await db.query('update variants set shopify_cost = $2 where product_id = $1', [id, c]);
  }

  const today = cairoDate();
  const start = new Date(`${today}T12:00:00Z`); start.setUTCDate(start.getUTCDate() - 75);
  let n = 0, num = 5001;
  for (let d = 0; d <= 75; d++) {
    const day = new Date(start); day.setUTCDate(day.getUTCDate() + d);
    const perDay = Math.floor(rand() * 4) + (d > 50 ? 2 : 0);
    for (let k = 0; k < perDay; k++) {
      const at = new Date(day); at.setUTCHours(6 + Math.floor(rand() * 16), Math.floor(rand() * 60));
      if (at > new Date()) continue;
      const g = (() => { let x = rand(); for (const gv of GOVS) { if ((x -= gv[2]) <= 0) return gv; } return GOVS[0]; })();
      const lines = Math.floor(rand() * 2) + 1;
      const items = [];
      for (let l = 0; l < lines; l++) {
        const kind = rand();
        const li = { id: `sample:li:${num}:${l}`, order_id: `sample:order:${num}`, sku: null, discount: 0, refunded_quantity: 0, properties: null };
        if (kind < 0.55) {
          const [h, title, color, price] = pick(SINGLES); const sz = pick(SIZES);
          Object.assign(li, { product_id: `sample:${h}`, variant_id: `sample:${h}:${sz}`, title, variant_title: `${color} / ${sz}`, quantity: rand() < 0.15 ? 2 : 1, price });
        } else if (kind < 0.75) {
          const [h, title, price] = pick(FIXED); const sz = pick(SIZES);
          Object.assign(li, { product_id: `sample:${h}`, variant_id: `sample:${h}:${sz}`, title, variant_title: sz, quantity: 1, price });
        } else {
          const [h, title, price, size] = pick(BYO);
          const props = { _pack: `Pack of ${size}` };
          for (let i = 1; i <= size; i++) { const [, t, color] = pick(SINGLES); props[`Item ${i}`] = `${t} (${color} / ${pick(SIZES)})`; }
          Object.assign(li, { product_id: `sample:${h}`, variant_id: `sample:${h}:default`, title, variant_title: null, quantity: 1, price, properties: props });
        }
        items.push(li);
      }
      const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0);
      const code = rand() < 0.12 ? pick(['OMAR10', 'IVYDROP', 'WELCOME10']) : null;
      const discounts = code ? Math.round(subtotal * 0.1) : 0;
      const shipping = subtotal - discounts >= 150000 ? 0 : g[1];
      const ageDays = 75 - d;
      const cancelled = rand() < 0.05;
      const returned = !cancelled && ageDays > 5 && rand() < 0.06;
      if (returned) items[0].refunded_quantity = items[0].quantity;
      const refunded = returned ? items[0].price * items[0].quantity : 0;
      const name = pick(NAMES);
      const fulfilled = !cancelled && ageDays > 2;
      await saveOrder({
        order: { id: `sample:order:${num}`, name: `#${num}`, created_at: at.toISOString(), local_date: cairoDate(at),
          financial_status: cancelled ? 'voided' : returned ? 'partially_refunded' : ageDays > 4 ? 'paid' : 'pending',
          fulfillment_status: cancelled ? 'unfulfilled' : fulfilled ? 'fulfilled' : 'unfulfilled', cancelled_at: cancelled ? at.toISOString() : null, cancel_reason: cancelled ? 'customer' : null,
          test: false, subtotal, discounts, shipping, tax: 0, total: subtotal - discounts + shipping, refunded, discount_codes: code ? [code] : [],
          customer_id: `sample:cust:${name}`, customer_name: name, governorate: g[0], city: g[0], payment_method: 'Cash on Delivery (COD)', tags: ['sample'] },
        items,
        customer: { id: `sample:cust:${name}`, name, email: null, phone: phoneOf(name), governorate: g[0], city: g[0] },
      }, 'sample');
      // Details the real sync reads from Shopify: where the visit came from, shipping and delivery times.
      const [src, type, utmSource, campaign] = pick(SOURCES);
      const visit = { source: src, type, referrer: src === 'direct' ? null : `https://${src}.com/`, landing: rand() < 0.5 ? 'https://ivy-wear.com/' : `https://ivy-wear.com/products/${pick(SINGLES)[0]}`, at: at.toISOString(), utm: utmSource ? { source: utmSource, medium: type, campaign } : null };
      const shippedAt = fulfilled ? new Date(at.getTime() + (6 + rand() * 40) * 3600_000) : null;
      const deliveredAt = shippedAt && ageDays > 4 ? new Date(shippedAt.getTime() + (g[0] === 'Cairo' || g[0] === 'Giza' ? 1 + rand() * 2 : 2 + rand() * 3) * 86400_000) : null;
      await db.query(`update orders set journey = $2, fulfilled_at = $3, delivered_at = $4, tracking_company = $5, tracking_number = $6, details_synced_at = now() where id = $1`,
        [`sample:order:${num}`, JSON.stringify({ ready: true, days: Math.floor(rand() * 4), index: 1, first: visit, last: visit }), shippedAt?.toISOString() || null,
          deliveredAt && deliveredAt < new Date() ? deliveredAt.toISOString() : null, fulfilled ? 'Accurate' : null, fulfilled ? `ACC${num}` : null]);
      num++; n++;
    }
  }
  // Sample abandoned checkouts in the last two weeks
  for (let i = 0; i < 12; i++) {
    const created = new Date(Date.now() - (1 + rand() * 13) * 86400_000);
    const nm = pick(NAMES); const [h, title, color, price] = pick(SINGLES); const sz = pick(SIZES); const g = pick(GOVS);
    const qty = rand() < 0.3 ? 2 : 1;
    await db.query(`insert into abandoned_checkouts(id, name, created_at, updated_at, completed_at, url, subtotal, total, customer_name, email, phone, governorate, city, items, discount_codes, source)
      values ($1,$2,$3,$3,$4,$5,$6,$7,$8,null,$9,$10,$10,$11,'{}','sample')`,
    [`sample:ac:${i}`, `#C${1000 + i}`, created.toISOString(), i % 5 === 0 ? new Date(created.getTime() + 3600_000).toISOString() : null, `https://ivy-wear.com/checkouts/sample-${i}`,
      price * qty, price * qty + g[1], nm, phoneOf(nm), g[0], JSON.stringify([{ title, variant_title: `${color} / ${sz}`, quantity: qty, price }])]);
  }
  // Sample Meta campaigns
  for (let d = 0; d <= 60; d++) {
    const day = new Date(start); day.setUTCDate(day.getUTCDate() + 15 + d);
    const date = cairoDate(day);
    if (date > today) break;
    for (const [cid, cname, base] of [['sample:c1', 'Drop 01 - Conversions', 60000], ['sample:c2', 'Retargeting - Cart', 25000], ['sample:c3', 'Reels - Awareness', 35000]]) {
      const spend = Math.round(base * (0.7 + rand() * 0.6));
      const purchases = cid === 'sample:c3' ? (rand() < 0.3 ? 1 : 0) : Math.floor(rand() * 3);
      await db.query(`insert into ad_insights(platform, date, campaign_id, campaign_name, spend, impressions, reach, clicks, purchases, purchase_value, source) values ('meta',$1,$2,$3,$4,$5,$6,$7,$8,$9,'sample')
        on conflict do nothing`, [date, cid, cname, spend, Math.round(spend / 3), Math.round(spend / 4.5), Math.round(spend / 120), purchases, purchases * 52000]);
    }
  }
  // Sample production batches (one split by size, one not) and packaging supplies.
  const b1 = await db.one(`insert into batches(supplier, product_id, description, quantity, unit_cost, ordered_at, expected_at, status, source)
    values ('Sample Factory', 'sample:black-essential', 'Black Essential restock', 100, 14000, $1, $2, 'in_production', 'sample') returning id`, [addDaysIso(today, -10), addDaysIso(today, 11)]);
  for (const [sz, q] of [['S', 25], ['M', 45], ['L', 30]]) await db.query('insert into batch_items(batch_id, variant_id, label, quantity) values ($1,$2,$3,$4)', [b1.id, `sample:black-essential:${sz}`, `Black / ${sz}`, q]);
  await db.query(`insert into batches(supplier, product_id, description, quantity, unit_cost, ordered_at, received_at, status, source)
    values ('Sample Factory', 'sample:candy-pink', 'Pink Cotton Candy first run', 80, 15000, $1, $2, 'received', 'sample')`, [addDaysIso(today, -60), addDaysIso(today, -40)]);
  for (const [nm, perOrder, perUnit, c, low, stock] of [['Sample · Mailer boxes', 1, 0, 900, 40, 300], ['Sample · Thank-you cards', 1, 0, 150, 50, 200], ['Sample · Poly bags', 0, 1, 80, 60, 150]]) {
    const sp = await db.one("insert into supplies(name, per_order, per_unit, unit_cost, low_at, source) values ($1,$2,$3,$4,$5,'sample') returning id", [nm, perOrder, perUnit, c, low]);
    await db.query("insert into supply_moves(supply_id, date, kind, quantity, note) values ($1,$2,'count',$3,'Sample count')", [sp.id, addDaysIso(today, -30), stock]);
  }
  await classifyOrders((await db.rows("select id from orders where source = 'sample'")).map((r) => r.id));
  return { products: SINGLES.length + FIXED.length + BYO.length, orders: n };
}

export async function clearSample() {
  await db.query("delete from abandoned_checkouts where source = 'sample'");
  await db.query("delete from batches where source = 'sample'");
  await db.query("delete from supplies where source = 'sample'");
  const o = await db.query("delete from orders where source = 'sample'");
  await db.query("delete from customers where source = 'sample'");
  await db.query("delete from products where source = 'sample'");
  await db.query("delete from ad_insights where source = 'sample'");
  return { removed_orders: o.affectedRows ?? o.rowCount ?? 0 };
}
