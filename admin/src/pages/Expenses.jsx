import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi, post, patch, del, upload, money, toEgp, today, fmtDate, qs, usePref, notifyChanged } from '../lib.js';
import { Icon, Card, Stat, Btn, Badge, Loading, ErrorBox, Field, Input, Textarea, Select, MoneyInput, Seg, RangePicker, resolveRange, Modal, Table, PageActions, useToast, useConfirm, useSession } from '../ui.jsx';
import { HBars } from '../charts.jsx';

const STATUS = { approved: ['good', 'Approved'], pending: ['warn', 'Pending'], rejected: ['bad', 'Rejected'] };
const ACCEPT = 'image/*,application/pdf';
const str = (x) => (x == null ? '' : String(x));
const sum = (list) => list.reduce((s, x) => s + (x.amount || 0), 0);
// Accepts "250", "1,250.50" or "1250.5"; returns the string the server expects ("1250.50").
const cleanAmount = (s) => str(s).replace(/[,\s]/g, '');
const amountOk = (s) => /^\d+(\.\d{1,2})?$/.test(cleanAmount(s)) && Number(cleanAmount(s)) > 0;

function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// One expense can be split between several sources (rows with the same group_id). Show it as one row.
function groupExpenses(rows) {
  const out = [], byGroup = new Map();
  for (const x of rows) {
    const src = { account_id: x.account_id, account_name: x.account_name, partner_id: x.partner_id, partner_name: x.partner_name, amount: x.amount };
    if (!x.group_id) { out.push({ ...x, sources: [src], ids: [x.id] }); continue; }
    const g = byGroup.get(x.group_id);
    if (!g) { const row = { ...x, sources: [src], ids: [x.id] }; byGroup.set(x.group_id, row); out.push(row); continue; }
    g.sources.push(src); g.ids.push(x.id);
    g.amount += x.amount; g.attachments = (g.attachments || 0) + (x.attachments || 0);
    if (x.id < g.id) Object.assign(g, { id: x.id }); // the first row holds the receipts
  }
  for (const g of out) g.sources.sort((a, b) => (a.partner_id ? 0 : 1) - (b.partner_id ? 0 : 1));
  return out;
}
const sourceName = (src) => (src.account_id ? src.account_name || 'Account' : src.partner_name || 'Partner');
const paidByCell = (x) => {
  const list = x.sources || [{ account_id: x.account_id, account_name: x.account_name, partner_id: x.partner_id, partner_name: x.partner_name, amount: x.amount }];
  if (list.length === 1) {
    const src = list[0];
    if (src.account_id) return src.account_name || '—';
    if (src.partner_id) return <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>{src.partner_name}<Badge title="Paid from a partner's own pocket">own pocket</Badge></span>;
    return '—';
  }
  return (
    <span style={{ display: 'grid', gap: 2 }} title="Split between several sources">
      {list.map((src, i) => (
        <span key={i} className="row" style={{ gap: '2px 6px', flexWrap: 'wrap' }}>
          <span style={{ whiteSpace: 'nowrap' }}>{sourceName(src)}</span>{src.partner_id && <Badge>own pocket</Badge>}<span className="faint num" style={{ whiteSpace: 'nowrap' }}>{money(src.amount)}</span>
        </span>
      ))}
    </span>
  );
};
const statusCell = (x) => <Badge tone={STATUS[x.status]?.[0]}>{STATUS[x.status]?.[1] || x.status}</Badge>;
const categoryCell = (x) => (
  <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
    <span className="dot" style={{ background: x.category_color || 'var(--text-3)' }} />{x.category_name || '—'}
  </span>
);
const descriptionCell = (x) => (
  <span>{x.description || '—'}{x.vendor_name && <span className="faint"> · {x.vendor_name}</span>}</span>
);

export default function Expenses() {
  const { can } = useSession();
  const toast = useToast();
  const [range, setRange] = usePref('expenses-range', { preset: 'month' });
  const r = resolveRange(range);
  const canMoney = can('money:read');

  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim());
  const [categoryId, setCategoryId] = useState('');
  const [paidBy, setPaidBy] = useState('');
  const [status, setStatus] = useState('');
  const [modal, setModal] = useState(null); // { type: 'expense', row? } | { type: 'recurring' }
  const [deciding, setDeciding] = useState(null);

  const base = useApi(`/transactions${qs({ kind: 'expense', from: r.from, to: r.to })}`);
  const table = useApi(`/transactions${qs({ kind: 'expense', from: r.from, to: r.to, category_id: categoryId, q: dq, status })}`);
  const pending = useApi('/transactions?kind=expense&status=pending&limit=200');
  const cats = useApi('/categories');
  const vendors = useApi('/vendors');
  const lookups = useApi('/lookups');
  const recurring = useApi('/recurring');
  const creators = useApi(can('marketing:read') ? '/influencers' : null);

  const closeModal = useCallback(() => setModal(null), []);
  const reloadAll = () => { base.reload(); table.reload(); pending.reload(); recurring.reload(); vendors.reload(); notifyChanged(); };

  const categories = cats.data?.categories || [];
  const accountList = lookups.data?.accounts || [];
  const partnerList = lookups.data?.partners || [];
  const pendingRows = groupExpenses(pending.data?.transactions || []);
  const pendingSum = sum(pendingRows);

  // Summary, category bars and budgets all come from the whole range (approved only), not from the filtered table.
  const calc = useMemo(() => {
    const rows = base.data?.transactions || [];
    const approved = rows.filter((x) => x.status === 'approved');
    const byCat = new Map();
    for (const x of approved) {
      const k = x.category_id ?? 0;
      const cur = byCat.get(k) || { label: x.category_name || 'Uncategorised', color: x.category_color, value: 0 };
      cur.value += x.amount || 0;
      byCat.set(k, cur);
    }
    return {
      spent: sum(approved),
      business: sum(approved.filter((x) => x.account_id)),
      personal: sum(approved.filter((x) => x.partner_id)),
      bars: [...byCat.values()].sort((a, b) => b.value - a.value),
      catSpent: new Map([...byCat].map(([k, v]) => [k, v.value])),
    };
  }, [base.data]);

  const thisMonthStart = `${today().slice(0, 7)}-01`;
  const budgets = r.from === thisMonthStart
    ? categories.filter((c) => c.active && c.monthly_budget).map((c) => ({ ...c, spent: calc.catSpent.get(c.id) || 0 }))
    : [];

  const paidByOk = (x) => {
    if (!paidBy) return true;
    if (paidBy === 'business') return x.sources.some((src) => src.account_id);
    if (paidBy.startsWith('partner:')) return x.sources.some((src) => src.partner_id === Number(paidBy.slice(8)));
    return true;
  };
  const tableRows = groupExpenses(table.data?.transactions || []).filter(paidByOk);
  const tableApproved = sum(tableRows.filter((x) => x.status === 'approved'));

  const decide = async (row, decision) => {
    setDeciding(row.id);
    try {
      await post(`/transactions/${row.id}/approve`, { decision });
      toast(decision === 'approved' ? 'Approved' : 'Rejected');
      reloadAll();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setDeciding(null); }
  };

  const toggleRecurring = async (rec) => {
    try {
      await patch(`/recurring/${rec.id}`, { active: !rec.active });
      recurring.reload();
    } catch (err) { toast(err.message, 'bad'); }
  };

  const pendingCols = [
    { key: 'date', label: 'Date', nosort: true, render: (x) => fmtDate(x.date) },
    { key: 'description', label: 'Description', nosort: true, render: descriptionCell },
    { key: 'category', label: 'Category', nosort: true, render: categoryCell },
    { key: 'paid', label: 'Money came from', nosort: true, render: paidByCell },
    { key: 'amount', label: 'Amount', align: 'r', render: (x) => money(x.amount) },
    {
      key: 'actions', label: '', nosort: true, align: 'r',
      render: (x) => (
        <span className="row" style={{ gap: 6, justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
          <Btn size="sm" kind="primary" disabled={deciding === x.id} onClick={() => decide(x, 'approved')}>Approve</Btn>
          <Btn size="sm" kind="danger" disabled={deciding === x.id} onClick={() => decide(x, 'rejected')}>Reject</Btn>
        </span>
      ),
    },
  ];

  const expenseCols = [
    { key: 'date', label: 'Date', nosort: true, render: (x) => fmtDate(x.date) },
    { key: 'description', label: 'Description', nosort: true, render: descriptionCell },
    { key: 'category', label: 'Category', nosort: true, render: categoryCell },
    { key: 'paid', label: 'Money came from', nosort: true, render: paidByCell },
    { key: 'amount', label: 'Amount', align: 'r', render: (x) => money(x.amount) },
    { key: 'status', label: 'Status', nosort: true, render: statusCell },
    {
      key: 'attachments', label: 'Receipts', nosort: true, align: 'r',
      render: (x) => (x.attachments > 0 ? (
        <span className="row" style={{ gap: 4, justifyContent: 'flex-end', flexWrap: 'nowrap' }} title={`${x.attachments} receipt(s)`}>
          <Icon name="paperclip" size={15} />{x.attachments}
        </span>
      ) : null),
    },
  ];

  const recurringCols = [
    { key: 'description', label: 'Description', nosort: true },
    { key: 'category_name', label: 'Category', nosort: true, render: (x) => x.category_name || '—' },
    { key: 'amount', label: 'Amount', align: 'r', render: (x) => money(x.amount) },
    { key: 'day', label: 'Day', nosort: true, render: (x) => `day ${x.day_of_month}` },
    { key: 'paid', label: 'Paid by', nosort: true, render: (x) => (x.account_id ? x.account_name : x.partner_name ? <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>{x.partner_name}<Badge>personal</Badge></span> : '—') },
    {
      key: 'active', label: 'Active', nosort: true,
      render: (x) => <input type="checkbox" checked={!!x.active} onChange={() => toggleRecurring(x)} aria-label={`Active: ${x.description}`} />,
    },
  ];

  const catOpts = categories.map((c) => ({ value: String(c.id), label: c.name }));
  const paidOpts = [{ value: 'business', label: 'Brand accounts' }, ...partnerList.map((p) => ({ value: `partner:${p.id}`, label: `${p.name} (own pocket)` }))];

  return (
    <>
      <PageActions>
        <RangePicker value={range} onChange={setRange} />
        {can('money:read') && (
          <a className="btn ghost" href={`/api/export/transactions${qs({ from: r.from, to: r.to })}`}><Icon name="download" />Download CSV</a>
        )}
        {can('expenses:write') && <Btn kind="primary" icon="plus" onClick={() => setModal({ type: 'expense' })}>Add expense</Btn>}
      </PageActions>

      <ErrorBox error={base.error} onRetry={base.reload} />

      <div className="grid g4">
        <Stat label="Total spent" value={base.data ? money(calc.spent) : '—'} foot="Approved, in this range" title="Approved expenses in the selected range" />
        <Stat label="Paid from brand accounts" value={base.data ? money(calc.business) : '—'} foot="The brand's own money" />
        <Stat label="Paid from partners' pockets" value={base.data ? money(calc.personal) : '—'} foot="Counts as money they put in" />
        <Stat label="Waiting for approval" value={pending.data ? money(pendingSum) : '—'} foot={`${pendingRows.length} ${pendingRows.length === 1 ? 'expense' : 'expenses'}`} title="Pending expenses from any date" />
      </div>

      {can('expenses:approve') && pendingRows.length > 0 && (
        <Card title="Waiting for approval" sub={`${pendingRows.length} to review`}>
          <Table columns={pendingCols} rows={pendingRows} empty="Nothing waiting" />
        </Card>
      )}

      <Card title="By category" sub="Approved spend in this range">
        {base.loading && !base.data ? <Loading rows={3} /> : <HBars rows={calc.bars} empty="No approved expenses in this period" />}
        {budgets.length > 0 && (
          <div style={{ marginTop: 18, display: 'grid', gap: 12 }}>
            {budgets.map((c) => (
              <div key={c.id}>
                <div className="row between" style={{ fontSize: 13, marginBottom: 6 }}>
                  <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}><span className="dot" style={{ background: c.color }} />{c.name}</span>
                  <span className="num">Budget: {money(c.spent)} of {money(c.monthly_budget)}</span>
                </div>
                <div className={`progress ${c.spent > c.monthly_budget ? 'over' : ''}`}>
                  <div style={{ width: `${Math.min(100, (c.spent / c.monthly_budget) * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="All expenses" sub={table.data ? `${tableRows.length} shown` : undefined}>
        <div className="row" style={{ gap: 12, marginBottom: 14, alignItems: 'flex-end' }}>
          <Field label="Search">
            <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Description, vendor or reference" style={{ minWidth: 220 }} />
          </Field>
          <Field label="Category">
            <Select placeholder="All categories" options={catOpts} value={categoryId} onChange={(e) => setCategoryId(e.target.value)} />
          </Field>
          <Field label="Money came from">
            <Select placeholder="Anywhere" options={paidOpts} value={paidBy} onChange={(e) => setPaidBy(e.target.value)} />
          </Field>
          <Field label="Status">
            <Select placeholder="All" options={[{ value: 'approved', label: 'Approved' }, { value: 'pending', label: 'Pending' }, { value: 'rejected', label: 'Rejected' }]} value={status} onChange={(e) => setStatus(e.target.value)} />
          </Field>
        </div>
        <ErrorBox error={table.error} onRetry={table.reload} />
        {table.loading && !table.data ? <Loading rows={5} /> : (
          <Table
            columns={expenseCols}
            rows={tableRows}
            onRowClick={can('expenses:write') ? (row) => setModal({ type: 'expense', row }) : undefined}
            empty="No expenses match these filters"
            footer={expenseCols.map((c) => (c.key === 'date' ? 'Approved total' : c.key === 'amount' ? money(tableApproved) : null))}
          />
        )}
      </Card>

      <Card
        title="Recurring expenses"
        sub="Rent, subscriptions, salaries"
        actions={can('expenses:write') && <Btn icon="plus" onClick={() => setModal({ type: 'recurring' })}>Add recurring</Btn>}
      >
        <ErrorBox error={recurring.error} onRetry={recurring.reload} />
        {recurring.loading && !recurring.data ? <Loading rows={2} /> : (
          <Table columns={recurringCols} rows={recurring.data?.recurring || []} empty="No recurring expenses yet" />
        )}
      </Card>

      {modal?.type === 'expense' && (
        <ExpenseModal
          row={modal.row}
          categories={categories}
          vendors={vendors.data?.vendors || []}
          creators={creators.data?.influencers || []}
          accounts={accountList}
          partners={partnerList}
          canMoney
          canWrite={can('expenses:write')}
          onClose={closeModal}
          onSaved={reloadAll}
        />
      )}
      {modal?.type === 'recurring' && (
        <RecurringModal
          categories={categories}
          accounts={accountList}
          partners={partnerList}
          canMoney
          onClose={closeModal}
          onSaved={reloadAll}
        />
      )}
    </>
  );
}

// ---------- Expense modal (add & edit) ----------
export function ExpenseModal({ row, preset, categories, vendors, creators, accounts, partners, canMoney, canWrite, onClose, onSaved }) {
  const toast = useToast();
  const confirm = useConfirm();
  const editing = !!row;
  const fileRef = useRef(null);
  const [f, setF] = useState(() => ({
    date: row ? String(row.date).slice(0, 10) : today(),
    amount: row ? toEgp(row.amount) : (preset?.amount ?? ''),
    category_id: str(row?.category_id ?? preset?.category_id),
    description: row?.description || preset?.description || '',
    vendor: row?.vendor_name || '',
    influencer_id: str(row?.influencer_id ?? preset?.influencer_id),
    payer: row?.sources?.length > 1 ? 'split' : row && !row.account_id && row.partner_id ? 'partner' : 'business',
    account_id: str(row?.account_id),
    partner_id: str(row?.partner_id),
    // split: [{ source: 'a:3' | 'p:1', amount: '1000' }]
    split: row?.sources?.length > 1
      ? row.sources.map((src) => ({ source: src.account_id ? `a:${src.account_id}` : `p:${src.partner_id}`, amount: toEgp(src.amount) }))
      : [{ source: '', amount: '' }, { source: '', amount: '' }],
    reference: row?.reference || '',
    notes: row?.notes || preset?.notes || '',
  }));
  const [files, setFiles] = useState([]);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);

  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const addFiles = (list) => {
    const all = Array.from(list || []);
    const ok = all.filter((x) => x.type.startsWith('image/') || x.type === 'application/pdf');
    if (ok.length < all.length) toast('Only photos and PDF files can be attached', 'bad');
    if (ok.length) setFiles((cur) => [...cur, ...ok]);
  };

  const catOpts = categories.filter((c) => c.active || String(c.id) === f.category_id).map((c) => ({ value: String(c.id), label: c.name }));
  const accOpts = accounts.filter((a) => a.active || String(a.id) === f.account_id).map((a) => ({ value: String(a.id), label: a.name }));
  const partnerOpts = partners.filter((p) => p.active || String(p.id) === f.partner_id).map((p) => ({ value: String(p.id), label: p.name }));
  const creatorOpts = [{ value: '', label: 'No creator' }, ...creators.map((c) => ({ value: String(c.id), label: c.name }))];
  const used = new Set(f.split.map((x) => x.source));
  const sourceOpts = [
    ...accounts.filter((a) => a.active || used.has(`a:${a.id}`)).map((a) => ({ value: `a:${a.id}`, label: `${a.name} (brand account)` })),
    ...partners.filter((p) => p.active || used.has(`p:${p.id}`)).map((p) => ({ value: `p:${p.id}`, label: `${p.name} (own pocket)` })),
  ];
  const toPiastres = (s) => (amountOk(s) ? Math.round(Number(cleanAmount(s)) * 100) : 0);
  const splitLeft = toPiastres(f.amount) - f.split.reduce((s2, x) => s2 + toPiastres(x.amount), 0);
  const setSplit = (i, k, v) => setF((x) => ({ ...x, split: x.split.map((row2, j) => (j === i ? { ...row2, [k]: v } : row2)) }));
  const addSplit = () => setF((x) => ({ ...x, split: [...x.split, { source: '', amount: splitLeft > 0 ? toEgp(splitLeft) : '' }] }));
  const removeSplit = (i) => setF((x) => ({ ...x, split: x.split.filter((_, j) => j !== i) }));
  const srcBody = (source, amount) => (source.startsWith('a:') ? { account_id: Number(source.slice(2)), amount } : { partner_id: Number(source.slice(2)), amount });

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!amountOk(f.amount)) return toast('Enter an amount in EGP, for example 250 or 1250.50', 'bad');
    if (!f.category_id) return toast('Choose a category', 'bad');
    if (f.payer === 'split') {
      if (f.split.length < 2) return toast('A split needs at least two sources', 'bad');
      if (f.split.some((x) => !x.source || !amountOk(x.amount))) return toast('Choose a source and an amount on every line', 'bad');
      if (new Set(f.split.map((x) => x.source)).size !== f.split.length) return toast('The same source appears twice. Put its amounts together.', 'bad');
      if (splitLeft !== 0) return toast(`The sources must add up to the amount (${splitLeft > 0 ? `${money(splitLeft)} not assigned yet` : `${money(-splitLeft)} too much`})`, 'bad');
    } else if (f.payer === 'business' ? !f.account_id : !f.partner_id) return toast(f.payer === 'business' ? 'Choose the account it was paid from' : 'Choose the partner who paid', 'bad');
    setBusy(true);
    let warning = null;
    try {
      let vendor_id = null;
      const name = f.vendor.trim();
      if (name) {
        const hit = vendors.find((v) => v.name.toLowerCase() === name.toLowerCase());
        vendor_id = hit ? hit.id : (await post('/vendors', { name })).id;
      }
      const body = {
        date: f.date,
        amount: cleanAmount(f.amount),
        category_id: Number(f.category_id),
        description: f.description.trim() || null,
        vendor_id,
        account_id: f.payer === 'business' ? Number(f.account_id) : null,
        partner_id: f.payer === 'partner' ? Number(f.partner_id) : null,
        influencer_id: f.influencer_id ? Number(f.influencer_id) : null,
        reference: f.reference.trim() || null,
        notes: f.notes.trim() || null,
      };
      if (f.payer === 'split') {
        body.sources = f.split.map((x) => srcBody(x.source, cleanAmount(x.amount)));
        delete body.account_id; delete body.partner_id;
      } else if (row?.group_id) { // was split, now one source: the server changes the whole expense
        body.sources = [srcBody(f.payer === 'business' ? `a:${f.account_id}` : `p:${f.partner_id}`, cleanAmount(f.amount))];
        delete body.account_id; delete body.partner_id;
      }
      const saved = editing ? await patch(`/transactions/${row.id}`, body) : await post('/transactions', { kind: 'expense', ...body });
      if (files.length) {
        try { await upload(`/transactions/${saved.id}/attachments`, files); }
        catch (err) { warning = `Saved, but the receipts did not upload: ${err.message}`; }
      }
      if (warning) toast(warning, 'bad');
      else if (saved.status === 'pending') toast('Saved. It is waiting for another owner to approve it, and counts in the totals after that.');
      else toast('Saved');
      onSaved();
      onClose();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!(await confirm(row.sources?.length > 1 ? 'Delete this expense and all its sources?' : 'Delete this expense?'))) return;
    try {
      await del(`/transactions/${row.id}`);
      toast('Expense deleted');
      onSaved();
      onClose();
    } catch (err) { toast(err.message, 'bad'); }
  };

  const partnerHint = 'This counts as money they put into the brand. Until you even up on the Partners page, the others owe them their share.';

  return (
    <Modal
      title={editing ? 'Edit expense' : 'Add expense'}
      onClose={onClose}
      footer={<>
        {editing && canWrite && <Btn kind="danger" onClick={remove} style={{ marginRight: 'auto' }}>Delete expense</Btn>}
        <Btn onClick={onClose}>Cancel</Btn>
        <Btn kind="primary" type="submit" form="expense-form" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
      </>}
    >
      <datalist id="vendor-list">{vendors.map((v) => <option key={v.id} value={v.name} />)}</datalist>
      <form id="expense-form" className="form cols2" onSubmit={submit}>
        <Field label="Date">
          <Input type="date" value={f.date} onChange={set('date')} required />
        </Field>
        <Field label="Amount (EGP)">
          <MoneyInput value={f.amount} onChange={set('amount')} required />
        </Field>
        <Field label="Category">
          <Select placeholder="Choose a category" options={catOpts} value={f.category_id} onChange={set('category_id')} required />
        </Field>
        <Field label="Vendor (optional)" hint="Type a new name to add it to your vendor list.">
          <Input list="vendor-list" value={f.vendor} onChange={set('vendor')} autoComplete="off" />
        </Field>
        {creators.length > 0 && (
          <Field label="Creator (optional)" hint="Link it to a creator to count it in their total cost.">
            <Select options={creatorOpts} value={f.influencer_id} onChange={set('influencer_id')} />
          </Field>
        )}
        <Field label="Description" full>
          <Input value={f.description} onChange={set('description')} maxLength={300} />
        </Field>

        <div className="field full">
          <span>Where the money came from</span>
          <Seg
            label="Where the money came from"
            value={f.payer}
            onChange={(v) => setF((x) => ({ ...x, payer: v }))}
            options={[{ value: 'business', label: 'Brand account' }, { value: 'partner', label: "A partner's own pocket" }, { value: 'split', label: 'Split' }]}
          />
        </div>
        {f.payer === 'split' ? (
          <div className="field full">
            <span>Sources</span>
            <div style={{ display: 'grid', gap: 8 }}>
              {f.split.map((x, i) => (
                <div key={i} className="row" style={{ gap: 8, flexWrap: 'nowrap', alignItems: 'center' }}>
                  <div style={{ flex: 2, minWidth: 0 }}>
                    <Select aria-label={`Source ${i + 1}`} placeholder="Choose a source" options={sourceOpts} value={x.source} onChange={(e) => setSplit(i, 'source', e.target.value)} />
                  </div>
                  <div style={{ flex: 1, minWidth: 90 }}>
                    <MoneyInput aria-label={`Amount ${i + 1}`} value={x.amount} onChange={(e) => setSplit(i, 'amount', e.target.value)} />
                  </div>
                  <Btn icon="trash" aria-label={`Remove source ${i + 1}`} onClick={() => removeSplit(i)} disabled={f.split.length <= 2} />
                </div>
              ))}
              <div className="row between" style={{ alignItems: 'center' }}>
                <Btn size="sm" icon="plus" onClick={addSplit} disabled={f.split.length >= 10}>Add a source</Btn>
                <strong className="num" aria-live="polite">
                  {!toPiastres(f.amount) ? 'Enter the total first' : splitLeft === 0 ? 'Adds up' : splitLeft > 0 ? `${money(splitLeft)} left to assign` : `${money(-splitLeft)} too much`}
                </strong>
              </div>
              <p className="faint" style={{ margin: 0, fontSize: 12.5 }}>
                The parts from a partner's own pocket count as money they put in. The parts from brand accounts come out of those accounts.
              </p>
            </div>
          </div>
        ) : (
          <Field
            label={f.payer === 'partner' ? 'Partner' : 'Brand account'}
            full
            hint={!canMoney ? 'Your role cannot see accounts. Ask an owner to choose.' : f.payer === 'partner' ? partnerHint : undefined}
          >
            {f.payer === 'partner'
              ? <Select placeholder="Choose a partner" options={partnerOpts} value={f.partner_id} onChange={set('partner_id')} />
              : <Select placeholder="Choose an account" options={accOpts} value={f.account_id} onChange={set('account_id')} />}
          </Field>
        )}

        <Field label="Reference (optional)" hint="Invoice or receipt number.">
          <Input value={f.reference} onChange={set('reference')} maxLength={100} />
        </Field>
        <Field label="Notes (optional)">
          <Textarea rows={2} value={f.notes} onChange={set('notes')} maxLength={2000} />
        </Field>

        <div className="field full">
          <span>Receipts</span>
          <div
            className={`dropzone ${over ? 'over' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => fileRef.current?.click()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileRef.current?.click(); } }}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files); }}
          >
            {files.length ? `Chosen: ${files.map((x) => x.name).join(', ')}` : 'Drop photos or PDFs here, or click to choose'}
          </div>
          <input ref={fileRef} type="file" accept={ACCEPT} multiple hidden aria-label="Choose receipt files"
            onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        </div>

        {editing && (
          <div className="field full">
            <span>Saved receipts</span>
            <Attachments txId={row.id} canEdit={canWrite} onChanged={onSaved} />
          </div>
        )}
      </form>
    </Modal>
  );
}

function Attachments({ txId, canEdit, onChanged }) {
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, reload } = useApi(`/transactions/${txId}/attachments`);
  const list = data?.attachments || [];
  const remove = async (a) => {
    if (!(await confirm(`Delete ${a.filename}?`))) return;
    try {
      await del(`/attachments/${a.id}`);
      toast('Receipt deleted');
      reload();
      onChanged();
    } catch (err) { toast(err.message, 'bad'); }
  };
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading rows={1} />;
  if (!list.length) return <p className="faint" style={{ margin: 0, fontSize: 13 }}>No receipts yet.</p>;
  return (
    <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
      {list.map((a) => (
        <li key={a.id} className="row" style={{ gap: 8, flexWrap: 'nowrap', justifyContent: 'space-between' }}>
          <a href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {a.filename}
          </a>
          <span className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
            <span className="faint" style={{ fontSize: 12.5 }}>{Math.max(1, Math.round(a.size / 1024))} KB</span>
            {canEdit && <Btn icon="trash" aria-label={`Delete ${a.filename}`} onClick={() => remove(a)} />}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ---------- Recurring expense modal ----------
function RecurringModal({ categories, accounts, partners, canMoney, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({
    description: '', category_id: '', amount: '', day_of_month: '1', start_month: today().slice(0, 7),
    payer: 'business', account_id: '', partner_id: '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const catOpts = categories.filter((c) => c.active || String(c.id) === f.category_id).map((c) => ({ value: String(c.id), label: c.name }));
  const accOpts = accounts.filter((a) => a.active || String(a.id) === f.account_id).map((a) => ({ value: String(a.id), label: a.name }));
  const partnerOpts = partners.filter((p) => p.active || String(p.id) === f.partner_id).map((p) => ({ value: String(p.id), label: p.name }));

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!f.description.trim()) return toast('Describe the expense, for example "Shop rent"', 'bad');
    if (!f.category_id) return toast('Choose a category', 'bad');
    if (!amountOk(f.amount)) return toast('Enter an amount in EGP, for example 250 or 1250.50', 'bad');
    const day = Number(f.day_of_month);
    if (!Number.isInteger(day) || day < 1 || day > 28) return toast('Day of the month must be between 1 and 28', 'bad');
    if (!/^\d{4}-\d{2}$/.test(f.start_month)) return toast('Choose the first month', 'bad');
    if (f.payer === 'business' ? !f.account_id : !f.partner_id) return toast(f.payer === 'business' ? 'Choose the account it is paid from' : 'Choose the partner who pays', 'bad');
    setBusy(true);
    try {
      await post('/recurring', {
        description: f.description.trim(),
        category_id: Number(f.category_id),
        amount: cleanAmount(f.amount),
        day_of_month: day,
        start_month: f.start_month,
        account_id: f.payer === 'business' ? Number(f.account_id) : null,
        paid_by_partner_id: f.payer === 'partner' ? Number(f.partner_id) : null,
      });
      await post('/recurring/run');
      toast('Recurring expense added');
      onSaved();
      onClose();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title="Add recurring expense"
      onClose={onClose}
      footer={<>
        <Btn onClick={onClose}>Cancel</Btn>
        <Btn kind="primary" type="submit" form="recurring-form" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
      </>}
    >
      <form id="recurring-form" className="form cols2" onSubmit={submit}>
        <Field label="Description" full>
          <Input value={f.description} onChange={set('description')} maxLength={200} placeholder="Shop rent" required />
        </Field>
        <Field label="Category">
          <Select placeholder="Choose a category" options={catOpts} value={f.category_id} onChange={set('category_id')} required />
        </Field>
        <Field label="Amount (EGP)">
          <MoneyInput value={f.amount} onChange={set('amount')} required />
        </Field>
        <Field label="Day of the month" hint="Added automatically on that day every month.">
          <Input type="number" min={1} max={28} value={f.day_of_month} onChange={set('day_of_month')} required />
        </Field>
        <Field label="First month">
          <Input type="month" value={f.start_month} onChange={set('start_month')} required />
        </Field>

        <div className="field full">
          <span>Who pays</span>
          <Seg
            label="Who pays"
            value={f.payer}
            onChange={(v) => setF((x) => ({ ...x, payer: v }))}
            options={[{ value: 'business', label: 'Business account' }, { value: 'partner', label: 'A partner personally' }]}
          />
        </div>
        <Field label={f.payer === 'partner' ? 'Partner' : 'Paid from account'} full hint={!canMoney ? 'Your role cannot see accounts. Ask an owner to choose.' : undefined}>
          {f.payer === 'partner'
            ? <Select placeholder="Choose a partner" options={partnerOpts} value={f.partner_id} onChange={set('partner_id')} />
            : <Select placeholder="Choose an account" options={accOpts} value={f.account_id} onChange={set('account_id')} />}
        </Field>
      </form>
    </Modal>
  );
}
