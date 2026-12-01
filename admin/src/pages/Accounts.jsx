import { useCallback, useState } from 'react';
import { useApi, post, patch, del, money, toEgp, today, fmtDate, qs, usePref, notifyChanged, KIND_LABEL, ACCOUNT_KIND_LABEL } from '../lib.js';
import { Card, Stat, Btn, Loading, ErrorBox, Field, Input, Textarea, Select, MoneyInput, Seg, RangePicker, resolveRange, Modal, Table, Empty, PageActions, useToast, useConfirm, useSession } from '../ui.jsx';

import OrderMoneyCard from './AccountsOrderMoney.jsx';

const str = (x) => (x == null ? '' : String(x));
const cleanAmount = (s) => str(s).replace(/[,\s]/g, '');
const amountOk = (s) => /^\d+(\.\d{1,2})?$/.test(cleanAmount(s)) && Number(cleanAmount(s)) > 0;

const MOVES = [
  { value: 'in', label: 'Money in', hint: 'Money received into an account: sales, or other income.' },
  { value: 'transfer', label: 'Transfer', hint: 'Move money between two of your accounts, for example from the courier to the bank.' },
  { value: 'capital_in', label: 'Partner put money in', hint: 'A partner adds their own money to an account.' },
  { value: 'withdrawal', label: 'Partner took money out', hint: 'A partner takes money out of an account.' },
];
const WITHDRAW_SUBTYPES = [
  { value: 'drawings', label: 'Drawings' },
  { value: 'reimbursement', label: 'Reimbursement' },
  { value: 'profit', label: 'Profit' },
];
const KIND_OPTS = Object.entries(ACCOUNT_KIND_LABEL).map(([value, label]) => ({ value, label }));

// From → To for each movement kind, using the names the server returns.
function flow(x) {
  switch (x.kind) {
    case 'sale': return ['Sales', x.account_name || '—'];
    case 'income': return ['Other income', x.account_name || '—'];
    case 'transfer': return [x.account_name || '—', x.to_account_name || '—'];
    case 'capital_in': return [x.partner_name || '—', x.account_name || '—'];
    case 'withdrawal': return [x.account_name || '—', x.partner_name || '—'];
    default: return ['—', '—'];
  }
}

const moveCols = [
  { key: 'date', label: 'Date', nosort: true, render: (x) => fmtDate(x.date) },
  {
    key: 'kind', label: 'Type', nosort: true,
    render: (x) => <span>{KIND_LABEL[x.kind] || x.kind}{x.subtype && <span className="faint"> · {x.subtype}</span>}</span>,
  },
  { key: 'route', label: 'From → To', nosort: true, render: (x) => { const [a, b] = flow(x); return <span>{a} → {b}</span>; } },
  { key: 'description', label: 'Description', nosort: true, render: (x) => <>{x.description || '—'}{String(x.reference || '').startsWith('auto:') && <span className="faint" style={{ fontSize: 12 }}> · automatic</span>}</> },
  { key: 'amount', label: 'Amount', align: 'r', render: (x) => money(x.amount) },
];

export default function Accounts() {
  const { can } = useSession();
  const [range, setRange] = usePref('accounts-range', { preset: '30d' });
  const r = resolveRange(range);
  const [accFilter, setAccFilter] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [modal, setModal] = useState(null); // { type: 'account', row? } | { type: 'move', row? }
  const closeModal = useCallback(() => setModal(null), []);

  const accounts = useApi('/accounts');
  const partners = useApi('/partners');
  const moves = useApi(`/transactions${qs({ kind: 'income,sale,capital_in,withdrawal,transfer', from: r.from, to: r.to, account_id: accFilter })}`);

  const list = accounts.data?.accounts || [];
  const partnerList = partners.data?.partners || [];
  const visible = list.filter((a) => showInactive || a.active);
  const reloadAll = () => { accounts.reload(); moves.reload(); notifyChanged(); };

  return (
    <>
      <PageActions>
        {can('money:write') && <Btn icon="plus" onClick={() => setModal({ type: 'account' })}>Add account</Btn>}
        {can('money:write') && <Btn kind="primary" icon="swap" onClick={() => setModal({ type: 'move' })}>Record money movement</Btn>}
      </PageActions>

      <ErrorBox error={accounts.error} onRetry={accounts.reload} />

      <Stat label="Total cash" value={accounts.data ? money(accounts.data.total) : '—'} foot="All active accounts, including opening balances and movements" />

      <Card
        title="Accounts"
        actions={
          <label className="row" style={{ gap: 6, fontSize: 13, color: 'var(--text-2)' }}>
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            Show inactive
          </label>
        }
      >
        {accounts.loading && !accounts.data ? <Loading rows={3} /> : visible.length === 0 ? (
          <Empty title="No accounts yet">
            {can('money:write') ? 'Add the bank, InstaPay, wallets, the cash box and the courier so every movement has a place.' : 'Accounts will show here once an owner adds them.'}
            {can('money:write') && <div style={{ marginTop: 14 }}><Btn icon="plus" onClick={() => setModal({ type: 'account' })}>Add account</Btn></div>}
          </Empty>
        ) : (
          <div className="grid g3">
            {visible.map((a) => (
              <AccountCard key={a.id} a={a} canEdit={can('money:write')} onEdit={() => setModal({ type: 'account', row: a })} />
            ))}
          </div>
        )}
      </Card>

      <OrderMoneyCard onChanged={reloadAll} />

      <Card
        title="Movements"
        sub="Sales, transfers and partner money"
        actions={<>
          <RangePicker value={range} onChange={setRange} />
          <Select
            aria-label="Account"
            placeholder="All accounts"
            style={{ width: 'auto' }}
            value={accFilter}
            onChange={(e) => setAccFilter(e.target.value)}
            options={list.map((a) => ({ value: String(a.id), label: a.name }))}
          />
        </>}
      >
        <ErrorBox error={moves.error} onRetry={moves.reload} />
        {moves.loading && !moves.data ? <Loading rows={4} /> : (
          <Table
            columns={moveCols}
            rows={moves.data?.transactions || []}
            onRowClick={can('money:write') ? (row) => { if (String(row.reference || '').startsWith('auto:')) return; setModal({ type: 'move', row }); } : undefined}
            empty="No movements in this period"
          />
        )}
      </Card>

      {modal?.type === 'account' && (
        <AccountModal row={modal.row} partners={partnerList} onClose={closeModal} onSaved={reloadAll} />
      )}
      {modal?.type === 'move' && (
        <MovementModal row={modal.row} accounts={list} partners={partnerList} onClose={closeModal} onSaved={reloadAll} />
      )}
    </>
  );
}

function AccountCard({ a, canEdit, onEdit }) {
  return (
    <div className="card" style={{ display: 'grid', gap: 6, opacity: a.active ? 1 : 0.6, alignContent: 'start' }}>
      <div className="row between" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <strong>{a.name}</strong>
          <div className="faint" style={{ fontSize: 12.5 }}>
            {ACCOUNT_KIND_LABEL[a.kind] || a.kind}
            {a.holder_name && <> · held by {a.holder_name}</>}
            {!a.active && <> · inactive</>}
          </div>
        </div>
        {canEdit && <Btn icon="edit" aria-label={`Edit ${a.name}`} onClick={onEdit} />}
      </div>
      <span className={`num ${a.balance < 0 ? 'bad' : ''}`} style={{ fontSize: 24, fontWeight: 700 }}>{money(a.balance)}</span>
      <span className="faint num" style={{ fontSize: 12.5 }}>in {money(a.inflow)} · out {money(a.outflow)}</span>
    </div>
  );
}

// ---------- Add / edit account ----------
function AccountModal({ row, partners, onClose, onSaved }) {
  const toast = useToast();
  const editing = !!row;
  const [f, setF] = useState(() => ({
    name: row?.name || '',
    kind: row?.kind || 'bank',
    holder_partner_id: str(row?.holder_partner_id),
    opening_balance: row ? toEgp(row.opening_balance) : '',
    opening_date: row?.opening_date ? String(row.opening_date).slice(0, 10) : today(),
    active: row ? !!row.active : true,
  }));
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const partnerOpts = partners.filter((p) => p.active || String(p.id) === f.holder_partner_id).map((p) => ({ value: String(p.id), label: p.name }));

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!f.name.trim()) return toast('Give the account a name', 'bad');
    const bal = cleanAmount(f.opening_balance);
    if (bal && !/^-?\d+(\.\d{1,2})?$/.test(bal)) return toast('Opening balance must be an amount in EGP, for example 1500 or -200', 'bad');
    const body = {
      name: f.name.trim(),
      kind: f.kind,
      holder_partner_id: f.holder_partner_id ? Number(f.holder_partner_id) : null,
      opening_balance: bal || '0',
    };
    setBusy(true);
    try {
      if (editing) await patch(`/accounts/${row.id}`, { ...body, active: f.active });
      else await post('/accounts', { ...body, opening_date: f.opening_date });
      toast('Saved');
      onSaved();
      onClose();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={editing ? 'Edit account' : 'Add account'}
      onClose={onClose}
      footer={<>
        <Btn onClick={onClose}>Cancel</Btn>
        <Btn kind="primary" type="submit" form="account-form" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
      </>}
    >
      <form id="account-form" className="form cols2" onSubmit={submit}>
        <Field label="Name" full>
          <Input value={f.name} onChange={set('name')} maxLength={100} placeholder="CIB current account" required />
        </Field>
        <Field label="Kind">
          <Select options={KIND_OPTS} value={f.kind} onChange={set('kind')} />
        </Field>
        <Field label="Held by (optional)" hint="Use this when a partner keeps the money, for example cash in their drawer.">
          <Select placeholder="Nobody" options={partnerOpts} value={f.holder_partner_id} onChange={set('holder_partner_id')} />
        </Field>
        <Field label="Opening balance (EGP)" hint="Can be negative, for example an overdraft.">
          <MoneyInput value={f.opening_balance} onChange={set('opening_balance')} />
        </Field>
        <Field label="Opening date" hint={editing ? 'Set when the account was created.' : 'Balances start counting from this date.'}>
          <Input type="date" value={f.opening_date} onChange={set('opening_date')} disabled={editing} />
        </Field>
        {editing && (
          <label className="row full" style={{ gap: 8, alignItems: 'flex-start' }}>
            <input type="checkbox" checked={f.active} onChange={(e) => setF((x) => ({ ...x, active: e.target.checked }))} style={{ marginTop: 3 }} />
            <span>Active. Inactive accounts are hidden and left out of the total.</span>
          </label>
        )}
      </form>
    </Modal>
  );
}

// ---------- Record / edit a money movement ----------
function fromRow(x) {
  const type = x.kind === 'sale' || x.kind === 'income' ? 'in' : x.kind;
  return {
    type,
    kind: x.kind === 'income' ? 'income' : 'sale',
    subtype: x.subtype || 'drawings',
    date: String(x.date).slice(0, 10),
    amount: toEgp(x.amount),
    account_id: str(x.account_id),
    to_account_id: str(x.to_account_id),
    partner_id: str(x.partner_id),
    description: x.description || '',
    notes: x.notes || '',
  };
}

function MovementModal({ row, accounts, partners, onClose, onSaved }) {
  const toast = useToast();
  const confirm = useConfirm();
  const editing = !!row;
  const [f, setF] = useState(() => (row ? fromRow(row) : {
    type: 'in', kind: 'sale', subtype: 'drawings', date: today(), amount: '', account_id: '', to_account_id: '', partner_id: '', description: '', notes: '',
  }));
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  // The stored kind: 'in' is either a sale or other income.
  const kind = f.type === 'in' ? f.kind : f.type;
  const info = MOVES.find((m) => m.value === f.type);
  const needsPartner = kind === 'capital_in' || kind === 'withdrawal';
  const accLabel = kind === 'transfer' || kind === 'withdrawal' ? 'From account' : 'Into account';

  const accOpts = accounts.filter((a) => a.active || String(a.id) === f.account_id || String(a.id) === f.to_account_id).map((a) => ({ value: String(a.id), label: a.name }));
  const partnerOpts = partners.filter((p) => p.active || String(p.id) === f.partner_id).map((p) => ({ value: String(p.id), label: p.name }));

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!amountOk(f.amount)) return toast('Enter an amount in EGP, for example 250 or 1250.50', 'bad');
    if (!f.account_id) return toast(`Choose the ${accLabel.toLowerCase()}`, 'bad');
    if (kind === 'transfer' && (!f.to_account_id || f.to_account_id === f.account_id)) return toast('Choose two different accounts', 'bad');
    if (needsPartner && !f.partner_id) return toast('Choose the partner', 'bad');
    const body = {
      kind,
      subtype: kind === 'withdrawal' ? f.subtype : null,
      date: f.date,
      amount: cleanAmount(f.amount),
      account_id: Number(f.account_id),
      to_account_id: kind === 'transfer' ? Number(f.to_account_id) : null,
      partner_id: needsPartner ? Number(f.partner_id) : null,
      description: f.description.trim() || null,
      notes: f.notes.trim() || null,
    };
    setBusy(true);
    try {
      if (editing) await patch(`/transactions/${row.id}`, body);
      else await post('/transactions', body);
      toast('Saved');
      onSaved();
      onClose();
    } catch (err) { toast(err.message, 'bad'); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (!(await confirm('Delete this movement?'))) return;
    try {
      await del(`/transactions/${row.id}`);
      toast('Movement deleted');
      onSaved();
      onClose();
    } catch (err) { toast(err.message, 'bad'); }
  };

  return (
    <Modal
      title={editing ? 'Edit movement' : 'Record money movement'}
      onClose={onClose}
      footer={<>
        {editing && <Btn kind="danger" onClick={remove} style={{ marginRight: 'auto' }}>Delete</Btn>}
        <Btn onClick={onClose}>Cancel</Btn>
        <Btn kind="primary" type="submit" form="movement-form" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
      </>}
    >
      <form id="movement-form" className="form cols2" onSubmit={submit}>
        {editing ? (
          <p className="full faint" style={{ margin: 0, fontSize: 13 }}>
            Type: <strong style={{ color: 'var(--text)' }}>{KIND_LABEL[row.kind]}</strong>. To change the type, delete this and record it again.
          </p>
        ) : (
          <div className="full" style={{ display: 'grid', gap: 8 }}>
            <div className="field">
              <span>Type</span>
              <Seg label="Movement type" value={f.type} onChange={(v) => setF((x) => ({ ...x, type: v }))} options={MOVES.map((m) => ({ value: m.value, label: m.label }))} />
            </div>
            <p className="faint" style={{ margin: 0, fontSize: 13 }}>{info.hint}</p>
          </div>
        )}

        {f.type === 'in' && (
          <div className="field full">
            <span>Kind of money in</span>
            <Seg label="Kind of money in" value={f.kind} onChange={(v) => setF((x) => ({ ...x, kind: v }))} options={[{ value: 'sale', label: 'Sales received' }, { value: 'income', label: 'Other income' }]} />
            <span className="hint">{f.kind === 'sale' ? 'Sales received, for example the courier paid cash on delivery.' : 'Other income that is not from sales.'}</span>
          </div>
        )}

        <Field label="Date">
          <Input type="date" value={f.date} onChange={set('date')} required />
        </Field>
        <Field label="Amount (EGP)">
          <MoneyInput value={f.amount} onChange={set('amount')} required />
        </Field>

        <Field label={accLabel}>
          <Select placeholder="Choose an account" options={accOpts} value={f.account_id} onChange={set('account_id')} required />
        </Field>
        {kind === 'transfer' && (
          <Field label="To account">
            <Select placeholder="Choose an account" options={accOpts} value={f.to_account_id} onChange={set('to_account_id')} required />
          </Field>
        )}
        {needsPartner && (
          <Field label="Partner">
            <Select placeholder="Choose a partner" options={partnerOpts} value={f.partner_id} onChange={set('partner_id')} required />
          </Field>
        )}
        {kind === 'withdrawal' && (
          <Field label="Why" hint="Drawings are personal spending. Reimbursement pays back an expense. Profit is a share of earnings.">
            <Select options={WITHDRAW_SUBTYPES} value={f.subtype} onChange={set('subtype')} />
          </Field>
        )}

        <Field label="Description (optional)" full>
          <Input value={f.description} onChange={set('description')} maxLength={300} />
        </Field>
        <Field label="Notes (optional)" full>
          <Textarea rows={2} value={f.notes} onChange={set('notes')} maxLength={2000} />
        </Field>
      </form>
    </Modal>
  );
}
