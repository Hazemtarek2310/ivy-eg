function debounce(fn, wait = 300) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

function renderSection(html, selector) {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const incoming = parsed.querySelector(selector);
  const target = document.querySelector(selector);
  if (incoming && target) {
    target.innerHTML = incoming.innerHTML;
  }
}

async function fetchCollection(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Collection update failed');
  return res.text();
}

function buildUrl(form) {
  const formData = new FormData(form);
  const params = new URLSearchParams(formData);
  const base = form.getAttribute('action') || window.location.pathname;
  const url = new URL(base, window.location.origin);
  url.search = params.toString();
  return url.toString();
}

export function initFacets() {
  const facetForm = document.querySelector('[data-facets-form]');
  const productGrid = document.querySelector('[data-product-grid]');
  if (!facetForm || !productGrid) return;

  const onSubmit = debounce(async () => {
    const url = buildUrl(facetForm);
    window.history.replaceState({}, '', url);
    facetForm.classList.add('is-loading');

    try {
      const html = await fetchCollection(url);
      renderSection(html, '[data-product-grid]');
      renderSection(html, '[data-facets-active-wrap]');
      renderSection(html, '[data-collection-count]');
      const nextSort = new DOMParser().parseFromString(html, 'text/html').querySelector('[data-sortmenu]');
      const curSort = document.querySelector('[data-sortmenu]');
      if (nextSort && curSort) curSort.innerHTML = nextSort.innerHTML;
      document.dispatchEvent(new CustomEvent('facets:updated'));
    } catch (e) {
      console.error(e);
    } finally {
      facetForm.classList.remove('is-loading');
    }
  }, 400);

  facetForm.addEventListener('input', onSubmit);
  facetForm.addEventListener('change', onSubmit);
  facetForm.addEventListener('submit', (e) => {
    e.preventDefault();
    onSubmit();
  });

  document.querySelector('[data-facets-clear]')?.addEventListener('click', (e) => {
    e.preventDefault();
    facetForm.reset();
    onSubmit();
  });

  const drawer = document.querySelector('[data-facets-drawer]');
  const overlay = document.querySelector('[data-facets-overlay]');
  let opener = null;

  const setDrawer = (open) => {
    if (!drawer) return;
    if (open) opener = document.activeElement;
    drawer.classList.toggle('is-open', open);
    overlay?.classList.toggle('is-visible', open);
    drawer.setAttribute('aria-hidden', open ? 'false' : 'true');
    drawer.inert = !open;
    document.querySelectorAll('.facets__toggle').forEach((b) => b.setAttribute('aria-expanded', open ? 'true' : 'false'));
    document.body.style.overflow = open ? 'hidden' : '';
    if (open) drawer.querySelector('button, summary, input')?.focus();
    else opener?.focus();
  };
  if (drawer) drawer.inert = true;

  const setSort = (open) => {
    const menu = document.querySelector('[data-sortmenu]');
    if (!menu) return;
    menu.querySelector('[data-sortmenu-list]').hidden = !open;
    menu.querySelector('[data-sortmenu-btn]').setAttribute('aria-expanded', open ? 'true' : 'false');
  };

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-facets-drawer-toggle]')) {
      e.preventDefault();
      setDrawer(!drawer.classList.contains('is-open'));
      return;
    }
    if (e.target.closest('[data-facets-overlay]')) { setDrawer(false); return; }
    if (e.target.closest('[data-sortmenu-btn]')) {
      const list = document.querySelector('[data-sortmenu-list]');
      setSort(list.hidden);
      return;
    }
    const opt = e.target.closest('[data-sort-value]');
    if (opt) {
      const select = document.querySelector('[data-sort-select]');
      select.value = opt.dataset.sortValue;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      document.querySelectorAll('[data-sort-value]').forEach((b) => {
        if (b.dataset.sortValue === opt.dataset.sortValue) b.setAttribute('aria-current', 'true');
        else b.removeAttribute('aria-current');
      });
      if (opt.closest('[data-sortmenu-list]')) {
        setSort(false);
        document.querySelector('[data-sortmenu-btn]')?.focus();
      }
      return;
    }
    if (!e.target.closest('[data-sortmenu]')) setSort(false);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (drawer?.classList.contains('is-open')) setDrawer(false);
    else setSort(false);
  });

  facetForm.addEventListener('submit', () => setDrawer(false));

  document.querySelectorAll('[data-view-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.viewToggle;
      document.querySelectorAll('[data-view-toggle]').forEach((b) => b.setAttribute('aria-pressed', 'false'));
      btn.setAttribute('aria-pressed', 'true');
      productGrid.dataset.view = view;
      productGrid.classList.toggle('grid--list', view === 'list');
    });
  });
}
