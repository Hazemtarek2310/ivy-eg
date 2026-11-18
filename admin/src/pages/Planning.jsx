import { useCallback, useState } from 'react';
import { useApi, post, patch, del, fmtDay, monthName, today } from '../lib.js';
import { Card, Btn, Badge, Empty, Loading, ErrorBox, Field, Input, Textarea, Select, Seg, Modal, PageActions, useToast, useConfirm, useSession } from '../ui.jsx';

const STATUS = [['open', 'Open'], ['doing', 'Doing'], ['done', 'Done']];
const STATUS_LABEL = Object.fromEntries(STATUS);
const KINDS = [['task', 'Task'], ['drop', 'Drop'], ['shoot', 'Shoot'], ['content', 'Content'], ['campaign', 'Campaign'], ['meeting', 'Meeting']];
const KIND_LABEL = Object.fromEntries(KINDS);
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const kindColor = (kind) => `var(--series-${(Math.max(0, KINDS.findIndex(([k]) => k === kind))) % 8 + 1})`;

const setField = (setF) => (k) => (e) => { const v = e.target.value; setF((s) => ({ ...s, [k]: v })); };

export default function Planning() {
  const { can } = useSession();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, loading, reload } = useApi('/tasks');
  // Partners are only readable with money:read; without it the assignee picker stays hidden.
  const canAssign = can('money:read');
  const partners = useApi(canAssign ? '/partners' : null);
  const people = partners.data?.partners || [];
  const [view, setView] = useState('board');
  const [adding, setAdding] = useState(false);
  const close = useCallback(() => setAdding(false), []);
  const saved = useCallback(() => { setAdding(false); reload(); }, [reload]);
  const canWrite = can('tasks:write');
  const tasks = data?.tasks || [];

  async function move(t, status) {
    try {
      await patch(`/tasks/${t.id}`, { status });
      toast(`Moved to ${STATUS_LABEL[status].toLowerCase()}`);
      reload();
    } catch (e) {
      toast(e.message, 'bad');
    }
  }

  async function remove(t) {
    if (!(await confirm('Delete this task?'))) return;
    try {
      await del(`/tasks/${t.id}`);
      toast('Task deleted');
      reload();
    } catch (e) {
      toast(e.message, 'bad');
    }
  }

  return (
    <>
      <PageActions>
        <Seg label="View" value={view} onChange={setView} options={[{ value: 'board', label: 'Board' }, { value: 'calendar', label: 'Calendar' }]} />
        {canWrite && <Btn kind="primary" icon="plus" onClick={() => setAdding(true)}>Add</Btn>}
      </PageActions>
      <ErrorBox error={error} onRetry={reload} />
      {loading && !data && <Card><Loading rows={5} /></Card>}
      {data && (view === 'board'
        ? <Board tasks={tasks} canWrite={canWrite} onMove={move} onDelete={remove} />
        : <Calendar tasks={tasks} />)}
      {adding && <AddTaskModal people={people} canAssign={canAssign} onClose={close} onSaved={saved} />}
    </>
  );
}

// ---------------- Board ----------------
function Board({ tasks, canWrite, onMove, onDelete }) {
  if (!tasks.length) {
    return (
      <Card>
        <Empty title="No tasks yet">Add drops, shoots, content and campaigns so the team can see what is coming.</Empty>
      </Card>
    );
  }
  return (
    <div className="grid g3">
      {STATUS.map(([status, label]) => {
        const items = tasks.filter((t) => t.status === status);
        return (
          <Card key={status} title={label} sub={String(items.length)}>
            {items.length
              ? items.map((t) => <TaskItem key={t.id} t={t} canWrite={canWrite} onMove={onMove} onDelete={onDelete} />)
              : <p className="faint" style={{ margin: 0 }}>Nothing here.</p>}
          </Card>
        );
      })}
    </div>
  );
}

function TaskItem({ t, canWrite, onMove, onDelete }) {
  const overdue = !!t.due && t.due < today() && t.status !== 'done';
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: 12, marginBottom: 10, minWidth: 0 }}>
      <div className="row between" style={{ alignItems: 'flex-start', gap: 8 }}>
        <strong style={{ overflowWrap: 'anywhere' }}>{t.title}</strong>
        {canWrite && <Btn icon="trash" aria-label={`Delete ${t.title}`} onClick={() => onDelete(t)} />}
      </div>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
        <Badge>{KIND_LABEL[t.kind] || t.kind}</Badge>
        {t.due && (
          <span className={overdue ? 'bad' : 'faint'} style={{ fontSize: 12.5 }}>
            {fmtDay(t.due)}{overdue ? ' · overdue' : ''}
          </span>
        )}
        <span className="faint" style={{ fontSize: 12.5 }}>{t.assignee || 'Unassigned'}</span>
      </div>
      {t.notes && <p className="faint" style={{ fontSize: 12.5, margin: '6px 0 0' }}>{t.notes}</p>}
      {canWrite && (
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
          {STATUS.filter(([k]) => k !== t.status).map(([k, label]) => (
            <Btn key={k} size="sm" onClick={() => onMove(t, k)}>{`→ ${label}`}</Btn>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------- Calendar ----------------
function Calendar({ tasks }) {
  const now = today();
  const [month, setMonth] = useState(now.slice(0, 7));
  const [y, m] = month.split('-').map(Number);
  // Monday-first offset: getUTCDay() is 0 for Sunday, so shift by 6 and wrap.
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [
    ...Array(lead).fill(null),
    ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ];
  while (cells.length % 7) cells.push(null);

  const byDay = new Map();
  for (const t of tasks) if (t.due) byDay.set(t.due, [...(byDay.get(t.due) || []), t]);
  const undated = tasks.filter((t) => !t.due);
  const shift = (n) => setMonth(new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7));

  return (
    <Card
      title={monthName(month)}
      actions={
        <div className="row" style={{ gap: 6 }}>
          <Btn aria-label="Previous month" onClick={() => shift(-1)}>‹</Btn>
          <Btn onClick={() => setMonth(now.slice(0, 7))}>Today</Btn>
          <Btn aria-label="Next month" onClick={() => shift(1)}>›</Btn>
        </div>
      }
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 4 }}>
        {WEEKDAYS.map((d) => <div key={d} className="faint" style={{ fontSize: 12, textAlign: 'center' }}>{d}</div>)}
        {cells.map((d, i) => d ? (
          <div key={d} style={{ minWidth: 0, minHeight: 74, border: '1px solid var(--border)', borderRadius: 6, padding: 4, background: d === now ? 'var(--info-bg)' : 'transparent' }}>
            <div style={{ fontSize: 12, fontWeight: d === now ? 700 : 500, color: 'var(--text-2)' }}>{Number(d.slice(8))}</div>
            {(byDay.get(d) || []).map((t) => <CalendarChip key={t.id} t={t} />)}
          </div>
        ) : <div key={`blank-${i}`} />)}
      </div>
      {undated.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div className="faint" style={{ fontSize: 12.5, marginBottom: 4 }}>No due date</div>
          {undated.map((t) => <CalendarChip key={t.id} t={t} />)}
        </div>
      )}
      {!tasks.length && <p className="faint" style={{ margin: '12px 0 0' }}>No tasks yet. Use Add to plan the first one.</p>}
    </Card>
  );
}

function CalendarChip({ t }) {
  const c = kindColor(t.kind);
  const done = t.status === 'done';
  return (
    <div
      title={`${t.title} · ${KIND_LABEL[t.kind] || t.kind} · ${STATUS_LABEL[t.status] || t.status}`}
      style={{
        marginTop: 3, padding: '1px 4px', borderLeft: `3px solid ${c}`, borderRadius: 4,
        background: `color-mix(in srgb, ${c} 16%, var(--surface))`,
        fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        opacity: done ? 0.55 : 1, textDecoration: done ? 'line-through' : 'none',
      }}
    >
      {t.title}
    </div>
  );
}

// ---------------- Add task ----------------
function AddTaskModal({ people, canAssign, onClose, onSaved }) {
  const toast = useToast();
  const [f, setF] = useState({ title: '', kind: 'task', due: today(), assignee_partner_id: '', notes: '' });
  const [saving, setSaving] = useState(false);
  const set = setField(setF);

  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await post('/tasks', f);
      toast('Task added');
      onSaved();
    } catch (err) {
      toast(err.message, 'bad');
      setSaving(false);
    }
  }

  return (
    <Modal title="New task" onClose={onClose} footer={<>
      <Btn onClick={onClose}>Cancel</Btn>
      <Btn kind="primary" type="submit" form="taskForm" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Btn>
    </>}>
      <form id="taskForm" className="form cols2" onSubmit={submit}>
        <Field label="Title" full><Input required value={f.title} onChange={set('title')} /></Field>
        <Field label="Type">
          <Select value={f.kind} onChange={set('kind')} options={KINDS.map(([value, label]) => ({ value, label }))} />
        </Field>
        <Field label="Due date"><Input type="date" value={f.due} onChange={set('due')} /></Field>
        {canAssign && (
          <Field label="Assignee">
            <Select
              value={f.assignee_partner_id}
              onChange={set('assignee_partner_id')}
              placeholder="Nobody yet"
              options={people.map((p) => ({ value: String(p.id), label: p.name }))}
            />
          </Field>
        )}
        <Field label="Notes" full><Textarea rows={3} value={f.notes} onChange={set('notes')} /></Field>
      </form>
    </Modal>
  );
}
