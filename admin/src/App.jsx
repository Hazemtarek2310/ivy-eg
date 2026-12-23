import { useCallback, useEffect, useState, lazy, Suspense } from 'react';
import { get, post, usePref } from './lib.js';
import { Icon, SessionCtx, ToastProvider, ConfirmProvider, Loading, useToast } from './ui.jsx';
import Login from './pages/Login.jsx';
import { SearchButton, SearchPalette } from './Search.jsx';

const PAGES = {
  overview: lazy(() => import('./pages/Overview.jsx')),
  orders: lazy(() => import('./pages/Orders.jsx')),
  customers: lazy(() => import('./pages/Customers.jsx')),
  products: lazy(() => import('./pages/Products.jsx')),
  expenses: lazy(() => import('./pages/Expenses.jsx')),
  accounts: lazy(() => import('./pages/Accounts.jsx')),
  partners: lazy(() => import('./pages/Partners.jsx')),
  courier: lazy(() => import('./pages/Courier.jsx')),
  couriers: lazy(() => import('./pages/Couriers.jsx')),
  marketing: lazy(() => import('./pages/Marketing.jsx')),
  messaging: lazy(() => import('./pages/Messaging.jsx')),
  reports: lazy(() => import('./pages/Reports.jsx')),
  planning: lazy(() => import('./pages/Planning.jsx')),
  settings: lazy(() => import('./pages/Settings.jsx')),
};

// Navigation: each item shows only when the role has its permission.
const NAV = [
  { group: null, items: [{ id: 'overview', label: 'Overview', icon: 'home', perm: 'dashboard:read' }] },
  { group: 'Sales', items: [
    { id: 'orders', label: 'Orders', icon: 'orders', perm: 'orders:read' },
    { id: 'customers', label: 'Customers', icon: 'person', perm: 'orders:read' },
    { id: 'products', label: 'Products & stock', icon: 'box', perm: 'products:read' },
  ] },
  { group: 'Money', items: [
    { id: 'expenses', label: 'Expenses', icon: 'receipt', perm: 'expenses:read', badge: 'pending' },
    { id: 'accounts', label: 'Cash & accounts', icon: 'wallet', perm: 'money:read' },
    { id: 'partners', label: 'Partners', icon: 'users', perm: 'money:read' },
    { id: 'courier', label: 'Shipments & COD', icon: 'truck', perm: 'money:read' },
    { id: 'couriers', label: 'Couriers & rates', icon: 'truck', perm: 'money:read' },
    { id: 'reports', label: 'Reports & P&L', icon: 'chart', perm: 'reports:read' },
  ] },
  { group: 'Grow', items: [
    { id: 'marketing', label: 'Marketing', icon: 'megaphone', perm: 'marketing:read' },
    { id: 'messaging', label: 'WhatsApp', icon: 'chat', perm: 'orders:read' },
    { id: 'planning', label: 'Planning', icon: 'calendar', perm: 'tasks:read' },
  ] },
  { group: 'Admin', items: [{ id: 'settings', label: 'Settings', icon: 'settings', perm: null }] },
];
const TITLES = Object.fromEntries(NAV.flatMap((g) => g.items.map((i) => [i.id, i.label])));

const readRoute = () => { const [page, ...rest] = (window.location.hash.replace(/^#\/?/, '') || 'overview').split('/'); return { page, sub: rest.join('/') }; };

function Shell({ session, onSignOut }) {
  const [route, setRoute] = useState(readRoute);
  const [menu, setMenu] = useState(false);
  const [theme, setTheme] = usePref('theme', 'system');
  const [pending, setPending] = useState(0);
  const [search, setSearch] = useState(false);
  const toast = useToast();
  const { can, user } = session;

  useEffect(() => { const on = () => { setRoute(readRoute()); setMenu(false); window.scrollTo(0, 0); }; window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on); }, []);
  // Phone menu: Esc closes it, the page behind does not scroll, and it closes if the window becomes wide.
  useEffect(() => {
    if (!menu) return undefined;
    document.body.classList.add('menu-open');
    const onKey = (e) => { if (e.key === 'Escape') setMenu(false); };
    const wide = window.matchMedia('(min-width: 901px)');
    const onWide = () => { if (wide.matches) setMenu(false); };
    window.addEventListener('keydown', onKey);
    wide.addEventListener('change', onWide);
    return () => { document.body.classList.remove('menu-open'); window.removeEventListener('keydown', onKey); wide.removeEventListener('change', onWide); };
  }, [menu]);
  useEffect(() => { if (theme === 'system') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', theme); }, [theme]);
  useEffect(() => {
    if (!can('expenses:approve')) return;
    const load = () => get('/transactions?kind=expense&status=pending&limit=200').then((d) => setPending(new Set(d.transactions.map((t) => t.group_id || `id${t.id}`)).size)) // a split expense counts once.catch(() => {});
    load();
    window.addEventListener('ivy:changed', load);
    window.addEventListener('hashchange', load);
    const t = setInterval(load, 60_000);
    return () => { window.removeEventListener('ivy:changed', load); window.removeEventListener('hashchange', load); clearInterval(t); };
  }, [can]);

  useEffect(() => {
    const on = (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearch((x) => !x); } };
    window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on);
  }, []);

  const items = NAV.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || can(i.perm)) })).filter((g) => g.items.length);
  const first = items[0]?.items[0]?.id || 'settings';
  const allowed = items.some((g) => g.items.some((i) => i.id === route.page));
  const pageId = allowed && PAGES[route.page] ? route.page : first;
  const Page = PAGES[pageId];
  useEffect(() => { document.title = `${TITLES[pageId] || 'IVY'} · IVY Admin`; }, [pageId]);

  const jump = [...items.flatMap((g) => g.items.map((i) => ({ id: i.id, label: i.label }))), ...SUBPAGES.filter((x) => can(x.perm)).map(({ id, sub, label }) => ({ id, sub, label }))];
  const signOut = async () => { try { await post('/auth/logout'); } catch { /* ignore */ } onSignOut(); toast('Signed out'); };

  return (
    <div className="shell">
      {menu && <div className="scrim" onClick={() => setMenu(false)} />}
      <aside id="main-nav" className={`side ${menu ? 'open' : ''}`} aria-label="Main navigation">
        <a className="brand" href="#/overview" aria-label="IVY Admin home" style={{ textDecoration: 'none', color: 'inherit' }}><span className="logo" /><small>Admin</small></a>
        <nav className="nav">
          {items.map((g) => (
            <div key={g.group || 'main'}>
              {g.group && <div className="nav-group">{g.group}</div>}
              {g.items.map((i) => (
                <a key={i.id} href={`#/${i.id}`} aria-current={pageId === i.id ? 'page' : undefined}>
                  <Icon name={i.icon} />{i.label}{i.badge === 'pending' && pending > 0 && <span className="count" aria-label={`${pending} waiting for approval`}>{pending}</span>}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <div><strong>{user.name}</strong><div className="faint" style={{ fontSize: 12 }}>{user.email} · {user.role}</div></div>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn sm ghost" onClick={() => setTheme(theme === 'dark' ? 'light' : theme === 'light' ? 'system' : 'dark')} title="Theme" aria-label={`Theme: ${theme}`}>
              <Icon name={theme === 'dark' ? 'moon' : 'sun'} />{theme === 'system' ? 'Auto' : theme === 'dark' ? 'Dark' : 'Light'}
            </button>
            <button className="btn sm ghost" onClick={signOut}><Icon name="logout" />Sign out</button>
          </div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button className="btn icon ghost menu-btn" onClick={() => setMenu(true)} aria-label="Open menu" aria-expanded={menu} aria-controls="main-nav"><Icon name="menu" /></button>
          <h1>{TITLES[pageId]}</h1>
          <span className="spacer" />
          <div id="topbar-actions" className="row" style={{ gap: 8 }} />
          <SearchButton onOpen={() => setSearch(true)} />
        </header>
        <main className="page" id="main">
          {user.must_change_password && pageId !== 'settings' && (
            <div className="banner warn"><Icon name="shield" /><div>You are using a temporary password. <a className="tap-link" href="#/settings/security">Set your own password</a>.</div></div>
          )}
          <Suspense fallback={<div className="card"><Loading /></div>}>
            <Page key={pageId} sub={pageId === route.page ? route.sub : ''} />
          </Suspense>
        </main>
      </div>
      <SearchPalette open={search} onClose={() => setSearch(false)} pages={jump} />
    </div>
  );
}

// Sub-pages that the search palette can jump to directly.
const SUBPAGES = [
  { id: 'products', sub: 'restock', label: 'Restock planner', perm: 'products:read' },
  { id: 'products', sub: 'packs', label: 'Packs: contents, mix and stock gap', perm: 'products:read' },
  { id: 'orders', sub: 'abandoned', label: 'Abandoned checkouts', perm: 'orders:read' },
  { id: 'reports', sub: 'delivery', label: 'Delivery times', perm: 'orders:read' },
  { id: 'reports', sub: 'channels', label: 'Sales channels', perm: 'orders:read' },
  { id: 'products', sub: 'supplies', label: 'Packaging supplies', perm: 'products:read' },
  { id: 'products', sub: 'production', label: 'Production & factory payments', perm: 'products:read' },
  { id: 'reports', sub: 'sales', label: 'Sales analysis', perm: 'orders:read' },
  { id: 'reports', sub: 'cashflow', label: 'Cash flow & forecast', perm: 'money:read' },
  { id: 'reports', sub: 'close', label: 'Month close', perm: 'reports:read' },
  { id: 'reports', sub: 'monthly', label: 'Monthly P&L', perm: 'reports:read' },
  { id: 'reports', sub: 'exports', label: 'Exports (CSV)', perm: 'reports:read' },
  { id: 'marketing', sub: 'influencers', label: 'Influencers', perm: 'marketing:read' },
  { id: 'settings', sub: 'backup', label: 'Backup & restore', perm: 'backup:manage' },
  { id: 'settings', sub: 'users', label: 'Users & roles', perm: 'users:manage' },
  { id: 'settings', sub: 'integrations', label: 'Integrations (Shopify, Meta, WhatsApp)', perm: 'integrations:manage' },
  { id: 'messaging', sub: 'trees', label: 'WhatsApp message trees', perm: 'orders:read' },
  { id: 'messaging', sub: 'inbox', label: 'WhatsApp replies', perm: 'orders:read' },
];

export default function App() {
  const [state, setState] = useState({ loading: true, user: null, permissions: [] });
  const refresh = useCallback(async () => {
    try { const d = await get('/auth/me'); setState({ loading: false, user: d.user, permissions: d.permissions }); }
    catch { setState({ loading: false, user: null, permissions: [] }); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { const on = () => setState({ loading: false, user: null, permissions: [] }); window.addEventListener('ivy:signed-out', on); return () => window.removeEventListener('ivy:signed-out', on); }, []);
  const can = useCallback((p) => state.permissions.includes(p), [state.permissions]);

  if (state.loading) return <div className="login"><Loading rows={3} /></div>;
  return (
    <ToastProvider>
      <ConfirmProvider>
        {state.user ? (
          <SessionCtx.Provider value={{ user: state.user, permissions: state.permissions, can, refresh }}>
            <Shell session={{ user: state.user, can }} onSignOut={() => setState({ loading: false, user: null, permissions: [] })} />
          </SessionCtx.Provider>
        ) : <Login onSignedIn={refresh} />}
      </ConfirmProvider>
    </ToastProvider>
  );
}
