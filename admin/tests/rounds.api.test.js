// Production rounds: migration 016 (cost lines, outputs, cost source) and the data it carries over from old batches.
// The migration section drives the migration files directly on a raw in-memory PGlite, so the old shape can be
// seeded between 015 and 016. Statement splitting matches server/db.js migrate().
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import os from 'node:os';

const here = path.dirname(fileURLToPath(import.meta.url));
const migDir = path.join(here, '..', 'server', 'migrations');
const ALL = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();

async function applyFiles(pg, files) {
  for (const file of files) {
    const sql = fs.readFileSync(path.join(migDir, file), 'utf8');
    for (const stmt of sql.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean)) await pg.query(stmt);
  }
}

// Raw database at migration 015, with one old-shape batch seeded.
async function oldShapeDb({ status = 'received', quantity = 100, unit_cost = 15000 } = {}) {
  const pg = new PGlite();
  await pg.waitReady;
  const before016 = ALL.filter((f) => f < '016');
  assert.equal(before016.at(-1), '015_courier_parcels.sql');
  await applyFiles(pg, before016);
  await pg.query("insert into products(id, title) values ('p1', 'Tee Black')");
  const ins = await pg.query(
    `insert into batches(supplier, product_id, quantity, unit_cost, ordered_at, status)
     values ('Factory A', 'p1', $1, $2, '2026-03-01', $3) returning id`,
    [quantity, unit_cost, status],
  );
  return { pg, batchId: ins.rows[0].id };
}

async function apply016(pg) {
  await applyFiles(pg, ALL.filter((f) => f.startsWith('016')));
}

describe('migration 016: production rounds', () => {
  test('migration turns an old batch into a round', async () => {
    const { pg, batchId } = await oldShapeDb();
    await apply016(pg);

    const costs = (await pg.query('select * from batch_costs where batch_id = $1', [batchId])).rows;
    assert.equal(costs.length, 1);
    assert.equal(Number(costs[0].amount), 1500000);
    assert.equal(costs[0].label, 'Factory');
    assert.equal(costs[0].supplier, 'Factory A');
    assert.equal(costs[0].product_id, null);

    const outs = (await pg.query('select * from batch_outputs where batch_id = $1', [batchId])).rows;
    assert.equal(outs.length, 1);
    assert.equal(outs[0].product_id, 'p1');
    assert.equal(outs[0].planned, 100);
    assert.equal(outs[0].good, 100);

    const b = (await pg.query('select name, legacy from batches where id = $1', [batchId])).rows[0];
    assert.equal(b.legacy, true);
    assert.equal(b.name, 'Factory A · 2026-03-01');

    const batchCosts = (await pg.query("select * from product_costs where source = 'batch'")).rows;
    assert.equal(batchCosts.length, 0);
  });

  test('a non-received old batch gets legacy=false and good null', async () => {
    const { pg, batchId } = await oldShapeDb({ status: 'in_production' });
    await apply016(pg);

    const b = (await pg.query('select legacy from batches where id = $1', [batchId])).rows[0];
    assert.equal(b.legacy, false);
    const out = (await pg.query('select planned, good from batch_outputs where batch_id = $1', [batchId])).rows[0];
    assert.equal(out.planned, 100);
    assert.equal(out.good, null);
  });

  test('a product_costs row from Shopify before 016 ends with source shopify', async () => {
    const pg = new PGlite();
    await pg.waitReady;
    await applyFiles(pg, ALL.filter((f) => f < '016'));
    await pg.query("insert into products(id, title) values ('p1', 'Tee Black')");
    await pg.query(
      "insert into product_costs(product_id, effective_from, unit_cost, note) values ('p1', '2026-04-01', 5000, 'From Shopify cost per item')",
    );
    await apply016(pg);

    const row = (await pg.query("select source from product_costs where product_id = 'p1'")).rows[0];
    assert.equal(row.source, 'shopify');
  });

  test('same product and day: different sources allowed, same source rejected', async () => {
    const pg = new PGlite();
    await pg.waitReady;
    await applyFiles(pg, ALL.filter((f) => f < '016'));
    await pg.query("insert into products(id, title) values ('p1', 'Tee Black')");
    await apply016(pg);

    await pg.query("insert into product_costs(product_id, effective_from, unit_cost, source) values ('p1', '2026-04-01', 5000, 'manual')");
    await pg.query("insert into product_costs(product_id, effective_from, unit_cost, source) values ('p1', '2026-04-01', 6000, 'shopify')");
    await assert.rejects(
      pg.query("insert into product_costs(product_id, effective_from, unit_cost, source) values ('p1', '2026-04-01', 7000, 'manual')"),
      /product_costs_day_source|duplicate key/,
    );
  });
});

// ---------------- Rounds API: real Express app, real SQL, in-memory Postgres ----------------
// One database for the whole file, so each scenario uses its own products (tag-black / tag-white).
// The month-close test is last: closing December locks every later December change.
describe('rounds API', () => {
  let server, base, owner, db, costAt, bank, prodCat, pnlSnapshot;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ivy-rounds-test-'));
  const EGP = (x) => Math.round(x * 100);

  function client() {
    let cookie = '';
    const call = async (method, url, body) => {
      const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', 'X-IVY-Admin': '1', ...(cookie ? { Cookie: cookie } : {}) }, body: body == null ? undefined : JSON.stringify(body) });
      const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u) };
  }

  before(async () => {
    process.env.DATA_DIR = tmp;
    process.env.ADMIN_EMAIL = 'owner@test.local';
    process.env.ADMIN_PASSWORD = 'owner-password-123';
    db = (await import('../server/db.js')).db;
    await (await import('../server/db.js')).connect({ memory: true });
    const app = await import('../server/app.js');
    await app.bootstrap({ log: () => {} });
    server = app.createApp().listen(0);
    base = `http://127.0.0.1:${server.address().port}/api`;
    ({ costAt } = await import('../server/money.js'));
    owner = client();
    assert.equal((await owner.post('/auth/login', { email: 'owner@test.local', password: 'owner-password-123' })).status, 200);
    bank = (await owner.get('/accounts')).body.accounts.find((a) => a.kind === 'bank').id;
    prodCat = (await owner.get('/categories')).body.categories.find((c) => c.pnl_type === 'inventory').id;
  });
  after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

  // Seeds a product (and optionally one variant with stock) directly; the rest goes through the API.
  async function seedProduct(id, title, variants = []) {
    await db.query("insert into products(id, title, status, source) values ($1,$2,'active','manual')", [id, title]);
    for (const [vid, inv] of variants) await db.query("insert into variants(id, product_id, title, price, inventory, source) values ($1,$2,'Default',80000,$3,'manual')", [vid, id, inv]);
  }
  async function pair(tag, { blackVariants = [], manual } = {}) {
    await seedProduct(`${tag}-black`, `${tag} Black boxer`, blackVariants);
    await seedProduct(`${tag}-white`, `${tag} White boxer`);
    if (manual) assert.equal((await owner.post(`/products/${tag}-black/costs`, { effective_from: manual.date, unit_cost: manual.unit })).status, 200);
  }
  const restLines = [
    { label: 'Fabric', supplier: 'Fabric Shop', amount: '38000.00' },
    { label: 'Straps & elastic', amount: '9000.00' },
    { label: 'Sewing', amount: '10000.00' },
    { label: 'Labels & tags', amount: '2520.00' },
  ];
  const restaurant = (tag) => [...restLines, { label: 'Black dye extra', amount: '1480.00', product_id: `${tag}-black` }];
  const round = async (name, outputs, costs, extra = {}) => {
    const r = await owner.post('/batches', { name, status: 'in_production', outputs, costs, ...extra });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.id;
  };
  const getRound = async (id) => (await owner.get('/batches')).body.batches.find((b) => b.id === id);
  const receive = (id, received_at, outputs, extra = {}) => owner.post(`/batches/${id}/receive`, { received_at, outputs, ...extra });
  const rowsOf = async (pid, from = null) => (await db.query(
    "select effective_from::text as d, unit_cost, source, batch_id from product_costs where product_id = $1 and ($2::text is null or effective_from >= $2::date) order by effective_from, source",
    [pid, from])).rows.map((r) => ({ ...r, unit_cost: Number(r.unit_cost) }));
  const batchRows = async (pid) => (await rowsOf(pid)).filter((r) => r.source === 'batch');
  const outputOf = (r, pid) => r.outputs.find((o) => o.product_id === pid);

  test('create round with lines and outputs, receive → cost rows 12321 / 12000 on 2026-12-15', async () => {
    await pair('a', { manual: { date: '2026-11-01', unit: '110.00' } });
    const id = await round('Restock Dec 2026', [{ product_id: 'a-black', planned: 300 }, { product_id: 'a-white', planned: 200 }], restaurant('a'));
    const preview = await owner.get(`/batches/${id}/receive-preview`);
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.find((x) => x.product_id === 'a-black').old_cost, 11000);
    const r = await receive(id, '2026-12-15', [{ product_id: 'a-black', good: 296, before: 40 }, { product_id: 'a-white', good: 200, before: 0 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const black = r.body.rows.find((x) => x.product_id === 'a-black');
    assert.equal(black.round_cost, 12500); assert.equal(black.old, 11000); assert.equal(black.new_avg, 12321);
    assert.equal(r.body.rows.find((x) => x.product_id === 'a-white').new_avg, 12000);
    assert.deepEqual((await batchRows('a-black')).map((x) => [x.d, x.unit_cost]), [['2026-12-15', 12321]]);
    assert.deepEqual((await batchRows('a-white')).map((x) => [x.d, x.unit_cost]), [['2026-12-15', 12000]]);
    const g = await getRound(id);
    assert.equal(g.status, 'received'); assert.equal(g.total_cost, 6100000);
    assert.deepEqual(g.cost_range, [12000, 12500]);
    assert.equal(g.costs.length, 5);
  });

  test('dry receive writes nothing', async () => {
    await pair('dry');
    const id = await round('Dry', [{ product_id: 'dry-black', planned: 300 }, { product_id: 'dry-white', planned: 200 }], restaurant('dry'));
    const dry = await receive(id, '2026-12-15', [{ product_id: 'dry-black', good: 296, before: 40 }, { product_id: 'dry-white', good: 200, before: 0 }], { dry: true });
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    assert.equal(dry.body.rows.length, 2);
    assert.equal(dry.body.rows.find((x) => x.product_id === 'dry-black').round_cost, 12500);
    assert.deepEqual(dry.body.problems, []);
    assert.equal((await getRound(id)).status, 'in_production');
    assert.deepEqual(await batchRows('dry-black'), []);
    assert.deepEqual((await db.query('select round_cost from batch_outputs where batch_id = $1', [id])).rows.map((x) => x.round_cost), [null, null]);
    // a dry run with a problem reports it and does not refuse
    const bad = await receive(id, '2026-12-15', [{ product_id: 'dry-black', good: 0, before: 0 }, { product_id: 'dry-white', good: 200, before: 0 }], { dry: true });
    assert.equal(bad.status, 200);
    assert.deepEqual(bad.body.rows, []);
    assert.equal(bad.body.problems.length, 1);
    assert.ok(bad.body.problems[0].includes('dry-black'));
    // and the real receive still works afterwards
    assert.equal((await receive(id, '2026-12-15', [{ product_id: 'dry-black', good: 296, before: 40 }, { product_id: 'dry-white', good: 200, before: 0 }])).status, 200);
  });

  test('before is what the owner sends, not the prefill', async () => {
    await pair('pre', { blackVariants: [['pre-black:s', 336]], manual: { date: '2026-11-01', unit: '110.00' } });
    await db.query("insert into variants(id, product_id, title, price, inventory, source) values ('pre-white:s', 'pre-white', 'Default', 80000, -3, 'manual')");
    const id = await round('Prefill', [{ product_id: 'pre-black', planned: 300 }, { product_id: 'pre-white', planned: 200 }], restaurant('pre'));
    const preview = (await owner.get(`/batches/${id}/receive-preview`)).body;
    assert.equal(preview.find((x) => x.product_id === 'pre-black').prefill_before, 336);
    assert.equal(preview.find((x) => x.product_id === 'pre-white').prefill_before, 0);
    const r = await receive(id, '2026-12-15', [{ product_id: 'pre-black', good: 296, before: 40 }, { product_id: 'pre-white', good: 200, before: -5 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.rows.find((x) => x.product_id === 'pre-black').new_avg, 12321);
    assert.equal(r.body.rows.find((x) => x.product_id === 'pre-white').new_avg, 12000);
    assert.equal((await db.query('select before_qty from batch_outputs where batch_id = $1 and product_id = $2', [id, 'pre-white'])).rows[0].before_qty, 0);
  });

  test('late cost line recomputes', async () => {
    await pair('late', { manual: { date: '2026-11-01', unit: '110.00' } });
    const id = await round('Late transport', [{ product_id: 'late-black', planned: 300 }, { product_id: 'late-white', planned: 200 }], restaurant('late'));
    assert.equal((await receive(id, '2026-12-15', [{ product_id: 'late-black', good: 296, before: 40 }, { product_id: 'late-white', good: 200, before: 0 }])).status, 200);
    const cur = (await getRound(id)).costs.map((c) => ({ id: c.id, label: c.label, supplier: c.supplier, amount: c.amount / 100, product_id: c.product_id }));
    const p = await owner.patch(`/batches/${id}`, { costs: [...cur, { label: 'Transport', amount: '4960.00' }] });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal((await getRound(id)).total_cost, 6100000 + 496000);
    assert.deepEqual((await batchRows('late-black')).map((x) => [x.d, x.unit_cost]), [['2026-12-15', 13202]]);
    assert.deepEqual((await batchRows('late-white')).map((x) => [x.d, x.unit_cost]), [['2026-12-15', 13000]]);
  });

  test('editing an earlier round moves a later round\'s average, and a manual cost between them', async () => {
    await pair('ed');
    const a = await round('Round A', [{ product_id: 'ed-black', planned: 100 }], [{ label: 'Fabric', amount: '10000.00' }]);
    const b = await round('Round B', [{ product_id: 'ed-black', planned: 100 }], [{ label: 'Fabric', amount: '15000.00' }]);
    assert.equal((await receive(a, '2026-12-01', [{ product_id: 'ed-black', good: 100, before: 0 }])).status, 200);
    const rb = await receive(b, '2026-12-15', [{ product_id: 'ed-black', good: 100, before: 100 }]);
    assert.equal(rb.body.rows[0].old, 10000); assert.equal(rb.body.rows[0].new_avg, 12500);
    const lineA = (await getRound(a)).costs[0];
    assert.equal((await owner.patch(`/batches/${a}`, { costs: [{ id: lineA.id, label: 'Fabric', amount: '20000.00' }] })).status, 200);
    assert.deepEqual((await batchRows('ed-black')).map((x) => [x.d, x.unit_cost]), [['2026-12-01', 20000], ['2026-12-15', 17500]]);
    // a manual cost dated between the two rounds becomes the "old" of the later one
    assert.equal((await owner.post('/products/ed-black/costs', { effective_from: '2026-12-05', unit_cost: '300.00' })).status, 200);
    assert.deepEqual((await batchRows('ed-black')).map((x) => [x.d, x.unit_cost]), [['2026-12-01', 20000], ['2026-12-15', 22500]]);
  });

  test('unreceive removes the batch rows and restores averages', async () => {
    await pair('un');
    const a = await round('Un A', [{ product_id: 'un-black', planned: 100 }], [{ label: 'Fabric', amount: '10000.00' }]);
    const b = await round('Un B', [{ product_id: 'un-black', planned: 100 }], [{ label: 'Fabric', amount: '15000.00' }]);
    await receive(a, '2026-12-01', [{ product_id: 'un-black', good: 100, before: 0 }]);
    await receive(b, '2026-12-15', [{ product_id: 'un-black', good: 100, before: 100 }]);
    assert.equal((await owner.post(`/batches/${b}/unreceive`, {})).status, 200);
    assert.equal((await getRound(b)).status, 'in_production');
    assert.deepEqual((await rowsOf('un-black')).map((x) => [x.d, x.source]), [['2026-12-01', 'batch']]);
    assert.equal((await db.query('select new_avg from batch_outputs where batch_id = $1', [b])).rows[0].new_avg, null);
    assert.equal(costAt((await rowsOf('un-black')).map((x) => ({ ...x, effective_from: x.d })), '2026-12-20'), 10000);
  });

  test('output product removed (product_id null) is skipped', async () => {
    await pair('rm');
    const id = await round('Removed product', [{ product_id: 'rm-black', planned: 100 }, { product_id: 'rm-white', planned: 200 }], [{ label: 'Fabric', amount: '30000.00' }]);
    await db.query("delete from products where id = 'rm-white'");
    const g = await getRound(id);
    const gone = g.outputs.find((o) => o.product_id === null);
    assert.ok(gone); assert.equal(gone.title, null);
    const r = await receive(id, '2026-12-15', [{ product_id: 'rm-black', good: 100, before: 0 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.rows.length, 1);
    assert.equal(r.body.rows[0].round_cost, 30000); // the shared 3,000.00 divides over the remaining 100 good pieces only
  });

  test('part-paid round keeps its full cost, and a payment on a line sets the round', async () => {
    await pair('pay');
    const id = await round('Part paid', [{ product_id: 'pay-black', planned: 300 }, { product_id: 'pay-white', planned: 200 }], restaurant('pay'));
    const fabric = (await getRound(id)).costs.find((c) => c.label === 'Fabric');
    const other = await round('Other round', [{ product_id: 'pay-white', planned: 1 }], [{ label: 'Other', amount: '1.00' }]);
    const wrong = await owner.post('/transactions', { kind: 'expense', date: '2026-12-05', amount: '100.00', category_id: prodCat, account_id: bank, batch_id: other, batch_cost_id: fabric.id });
    assert.equal(wrong.status, 400, JSON.stringify(wrong.body));
    assert.match(wrong.body.error, /belongs to/);
    const pay = await owner.post('/transactions', { kind: 'expense', date: '2026-12-05', amount: '10000.00', category_id: prodCat, account_id: bank, description: 'Fabric part payment', batch_cost_id: fabric.id });
    assert.equal(pay.status, 200, JSON.stringify(pay.body));
    assert.equal(pay.body.batch_id, id);
    const g = await getRound(id);
    const line = g.costs.find((c) => c.id === fabric.id);
    assert.equal(line.paid, 1000000); assert.equal(line.owed, 2800000);
    assert.equal(g.total_cost, 6100000);
    assert.equal(g.paid, 1000000);
  });

  test('payments are not in P&L: inventory category, P&L unchanged', async () => {
    const range = '?from=2026-12-01&to=2026-12-31';
    const before = (await owner.get(`/reports/pnl${range}`)).body.pnl;
    await pair('pl');
    const id = await round('P&L check', [{ product_id: 'pl-black', planned: 10 }], [{ label: 'Fabric', amount: '500.00' }]);
    const line = (await getRound(id)).costs[0];
    assert.equal((await owner.post('/transactions', { kind: 'expense', date: '2026-12-06', amount: '500.00', category_id: prodCat, account_id: bank, batch_cost_id: line.id })).status, 200);
    const after = (await owner.get(`/reports/pnl${range}`)).body.pnl;
    assert.deepEqual(after, before);
  });

  test('owed per supplier sums lines across rounds', async () => {
    await pair('sup');
    const x = await round('Sup X', [{ product_id: 'sup-black', planned: 10 }], [{ label: 'Fabric', supplier: 'S11 Fabric', amount: '10000.00' }]);
    await round('Sup Y', [{ product_id: 'sup-black', planned: 10 }], [{ label: 'Fabric', supplier: 'S11 Fabric', amount: '5000.00' }]);
    const line = (await getRound(x)).costs[0];
    assert.equal((await owner.post('/transactions', { kind: 'expense', date: '2026-12-06', amount: '2000.00', category_id: prodCat, account_id: bank, batch_cost_id: line.id })).status, 200);
    const list = (await owner.get('/batches')).body;
    const s = list.suppliers.find((x2) => x2.supplier === 'S11 Fabric');
    assert.equal(s.owed, 1300000); assert.equal(s.total, 1500000); assert.equal(s.lines, 2);
  });

  test('same-day manual and batch: batch wins; manual still listed', async () => {
    await pair('sd', { manual: { date: '2026-12-01', unit: '90.00' } });
    const id = await round('Same day', [{ product_id: 'sd-black', planned: 100 }], [{ label: 'Fabric', amount: '12000.00' }]);
    await receive(id, '2026-12-01', [{ product_id: 'sd-black', good: 100, before: 0 }]);
    const hist = await rowsOf('sd-black');
    assert.deepEqual(hist.map((x) => x.source).sort(), ['batch', 'manual']); // both listed
    assert.equal(costAt(hist.map((x) => ({ ...x, effective_from: x.d })), '2026-12-05'), 12000);
    // created_at decides between manual and shopify on the same day: the newer one wins
    assert.equal(costAt([
      { effective_from: '2026-12-01', unit_cost: 1, source: 'manual', created_at: '2026-01-01T00:00:00Z' },
      { effective_from: '2026-12-01', unit_cost: 2, source: 'shopify', created_at: '2026-02-01T00:00:00Z' },
    ], '2026-12-02'), 2);
  });

  test('legacy received round writes no cost rows until use-for-cost', async () => {
    await seedProduct('leg-black', 'Legacy black');
    const ins = await db.query("insert into batches(supplier, product_id, quantity, unit_cost, received_at, status, legacy, name) values ('Old Factory', 'leg-black', 100, 10000, '2026-10-01', 'received', true, 'Old run') returning id");
    const id = ins.rows[0].id;
    await db.query("insert into batch_costs(batch_id, label, supplier, amount, product_id, sort) values ($1, 'Factory', 'Old Factory', 1000000, null, 0)", [id]);
    await db.query("insert into batch_outputs(batch_id, product_id, planned, good) values ($1, 'leg-black', 100, 100)", [id]);
    const g = await getRound(id);
    assert.equal(g.legacy, true); assert.equal(g.status, 'received');
    assert.deepEqual(await batchRows('leg-black'), []);
    const r = await owner.post(`/batches/${id}/use-for-cost`, { outputs: [{ product_id: 'leg-black', before: 0 }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.rows[0].round_cost, 10000);
    assert.equal((await getRound(id)).legacy, false);
    assert.deepEqual((await batchRows('leg-black')).map((x) => x.unit_cost), [10000]);
  });

  test('use-for-cost dry run on a legacy round returns the cost and writes nothing', async () => {
    await seedProduct('ufc-black', 'Use-for-cost black');
    const ins = await db.query("insert into batches(supplier, product_id, quantity, unit_cost, received_at, status, legacy, name) values ('Old Factory', 'ufc-black', 100, 10000, '2026-10-02', 'received', true, 'Old run dry') returning id");
    const id = ins.rows[0].id;
    await db.query("insert into batch_costs(batch_id, label, supplier, amount, product_id, sort) values ($1, 'Factory', 'Old Factory', 1000000, null, 0)", [id]);
    await db.query("insert into batch_outputs(batch_id, product_id, planned, good) values ($1, 'ufc-black', 100, 100)", [id]);
    const r = await owner.post(`/batches/${id}/use-for-cost`, { outputs: [{ product_id: 'ufc-black', before: 0 }], dry: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.rows[0].round_cost, 10000);
    assert.deepEqual(r.body.problems, []);
    assert.equal((await getRound(id)).legacy, true);
    assert.deepEqual(await batchRows('ufc-black'), []);
  });

  test('use-for-cost dry run with a cost line on a product with no good pieces returns the problem and writes nothing', async () => {
    await seedProduct('ufp-black', 'Use-for-cost problem black');
    await seedProduct('ufp-white', 'Use-for-cost problem white');
    const ins = await db.query("insert into batches(supplier, product_id, quantity, unit_cost, received_at, status, legacy, name) values ('Old Factory', 'ufp-black', 100, 10000, '2026-10-03', 'received', true, 'Old run problem') returning id");
    const id = ins.rows[0].id;
    await db.query("insert into batch_costs(batch_id, label, supplier, amount, product_id, sort) values ($1, 'Factory', 'Old Factory', 1000000, null, 0), ($1, 'Black dye', null, 50000, 'ufp-white', 1)", [id]);
    await db.query("insert into batch_outputs(batch_id, product_id, planned, good) values ($1, 'ufp-black', 100, 100), ($1, 'ufp-white', 50, 0)", [id]);
    const r = await owner.post(`/batches/${id}/use-for-cost`, { outputs: [{ product_id: 'ufp-black', before: 0 }, { product_id: 'ufp-white', before: 0 }], dry: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.rows, []);
    assert.ok(r.body.problems.length > 0);
    assert.equal((await getRound(id)).legacy, true);
    assert.deepEqual(await batchRows('ufp-black'), []);
    assert.deepEqual(await batchRows('ufp-white'), []);
  });

  test('old-style POST (supplier, product, quantity, unit cost) makes one line and one output', async () => {
    await seedProduct('old-black', 'Old black');
    const r = await owner.post('/batches', { supplier: 'Old Shop', product_id: 'old-black', quantity: 50, unit_cost: '100.00', status: 'ordered', ordered_at: '2026-11-20' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const g = await getRound(r.body.id);
    assert.equal(g.outputs.length, 1); assert.equal(g.outputs[0].planned, 50); assert.equal(g.outputs[0].title, 'Old black');
    assert.equal(g.costs.length, 1); assert.equal(g.costs[0].amount, 500000); assert.equal(g.costs[0].label, 'Factory');
  });

  test('a received round cannot be deleted, cancelled, or received again', async () => {
    await pair('ref');
    const id = await round('Refused', [{ product_id: 'ref-black', planned: 10 }], [{ label: 'Fabric', amount: '100.00' }]);
    await receive(id, '2026-12-15', [{ product_id: 'ref-black', good: 10, before: 0 }]);
    const del = await owner.del(`/batches/${id}`);
    assert.equal(del.status, 400); assert.match(del.body.error, /Un-receive it first/);
    const cancel = await owner.patch(`/batches/${id}`, { status: 'cancelled' });
    assert.equal(cancel.status, 400); assert.match(cancel.body.error, /Un-receive it first/);
    const again = await receive(id, '2026-12-15', [{ product_id: 'ref-black', good: 10, before: 0 }]);
    assert.equal(again.status, 400);
    // the old edit form (quantity, unit cost) is refused, not saved without effect
    const old = await owner.patch(`/batches/${id}`, { unit_cost: '5.00', expected_at: '2026-12-20' });
    assert.equal(old.status, 400); assert.match(old.body.error, /cost lines/);
    assert.equal((await getRound(id)).total_cost, 10000);
  });

  test('two rounds received the same day for one product are one step (A5)', async () => {
    await pair('sm', { manual: { date: '2026-11-01', unit: '110.00' } });
    const x = await round('Same day X', [{ product_id: 'sm-black', planned: 100 }], [{ label: 'Fabric', amount: '12000.00' }]);
    const y = await round('Same day Y', [{ product_id: 'sm-black', planned: 50 }], [{ label: 'Fabric', amount: '6500.00' }]);
    assert.ok(x < y, 'X is the lower id');
    assert.equal((await receive(x, '2026-12-15', [{ product_id: 'sm-black', good: 100, before: 40 }])).status, 200);
    const ry = await receive(y, '2026-12-15', [{ product_id: 'sm-black', good: 50, before: 0 }]);
    assert.equal(ry.status, 200, JSON.stringify(ry.body));
    // one batch row for the day: the lower round's "before" (40) and both rounds' pieces (100 @ 12000, 50 @ 13000)
    assert.deepEqual((await batchRows('sm-black')).map((x2) => [x2.d, x2.unit_cost]), [['2026-12-15', 12053]]);
    assert.equal((await getRound(y)).outputs[0].new_avg, 12053);
  });

  test('prefill is the sum of max(0, stock) over tracked variants (A4)', async () => {
    await seedProduct('pf-black', 'Prefill black', [['pf-black:a', 10], ['pf-black:b', -4]]);
    const id = await round('Prefill two sizes', [{ product_id: 'pf-black', planned: 10 }], [{ label: 'Fabric', amount: '100.00' }]);
    const pv = (await owner.get(`/batches/${id}/receive-preview`)).body[0];
    assert.equal(pv.prefill_before, 10);
    assert.equal(pv.stock_now, 6);
  });

  test('a round needs a name (A1); the old one-line form keeps its fallback name', async () => {
    await seedProduct('nm-black', 'Name black');
    const no = await owner.post('/batches', { status: 'ordered', outputs: [{ product_id: 'nm-black', planned: 5 }], costs: [] });
    assert.equal(no.status, 400); assert.match(no.body.error, /Give the round a name/);
    const old = await owner.post('/batches', { supplier: 'Name Shop', product_id: 'nm-black', quantity: 5, unit_cost: '10.00' });
    assert.equal(old.status, 200, JSON.stringify(old.body));
    assert.match(old.body.name, /^Name Shop · \d{4}-\d{2}-\d{2}$/);
    // (a) product but no supplier and no name: refused, no fallback
    const noSupplier = await owner.post('/batches', { product_id: 'nm-black', quantity: 5, unit_cost: '10.00' });
    assert.equal(noSupplier.status, 400); assert.match(noSupplier.body.error, /Give the round a name/);
    // (b) supplier but no product and no name, old form: fallback name
    const supplierOnly = await owner.post('/batches', { supplier: 'Only Shop', quantity: 5, unit_cost: '10.00' });
    assert.equal(supplierOnly.status, 200, JSON.stringify(supplierOnly.body));
    assert.match(supplierOnly.body.name, /^Only Shop · \d{4}-\d{2}-\d{2}$/);
  });

  test('staff cannot set or receive costs through a round (costs:write), and the round is unchanged', async () => {
    const created = await owner.post('/users', { email: 'staffrec@test.local', name: 'Staff receiver', role: 'staff', partner_id: null });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const staff = client();
    assert.equal((await staff.post('/auth/login', { email: 'staffrec@test.local', password: created.body.temporary_password })).status, 200);
    await pair('stf', { manual: { date: '2026-11-01', unit: '110.00' } });
    const id = await round('Staff receive', [{ product_id: 'stf-black', planned: 10 }], [{ label: 'Fabric', amount: '100.00' }]);
    const body = { outputs: [{ product_id: 'stf-black', good: 10, before: 0 }] };
    const dry = await staff.post(`/batches/${id}/receive`, { ...body, dry: true });
    assert.equal(dry.status, 403, JSON.stringify(dry.body));
    assert.equal((await staff.post(`/batches/${id}/receive`, body)).status, 403);
    assert.equal((await staff.post(`/batches/${id}/unreceive`, {})).status, 403);
    assert.equal((await staff.post(`/batches/${id}/use-for-cost`, body)).status, 403);
    assert.equal((await getRound(id)).status, 'in_production');
    // Cost lines through POST and PATCH are refused; renaming a round is not.
    const withCost = await staff.post('/batches', { name: 'Staff cost', status: 'in_production', outputs: [{ product_id: 'stf-black', planned: 5 }], costs: [{ label: 'Fabric', amount: '100.00' }] });
    assert.equal(withCost.status, 403, JSON.stringify(withCost.body));
    assert.match(withCost.body.error, /Your role cannot/);
    assert.equal((await staff.patch(`/batches/${id}`, { costs: [{ label: 'Fabric', amount: '999.00' }] })).status, 403);
    const named = await staff.post('/batches', { name: 'Staff plain', status: 'in_production', outputs: [{ product_id: 'stf-black', planned: 5 }] });
    assert.equal(named.status, 200, JSON.stringify(named.body));
    assert.equal((await staff.patch(`/batches/${named.body.id}`, { name: 'Staff plain renamed' })).status, 200);
    assert.equal((await staff.patch(`/batches/${named.body.id}`, { costs: [] })).status, 403, 'an empty costs list still sets costs');
  });

  test('clearing the round of a payment also clears its cost line', async () => {
    await pair('clr');
    const id = await round('Clear', [{ product_id: 'clr-black', planned: 10 }], [{ label: 'Fabric', amount: '100.00' }]);
    const line = (await getRound(id)).costs[0];
    const pay = await owner.post('/transactions', { kind: 'expense', date: '2026-12-06', amount: '10.00', category_id: prodCat, account_id: bank, batch_cost_id: line.id });
    assert.equal(pay.status, 200, JSON.stringify(pay.body));
    const cleared = await owner.patch(`/transactions/${pay.body.id}`, { batch_id: null });
    assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
    assert.equal(cleared.body.batch_id, null);
    assert.equal(cleared.body.batch_cost_id, null);
    assert.equal((await getRound(id)).costs[0].paid, 0);
  });

  test('R11: one line takes a round payment with no line; two lines keep it at round level (R8)', async () => {
    await pair('unl');
    // one line: the payment is the line's
    const one = await round('Unlinked one line', [{ product_id: 'unl-black', planned: 10 }], [{ label: 'Fabric', supplier: 'Unlinked Shop', amount: '1000.00' }]);
    assert.equal((await owner.post('/transactions', { kind: 'expense', date: '2026-12-06', amount: '300.00', category_id: prodCat, account_id: bank, batch_id: one })).status, 200);
    let g = await getRound(one);
    assert.equal(g.costs[0].paid, 30000); assert.equal(g.costs[0].owed, 70000);
    assert.equal(g.unlinked_paid, 0); assert.equal(g.paid, 30000); assert.equal(g.owed, 70000);
    assert.equal((await owner.get('/batches')).body.suppliers.find((x2) => x2.supplier === 'Unlinked Shop').owed, 70000);
    assert.equal((await owner.post('/transactions', { kind: 'expense', date: '2026-12-06', amount: '900.00', category_id: prodCat, account_id: bank, batch_id: one })).status, 200);
    g = await getRound(one);
    assert.equal(g.costs[0].owed, 0); assert.equal(g.costs[0].overpaid, 20000); assert.equal(g.owed, 0); assert.equal(g.overpaid, 20000);
    // two lines: the lines are unchanged, the payment is unlinked at round level and reduces the round's owed
    const two = await round('Unlinked two lines', [{ product_id: 'unl-black', planned: 10 }],
      [{ label: 'Fabric', supplier: 'Two Lines Shop', amount: '1000.00' }, { label: 'Sewing', amount: '500.00' }]);
    assert.equal((await owner.post('/transactions', { kind: 'expense', date: '2026-12-06', amount: '300.00', category_id: prodCat, account_id: bank, batch_id: two })).status, 200);
    g = await getRound(two);
    assert.deepEqual(g.costs.map((c) => [c.paid, c.owed]), [[0, 100000], [0, 50000]]);
    assert.equal(g.unlinked_paid, 30000); assert.equal(g.paid, 30000); assert.equal(g.owed, 120000);
    assert.equal((await owner.get('/batches')).body.suppliers.find((x2) => x2.supplier === 'Two Lines Shop').owed, 100000);
  });

  test('one pack order costs 36642 in the P&L, the order list and a creator\'s totals (spec B)', async () => {
    const { setSetting } = await import('../server/settings.js');
    await setSetting('cost_packs_from_pieces_from', '2026-12-01'); // explicit: never today's date
    await db.query("insert into products(id, title, status, source) values ('cs-black','Cs Black boxer','active','manual'), ('cs-white','Cs White boxer','active','manual'), ('cs-pack','Build Your Own Pack (3 Pack)','active','manual')");
    await db.query("insert into variants(id, product_id, title, price, source) values ('cs-black:m','cs-black','Black / M',80000,'manual'), ('cs-white:m','cs-white','White / M',80000,'manual'), ('cs-pack:d','cs-pack','Default Title',90000,'manual')");
    await db.query("insert into product_costs(product_id, effective_from, unit_cost, source) values ('cs-black','2026-11-01',12321,'manual'), ('cs-white','2026-11-01',12000,'manual'), ('cs-pack','2026-11-01',30000,'manual')");
    const inf = (await db.query("insert into influencers(name) values ('Cs Creator') returning id")).rows[0].id;
    await db.query("insert into orders(id, name, created_at, local_date, subtotal, total, source, purpose, influencer_id) values ('cs-o1', '#cs1', '2026-12-20T10:00:00Z', '2026-12-20', 90000, 90000, 'shopify', 'ugc', $1)", [inf]);
    await db.query("insert into order_items(id, order_id, product_id, variant_id, title, variant_title, quantity, price, refunded_quantity, properties) values ('cs-l1','cs-o1','cs-pack','cs-pack:d','Build Your Own Pack (3 Pack)', null, 1, 90000, 0, $1::jsonb)",
      [JSON.stringify({ 'Item 1': 'Cs Black boxer (Black / M)', 'Item 2': 'Cs Black boxer (Black / M)', 'Item 3': 'Cs White boxer (White / M)' })]);

    const pnl = (await owner.get('/reports/pnl?from=2026-12-20&to=2026-12-20')).body.pnl;
    assert.equal(pnl.gifts_product_cost, 36642);
    assert.equal(pnl.gifts_missing_units, 0);
    const line = (await owner.get('/orders?from=2026-12-20&to=2026-12-20')).body.orders.find((o) => o.id === 'cs-o1');
    assert.equal(line.cogs, 36642);
    assert.equal(line.cogs_missing, false);
    const creator = (await owner.get('/influencers')).body.influencers.find((i) => i.id === inf);
    assert.equal(creator.product_cost, 36642);
  });

  test('R6: importing Shopify costs recomputes the rounds from its date (the round average moves to 12440)', async () => {
    await pair('sh', { blackVariants: [['sh-black:d', null]], manual: { date: '2026-11-01', unit: '110.00' } });
    await db.query("update variants set shopify_cost = 12000 where id = 'sh-black:d'");
    const id = await round('Shopify import', [{ product_id: 'sh-black', planned: 300 }, { product_id: 'sh-white', planned: 200 }], restaurant('sh'));
    assert.equal((await receive(id, '2026-12-15', [{ product_id: 'sh-black', good: 296, before: 40 }, { product_id: 'sh-white', good: 200, before: 0 }])).status, 200);
    assert.deepEqual((await batchRows('sh-black')).map((x) => x.unit_cost), [12321]);
    const imp = await owner.post('/products/import-shopify-costs', { effective_from: '2026-11-15', product_ids: ['sh-black'] });
    assert.equal(imp.status, 200, JSON.stringify(imp.body));
    assert.equal(imp.body.imported, 1);
    assert.deepEqual((await batchRows('sh-black')).map((x) => x.unit_cost), [12440]);
    assert.equal((await getRound(id)).costs.length, 5);
    const out = (await db.query("select new_avg from batch_outputs where batch_id = $1 and product_id = 'sh-black'", [id])).rows[0];
    assert.equal(Number(out.new_avg), 12440);
  });

  test('a round with payments cannot be deleted; the payments are not unlinked', async () => {
    await pair('del', { manual: { date: '2026-11-01', unit: '110.00' } });
    const id = await round('Delete guard', [{ product_id: 'del-black', planned: 300 }], restaurant('del'));
    const fabric = (await getRound(id)).costs.find((c) => c.label === 'Fabric');
    const pay = await owner.post('/transactions', { kind: 'expense', date: '2026-12-05', amount: '1000.00', category_id: prodCat, account_id: bank, description: 'Fabric deposit', batch_cost_id: fabric.id });
    assert.equal(pay.status, 200, JSON.stringify(pay.body));
    const del = await owner.del(`/batches/${id}`);
    assert.equal(del.status, 409, JSON.stringify(del.body));
    assert.equal(del.body.error, 'This round has payments. Remove or move them first.');
    assert.ok(await getRound(id), 'the round is still there');
    const t = await db.one('select batch_id, batch_cost_id from transactions where id = $1', [pay.body.id]);
    assert.equal(t.batch_id, id, 'the payment is still linked to its round');
    assert.equal(t.batch_cost_id, fabric.id);
  });

  test('a round that affects a closed month cannot be deleted, and an unreceived round in a closed month neither', async () => {
    await pair('dcl', { manual: { date: '2026-11-01', unit: '110.00' } });
    const id = await round('Old closed', [{ product_id: 'dcl-black', planned: 10 }], [{ label: 'Fabric', amount: '100.00' }], { ordered_at: '2026-09-05' });
    await db.query("insert into period_locks(month) values ('2026-09') on conflict do nothing");
    try {
      const del = await owner.del(`/batches/${id}`);
      assert.equal(del.status, 409, JSON.stringify(del.body));
      assert.match(del.body.error, /September 2026/);
      assert.ok(await getRound(id));
    } finally {
      await db.query("delete from period_locks where month = '2026-09'");
    }
    assert.equal((await owner.del(`/batches/${id}`)).status, 200, 'open again: it can be deleted');
  });

  test('a receive dated in a closed month is refused even when every good count is 0, and nothing changes', async () => {
    await pair('rcl', { manual: { date: '2026-11-01', unit: '110.00' } });
    const id = await round('Closed receive', [{ product_id: 'rcl-black', planned: 10 }], [{ label: 'Fabric', amount: '100.00' }]);
    await db.query("insert into period_locks(month) values ('2026-09') on conflict do nothing");
    try {
      const r = await receive(id, '2026-09-20', [{ product_id: 'rcl-black', good: 0, before: 0 }]);
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.match(r.body.error, /September 2026/);
      assert.equal((await getRound(id)).status, 'in_production', 'the round stays as it was');
    } finally {
      await db.query("delete from period_locks where month = '2026-09'");
    }
  });

  test('CLOSED MONTH (keep last): an edit touching December is refused and nothing changes', async () => {
    await pair('cl', { manual: { date: '2026-11-01', unit: '110.00' } });
    const id = await round('Closed', [{ product_id: 'cl-black', planned: 300 }, { product_id: 'cl-white', planned: 200 }], restaurant('cl'));
    assert.equal((await receive(id, '2026-12-15', [{ product_id: 'cl-black', good: 296, before: 40 }, { product_id: 'cl-white', good: 200, before: 0 }])).status, 200);
    const close = await owner.post('/locks', { month: '2026-12' });
    assert.equal(close.status, 200, JSON.stringify(close.body));
    const snap = async () => (await db.query("select product_id, effective_from::text d, unit_cost, source from product_costs where product_id like 'cl-%' order by 1,2,4")).rows;
    const outSnap = async () => (await db.query('select product_id, round_cost, new_avg, good, before_qty from batch_outputs where batch_id = $1 order by 1', [id])).rows;
    const costSnap = async () => (await db.query('select id, label, amount, product_id from batch_costs where batch_id = $1 order by id', [id])).rows;
    const before = await snap();
    const outBefore = await outSnap(), costBefore = await costSnap();
    assert.ok(outBefore.some((x) => x.round_cost != null && x.new_avg != null), 'the round has receipt values to protect');
    const g = await getRound(id);
    const fabric = g.costs.find((c) => c.label === 'Fabric');
    const p = await owner.patch(`/batches/${id}`, { costs: g.costs.map((c) => ({ id: c.id, label: c.label, supplier: c.supplier, amount: c.id === fabric.id ? '40000.00' : c.amount / 100, product_id: c.product_id })) });
    assert.equal(p.status, 409, JSON.stringify(p.body));
    assert.match(p.body.error, /December 2026/);
    assert.deepEqual(await snap(), before);
    assert.deepEqual(await outSnap(), outBefore);
    assert.deepEqual(await costSnap(), costBefore);
    assert.equal((await getRound(id)).total_cost, 6100000);
  });
});
