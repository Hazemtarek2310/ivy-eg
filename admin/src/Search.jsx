// Global search and quick navigation (Ctrl/⌘ + K). Pages are matched locally; orders, customers,
// products and money are searched on the server, which only returns what the role may see.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { get, money } from './lib.js';
import { Icon } from './ui.jsx';

const TYPE = {
  page: ['arrow', 'Go to'], order: ['orders', 'Orders'], customer: ['person', 'Customers'], product: ['box', 'Products'],
  expense: ['receipt', 'Expenses'], money: ['wallet', 'Money'],
};

export function SearchButton({ onOpen }) {
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <button type="button" className="search-btn" onClick={onOpen} aria-label="Search (Ctrl K)">
      <Icon name="search" /><span>Search orders, customers…</span><kbd>{mac ? '⌘' : 'Ctrl'} K</kbd>
    </button>
  );
}

/** pages: [{ id, label, sub? }] the role can open. */
export function SearchPalette({ open, onClose, pages }) {
  const [q, setQ] = useState('');
  const [remote, setRemote] = useState([]);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState(0);
  const input = useRef(null);
  const list = useRef(null);

  useEffect(() => { if (open) { setQ(''); setRemote([]); setSel(0); setTimeout(() => input.current?.focus(), 0); } }, [open]);
  useEffect(() => {
    if (!open || q.trim().length < 2) { setRemote([]); return undefined; }
    setBusy(true);
    const t = setTimeout(() => {
      get(`/search?q=${encodeURIComponent(q.trim())}`).then((d) => setRemote(d.results)).catch(() => setRemote([])).finally(() => setBusy(false));
    }, 180);
    return () => clearTimeout(t);
  }, [q, open]);

  const results = useMemo(() => {
    const s = q.trim().toLowerCase();
    const pageHits = pages.filter((p) => !s || p.label.toLowerCase().includes(s) || p.id.includes(s)).slice(0, s ? 5 : 8)
      .map((p) => ({ type: 'page', id: p.id + (p.sub || ''), title: p.label, link: p.sub ? `${p.id}/${p.sub}` : p.id }));
    return [...pageHits, ...remote];
  }, [q, remote, pages]);
  useEffect(() => { setSel(0); }, [results.length]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [sel]);

  if (!open) return null;
  const go = (r) => { onClose(); window.location.hash = `/${r.link}`; };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((x) => Math.min(results.length - 1, x + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((x) => Math.max(0, x - 1)); }
    else if (e.key === 'Enter' && results[sel]) { e.preventDefault(); go(results[sel]); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };
  let lastType = null;
  return createPortal(
    <div className="palette-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search">
        <div className="palette-in">
          <Icon name="search" />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder="Search orders, customers, products, expenses, or go to a page"
            aria-label="Search" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={results[sel] ? `pi-${sel}` : undefined} />
          <kbd>Esc</kbd>
        </div>
        <div className="palette-list" id="palette-list" role="listbox" ref={list}>
          {results.length === 0 && <div className="palette-empty">{busy ? 'Searching…' : q.trim().length < 2 ? 'Type at least 2 letters' : 'Nothing found'}</div>}
          {results.map((r, i) => {
            const head = r.type !== lastType ? TYPE[r.type]?.[1] : null; lastType = r.type;
            return (
              <div key={`${r.type}:${r.id}`}>
                {head && <div className="palette-group">{head}</div>}
                <div id={`pi-${i}`} className="palette-item" role="option" aria-selected={i === sel} style={{ animationDelay: `${Math.min(i, 8) * 20}ms` }}
                  onMouseMove={() => setSel(i)} onClick={() => go(r)}>
                  <Icon name={TYPE[r.type]?.[0] || 'arrow'} />
                  <span className="t">{r.title}</span>
                  {r.sub && <span className="s">{r.sub}</span>}
                  {r.amount != null && <span className="s num">{money(r.amount)}</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
