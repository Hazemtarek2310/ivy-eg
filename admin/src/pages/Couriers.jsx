// Couriers & rates: each courier's price per governorate (dated, with history), its return fee and cash-collection %,
// the governorate texts that match nothing, and shipping profit for a date range (spec C3-C4). Money comes back in
// piastres; amounts typed here are EGP. A missing price is shown as "not set", never as 0.
import { useRef, useState } from 'react';
import { useApi, post, patch, put, money, num, fmtDate, today, qs, usePref, toEgp } from '../lib.js';
import { Card, Stat, Btn, Badge, Banner, Loading, ErrorBox, Field, Input, Select, Table, Modal, RangePicker, resolveRange, toneOf, useToast, useSession } from '../ui.jsx';

const REASON = {
  no_gov: 'governorate not matched',
  no_rate: 'no price set for this courier and governorate',
  no_courier: 'no courier in use that day',
  no_shipping_paid: 'shipping paid not recorded',
};
const OUTCOME = { delivered: 'Delivered', returned: 'Returned', lost: 'Lost' };
const NEXT_SYNC = 'Order money updates on the next sync.';

const egp = (p) => (p == null ? <span className="faint">not set</span> : money(p, { cents: true }));
const profitText = (p) => (p < 0 ? `loss ${money(p, { cents: true })}` : money(p, { cents: true, sign: true }));
const ProfitCell = ({ p }) => <span className={p < 0 ? 'bad' : p > 0 ? 'good' : undefined}>{profitText(p)}</span>;
/** Typed EGP: blank = null (not set), a number, or NaN when it is not a valid amount. */
const typedEgp = (text) => {
  const t = String(text ?? '').replace(/[,\s]/g, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n : NaN;
};
const rowFor = (g, courierId) => g.per_courier?.[courierId] ?? { delivery_fee: null, return_fee: null, history: [] };

export default function Couriers() {
  const { can } = useSession();
  const write = can('settings:manage');
  const toast = useToast();
  const { data, error, loading, reload } = useApi('/couriers');
  const [version, setVersion] = useState(0); // bumped when a change can move the shipping profit numbers
  const [note, setNote] = useState('');
  const [modal, setModal] = useState(null); // { kind: 'courier', courier? } or { kind: 'rate', courier, gov }
  const changed = (msg = '') => { reload(); setVersion((x) => x + 1); if (msg) setNote(msg); };
  const close = () => setModal(null);

  if (loading && !data) return <Card title="Couriers & rates"><Loading rows={4} /></Card>;
  if (error && !data) return <Card title="Couriers & rates"><ErrorBox error={error} onRetry={reload} /></Card>;
  return (
    <>
      <ErrorBox error={error} onRetry={reload} />
      {note && <div style={{ marginBottom: 12 }}><Banner tone="info">{note}</Banner></div>}
      {data && (
        <>
          <CouriersCard data={data} write={write} onAdd={() => setModal({ kind: 'courier' })} onEdit={(c) => setModal({ kind: 'courier', courier: c })} />
          <RatesCard data={data} write={write} onChange={(courier, gov) => setModal({ kind: 'rate', courier, gov })} />
          <UnmatchedCard data={data} write={write} onSaved={() => changed(NEXT_SYNC)} />
          <ProfitCard version={version} />
        </>
      )}
      {modal?.kind === 'courier' && <CourierModal courier={modal.courier} use={data?.in_use || []} onClose={close} onSaved={(msg) => { close(); changed(msg); toast('Saved'); }} />}
      {modal?.kind === 'rate' && <RateModal courier={modal.courier} gov={modal.gov} rates={data.rates} onClose={close} onSaved={(status) => { close(); changed(); toast(status?.error ? status.error : 'Price saved', status?.error ? 'bad' : 'ok'); }} />}
    </>
  );
}

// ---------- Couriers ----------
function CouriersCard({ data, write, onAdd, onEdit }) {
  return (
    <Card title="Couriers" sub="Each courier has its own prices, return fees and the day it started being used." actions={write && <Btn size="sm" icon="plus" onClick={onAdd}>Add courier</Btn>}>
      <div className="grid g3">
        {data.couriers.map((c) => {
          const latest = data.in_use.filter((u) => u.courier_id === c.id).sort((a, b) => b.from_date.localeCompare(a.from_date))[0];
          return (
            <div key={c.id} className="courier-card" style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, display: 'grid', gap: 6 }}>
              <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                <strong style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{c.name}</strong>
                {!c.active && <Badge>paused</Badge>}
              </div>
              <div className="faint" style={{ fontSize: 13 }}>Cash collection: {c.cod_fee_pct ? `${c.cod_fee_pct}% of the cash collected` : 'no fee'}</div>
              <div className="faint" style={{ fontSize: 13 }}>In use from: {latest ? fmtDate(latest.from_date) : 'not in use yet'}</div>
              {write && <div><Btn size="sm" onClick={() => onEdit(c)}>Edit {c.name}</Btn></div>}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function CourierModal({ courier, use, onClose, onSaved }) {
  const [f, setF] = useState({ name: courier?.name || '', cod: courier ? String(courier.cod_fee_pct) : '', active: courier ? courier.active : true, from: today() });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const cod = typedEgp(f.cod); // a percentage here, not EGP; blank counts as 0
  async function save(e) {
    e.preventDefault();
    setErr('');
    if (!f.name.trim()) return setErr('Type the courier name.');
    if (Number.isNaN(cod) || (cod ?? 0) > 20) return setErr('The cash-collection fee must be a percentage between 0 and 20.');
    setBusy(true);
    try {
      const pct = cod ?? 0;
      if (courier) await patch(`/couriers/${courier.id}`, { name: f.name.trim(), cod_fee_pct: pct, active: f.active });
      else await post('/couriers', { name: f.name.trim(), cod_fee_pct: pct });
      onSaved(courier && pct !== Number(courier.cod_fee_pct) ? NEXT_SYNC : '');
    } catch (x) { setErr(x.message); setBusy(false); }
  }
  async function setInUse() {
    setErr('');
    try {
      await post(`/couriers/${courier.id}/in-use`, { from_date: f.from });
      onSaved(NEXT_SYNC);
    } catch (x) { setErr(x.message); }
  }
  const latest = courier && use.filter((u) => u.courier_id === courier.id).sort((a, b) => b.from_date.localeCompare(a.from_date))[0];
  return (
    <Modal title={courier ? `Edit ${courier.name}` : 'Add a courier'} onClose={onClose}>
      <form className="form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        {err && <Banner tone="bad">{err}</Banner>}
        <Field label="Name"><Input required value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} /></Field>
        <Field label="Cash-collection fee (%)" hint="Taken on the cash the courier collects, if the contract has one. Example: 1">
          <Input inputMode="decimal" value={f.cod} onChange={(e) => setF((x) => ({ ...x, cod: e.target.value }))} />
        </Field>
        {courier && (
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={f.active} onChange={(e) => setF((x) => ({ ...x, active: e.target.checked }))} />
            <span>Active (its prices can be used)</span>
          </label>
        )}
        <div className="row end" style={{ gap: 8 }}>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
        </div>
      </form>
      {courier && (
        <div style={{ marginTop: 18, borderTop: '1px solid var(--border)', paddingTop: 14, display: 'grid', gap: 10 }}>
          <strong>In use from</strong>
          <p className="faint" style={{ margin: 0, fontSize: 13 }}>
            The courier an order is handed to is the one in use on that day, when no statement or Bosta parcel says otherwise.
            Currently: {latest ? `from ${fmtDate(latest.from_date)}` : 'not in use yet'}.
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Input type="date" aria-label="In use from" value={f.from} onChange={(e) => setF((x) => ({ ...x, from: e.target.value }))} style={{ width: 'auto' }} />
            <Btn onClick={setInUse}>Use {courier.name} from this day</Btn>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------- Prices by governorate ----------
function RatesCard({ data, write, onChange }) {
  const cs = data.couriers;
  return (
    <Card title="Prices by governorate" sub="The prices in force today. Customers pay: the most common shipping charge on that governorate's orders in the last 60 days.">
      <div className="table-wrap">
        <table className="t">
          <thead>
            <tr>
              <th>Governorate</th>
              <th className="r">Customers pay</th>
              {cs.map((c) => [<th key={`${c.id}-d`} className="r">{c.name} delivery</th>, <th key={`${c.id}-r`} className="r">{c.name} return</th>])}
            </tr>
          </thead>
          <tbody>
            {data.rates.map((g) => {
              const cp = data.customers_pay[g.gov];
              return (
                <tr key={g.gov}>
                  <td><div>{g.en}</div>{g.ar && <div className="faint" dir="rtl">{g.ar}</div>}</td>
                  <td className="r num">{cp == null ? <span className="faint">—</span> : money(cp, { cents: true })}</td>
                  {cs.map((c) => {
                    const d = rowFor(g, c.id).delivery_fee;
                    const loss = d != null && cp != null && d > cp;
                    return [
                      <td key={`${c.id}-d`} className="r num">
                        {egp(d)}
                        {loss && <div style={{ marginTop: 4 }}><Badge tone="bad" title="The courier costs more than customers pay for shipping here">loss {money(-(d - cp), { cents: true, sign: true })}</Badge></div>}
                        {write && <div style={{ marginTop: 4 }}><button type="button" className="btn sm ghost" onClick={() => onChange(c, g.gov)} aria-label={`Change ${c.name} price for ${g.en}`}>Change</button></div>}
                      </td>,
                      <td key={`${c.id}-r`} className="r num">{egp(rowFor(g, c.id).return_fee)}</td>,
                    ];
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!write && <p className="faint" style={{ margin: '10px 0 0', fontSize: 13 }}>Only owners and users who can manage settings change prices.</p>}
    </Card>
  );
}

function RateModal({ courier, gov, rates, onClose, onSaved }) {
  const g = rates.find((x) => x.gov === gov);
  const cur = rowFor(g, courier.id);
  const [f, setF] = useState({ delivery: toEgp(cur.delivery_fee), ret: toEgp(cur.return_fee), from: today() });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function save(e) {
    e.preventDefault();
    setErr('');
    // Only the prices that were changed are sent: the server keeps the others (a blank return fee clears it to "not set").
    const body = { gov, effective_from: f.from };
    if (f.delivery !== toEgp(cur.delivery_fee)) {
      const d = typedEgp(f.delivery);
      if (d == null || Number.isNaN(d)) return setErr('Type the delivery fee in EGP.');
      body.delivery_fee = d;
    }
    if (f.ret !== toEgp(cur.return_fee)) {
      const r = typedEgp(f.ret);
      if (Number.isNaN(r)) return setErr('Type the return fee in EGP, or leave it empty if it is not known yet.');
      body.return_fee = r;
    }
    setBusy(true);
    try { onSaved((await put(`/couriers/${courier.id}/rates`, body)).status); } catch (x) { setErr(x.message); setBusy(false); }
  }
  return (
    <Modal title={`${courier.name} · ${g.en}`} onClose={onClose}>
      <form className="form" onSubmit={save} style={{ display: 'grid', gap: 12 }}>
        {err && <Banner tone="bad">{err}</Banner>}
        <p className="faint" style={{ margin: 0, fontSize: 13 }}>
          Price now: delivery {egp(cur.delivery_fee)}, return {egp(cur.return_fee)}.
          Orders handed to the courier on or after the day you choose use the new price; earlier orders keep the old one.
        </p>
        <Field label="Delivery fee (EGP)"><Input inputMode="decimal" value={f.delivery} onChange={(e) => setF((x) => ({ ...x, delivery: e.target.value }))} /></Field>
        <Field label="Return fee (EGP)" hint="What the courier charges when a parcel comes back. Leave empty if it is not known yet; returned orders then show as fee unknown.">
          <Input inputMode="decimal" value={f.ret} onChange={(e) => setF((x) => ({ ...x, ret: e.target.value }))} />
        </Field>
        <Field label="From which day?" hint="Default is today. Earlier days keep their old price.">
          <Input type="date" required value={f.from} onChange={(e) => setF((x) => ({ ...x, from: e.target.value }))} />
        </Field>
        <div className="row end" style={{ gap: 8 }}>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save price'}</Btn>
        </div>
      </form>
      {cur.history?.length > 0 && (
        <div style={{ marginTop: 18, borderTop: '1px solid var(--border)', paddingTop: 14 }}>
          <strong style={{ fontSize: 14 }}>Earlier prices</strong>
          <div className="table-wrap" style={{ marginTop: 8 }}>
            <table className="t">
              <thead><tr><th>From</th><th className="r">Delivery</th><th className="r">Return</th></tr></thead>
              <tbody>{cur.history.map((h) => (
                <tr key={h.effective_from}><td>{fmtDate(h.effective_from)}</td><td className="r num">{egp(h.delivery_fee)}</td><td className="r num">{egp(h.return_fee)}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ---------- Unmatched governorates ----------
function UnmatchedCard({ data, write, onSaved }) {
  const toast = useToast();
  const [pick, setPick] = useState({});
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  async function assign(text) {
    setErr('');
    if (!pick[text]) return setErr(`Choose the governorate for "${text}" first.`);
    setBusy(text);
    try {
      await post('/governorate-aliases', { text, gov: pick[text] });
      toast('Governorate saved');
      onSaved();
    } catch (x) { setErr(x.message); } finally { setBusy(''); }
  }
  const options = data.rates.map((g) => ({ value: g.gov, label: g.ar ? `${g.en} · ${g.ar}` : g.en }));
  return (
    <Card title="Unmatched governorates" sub="Order text that matches no governorate. Those orders have no fee until you say which governorate it is.">
      {err && <div style={{ marginBottom: 10 }}><Banner tone="bad">{err}</Banner></div>}
      {!data.unmatched.length ? <p className="faint" style={{ margin: 0 }}>Every order's governorate is matched.</p> : (
        <div style={{ display: 'grid', gap: 10 }}>
          {data.unmatched.map((u) => (
            <div key={u.governorate} className="row" style={{ gap: 10, flexWrap: 'wrap', borderBottom: '1px solid var(--border)', paddingBottom: 10 }}>
              <span style={{ minWidth: 160, overflowWrap: 'anywhere' }}>“{u.governorate}”</span>
              <span className="faint">{num(u.orders)} order{u.orders === 1 ? '' : 's'}</span>
              {write && (
                <>
                  <Select placeholder="This is…" options={options} value={pick[u.governorate] || ''} onChange={(e) => setPick((x) => ({ ...x, [u.governorate]: e.target.value }))} aria-label={`Governorate for ${u.governorate}`} />
                  <Btn size="sm" disabled={!!busy} onClick={() => assign(u.governorate)}>{busy === u.governorate ? 'Saving…' : 'Save'}</Btn>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// ---------- Shipping profit ----------
function ProfitCard({ version }) {
  const [range, setRange] = usePref('couriers-range', { preset: 'month' });
  const r = resolveRange(range);
  const { data, error, loading, reload } = useApi(`/couriers/shipping-profit${qs(r)}`, [version]);
  const ordersRef = useRef(null);
  const t = data?.totals;
  return (
    <Card title="Shipping profit" sub={`${fmtDate(r.from)} – ${fmtDate(r.to)}. Shipping the customer paid, minus what the courier charged.`} actions={<RangePicker value={range} onChange={setRange} />}>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={3} />}
      {data && (
        <>
          <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
            <Stat label="Delivered" value={num(t.delivered)} foot={`${num(t.returned)} returned · ${num(data.lost)} lost · ${num(data.with_courier)} still with the courier`} />
            <Stat label="Shipping paid" value={money(t.paid, { cents: true })} />
            <Stat label="Courier cost" value={money(t.cost, { cents: true })} />
            <Stat label="Shipping profit" tone={toneOf(t.profit)} value={profitText(t.profit)} foot={t.profit < 0 ? 'loss' : t.profit > 0 ? 'profit' : null} />
            <Stat label="Fee unknown" value={num(t.unknown_orders)} foot={t.unknown_orders ? `${money(t.unknown_paid, { cents: true })} paid by customers · not counted` : 'every order has a fee'} />
          </div>
          {t.unknown_orders > 0 && (
            <div style={{ marginTop: 12 }}>
              <Banner tone="warn">
                {num(t.unknown_orders)} order{t.unknown_orders === 1 ? '' : 's'} not included: fee unknown.{' '}
                <button type="button" className="btn sm ghost" style={{ textDecoration: 'underline' }} onClick={() => ordersRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>See them below</button>
              </Banner>
            </div>
          )}

          <h3 style={{ margin: '18px 0 8px', fontSize: 14 }}>By governorate</h3>
          <Table
            rowKey={(g) => g.gov}
            rows={data.by_gov}
            empty="No delivered or returned orders in this range"
            columns={[
              { key: 'en', label: 'Governorate', render: (g) => g.en },
              { key: 'orders', label: 'Orders', align: 'r' },
              { key: 'avg_paid', label: 'Average paid', align: 'r', render: (g) => (g.avg_paid == null ? '—' : money(g.avg_paid, { cents: true })) },
              { key: 'avg_cost', label: 'Average cost', align: 'r', render: (g) => (g.avg_cost == null ? '—' : money(g.avg_cost, { cents: true })) },
              { key: 'profit', label: 'Profit', align: 'r', render: (g) => <ProfitCell p={g.profit} /> },
            ]}
          />

          <div ref={ordersRef} style={{ marginTop: 18 }}>
            <h3 style={{ margin: '0 0 8px', fontSize: 14 }}>Orders, worst first</h3>
            <Table
              rowKey={(o) => o.id}
              rows={data.orders}
              empty="No orders in this range"
              columns={[
                { key: 'name', label: 'Order', render: (o) => <><strong>{o.name}</strong> <span className="faint">{fmtDate(o.local_date)}</span></> },
                { key: 'gov', label: 'Governorate', render: (o) => o.gov || '—' },
                { key: 'courier', label: 'Courier', render: (o) => o.courier || '—' },
                { key: 'outcome', label: 'Outcome', render: (o) => OUTCOME[o.outcome] || o.outcome },
                { key: 'paid', label: 'Paid', align: 'r', render: (o) => (o.unknown ? '—' : money(o.paid, { cents: true })) },
                { key: 'cost', label: 'Courier cost', align: 'r', render: (o) => (o.unknown ? <span className="faint">fee unknown</span> : money(o.cost, { cents: true })) },
                { key: 'profit', label: 'Shipping profit', align: 'r', render: (o) => (o.unknown ? <span className="faint">not counted: {REASON[o.reason] || 'fee unknown'}</span> : <ProfitCell p={o.profit} />) },
              ]}
            />
          </div>

          <h3 style={{ margin: '18px 0 4px', fontSize: 14 }}>Still with the courier</h3>
          <p className="faint" style={{ margin: '0 0 8px', fontSize: 13 }}>Handed over, not delivered or returned yet. No profit is counted until they are.</p>
          <Table
            rowKey={(w) => w.id}
            rows={data.waiting}
            empty="Nothing with the courier in this range"
            columns={[
              { key: 'name', label: 'Order', render: (w) => <strong>{w.name}</strong> },
              { key: 'handed_over', label: 'Handed over', render: (w) => fmtDate(w.handed_over) },
              { key: 'gov', label: 'Governorate', render: (w) => w.gov || '—' },
              { key: 'courier', label: 'Courier', render: (w) => w.courier || '—' },
            ]}
          />

          <h3 style={{ margin: '18px 0 4px', fontSize: 14 }}>Overcharges</h3>
          <p className="faint" style={{ margin: '0 0 8px', fontSize: 13 }}>The courier's statement charged more than the agreed price, by over 1.00 EGP.</p>
          <Table
            rowKey={(o) => o.order.id}
            rows={data.overcharged}
            empty="No overcharges in this range"
            columns={[
              { key: 'name', label: 'Order', render: (o) => o.order.name },
              { key: 'date', label: 'Date', render: (o) => fmtDate(o.order.local_date) },
              { key: 'gov', label: 'Governorate', render: (o) => o.order.gov || '—' },
              { key: 'charged', label: 'Charged', align: 'r', render: (o) => money(o.charged, { cents: true }) },
              { key: 'agreed', label: 'Agreed', align: 'r', render: (o) => money(o.agreed, { cents: true }) },
              { key: 'over', label: 'Over by', align: 'r', render: (o) => money(o.charged - o.agreed, { cents: true }), sort: (o) => o.charged - o.agreed },
            ]}
          />
        </>
      )}
    </Card>
  );
}
