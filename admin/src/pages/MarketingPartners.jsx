// IVY partners: creators with a discount code and a commission deal. Commission is only earned on orders that were
// delivered and paid; the statement PDF (with the IVY logo) lists only those orders.
import { useCallback, useState } from 'react';
import { useApi, patch, money, num, fmtDate, qs, toEgp, notifyChanged } from '../lib.js';
import { Card, Stat, Btn, Badge, Banner, Empty, Loading, ErrorBox, Field, Input, Table, PageActions, RangePicker, resolveRange, Modal, useToast, useSession, Sheet, usePrint } from '../ui.jsx';
import { ExpenseModal } from './Expenses.jsx';

const TAG = {
  placed: [null, 'Placed'],
  with_courier: ['info', 'With the courier'],
  delivered_unpaid: ['warn', 'Delivered, not paid yet'],
  earned: ['good', 'Delivered & paid'],
  returned: ['bad', 'Returned'],
  cancelled: [null, 'Cancelled'],
};
const Tag = ({ status }) => { const [tone, label] = TAG[status] || [null, status]; return <Badge tone={tone || ''}>{label}</Badge>; };
const pctOf = (bp) => (bp == null ? '—' : `${(bp / 100).toLocaleString('en-GB', { maximumFractionDigits: 2 })}%`);
const exact = (p) => money(p, { cents: true });
const period = (from, to) => `${fmtDate(from)} – ${fmtDate(to)}`;

export default function PartnersTab({ range, setRange }) {
  const { can } = useSession();
  const r = resolveRange(range);
  const { data, error, loading, reload } = useApi(`/partner-deals${qs(r)}`);
  const [open, setOpen] = useState(null); // partner whose statement is open
  const [editing, setEditing] = useState(null);
  const [paying, setPaying] = useState(null); // { partner, owed }
  const closeOpen = useCallback(() => setOpen(null), []);
  const closeEdit = useCallback(() => setEditing(null), []);
  const closePay = useCallback(() => setPaying(null), []);
  const list = data?.partners || [];
  const canWrite = can('marketing:write');
  const canPay = can('expenses:write');

  const sum = (f) => list.reduce((s, p) => s + f(p), 0);
  const columns = [
    { key: 'name', label: 'Partner', render: (p) => (
      <>
        <strong>{p.name}</strong>
        <div className="faint" style={{ fontSize: 12.5 }}>
          <span className="mono">{p.code}</span>{p.discount_bp != null && ` · ${pctOf(p.discount_bp)} off`} · {p.commission_bp ? `${pctOf(p.commission_bp)} commission` : 'no commission set'}
        </div>
      </>
    ) },
    { key: 'placed', label: 'Orders placed', align: 'r', sort: (p) => p.placed.orders, render: (p) => num(p.placed.orders) },
    { key: 'paid_orders', label: 'Delivered & paid', align: 'r', sort: (p) => p.earned.orders, render: (p) => num(p.earned.orders) },
    { key: 'customers', label: 'Customers', align: 'r', sort: (p) => p.earned.customers, render: (p) => <span title={`${p.placed.customers} placed, ${p.earned.customers} delivered & paid`}>{num(p.earned.customers)}</span> },
    { key: 'sales', label: 'Sales (paid)', align: 'r', sort: (p) => p.earned.sales, render: (p) => money(p.earned.sales) },
    { key: 'commission', label: 'Commission', align: 'r', sort: (p) => p.earned.commission, render: (p) => exact(p.earned.commission) },
    { key: 'possible', label: 'If all placed arrive', align: 'r', sort: (p) => p.placed.possible_commission, render: (p) => <span className="faint">{exact(p.placed.possible_commission)}</span> },
    { key: 'owed', label: 'Owed now', align: 'r', sort: (p) => p.balance.owed, render: (p) => <strong>{exact(p.balance.owed)}</strong> },
    { key: 'actions', label: 'Actions', nosort: true, render: (p) => (
      <span className="row" style={{ gap: 8, flexWrap: 'wrap' }} onClick={(e) => e.stopPropagation()}>
        <Btn size="sm" onClick={() => setOpen(p)}>Statement</Btn>
        {canWrite && <Btn size="sm" icon="edit" aria-label={`Edit the deal for ${p.name}`} onClick={() => setEditing(p)} />}
        {canPay && p.balance.owed > 0 && <Btn size="sm" onClick={() => setPaying({ partner: p, owed: p.balance.owed, categoryId: data.commission_category_id })}>Record payout</Btn>}
      </span>
    ) },
  ];

  return (
    <>
      <PageActions><RangePicker value={range} onChange={setRange} /></PageActions>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Card><Loading rows={4} /></Card>}
      {data && (list.length ? (
        <>
          <div className="grid g4">
            <Stat label="Sales delivered & paid" value={money(sum((p) => p.earned.sales))} foot={`${num(sum((p) => p.earned.orders))} orders from partner codes`} />
            <Stat label="Commission earned" value={exact(sum((p) => p.earned.commission))} title="On the delivered & paid orders of this period" />
            <Stat label="Still on the way" value={money(sum((p) => p.placed.sales - p.earned.sales))} foot="Placed, not delivered & paid yet" />
            <Stat label="Owed to partners now" value={exact(sum((p) => Math.max(0, p.balance.owed)))} title="Everything earned so far, minus approved payouts" />
          </div>
          <div style={{ marginTop: 16 }}>
            <Card title="IVY partners" sub="Orders placed with each partner's code in this period. Commission counts only once an order is delivered and paid. “Owed now” covers all periods.">
              <Table rows={list} columns={columns} onRowClick={(p) => setOpen(p)} />
            </Card>
          </div>
        </>
      ) : (
        <Card>
          <Empty title="No partners yet">
            Add the creator in Marketing → Influencers with their discount code, then set their commission here.
          </Empty>
        </Card>
      ))}
      {open && <StatementModal partner={open} range={r} canPay={canPay} onClose={closeOpen} onPay={(owed, categoryId) => { setPaying({ partner: open, owed, categoryId }); setOpen(null); }} />}
      {editing && <EditDealModal partner={editing} onClose={closeEdit} onSaved={() => { closeEdit(); reload(); }} />}
      {paying && <PayoutModal {...paying} onClose={closePay} onSaved={() => { reload(); notifyChanged(); }} />}
    </>
  );
}

function EditDealModal({ partner, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ code: partner.code || '', discount: partner.discount_bp == null ? '' : String(partner.discount_bp / 100), commission: String((partner.commission_bp || 0) / 100) });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: k === 'code' ? e.target.value.toUpperCase() : e.target.value }));
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await patch(`/influencers/${partner.id}`, { discount_code: f.code, discount_percent: f.discount, commission_percent: f.commission || '0' });
      toast('Deal saved');
      onSaved();
    } catch (err) {
      toast(err.message, 'bad');
      setBusy(false);
    }
  }
  return (
    <Modal title={`Deal with ${partner.name}`} onClose={onClose} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" type="submit" form="dealForm" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
    </>}>
      <form id="dealForm" className="form" onSubmit={submit}>
        <Field label="Discount code" hint="The code their followers type at checkout. It must exist in Shopify (Influencers → Create code in Shopify).">
          <Input required maxLength={40} autoComplete="off" value={f.code} onChange={set('code')} />
        </Field>
        <Field label="Code discount (%)" hint="What customers get off with the code. Shown on the statement; change the code itself in Shopify.">
          <Input type="number" min="0" max="100" step="0.5" inputMode="decimal" value={f.discount} onChange={set('discount')} />
        </Field>
        <Field label="Commission (%)" hint="What the partner earns on each delivered & paid order: products after the discount, without delivery, minus refunds.">
          <Input type="number" min="0" max="100" step="0.5" inputMode="decimal" required value={f.commission} onChange={set('commission')} />
        </Field>
        <Banner tone="info">Changing the commission changes it for all orders, past ones too, because the statement is worked out from the orders.</Banner>
      </form>
    </Modal>
  );
}

function StatementModal({ partner, range, canPay, onClose, onPay }) {
  const { data, error, loading, reload } = useApi(`/partner-deals/${partner.id}${qs(range)}`);
  const earned = (data?.rows || []).filter((x) => x.status === 'earned');
  const sheet = data && <StatementSheet d={data} rows={earned} />;
  const [print, portal] = usePrint(sheet);
  const file = data && `IVY statement - ${data.partner.name} - ${data.from} to ${data.to}`;
  return (
    <Modal wide title={`${partner.name}: statement`} onClose={onClose} footer={<>
      <Btn onClick={onClose}>Close</Btn>
      {data && canPay && data.balance.owed > 0 && <Btn onClick={() => onPay(data.balance.owed, data.commission_category_id)}>Record payout</Btn>}
      {data && <Btn kind="primary" icon="download" onClick={() => print(file)}>Download PDF</Btn>}
    </>}>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={5} />}
      {data && (
        <>
          <div className="grid g4">
            <Stat label="Placed" value={num(data.placed.orders)} foot={`${num(data.placed.customers)} customers · ${money(data.placed.sales)}`} />
            <Stat label="Delivered & paid" value={num(data.earned.orders)} foot={`${num(data.earned.customers)} customers · ${money(data.earned.sales)}`} />
            <Stat label="Commission earned" value={exact(data.earned.commission)} foot={`${pctOf(data.partner.commission_bp)} of delivered & paid sales`} />
            <Stat label="Owed now" value={exact(data.balance.owed)} foot={data.balance.waiting_approval ? `${exact(data.balance.waiting_approval)} payout waiting for approval` : `${exact(data.balance.paid)} paid so far`} />
          </div>
          {data.balance.owed < 0 && <Banner tone="info">This partner was paid {exact(-data.balance.owed)} more than they earned (for example after a refund). It comes off their next payout.</Banner>}
          <div style={{ marginTop: 16 }}>
            <Card title="Orders with their code" sub={`${period(data.from, data.to)}. Only “Delivered & paid” orders earn commission and go in the PDF.`} flush>
              <Table rows={data.rows} empty="No orders used this code in this period" columns={[
                { key: 'name', label: 'Order' },
                { key: 'local_date', label: 'Date', render: (x) => fmtDate(x.local_date) },
                { key: 'customer', label: 'Customer' },
                { key: 'status', label: 'Status', sort: (x) => x.status_label, render: (x) => <Tag status={x.status} /> },
                { key: 'sales', label: 'Sales', align: 'r', render: (x) => exact(x.sales) },
                { key: 'commission', label: 'Commission', align: 'r', render: (x) => (x.status === 'earned' ? exact(x.commission) : ['returned', 'cancelled'].includes(x.status) ? '—' : <span className="faint">{exact(x.possible_commission)} if paid</span>) },
              ]} />
            </Card>
          </div>
          {!!data.payouts.length && (
            <div style={{ marginTop: 16 }}>
              <Card title="Payouts recorded" sub="Expenses in the Partner commission category linked to this partner, all dates" flush>
                <Table rows={data.payouts} columns={[
                  { key: 'date', label: 'Date', render: (x) => fmtDate(x.date) },
                  { key: 'description', label: 'Note', render: (x) => x.description || '—' },
                  { key: 'status', label: 'Status', render: (x) => (x.status === 'approved' ? <Badge tone="good">Approved</Badge> : <Badge tone="warn">Waiting for approval</Badge>) },
                  { key: 'amount', label: 'Amount', align: 'r', render: (x) => exact(x.amount) },
                ]} />
              </Card>
            </div>
          )}
          <div style={{ marginTop: 16 }}>
            <Card title="PDF preview" sub="What the partner receives: delivered & paid orders only, customers shown by first name and initial.">
              <div className="sheet-wrap">{sheet}</div>
            </Card>
          </div>
          {portal}
        </>
      )}
    </Modal>
  );
}

function StatementSheet({ d, rows }) {
  const p = d.partner;
  return (
    <Sheet
      title="Partner statement"
      sub={`${p.name}${p.handle ? ` (@${String(p.handle).replace(/^@/, '')})` : ''} · code ${p.code}`}
      meta={[
        ['Period', period(d.from, d.to)],
        ['Commission', `${pctOf(p.commission_bp)} of sales`],
        ...(p.discount_bp != null ? [['Code discount', `${pctOf(p.discount_bp)} off`]] : []),
        ['Delivered & paid', `${d.earned.orders} orders · ${d.earned.customers} customers`],
      ]}
    >
      <h2>Delivered & paid orders</h2>
      <table>
        <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th className="r">Sales</th><th className="r">Commission</th></tr></thead>
        <tbody>
          {rows.length ? rows.map((x) => (
            <tr key={x.id}><td>{x.name}</td><td>{fmtDate(x.local_date)}</td><td>{x.customer}</td><td className="r">{exact(x.sales)}</td><td className="r">{exact(x.commission)}</td></tr>
          )) : <tr><td colSpan={5}>No delivered & paid orders in this period.</td></tr>}
        </tbody>
        <tfoot><tr><td colSpan={3}>Total</td><td className="r">{exact(d.earned.sales)}</td><td className="r">{exact(d.earned.commission)}</td></tr></tfoot>
      </table>
      <h2>Balance</h2>
      <table>
        <tbody>
          <tr><td>Commission this period</td><td className="r">{exact(d.earned.commission)}</td></tr>
          <tr><td>Commission earned to date (all periods)</td><td className="r">{exact(d.balance.earned_all_time)}</td></tr>
          <tr><td>Paid to date</td><td className="r">{exact(-d.balance.paid)}</td></tr>
        </tbody>
      </table>
      <div className="sheet-total"><span>{d.balance.owed >= 0 ? 'Balance due' : 'Paid in advance'}</span><span>{exact(Math.abs(d.balance.owed))}</span></div>
      <p className="sheet-note">Only orders that were delivered and paid are included. Sales are product prices after the code discount, without delivery, minus any refunds. Commission is worked out per order and rounded to the piastre.</p>
    </Sheet>
  );
}

// Records the payout as a normal expense (Partner commission category, linked to the partner), so approval,
// who paid it and the partners' balances all follow the usual money rules.
function PayoutModal({ partner, owed, categoryId, onClose, onSaved }) {
  const { can } = useSession();
  const cats = useApi('/categories');
  const vendors = useApi('/vendors');
  const lookups = useApi('/lookups');
  const creators = useApi('/influencers');
  const ready = cats.data && vendors.data && lookups.data && creators.data;
  const failed = cats.error || vendors.error || lookups.error || creators.error;
  if (failed) return <Modal title="Record payout" onClose={onClose}><ErrorBox error={failed} /></Modal>;
  if (!ready) return <Modal title="Record payout" onClose={onClose}><Loading rows={3} /></Modal>;
  return (
    <ExpenseModal
      preset={{ amount: toEgp(owed), category_id: categoryId, influencer_id: partner.id, description: `Commission: ${partner.name} (${partner.code})` }}
      categories={cats.data.categories}
      vendors={vendors.data.vendors}
      creators={creators.data.influencers}
      accounts={lookups.data.accounts || []}
      partners={lookups.data.partners || []}
      canMoney={can('money:read')}
      canWrite={can('expenses:write')}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}
