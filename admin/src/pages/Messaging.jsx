import { useMemo, useState } from 'react';
import { useApi, get, post, put, del, money, fmtDate, fmtTime, notifyChanged, navigate } from '../lib.js';
import { Card, Stat, Btn, Badge, Banner, Empty, Loading, ErrorBox, Field, Input, Textarea, Select, Tabs, Table, PageActions, Modal, useToast, useConfirm, useSession } from '../ui.jsx';

const TABS = [
  ['queue', 'To confirm'],
  ['trees', 'Message trees'],
  ['inbox', 'Replies'],
];
const KIND_LABEL = { confirmation: 'Confirmation', marketing: 'Marketing' };
const STATUS_TONE = { open: 'info', confirmed: 'good', declined: 'warn', closed: '', error: 'bad' };
const ACTION_OPTS = [
  { value: 'confirm', label: 'Confirm order (ship + fulfill)' },
  { value: 'decline', label: 'Customer said no' },
  { value: 'next', label: 'Go to another message' },
  { value: 'end', label: 'End the chat' },
];
const nid = () => (crypto.randomUUID ? crypto.randomUUID() : `n${Math.random().toString(36).slice(2)}`);

function blankTree(kind) {
  const root = nid();
  const yes = nid();
  const no = nid();
  const nodes = kind === 'confirmation'
    ? [
      {
        id: root, is_root: true,
        body: 'Hi {{customer_name}}, this is IVY. Please confirm order {{order_name}} ({{total}}) for {{items}}. Delivery to {{governorate}}.',
        choices: [
          { id: nid(), label: 'Confirm order', action: 'confirm', next_node_id: yes },
          { id: nid(), label: 'Not this order', action: 'decline', next_node_id: no },
        ],
      },
      {
        id: yes, is_root: false,
        body: 'Thank you. Your order {{order_name}} is confirmed and will arrive in 4 working days.',
        choices: [],
      },
      {
        id: no, is_root: false,
        body: 'Thank you. Your order {{order_name}} will be cancelled.',
        choices: [],
      },
    ]
    : [{
      id: root, is_root: true,
      body: 'Hi {{customer_name}}, IVY has an offer for you.',
      choices: [{ id: nid(), label: 'Tell me more', action: 'end', next_node_id: '' }],
    }];
  return { name: kind === 'confirmation' ? 'Order confirmation' : 'Offer', kind, active: true, nodes };
}

export default function Messaging({ sub }) {
  const tab = TABS.some(([k]) => k === sub) ? sub : 'queue';
  const status = useApi('/whatsapp');
  return (
    <>
      <PageActions>
        {status.data && (
          <span className="faint" style={{ fontSize: 13 }}>
            {status.data.connected ? `Sending from ${status.data.display_phone}` : 'WhatsApp not connected yet'}
          </span>
        )}
        <Btn icon="settings" onClick={() => navigate('settings', 'integrations')}>Connect WhatsApp</Btn>
      </PageActions>
      <Tabs value={tab} onChange={(v) => navigate('messaging', v)} tabs={TABS.map(([value, label]) => ({ value, label }))} />
      <div style={{ marginTop: 16 }}>
        {tab === 'queue' && <QueueTab status={status.data} />}
        {tab === 'trees' && <TreesTab />}
        {tab === 'inbox' && <InboxTab />}
      </div>
    </>
  );
}

function QueueTab({ status }) {
  const { can } = useSession();
  const toast = useToast();
  const { data, error, loading, reload } = useApi('/whatsapp/queue');
  const trees = useApi('/whatsapp/trees');
  const confirmTrees = (trees.data?.trees || []).filter((t) => t.kind === 'confirmation' && t.active);
  const [treeId, setTreeId] = useState('');
  const [busy, setBusy] = useState('');
  const chosen = treeId || confirmTrees[0]?.id || '';
  const orders = data?.orders || [];
  const withPhone = orders.filter((o) => o.phone);
  const waiting = withPhone.filter((o) => o.wa_status !== 'confirmed' && o.wa_status !== 'open');

  async function send(order) {
    if (!chosen) { toast('Create a confirmation tree first', 'bad'); return; }
    setBusy(order.id);
    try {
      await post('/whatsapp/send', { tree_id: chosen, order_id: order.id });
      toast(`Sent to ${order.phone}`);
      reload();
      notifyChanged();
    } catch (e) {
      toast(e.message, 'bad');
    } finally { setBusy(''); }
  }

  return (
    <>
      <ErrorBox error={error} onRetry={reload} />
      {status && !status.connected && (
        <Banner tone="warn">Connect WhatsApp Cloud API in Settings → Integrations. Number to use: {status.display_phone}.</Banner>
      )}
      {status && status.connected && !status.courier?.connected && (
        <Banner tone="info">Courier API is not connected. Confirm still marks the Shopify order fulfilled; add the shipping URL when you have it.</Banner>
      )}
      {loading && !data && <Loading rows={6} />}
      {data && (
        <>
          <div className="grid g3">
            <Stat label="Unfulfilled" value={orders.length} />
            <Stat label="With a phone" value={withPhone.length} />
            <Stat label="Not messaged yet" value={waiting.length} />
          </div>
          <div className="row" style={{ margin: '12px 0', gap: 12, flexWrap: 'wrap' }}>
            <Field label="Confirmation tree">
              <Select
                value={chosen}
                onChange={(e) => setTreeId(e.target.value)}
                options={confirmTrees.map((t) => ({ value: t.id, label: t.name }))}
                placeholder={confirmTrees.length ? undefined : 'No confirmation tree'}
              />
            </Field>
          </div>
          {!orders.length ? (
            <Empty title="No open orders">Unfulfilled sales with a phone number will show here after Shopify syncs.</Empty>
          ) : (
            <Card title="Send confirmation" flush>
              <Table
                columns={[
                  { key: 'name', label: 'Order' },
                  { key: 'customer_name', label: 'Customer' },
                  { key: 'phone', label: 'Phone', render: (r) => r.phone || <span className="faint">No phone</span> },
                  { key: 'total', label: 'Total', align: 'r', render: (r) => money(r.total) },
                  { key: 'local_date', label: 'Date', render: (r) => fmtDate(r.local_date) },
                  {
                    key: 'wa_status', label: 'WhatsApp',
                    render: (r) => (r.wa_status ? <Badge tone={STATUS_TONE[r.wa_status] || ''}>{r.wa_status}</Badge> : <span className="faint">Not sent</span>),
                  },
                  {
                    key: 'send', label: '', nosort: true,
                    render: (r) => can('orders:read') && r.phone && r.wa_status !== 'confirmed' && (
                      <Btn size="sm" kind="primary" disabled={!!busy || !status?.connected} onClick={() => send(r)}>
                        {busy === r.id ? 'Sending…' : r.wa_status === 'open' ? 'Send again' : 'Send'}
                      </Btn>
                    ),
                  },
                ]}
                rows={orders}
              />
            </Card>
          )}
        </>
      )}
    </>
  );
}

function TreesTab() {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi('/whatsapp/trees');
  const [edit, setEdit] = useState(null);
  const [kind, setKind] = useState('confirmation');

  async function open(id) {
    try {
      const d = await get(`/whatsapp/trees/${id}`);
      setEdit(d.tree);
    } catch (e) { toast(e.message, 'bad'); }
  }

  async function remove(t) {
    if (!(await confirm(`Delete “${t.name}”? Open chats keep their history.`, { confirmLabel: 'Delete' }))) return;
    try { await del(`/whatsapp/trees/${t.id}`); toast('Tree deleted'); reload(); } catch (e) { toast(e.message, 'bad'); }
  }

  return (
    <>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={4} />}
      <Banner tone="info">
        Use {'{{customer_name}}'}, {'{{order_name}}'}, {'{{total}}'}, {'{{items}}'}, {'{{governorate}}'} in the text.
        WhatsApp allows three buttons, 20 characters each. Confirm ships and fulfills; decline cancels. Point each button at a thank-you message.
      </Banner>
      {can('orders:write') && (
        <div className="row" style={{ gap: 8, margin: '12px 0', flexWrap: 'wrap' }}>
          <Btn kind="primary" icon="plus" onClick={() => { setKind('confirmation'); setEdit(blankTree('confirmation')); }}>New confirmation tree</Btn>
          <Btn icon="plus" onClick={() => { setKind('marketing'); setEdit(blankTree('marketing')); }}>New marketing tree</Btn>
        </div>
      )}
      {data && !data.trees.length && <Empty title="No trees yet">Add a confirmation tree, then send it from To confirm.</Empty>}
      {data && !!data.trees.length && (
        <Card title="Trees" flush>
          <Table
            columns={[
              { key: 'name', label: 'Name' },
              { key: 'kind', label: 'Kind', render: (t) => KIND_LABEL[t.kind] || t.kind },
              { key: 'active', label: 'Status', render: (t) => <Badge tone={t.active ? 'good' : ''}>{t.active ? 'Active' : 'Off'}</Badge> },
              {
                key: 'act', label: '', nosort: true,
                render: (t) => (
                  <div className="row" style={{ gap: 6 }}>
                    <Btn size="sm" onClick={() => open(t.id)}>Edit</Btn>
                    {can('orders:write') && <Btn size="sm" icon="trash" aria-label="Delete" onClick={() => remove(t)} />}
                  </div>
                ),
              },
            ]}
            rows={data.trees}
          />
        </Card>
      )}
      {edit && (
        <TreeEditor
          tree={edit}
          kind={edit.kind || kind}
          canWrite={can('orders:write')}
          onClose={() => setEdit(null)}
          onSaved={() => { setEdit(null); reload(); }}
        />
      )}
    </>
  );
}

function TreeEditor({ tree, canWrite, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({
    ...tree,
    nodes: (tree.nodes || []).map((n) => ({
      ...n,
      choices: (n.choices || []).map((c) => ({ ...c, next_node_id: c.next_node_id || '' })),
    })),
  }));
  const [busy, setBusy] = useState(false);
  const nodes = f.nodes;
  const setNode = (id, patch) => setF((s) => ({ ...s, nodes: s.nodes.map((n) => (n.id === id ? { ...n, ...patch } : n)) }));

  function addNode() {
    const id = nid();
    setF((s) => ({ ...s, nodes: [...s.nodes, { id, is_root: false, body: '', choices: [] }] }));
  }
  function addChoice(nodeId) {
    setF((s) => ({
      ...s,
      nodes: s.nodes.map((n) => n.id !== nodeId || n.choices.length >= 3 ? n : {
        ...n, choices: [...n.choices, { id: nid(), label: '', action: 'end', next_node_id: '' }],
      }),
    }));
  }
  function setChoice(nodeId, cid, patch) {
    setF((s) => ({
      ...s,
      nodes: s.nodes.map((n) => n.id !== nodeId ? n : {
        ...n, choices: n.choices.map((c) => (c.id === cid ? { ...c, ...patch } : c)),
      }),
    }));
  }
  function removeChoice(nodeId, cid) {
    setF((s) => ({ ...s, nodes: s.nodes.map((n) => n.id !== nodeId ? n : { ...n, choices: n.choices.filter((c) => c.id !== cid) }) }));
  }
  function removeNode(id) {
    setF((s) => ({ ...s, nodes: s.nodes.filter((n) => n.id !== id).map((n) => ({ ...n, choices: n.choices.map((c) => (c.next_node_id === id ? { ...c, next_node_id: '' } : c)) })) }));
  }

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const body = { name: f.name, kind: f.kind, active: f.active !== false, nodes: f.nodes };
      if (f.id) await put(`/whatsapp/trees/${f.id}`, body);
      else await post('/whatsapp/trees', body);
      toast('Tree saved');
      onSaved();
    } catch (err) { toast(err.message, 'bad'); } finally { setBusy(false); }
  }

  return (
    <Modal wide title={f.id ? 'Edit message tree' : 'New message tree'} onClose={onClose} footer={
      <>
        <Btn onClick={onClose}>Cancel</Btn>
        {canWrite && <Btn kind="primary" type="submit" form="wa-tree" disabled={busy}>{busy ? 'Saving…' : 'Save tree'}</Btn>}
      </>
    }>
      <form id="wa-tree" className="form cols2" onSubmit={save}>
        <Field label="Name"><Input required value={f.name} onChange={(e) => setF((s) => ({ ...s, name: e.target.value }))} disabled={!canWrite} /></Field>
        <Field label="Kind">
          <Select value={f.kind} onChange={(e) => setF((s) => ({ ...s, kind: e.target.value }))} disabled={!canWrite} options={[{ value: 'confirmation', label: 'Confirmation' }, { value: 'marketing', label: 'Marketing / offer' }]} />
        </Field>
        <Field label="Active" full>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={f.active !== false} onChange={(e) => setF((s) => ({ ...s, active: e.target.checked }))} disabled={!canWrite} />
            Use this tree when sending
          </label>
        </Field>
      </form>
      {nodes.map((n, i) => (
        <Card key={n.id} title={`Message ${i + 1}${n.is_root ? ' (starts here)' : ''}`} actions={
          canWrite && nodes.length > 1 && !n.is_root ? <Btn size="sm" icon="trash" aria-label="Remove message" onClick={() => removeNode(n.id)} /> : null
        }>
          <Field label="Text" full>
            <Textarea rows={4} value={n.body} onChange={(e) => setNode(n.id, { body: e.target.value })} disabled={!canWrite} />
          </Field>
          {(n.choices || []).map((c) => (
            <div key={c.id} className="form cols2" style={{ marginTop: 8 }}>
              <Field label="Button (max 20 characters)">
                <Input maxLength={20} value={c.label} onChange={(e) => setChoice(n.id, c.id, { label: e.target.value })} disabled={!canWrite} />
              </Field>
              <Field label="When they tap it">
                <Select value={c.action} onChange={(e) => setChoice(n.id, c.id, { action: e.target.value })} disabled={!canWrite} options={ACTION_OPTS} />
              </Field>
              {['next', 'confirm', 'decline'].includes(c.action) && (
                <Field label="Then show (thank-you message)" full>
                  <Select
                    value={c.next_node_id}
                    onChange={(e) => setChoice(n.id, c.id, { next_node_id: e.target.value })}
                    disabled={!canWrite}
                    placeholder="Choose a message"
                    options={nodes.filter((x) => x.id !== n.id).map((x, idx) => ({ value: x.id, label: `Message ${nodes.indexOf(x) + 1}: ${(x.body || '').slice(0, 40)}` || `Message ${idx + 1}` }))}
                  />
                </Field>
              )}
              {canWrite && <Btn size="sm" onClick={() => removeChoice(n.id, c.id)}>Remove button</Btn>}
            </div>
          ))}
          {canWrite && (n.choices || []).length < 3 && (
            <Btn size="sm" icon="plus" onClick={() => addChoice(n.id)} style={{ marginTop: 8 }}>Add button</Btn>
          )}
        </Card>
      ))}
      {canWrite && <Btn icon="plus" onClick={addNode}>Add follow-up message</Btn>}
    </Modal>
  );
}

function InboxTab() {
  const { data, error, loading, reload } = useApi('/whatsapp/conversations');
  const [open, setOpen] = useState(null);
  const detail = useApi(open ? `/whatsapp/conversations/${open}` : '', [open]);
  const rows = data?.conversations || [];
  const counts = useMemo(() => {
    const c = { open: 0, confirmed: 0, declined: 0, error: 0 };
    for (const r of rows) if (c[r.status] != null) c[r.status] += 1;
    return c;
  }, [rows]);

  return (
    <>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Loading rows={5} />}
      {data && (
        <>
          <div className="grid g4">
            <Stat label="Waiting" value={counts.open} />
            <Stat label="Confirmed" value={counts.confirmed} />
            <Stat label="Declined" value={counts.declined} />
            <Stat label="Needs a look" value={counts.error} />
          </div>
          {!rows.length ? <Empty title="No replies yet">Send a confirmation from To confirm. Replies land here.</Empty> : (
            <Card title="Conversations" flush>
              <Table
                columns={[
                  { key: 'updated_at', label: 'Updated', render: (r) => fmtTime(r.updated_at) },
                  { key: 'phone', label: 'Phone' },
                  { key: 'order_name', label: 'Order', render: (r) => r.order_name || '—' },
                  { key: 'customer_name', label: 'Customer' },
                  { key: 'status', label: 'Status', render: (r) => <Badge tone={STATUS_TONE[r.status] || ''}>{r.status}</Badge> },
                ]}
                rows={rows}
                onRowClick={(r) => setOpen(r.id)}
              />
            </Card>
          )}
        </>
      )}
      {open && (
        <Modal title="Conversation" onClose={() => setOpen(null)}>
          {detail.loading && <Loading rows={4} />}
          <ErrorBox error={detail.error} onRetry={detail.reload} />
          {detail.data?.conversation && (
            <ol style={{ margin: 0, paddingLeft: 18 }}>
              {(detail.data.conversation.messages || []).map((m) => (
                <li key={m.id} style={{ marginBottom: 10 }}>
                  <strong>{m.direction === 'out' ? 'IVY' : 'Customer'}</strong>
                  <span className="faint"> · {fmtTime(m.created_at)}</span>
                  <div>{m.body || '(button tap)'}</div>
                </li>
              ))}
            </ol>
          )}
          {detail.data?.conversation?.error && <Banner tone="bad">{detail.data.conversation.error}</Banner>}
        </Modal>
      )}
    </>
  );
}
