// Production rounds: migration 016 (cost lines, outputs, cost source) and the data it carries over from old batches.
// The migration section drives the migration files directly on a raw in-memory PGlite, so the old shape can be
// seeded between 015 and 016. Statement splitting matches server/db.js migrate().
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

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
