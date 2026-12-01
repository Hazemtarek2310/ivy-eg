// Database layer. Postgres dialect everywhere.
// Local: embedded Postgres (PGlite) stored in admin/data/pg.
// Production: set DATABASE_URL (Neon / Supabase / any Postgres) and the same SQL runs on `pg`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = process.env.DATA_DIR || path.join(here, '..', 'data');

// Keep DATE as 'YYYY-MM-DD' strings and BIGINT as numbers (piastres stay far below 2^53).
const DATE = 1082, INT8 = 20, NUMERIC = 1700, TIMESTAMPTZ = 1184, TIMESTAMP = 1114;
const parsers = {
  [DATE]: (v) => v,
  [INT8]: (v) => Number(v),
  [NUMERIC]: (v) => Number(v),
  [TIMESTAMPTZ]: (v) => new Date(v).toISOString(),
  [TIMESTAMP]: (v) => v,
};

let impl;

export async function connect(opts = {}) {
  if (impl) return impl;
  const url = opts.url ?? process.env.DATABASE_URL;
  if (url) {
    const pg = (await import('pg')).default;
    for (const [oid, fn] of Object.entries(parsers)) pg.types.setTypeParser(Number(oid), fn);
    // Serverless (Vercel) runs many small instances: keep each one's pool tiny and let idle
    // connections go quickly. Use the database's pooled connection string there.
    const serverless = !!process.env.VERCEL;
    const pool = new pg.Pool({
      connectionString: url,
      max: serverless ? 3 : 5,
      idleTimeoutMillis: serverless ? 5_000 : 30_000,
      ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
    });
    impl = {
      kind: 'pg',
      query: (sql, params = []) => pool.query(sql, params),
      exec: (sql) => pool.query(sql),
      tx: async (fn) => {
        const c = await pool.connect();
        try { await c.query('begin'); const r = await fn({ query: (s, p = []) => c.query(s, p) }); await c.query('commit'); return r; }
        catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
      },
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = opts.memory ? undefined : path.join(DATA_DIR, 'pg');
    if (dir) fs.mkdirSync(DATA_DIR, { recursive: true });
    const db = dir ? new PGlite(dir, { parsers }) : new PGlite({ parsers });
    await db.waitReady;
    impl = {
      kind: 'pglite',
      query: (sql, params = []) => db.query(sql, params),
      exec: (sql) => db.exec(sql),
      tx: (fn) => db.transaction((t) => fn({ query: (s, p = []) => t.query(s, p) })),
      close: () => db.close(),
    };
  }
  // Several instances can start at the same moment: only one applies migrations at a time.
  await withLock('migrate', () => migrate(impl), { q: impl });
  return impl;
}

const LOCK_IDS = { migrate: 7310001, bootstrap: 7310002, 'job:sync': 7310003, 'job:recurring': 7310004, 'owner-recovery': 7310005 };

/**
 * Run fn while holding a Postgres advisory lock, so two server instances never do it at once.
 * wait=false: if another instance holds it, skip and return { skipped: true }.
 * The lock lives in its own transaction on its own connection; fn uses the normal pool.
 * PGlite is a single process, so there it simply runs fn.
 */
export async function withLock(name, fn, { wait = true, q = impl } = {}) {
  const id = LOCK_IDS[name];
  if (!id) throw new Error(`Unknown lock ${name}`);
  if (q.kind !== 'pg') return fn();
  let out;
  let skipped = false;
  await q.tx(async (t) => {
    if (wait) await t.query('select pg_advisory_xact_lock($1)', [id]);
    else if (!(await t.query('select pg_try_advisory_xact_lock($1) as ok', [id])).rows[0].ok) { skipped = true; return; }
    out = await fn();
  });
  return skipped ? { skipped: true } : out;
}

export function reset() { impl = undefined; }

async function migrate(db) {
  await db.exec('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
  const done = new Set((await db.query('select name from schema_migrations')).rows.map((r) => r.name));
  const dir = path.join(here, 'migrations');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    await db.tx(async (t) => {
      for (const stmt of sql.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean)) await t.query(stmt);
      await t.query('insert into schema_migrations(name) values ($1)', [file]);
    });
  }
}

export const db = {
  query: (...a) => impl.query(...a),
  rows: async (...a) => (await impl.query(...a)).rows,
  one: async (...a) => (await impl.query(...a)).rows[0],
  tx: (fn) => impl.tx(fn),
};
