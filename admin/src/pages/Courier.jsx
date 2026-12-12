import { useCallback, useEffect, useState } from 'react';
import { useApi, post, del, money, num, fmtDate, today, notifyChanged, navigate, qs } from '../lib.js';
import { Card, Stat, Btn, Badge, Banner, Empty, Loading, ErrorBox, Field, Input, Select, MoneyInput, Modal, Table, Tabs, Seg, PageActions, useToast, useConfirm, useSession } from '../ui.jsx';

// Column mapping fields, in the order the wizard shows them.
const FIELDS = [
  ['order', 'Order number', 'The Shopify order name, like #1234. Used to match shipments to orders.'],
  ['tracking', 'Tracking number', 'Used when the order number is missing.'],
  ['status', 'Status', 'Rows whose status says returned, refused or cancelled count as returns.'],
  ['cod_collected', 'COD collected', 'Required. Cash the courier collected from the customer.'],
  ['fee', 'Courier fee', 'Delivery fee charged for each shipment.'],
  ['return_fee', 'Return fee', 'Fee charged for a shipment that came back.'],
  ['date', 'Date', 'Delivery or return date of each row.'],
];

const setField = (setF) => (k) => (e) => { const v = e.target.value; setF((s) => ({ ...s, [k]: v })); };
const parseEgp = (x) => parseFloat(String(x ?? '').replace(/,/g, '')) || 0;

export default function Courier({ sub }) {
  const { can } = useSession();
  const { data, error, loading, reload } = useApi('/courier');
  const accounts = useApi('/accounts');
  const [importing, setImporting] = useState(false);
  const close = useCallback(() => setImporting(false), []);
  const done = useCallback(() => { setImporting(false); reload(); notifyChanged(); }, [reload]);
  // Shipments first (needs orders:read), then statements and COD.
  const tabs = [...(can('orders:read') ? [['shipments', 'Shipments']] : []), ['statements', 'Statements & COD']];
  const tab = tabs.some(([k]) => k === sub) ? sub : tabs[0][0];

  return (
    <>
      <PageActions>
        {can('money:write') && <Btn kind="primary" icon="upload" onClick={() => setImporting(true)}>Import statement</Btn>}
      </PageActions>
      <Tabs value={tab} onChange={(v) => navigate('courier', v)} tabs={tabs.map(([value, label]) => ({ value, label }))} />
      <div style={{ marginTop: 16 }}>
        {tab === 'shipments' && <ShipmentsTab />}
        {tab === 'statements' && (
          <>
            <ErrorBox error={error} onRetry={reload} />
            {loading && !data && (
              <div className="grid g4">{[0, 1, 2, 3].map((i) => <div key={i} className="card"><Loading rows={2} /></div>)}</div>
            )}
            {data && <CourierBody d={data} onChanged={reload} />}
          </>
        )}
      </div>
      {importing && (
        <ImportModal
          courierAccounts={data?.courier_accounts || []}
          payoutAccounts={(accounts.data?.accounts || []).filter((a) => a.active)}
          onClose={close}
          onDone={done}
        />
      )}
    </>
  );
}

function CourierBody({ d, onChanged }) {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const [markFor, setMarkFor] = useState(null); // statement whose orders are being marked paid in Shopify
  const closeMark = useCallback(() => setMarkFor(null), []);
  const collected = d.statements.reduce((s, x) => s + x.collected, 0);
  const fees = d.statements.reduce((s, x) => s + x.fees, 0);

  async function remove(s) {
    if (!(await confirm(`Delete the ${s.courier} statement from ${fmtDate(s.statement_date)}? This also removes the money records it created.`))) return;
    try {
      await del(`/courier/${s.id}`);
      toast('Statement deleted');
      onChanged();
      notifyChanged();
    } catch (e) {
      toast(e.message, 'bad');
    }
  }

  const statementColumns = [
    { key: 'statement_date', label: 'Date', render: (s) => fmtDate(s.statement_date) },
    { key: 'courier', label: 'Courier' },
    { key: 'reference', label: 'Reference', render: (s) => s.reference || '—' },
    { key: 'shipments', label: 'Shipments', align: 'r', render: (s) => num(s.shipments) },
    { key: 'collected', label: 'Collected', align: 'r', render: (s) => money(s.collected) },
    { key: 'fees', label: 'Fees', align: 'r', render: (s) => money(s.fees) },
    { key: 'payout', label: 'Paid out', align: 'r', render: (s) => money(s.payout) },
  ];
  if (can('money:write') || can('integrations:manage')) statementColumns.push({
    key: 'actions', label: 'Actions', nosort: true,
    render: (s) => (
      <span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
        {can('integrations:manage') && <Btn size="sm" onClick={() => setMarkFor(s)}>Mark paid in Shopify</Btn>}
        {can('money:write') && <Btn icon="trash" aria-label={`Delete statement from ${fmtDate(s.statement_date)}`} onClick={() => remove(s)} />}
      </span>
    ),
  });

  return (
    <>
      <div className="grid g4">
        <Stat label="COD not yet on a statement" value={money(d.pending_total)} foot={`${num(d.pending.length)} orders`} title="Shipped COD orders the courier has not reported yet" />
        <Stat label="Collected on statements" value={money(collected)} foot={`${num(d.statements.length)} statements`} />
        <Stat label="Courier fees" value={money(fees)} title="Delivery and return fees the courier charged" />
        <Stat label="Returned shipments" value={num(d.returned.length)} />
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title="Statements" sub="Newest first">
          {d.statements.length ? (
            <Table rows={d.statements} columns={statementColumns} />
          ) : (
            <Empty title="No statements yet">Import the courier's CSV statement to match the COD and fees to your orders.</Empty>
          )}
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title="Shipped COD orders not on any statement yet" sub="Cash the courier should still report">
          {d.pending.length ? (
            <Table
              rows={d.pending}
              columns={[
                { key: 'name', label: 'Order' },
                { key: 'local_date', label: 'Date', render: (o) => fmtDate(o.local_date) },
                { key: 'customer_name', label: 'Customer', render: (o) => o.customer_name || '—' },
                { key: 'governorate', label: 'Governorate', render: (o) => o.governorate || '—' },
                { key: 'total', label: 'Total', align: 'r', render: (o) => money(o.total) },
              ]}
              footer={['Total', '', '', '', money(d.pending_total)]}
            />
          ) : (
            <Empty title="Nothing waiting">Every shipped COD order is on a statement.</Empty>
          )}
        </Card>
      </div>

      <div style={{ marginTop: 16 }}>
        <Card title="Returned shipments" sub="Latest 100">
          {d.returned.length ? (
            <Table
              rows={d.returned}
              columns={[
                { key: 'order_name', label: 'Order', render: (s) => s.order_name || '—' },
                { key: 'tracking', label: 'Tracking', render: (s) => (s.tracking ? <span className="mono">{s.tracking}</span> : '—') },
                { key: 'date', label: 'Date', render: (s) => fmtDate(s.date) },
                { key: 'total', label: 'Order total', align: 'r', render: (s) => money(s.total) },
                { key: 'charged', label: 'Fees charged', align: 'r', sort: (s) => (s.fee == null && s.return_fee == null ? -1 : (s.fee ?? 0) + (s.return_fee ?? 0)), render: (s) => (s.fee == null && s.return_fee == null ? '—' : money((s.fee ?? 0) + (s.return_fee ?? 0))) },
              ]}
            />
          ) : (
            <Empty title="No returns">Returned shipments show up here after you import a statement.</Empty>
          )}
        </Card>
      </div>
      {markFor && <MarkPaidModal statement={markFor} onClose={closeMark} />}
    </>
  );
}

// Shipments board: orders not shipped, with the courier, delivered or returned (last 60 days of order dates).
const GROUP_LABEL = { not_shipped: 'Not shipped', with_courier: 'With courier', delivered: 'Delivered', returned: 'Returned' };
const PURPOSE_LABEL = { sale: 'Sale', influencer: 'Influencer', ugc: 'UGC', giveaway: 'Giveaway', friends_family: 'Friends & family', other_gift: 'Other gift' };

function ShipmentsTab() {
  const [group, setGroup] = useState('not_shipped');
  const [stuckOnly, setStuckOnly] = useState(false);
  const { data, error, loading, reload } = useApi(`/shipments${qs({ group })}`);
  const counts = data?.counts;
  const rows = data ? (stuckOnly ? data.rows.filter((r) => r.stuck) : data.rows) : [];
  const columns = [
    { key: 'name', label: 'Order' },
    { key: 'local_date', label: 'Date', render: (r) => fmtDate(r.local_date) },
    { key: 'customer_name', label: 'Customer', render: (r) => r.customer_name || '—' },
    { key: 'governorate', label: 'Governorate', render: (r) => r.governorate || '—' },
    { key: 'total', label: 'Total', align: 'r', render: (r) => money(r.total) },
    { key: 'purpose', label: 'Purpose', render: (r) => PURPOSE_LABEL[r.purpose] || r.purpose },
    { key: 'group', label: 'Status', render: (r) => (
      <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        {GROUP_LABEL[r.group]}
        {r.stuck && <Badge tone="bad">Stuck</Badge>}
        {r.courier_status === 'lost' && <Badge tone="bad">Lost or damaged</Badge>}
        {r.problem && r.group === 'with_courier' && <span className="faint" title="The courier's latest problem with this parcel">{r.problem}{r.attempts ? ` · ${r.attempts} ${r.attempts === 1 ? 'try' : 'tries'}` : ''}</span>}
      </span>
    ) },
    { key: 'days', label: 'Days', align: 'r', render: (r) => num(r.days) },
    { key: 'tracking_number', label: 'Tracking', render: (r) => (r.tracking_number ? <span className="mono">{[r.tracking_company, r.tracking_number].filter(Boolean).join(' ')}</span> : '—') },
  ];
  return (
    <Card title="Shipments" sub="Orders from the last 60 days. Longest wait first.">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <Seg label="Shipment status" value={group} onChange={setGroup} options={Object.keys(GROUP_LABEL).map((g) => ({ value: g, label: counts ? `${GROUP_LABEL[g]} · ${num(counts[g])}` : GROUP_LABEL[g] }))} />
        <Btn size="sm" kind={stuckOnly ? 'primary' : ''} aria-pressed={stuckOnly} onClick={() => setStuckOnly((x) => !x)}>
          Stuck only{data ? ` · ${num(data.rows.filter((r) => r.stuck).length)}` : ''}
        </Btn>
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={3} />}
      {data && <Table rows={rows} columns={columns} empty={stuckOnly ? 'Nothing stuck in this group' : 'Nothing in this group'} />}
    </Card>
  );
}

const RESULT_BADGE = {
  done: <Badge tone="good">Done</Badge>,
  failed: <Badge tone="bad">Failed</Badge>,
  skipped: <Badge>Skipped</Badge>,
};

// Preview first (dry run), then confirm. Nothing is written to Shopify until the second call.
function MarkPaidModal({ statement, onClose }) {
  const [preview, setPreview] = useState(null); // { orders, skipped }
  const [results, setResults] = useState(null); // [{ name, key, status, reason, _k }]
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    post('/shopify/actions/mark-paid', { statement_id: statement.id, dry_run: true })
      .then((p) => { if (alive) setPreview(p); })
      .catch((e) => { if (alive) setError(e.message); })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [statement.id]);

  async function confirmMark() {
    setBusy(true);
    setError(null);
    try {
      const r = await post('/shopify/actions/mark-paid', { statement_id: statement.id, dry_run: false });
      setResults((r.results || []).map((x, i) => ({ ...x, _k: i })));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const orders = preview?.orders || [];
  const n = orders.length;
  const skipped = Array.isArray(preview?.skipped) ? preview.skipped.length : preview?.skipped || 0;
  const orderTotal = orders.reduce((s, o) => s + (o.total || 0), 0);
  const count = (status) => (results || []).filter((r) => r.status === status).length;

  return (
    <Modal
      title="Mark paid in Shopify"
      onClose={onClose}
      footer={results ? (
        <Btn kind="primary" onClick={onClose}>Done</Btn>
      ) : (
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          {n > 0 && (
            <Btn kind="primary" disabled={busy} onClick={confirmMark}>
              {busy ? 'Marking…' : `Mark ${num(n)} ${n === 1 ? 'order' : 'orders'} paid in Shopify`}
            </Btn>
          )}
        </>
      )}
    >
      <div className="form">
        {error && <Banner tone="bad">{error}</Banner>}
        {busy && !preview && !results && <Loading rows={3} />}

        {results ? (
          <>
            <p style={{ margin: 0 }}>{num(count('done'))} done, {num(count('failed'))} failed, {num(count('skipped'))} skipped.</p>
            <Table
              rows={results}
              rowKey={(r) => r._k}
              columns={[
                { key: 'name', label: 'Order' },
                { key: 'status', label: 'Result', nosort: true, render: (r) => RESULT_BADGE[r.status] || <Badge>{r.status}</Badge> },
                { key: 'reason', label: 'Reason', nosort: true, render: (r) => r.reason || '—' },
              ]}
            />
          </>
        ) : preview && (n ? (
          <>
            <p style={{ margin: 0 }}>These cash-on-delivery orders were delivered and collected. Shopify still shows them as unpaid.</p>
            <Table
              rows={orders}
              columns={[
                { key: 'name', label: 'Order' },
                { key: 'total', label: 'Total', align: 'r', render: (o) => money(o.total) },
              ]}
              footer={['Total', money(orderTotal)]}
            />
            {skipped > 0 && <p className="faint" style={{ margin: 0 }}>{num(skipped)} skipped. They are already paid or not from Shopify.</p>}
          </>
        ) : (
          <Banner tone="info">Nothing to mark: these orders are already paid or not from Shopify.</Banner>
        ))}
      </div>
    </Modal>
  );
}

function ImportModal({ courierAccounts, payoutAccounts, onClose, onDone }) {
  const toast = useToast();
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState(null); // { name, csv }
  const [preview, setPreview] = useState(null);
  const [map, setMap] = useState({});
  const [f, setF] = useState({ courier: 'Accurate', statement_date: today(), reference: '', courier_account_id: '', payout: '', payout_account_id: '' });
  const set = setField(setF);

  async function onFile(e) {
    const picked = e.target.files?.[0];
    if (!picked) return;
    setBusy(true);
    try {
      const csv = await picked.text();
      const p = await post('/courier/preview', { csv });
      setFile({ name: picked.name, csv });
      setPreview(p);
      setMap(Object.fromEntries(FIELDS.map(([k]) => [k, p.mapping?.[k] || ''])));
    } catch (err) {
      setFile(null);
      setPreview(null);
      toast(err.message, 'bad');
    } finally {
      setBusy(false);
    }
  }

  async function doImport() {
    setBusy(true);
    try {
      const res = await post('/courier/import', {
        csv: file.csv,
        filename: file.name,
        mapping: map,
        courier: f.courier.trim(),
        statement_date: f.statement_date,
        reference: f.reference,
        courier_account_id: Number(f.courier_account_id),
        payout: f.payout,
        payout_account_id: f.payout_account_id ? Number(f.payout_account_id) : null,
      });
      toast(`Imported ${res.shipments} shipments (${res.matched} matched to orders)`);
      onDone();
    } catch (err) {
      toast(err.message, 'bad');
      setBusy(false);
    }
  }

  const hasId = !!(map.order || map.tracking);
  const hasCod = !!map.cod_collected;
  const payoutNum = parseEgp(f.payout);
  const needsPayoutAccount = payoutNum > 0 && !f.payout_account_id;
  const detailsOk = !!f.courier.trim() && !!f.statement_date && !!f.courier_account_id && !needsPayoutAccount;

  const sampleRows = preview ? preview.sample.map((cells, i) => ({ id: i, ...Object.fromEntries(cells.map((c, j) => [`c${j}`, c])) })) : [];
  const sampleCols = preview ? preview.headers.map((h, j) => ({ key: `c${j}`, label: h || `Column ${j + 1}`, nosort: true })) : [];

  const nextDisabled = busy || (step === 0 ? !preview : !(hasId && hasCod));

  return (
    <Modal
      wide
      title="Import courier statement"
      onClose={onClose}
      footer={<>
        {step > 0 && <Btn onClick={() => setStep(step - 1)} disabled={busy}>Back</Btn>}
        <Btn onClick={onClose}>Cancel</Btn>
        {step < 2
          ? <Btn kind="primary" onClick={() => setStep(step + 1)} disabled={nextDisabled}>Next</Btn>
          : <Btn kind="primary" onClick={doImport} disabled={busy || !detailsOk}>{busy ? 'Importing…' : 'Import'}</Btn>}
      </>}
    >
      <p className="faint" style={{ margin: '0 0 12px' }}>Step {step + 1} of 3: {['choose the file', 'match the columns', 'enter the details'][step]}</p>

      {step === 0 && (
        <div className="form">
          <Field label="Courier statement (CSV)" hint="Export the statement from the courier as CSV (Excel → Save as CSV).">
            <input type="file" accept=".csv,text/csv" className="input" onChange={onFile} disabled={busy} />
          </Field>
          {busy && <Loading rows={2} />}
          {preview && <Banner tone="info">{file.name}: {num(preview.count)} shipments found.</Banner>}
        </div>
      )}

      {step === 1 && preview && (
        <div className="form">
          {!hasId && <Banner tone="warn">Match the order number or the tracking number column.</Banner>}
          {!hasCod && <Banner tone="warn">Match the COD collected column.</Banner>}
          <div className="form cols2">
            {FIELDS.map(([k, label, hint]) => (
              <Field key={k} label={label} hint={hint}>
                <Select
                  value={map[k] || ''}
                  placeholder="— not in file —"
                  options={preview.headers.filter(Boolean)}
                  onChange={(e) => setMap((m) => ({ ...m, [k]: e.target.value }))}
                />
              </Field>
            ))}
          </div>
          <p className="faint" style={{ margin: 0 }}>First rows from the file</p>
          <Table rows={sampleRows} columns={sampleCols} empty="The file has no rows" />
        </div>
      )}

      {step === 2 && (
        <div className="form cols2">
          <div className="full">
            <Banner tone="info">
              This records the COD collected into the courier account, the fees as an expense, and the payout as a transfer to your bank.
            </Banner>
          </div>
          {courierAccounts.length === 0 && (
            <div className="full">
              <Banner tone="warn">
                There is no courier account yet. Add one with the kind “Courier (COD)” in <a className="tap-link" href="#/accounts">Cash & accounts</a>.
              </Banner>
            </div>
          )}
          <Field label="Courier name"><Input required value={f.courier} onChange={set('courier')} /></Field>
          <Field label="Statement date"><Input type="date" required value={f.statement_date} onChange={set('statement_date')} /></Field>
          <Field label="Reference" hint="The statement number from the courier, if it has one."><Input value={f.reference} onChange={set('reference')} /></Field>
          <Field label="Courier account" hint="Where the COD cash sits until the courier pays out.">
            <Select
              value={f.courier_account_id}
              onChange={set('courier_account_id')}
              placeholder="Choose an account"
              options={courierAccounts.map((a) => ({ value: String(a.id), label: a.name }))}
            />
          </Field>
          <Field label="Payout received (EGP)" hint="What the courier transferred to you. Leave empty if nothing has been paid yet.">
            <MoneyInput value={f.payout} onChange={set('payout')} />
          </Field>
          <Field label="Paid into" hint="The account that received the payout.">
            <Select
              value={f.payout_account_id}
              onChange={set('payout_account_id')}
              placeholder="No transfer"
              options={payoutAccounts.map((a) => ({ value: String(a.id), label: a.name }))}
            />
          </Field>
          {needsPayoutAccount && <p className="error-text full" style={{ margin: 0 }}>Choose the account the payout went into.</p>}
        </div>
      )}
    </Modal>
  );
}
