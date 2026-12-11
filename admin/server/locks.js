// Month close. One place decides whether a date can still be changed; every write path calls it.
import { db } from './db.js';
import { HttpError } from './http.js';
import { monthOf } from './money.js';

const label = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export async function lockedMonths(q = db) {
  return new Set((await q.query('select month from period_locks')).rows.map((r) => r.month));
}

/** Throws 409 if any of the dates falls in a closed month. Null dates are ignored. */
export async function assertOpen(...dates) {
  return assertOpenIn(db, ...dates);
}

/** The same check through a given handle (a transaction client), so it sees that transaction's view. */
export async function assertOpenIn(q, ...dates) {
  const ds = dates.filter(Boolean);
  if (!ds.length) return;
  const locked = await lockedMonths(q);
  for (const d of ds) {
    const m = monthOf(d);
    if (locked.has(m)) throw new HttpError(409, `${label(m)} is closed. An owner must reopen it in Reports → Month close before changing anything dated in it.`);
  }
}

/**
 * For changes that apply from a date onwards (share plans, product costs): they would change the
 * figures of every closed month on or after that date.
 */
export async function assertNotBeforeClose(date, what) {
  if (!date) return;
  const locked = [...(await lockedMonths())].sort();
  const last = locked.filter((m) => m >= monthOf(date)).pop();
  if (last) throw new HttpError(409, `${what} from ${date} would change ${label(last)}, which is closed. Use a date after the last closed month, or reopen it first.`);
}
