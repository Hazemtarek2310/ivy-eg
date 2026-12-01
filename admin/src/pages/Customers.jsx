import { useMemo, useState } from 'react';
import { useApi, money, num, pct, fmtDate, navigate, notifyChanged, patch } from '../lib.js';
import { Card, Stat, Badge, Empty, Loading, ErrorBox, Field, Input, Textarea, Seg, Btn, Table, useToast, useSession } from '../ui.jsx';
import { HBars } from '../charts.jsx';

// Route: #/customers (list) or #/customers/<encodeURIComponent(key)> (detail). `sub` is the encoded key.
export default function Customers({ sub }) {
  return sub ? <CustomerDetail key={sub} customerKey={decodeKey(sub)} /> : <CustomerList />;
}

const decodeKey = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
const avgOrder = (c) => (c.orders ? Math.round(c.spent / c.orders) : 0);

const PAYMENT = { paid: ['good', 'Paid'], pending: ['warn', 'Pending'], refunded: ['bad', 'Refunded'], partially_refunded: ['bad', 'Partly refunded'], voided: ['', 'Voided'] };
const cap = (s) => (s ? String(s).replace(/_/g, ' ') : '—');
const payBadge = (s) => { const m = PAYMENT[s]; return <Badge tone={m ? m[0] : ''}>{m ? m[1] : cap(s)}</Badge>; };
const fulfilBadge = (s) => {
  if (s === 'fulfilled') return <Badge tone="good">Fulfilled</Badge>;
  if (s == null || s === 'unfulfilled') return <Badge tone="warn">Unfulfilled</Badge>;
  return <Badge>{cap(s)}</Badge>;
};

function CustomerList() {
  const { data, error, loading, reload } = useApi('/customers');
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');

  const customers = useMemo(() => data?.customers || [], [data]);
  const s = data?.summary;
  const riskCount = customers.filter((c) => c.risk).length;

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      if (filter === 'repeat' && !(c.orders > 1)) return false;
      if (filter === 'risk' && !c.risk) return false;
      if (filter === 'blocked' && !c.blocked) return false;
      if (!q) return true;
      return [c.name, c.governorate, c.city].some((x) => x && String(x).toLowerCase().includes(q));
    });
  }, [customers, filter, search]);

  const byGovernorate = useMemo(() => {
    const m = new Map();
    for (const c of customers) { const k = c.governorate || 'Unknown'; m.set(k, (m.get(k) || 0) + 1); }
    return [...m].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  }, [customers]);

  const columns = [
    { key: 'name', label: 'Customer', render: (c) => (
      <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <span>{c.name || 'Guest'}</span>
        {c.blocked && <Badge tone="bad">Blocked</Badge>}
        {c.has_note && <Badge title="This customer has a note">Note</Badge>}
        {(c.tags || []).map((t) => <Badge key={t}>{t}</Badge>)}
      </span>
    ) },
    { key: 'governorate', label: 'Governorate', render: (c) => <>{c.governorate || '—'}{c.city && String(c.city).trim().toLowerCase() !== String(c.governorate || '').trim().toLowerCase() && <span className="faint"> · {c.city}</span>}</> },
    { key: 'orders', label: 'Orders', align: 'r', render: (c) => num(c.orders) },
    { key: 'spent', label: 'Spent', align: 'r', render: (c) => money(c.spent) },
    { key: 'average', label: 'Average order', align: 'r', sort: avgOrder, render: (c) => money(avgOrder(c)) },
    { key: 'first_order', label: 'First order', render: (c) => fmtDate(c.first_order) },
    { key: 'last_order', label: 'Last order', render: (c) => fmtDate(c.last_order) },
    { key: 'risk', label: 'Risk', render: (c) => (c.risk
      ? <Badge tone="bad" title="Cancelled or returned 2+ times">COD risk</Badge>
      : <Badge tone="good">Low</Badge>) },
  ];

  return (
    <>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <div className="grid g4">{[0, 1, 2, 3].map((i) => <div key={i} className="card"><Loading rows={2} /></div>)}</div>}

      {data && (
        <>
          <div className="grid g4">
            <Stat label="Customers" value={num(s.total)} foot="All time" />
            <Stat label="Repeat customers" value={num(s.repeat)} foot={`${pct(s.repeat_rate, 0)} ordered more than once`} />
            <Stat label="Average lifetime value" value={money(s.avg_ltv)} foot="Spent per customer" title="Total spent, averaged over all customers" />
            <Stat label="COD risk" value={num(riskCount)} foot="Cancelled or returned 2+ times" />
          </div>

          <div className="grid g3" style={{ marginTop: 16 }}>
            <Card title="Customers" className="span2">
              {customers.length === 0 ? (
                <Empty title="No customers yet">Customers appear here after their first order.</Empty>
              ) : (
                <>
                  <div className="row" style={{ flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
                    <Field label="Search">
                      <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, governorate or city" style={{ minWidth: 240 }} />
                    </Field>
                    <Seg label="Filter customers" value={filter} onChange={setFilter} options={[
                      { value: 'all', label: 'All' },
                      { value: 'repeat', label: 'Repeat' },
                      { value: 'risk', label: 'COD risk' },
                      { value: 'blocked', label: 'Blocked' },
                    ]} />
                  </div>
                  <Table
                    columns={columns}
                    rows={rows}
                    onRowClick={(c) => navigate('customers', encodeURIComponent(c.id))}
                    empty="No customers match these filters"
                  />
                </>
              )}
            </Card>

            <Card title="Customers by governorate">
              <HBars rows={byGovernorate} format={(v) => num(v)} empty="No customers yet" />
            </Card>
          </div>
        </>
      )}
    </>
  );
}

function CustomerDetail({ customerKey }) {
  const { can } = useSession();
  const { data, error, loading, reload } = useApi(`/customers/${encodeURIComponent(customerKey)}`);
  const notFound = error?.status === 404;

  if (notFound) {
    return (
      <Card>
        <Empty title="Customer not found" action={<Btn onClick={() => navigate('customers')}>Back to customers</Btn>} />
      </Card>
    );
  }

  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <Btn onClick={() => navigate('customers')}>Back to customers</Btn>
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={6} />}
      {data && <CustomerBody d={data} can={can} onSaved={reload} />}
    </>
  );
}

function CustomerBody({ d, can, onSaved }) {
  const s = d.stats;
  const area = [d.city, d.governorate].filter(Boolean).join(', ');
  const refusedOrReturned = (s.returned_shipments || 0) + (s.refunded || 0);

  return (
    <>
      <Card
        title={d.name || 'Guest'}
        sub={area || undefined}
        actions={d.note?.blocked ? <Badge tone="bad">Blocked for cash on delivery</Badge> : null}
      >
        <dl className="kv">
          <dt>Phone</dt><dd>{d.phone ? <a href={`tel:${d.phone}`}>{d.phone}</a> : '—'}</dd>
          {d.whatsapp && <><dt>WhatsApp</dt><dd><a href={d.whatsapp} target="_blank" rel="noopener">Open chat</a></dd></>}
          <dt>Email</dt><dd>{d.email ? <a href={`mailto:${d.email}`}>{d.email}</a> : '—'}</dd>
        </dl>
      </Card>

      <div className="grid g3" style={{ marginTop: 16 }}>
        <Stat label="Orders" value={num(s.orders)} foot="Not test, excluded or cancelled" />
        <Stat label="Spent" value={money(s.spent)} foot="After refunds" />
        <Stat label="Average order" value={money(s.aov)} />
        <Stat label="Refused / returned" value={num(refusedOrReturned)} foot="Returned by courier or refunded" title="Returned shipments plus orders with a refund" />
        <Stat label="Cancelled" value={num(s.cancelled)} />
        <Stat label="Customer since" value={fmtDate(s.first_order)} foot={`Last order ${fmtDate(s.last_order)}`} />
      </div>

      <div className="grid g2" style={{ marginTop: 16 }}>
        {can('orders:write') ? (
          <NotesCard key={d.key} d={d} onSaved={onSaved} />
        ) : (
          <Card title="Notes">
            <p style={{ margin: 0 }}>{d.note?.note || 'No note.'}</p>
            {d.note?.tags?.length > 0 && <div className="row" style={{ marginTop: 10 }}>{d.note.tags.map((t) => <Badge key={t}>{t}</Badge>)}</div>}
          </Card>
        )}

        <Card title="What they buy" sub="units">
          <HBars
            rows={d.items.map((it, i) => ({ key: `${i}`, label: [it.title, it.variant_title].filter(Boolean).join(' · '), value: it.units }))}
            format={(v) => num(v)}
            empty="No items yet"
          />
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
      <Card title="Orders" sub={`${num(d.orders.length)} shown`}>
        <Table
          empty="No orders yet"
          onRowClick={(o) => navigate('orders', encodeURIComponent(o.id))}
          columns={[
            { key: 'name', label: 'Order', render: (o) => (
              <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <strong>{o.name}</strong>
                {o.test && <Badge tone="warn">test</Badge>}
              </span>
            ) },
            { key: 'local_date', label: 'Date', render: (o) => fmtDate(o.local_date) },
            { key: 'units', label: 'Items', align: 'r', render: (o) => num(o.units) },
            { key: 'total', label: 'Total', align: 'r', render: (o) => money(o.total) },
            { key: 'refunded', label: 'Refunded', align: 'r', render: (o) => (o.refunded ? money(o.refunded) : '—') },
            { key: 'financial_status', label: 'Payment', render: (o) => payBadge(o.financial_status) },
            { key: 'fulfillment_status', label: 'Fulfilment', render: (o) => fulfilBadge(o.fulfillment_status) },
            { key: 'status', label: 'Status', nosort: true, render: (o) => (o.cancelled_at
              ? <Badge tone="bad">Cancelled</Badge>
              : o.test ? <Badge tone="warn">Test</Badge> : <Badge tone="good">Active</Badge>) },
          ]}
          rows={d.orders}
        />
      </Card>
      </div>
    </>
  );
}

function NotesCard({ d, onSaved }) {
  const toast = useToast();
  const [note, setNote] = useState(d.note?.note || '');
  const [tags, setTags] = useState((d.note?.tags || []).join(', '));
  const [blocked, setBlocked] = useState(!!d.note?.blocked);
  const [saving, setSaving] = useState(false);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await patch(`/customers/${encodeURIComponent(d.key)}`, {
        note: note.trim(),
        tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
        blocked,
      });
      toast('Saved');
      onSaved();
      notifyChanged();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setSaving(false); }
  };

  return (
    <Card title="Notes">
      <form className="form" onSubmit={save}>
        <Field label="Note" full>
          <Textarea rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Field label="Tags" hint="Separate with commas, for example: wholesale, gift" full>
          <Input value={tags} onChange={(e) => setTags(e.target.value)} maxLength={300} />
        </Field>
        <Field label="Block for cash on delivery" hint="Blocked customers are flagged on their orders so you can ask for prepayment." full>
          <input type="checkbox" checked={blocked} onChange={(e) => setBlocked(e.target.checked)} style={{ width: 'auto' }} />
        </Field>
        <div className="row end"><Btn kind="primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn></div>
      </form>
    </Card>
  );
}
