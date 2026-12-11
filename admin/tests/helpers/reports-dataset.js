// A fixed, deterministic dataset for the Reports payload test: orders June to October 2026 (fixed dates, no clock),
// courier rates and fees, monthly running costs, a photo shoot, two production rounds, income, one closed month.
// Loaded by tests/reports-payloads.test.js. Only the public API and the server's own order/product writers are used.
import { db } from '../../server/db.js';
import { saveOrder, saveProduct } from '../../server/integrations/shopify.js';
import { classifyOrders } from '../../server/purpose.js';

const addDays = (d, k) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); };
function rng(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }

export const RANGE = { from: '2026-06-01', to: '2026-10-31' };

export async function seedReportsDataset(api) {
  const rand = rng(4242);
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const SINGLES = [['black', 'Black Basics', 'Black', 35000, 14000], ['white', 'White Basics', 'White', 35000, 14000], ['pink', 'Pink Candy', 'Pink', 35000, 15000]];
  for (const [h, title, color, price, c] of SINGLES) {
    const id = `ds:${h}`;
    await saveProduct({ product: { id, title, handle: h, status: 'active', product_type: 'boxer', tags: [], image: null },
      variants: ['S', 'M', 'L'].map((sz) => ({ id: `${id}:${sz}`, product_id: id, title: `${color} / ${sz}`, sku: `${h}-${sz}`.toUpperCase(), price, inventory: 50 })) }, 'sample');
    await db.query("insert into product_costs(product_id, effective_from, unit_cost, breakdown, note) values ($1,'2026-01-01',$2,$3,'Dataset cost')",
      [id, c, JSON.stringify({ garment: c, packaging: 0, label: 0 })]);
  }

  // Courier rates from May, so every June to October delivery has a fee.
  const acc = (await api.get('/couriers')).body.couriers.find((c) => c.name === 'Accurate');
  for (const [gov, fee, ret] of [['cairo', 75, 40], ['giza', 75, 40], ['alexandria', 120, 45], ['damietta', 120, 45]]) {
    const r = await api.put(`/couriers/${acc.id}/rates`, { gov, effective_from: '2026-05-01', delivery_fee: fee, return_fee: ret });
    if (r.status !== 200) throw new Error(`rate ${gov} ${r.status}`);
  }

  // Orders, one day at a time.
  const GOVS = [['Cairo', 0.45], ['Giza', 0.3], ['Alexandria', 0.17], ['Damietta', 0.08]];
  const NAMES = ['Omar Hassan', 'Youssef Adel', 'Karim Mostafa', 'Ahmed Samir', 'Mohamed Tarek', 'Ali Fathy', 'Hassan Nabil', 'Mahmoud Ezz'];
  const ids = [];
  let num = 1001;
  for (let day = RANGE.from; day <= RANGE.to; day = addDays(day, 1)) {
    const month = day.slice(5, 7);
    const k = month === '08' ? Math.floor(rand() * 2) : 1 + Math.floor(rand() * 3);
    for (let j = 0; j < k; j++) {
      const at = new Date(`${day}T${String(8 + Math.floor(rand() * 13)).padStart(2, '0')}:${String(Math.floor(rand() * 60)).padStart(2, '0')}:00+02:00`);
      const g = (() => { let x = rand(); for (const gv of GOVS) { if ((x -= gv[1]) <= 0) return gv; } return GOVS[0]; })();
      const [h, title, color, price] = pick(SINGLES); const sz = pick(['S', 'M', 'L']);
      const qty = rand() < 0.2 ? 2 : 1;
      const id = `ds:order:${num}`;
      const subtotal = price * qty;
      const code = rand() < 0.15 ? 'WELCOME10' : null;
      const discounts = code ? Math.round(subtotal * 0.1) : 0;
      const shipping = subtotal - discounts >= 150000 ? 0 : (g[0] === 'Cairo' || g[0] === 'Giza' ? 10500 : 13500);
      const cancelled = rand() < 0.05;
      const returned = !cancelled && day < '2026-10-01' && rand() < 0.08;
      const items = [{ id: `ds:li:${num}`, order_id: id, product_id: `ds:${h}`, variant_id: `ds:${h}:${sz}`, title, variant_title: `${color} / ${sz}`, sku: null, quantity: qty, price, discount: 0, refunded_quantity: returned ? qty : 0, properties: null }];
      const refunded = returned ? price * qty : 0;
      const name = pick(NAMES);
      await saveOrder({
        order: { id, name: `#${num}`, created_at: at.toISOString(), local_date: day, financial_status: cancelled ? 'voided' : returned ? 'partially_refunded' : 'paid',
          fulfillment_status: cancelled ? 'unfulfilled' : 'fulfilled', cancelled_at: cancelled ? at.toISOString() : null, cancel_reason: cancelled ? 'customer' : null,
          test: false, subtotal, discounts, shipping, tax: 0, total: subtotal - discounts + shipping, refunded, discount_codes: code ? [code] : [],
          customer_id: `ds:cust:${name}`, customer_name: name, governorate: g[0], city: g[0], payment_method: rand() < 0.3 ? 'InstaPay' : 'Cash on Delivery (COD)', tags: [] },
        items,
        customer: { id: `ds:cust:${name}`, name, email: null, phone: '01000000000', governorate: g[0], city: g[0] },
      }, 'sample');
      const shippedAt = cancelled ? null : new Date(at.getTime() + (6 + rand() * 30) * 3600_000);
      const deliveredAt = shippedAt ? new Date(shippedAt.getTime() + (g[0] === 'Cairo' || g[0] === 'Giza' ? 2 : 3) * 86400_000) : null;
      await db.query('update orders set fulfilled_at = $2, delivered_at = $3, tracking_company = $4, tracking_number = $5, details_synced_at = now() where id = $1',
        [id, shippedAt?.toISOString() || null, deliveredAt?.toISOString() || null, shippedAt ? 'Accurate' : null, shippedAt ? `ACC${num}` : null]);
      ids.push(id); num++;
    }
  }
  await classifyOrders(ids);

  // Accounts and categories by name.
  const lk = await api.get('/lookups');
  const bank = lk.body.accounts.find((a) => a.kind === 'bank') || lk.body.accounts[0];
  const cats = (await db.rows('select id, name, pnl_type from categories')).map((c) => c);
  const cat = (re) => cats.find((c) => re.test(c.name));
  const rent = cat(/rent/i), salary = cat(/salar/i), ads = cat(/ads/i), shoot = cat(/photo/i), pack = cat(/packaging/i), courier = cat(/courier/i), other = cat(/other/i);
  const tx = async (body) => { const r = await api.post('/transactions', body); if (r.status >= 400) throw new Error(`tx ${r.status} ${JSON.stringify(r.body)}`); };
  for (const m of ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10']) {
    await tx({ kind: 'expense', date: `${m}-05`, amount: 3000, description: 'Office rent', category_id: rent.id, account_id: bank.id });
    await tx({ kind: 'expense', date: `${m}-08`, amount: 4000, description: 'Team salaries', category_id: salary.id, account_id: bank.id });
    await tx({ kind: 'expense', date: `${m}-12`, amount: 5000, description: 'Meta ads', category_id: ads.id, account_id: bank.id });
    await tx({ kind: 'expense', date: `${m}-20`, amount: 2500, description: 'Mailer boxes', category_id: pack.id, account_id: bank.id });
    await tx({ kind: 'expense', date: `${m}-25`, amount: 1800, description: 'Courier monthly account', category_id: courier.id, account_id: bank.id });
    await tx({ kind: 'income', date: `${m}-15`, amount: 800, description: 'Sold old fabric', category_id: other.id, account_id: bank.id });
  }
  await tx({ kind: 'expense', date: '2026-08-14', amount: 15000, description: 'Summer photo shoot', category_id: shoot.id, account_id: bank.id });

  // Two production rounds, received (each writes product costs).
  for (const [ordered, received, pid, name] of [['2026-06-02', '2026-06-18', 'ds:black', 'June round'], ['2026-09-01', '2026-09-16', 'ds:pink', 'September round']]) {
    const b = await api.post('/batches', { name, ordered_at: ordered, outputs: [{ product_id: pid, planned: 100 }],
      costs: [{ label: 'Fabric', supplier: 'Fabric Shop', amount: 9000 }, { label: 'Sewing', supplier: 'Workshop', amount: 3000 }, { label: 'Labels', amount: 2000 }] });
    if (b.status >= 400) throw new Error(`batch ${b.status}`);
    const rc = await api.post(`/batches/${b.body.id}/receive`, { received_at: received, outputs: [{ product_id: pid, good: 98, before: 0 }] });
    if (rc.status >= 400) throw new Error(`receive ${rc.status}`);
  }
  // June is closed (the Month close check and closed list are part of the payload).
  const lock = await api.post('/locks', { month: '2026-06' });
  if (lock.status >= 400) throw new Error(`lock ${lock.status}`);
  return { orders: ids.length };
}
