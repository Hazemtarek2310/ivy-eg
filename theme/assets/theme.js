import { initCartDrawer, addToCart, refreshCart } from 'ivy/cart';
import { initFacets } from 'ivy/facets';
import { initPredictiveSearch } from 'ivy/predictive-search';
import { initMediaGallery } from 'ivy/media-gallery';
import { initVariantPicker, initStickyAtc } from 'ivy/variant-picker';
import { initAnimations, observeReveal, prefersReducedMotion } from 'ivy/animations';
import 'ivy/recommendations';

const RECENTLY_VIEWED_KEY = 'ivy_recently_viewed';
const RECENTLY_VIEWED_MAX = 8;

export function getRecentlyViewed() {
  try {
    const raw = localStorage.getItem(RECENTLY_VIEWED_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function pushRecentlyViewed(product) {
  if (!product?.id) return;
  const entry = {
    id: product.id,
    handle: product.handle,
    title: product.title,
    url: product.url,
    featured_image: product.featured_image,
  };
  let list = getRecentlyViewed().filter((p) => p.id !== entry.id);
  list.unshift(entry);
  list = list.slice(0, RECENTLY_VIEWED_MAX);
  try {
    localStorage.setItem(RECENTLY_VIEWED_KEY, JSON.stringify(list));
  } catch {
    /* storage full or private mode */
  }
}

function initHeader() {
  const header = document.querySelector('[data-site-header]');
  if (!header) return;

  // Transparent over the home hero, solid once the hero scrolls under the bar
  const hero = document.querySelector('[data-hero]');
  const update = () => {
    header.classList.toggle('is-scrolled', window.scrollY > 50);
    if (!hero) return;
    const headerHeight = header.offsetHeight;
    const pastHero = window.scrollY > hero.offsetHeight - headerHeight;
    const menuOpen = document.querySelector('[data-menu-drawer].is-open');
    const searchOpen = document.querySelector('[data-search-panel]:not([hidden])');
    header.classList.toggle('is-over-hero', !pastHero && !menuOpen && !searchOpen);
  };
  update();
  window.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update);
  document.addEventListener('ivy:header-state', update);
}

function initSearchPanel() {
  const panel = document.querySelector('[data-search-panel]');
  const scrim = document.querySelector('[data-search-scrim]');
  if (!panel) return;
  const input = panel.querySelector('[data-predictive-search-input]');
  const openers = document.querySelectorAll('[data-search-open]');

  let lastOpener = null;
  const setOpen = (open) => {
    if (open) lastOpener = document.activeElement;
    else if (!panel.hidden) lastOpener?.focus();
    panel.hidden = !open;
    document.body.style.overflow = open ? 'hidden' : '';
    if (scrim) scrim.hidden = !open;
    openers.forEach((b) => b.setAttribute('aria-expanded', open ? 'true' : 'false'));
    if (open) input?.focus();
    document.dispatchEvent(new Event('ivy:header-state'));
  };

  openers.forEach((b) => b.addEventListener('click', () => setOpen(panel.hidden)));
  panel.querySelectorAll('[data-search-close]').forEach((b) => b.addEventListener('click', () => setOpen(false)));
  scrim?.addEventListener('click', () => setOpen(false));
  document.addEventListener('ivy:search-close', () => setOpen(false));
  panel.addEventListener('click', (e) => { if (e.target === panel || e.target.classList.contains('search-panel__inner')) setOpen(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) setOpen(false);
  });
}

function initMobileMenu() {
  const drawer = document.querySelector('[data-menu-drawer]');
  const overlay = document.querySelector('[data-menu-overlay]');
  if (!drawer) return;

  drawer.inert = true;
  let opener = null;
  const focusables = () => drawer.querySelectorAll('a[href], button:not([disabled]), input, select, textarea');

  const open = () => {
    opener = document.activeElement;
    drawer.inert = false;
    drawer.classList.add('is-open');
    overlay?.classList.add('is-visible');
    drawer.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    document.dispatchEvent(new Event('ivy:header-state'));
    focusables()[0]?.focus();
  };

  const close = () => {
    const wasOpen = drawer.classList.contains('is-open');
    drawer.inert = true;
    drawer.classList.remove('is-open');
    overlay?.classList.remove('is-visible');
    drawer.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    document.dispatchEvent(new Event('ivy:header-state'));
    if (wasOpen) opener?.focus();
  };

  drawer.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const items = focusables();
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  document.querySelectorAll('[data-menu-open]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      open();
    });
  });

  document.querySelectorAll('[data-menu-close]').forEach((btn) => {
    btn.addEventListener('click', close);
  });

  overlay?.addEventListener('click', close);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
}

function initProductForms() {
  document.querySelectorAll('[data-product-form]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      const cartType = getComputedStyle(document.documentElement).getPropertyValue('--cart-type').trim();
      if (cartType !== 'drawer') return;

      e.preventDefault();
      const submit = form.querySelector('[type="submit"]');
      submit?.setAttribute('aria-busy', 'true');

      try {
        const formData = new FormData(form);
        await addToCart(formData);
      } catch (err) {
        console.error(err);
        form.submit();
      } finally {
        submit?.removeAttribute('aria-busy');
      }
    });
  });
}

function initShareButtons() {
  document.querySelectorAll('[data-share]').forEach((block) => {
    const trigger = block.querySelector('[data-share-trigger]');
    const panel = block.querySelector('[data-share-panel]');
    const input = block.querySelector('[data-share-input]');
    const copyBtn = block.querySelector('[data-share-copy]');
    const success = block.querySelector('[data-share-success]');

    trigger?.addEventListener('click', () => {
      const open = panel.hidden;
      panel.hidden = !open;
      trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    copyBtn?.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(input.value);
        success?.classList.remove('visually-hidden');
        setTimeout(() => success?.classList.add('visually-hidden'), 2000);
      } catch {
        input.select();
        document.execCommand('copy');
      }
    });
  });
}

function trackRecentlyViewedProduct() {
  const dataEl = document.querySelector('[data-recently-viewed-product]');
  if (!dataEl) return;
  try {
    const product = JSON.parse(dataEl.textContent);
    pushRecentlyViewed(product);
  } catch {
    /* ignore */
  }
}

function exposeThemeApi() {
  window.IVY = {
    getRecentlyViewed,
    pushRecentlyViewed,
    refreshCart,
    prefersReducedMotion,
  };
}

document.addEventListener('DOMContentLoaded', () => {
  initAnimations();
  observeReveal();
  initHeader();
  initSearchPanel();
  initMobileMenu();
  initCartDrawer();
  initFacets();
  initPredictiveSearch();
  initMediaGallery();
  initVariantPicker();
  initStickyAtc();
  initProductForms();
  initShareButtons();
  trackRecentlyViewedProduct();
  exposeThemeApi();
});


function initMarquee() {
  document.querySelectorAll('[data-marquee-toggle]').forEach((btn) => {
    const root = btn.closest('.ivy-marquee');
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const set = (paused) => {
      root.classList.toggle('is-paused', paused);
      btn.setAttribute('aria-pressed', paused ? 'true' : 'false');
      btn.setAttribute('aria-label', paused ? btn.dataset.labelPlay : btn.dataset.labelPause);
    };
    set(reduce.matches);
    btn.addEventListener('click', () => set(!root.classList.contains('is-paused')));
  });
}
document.addEventListener('DOMContentLoaded', initMarquee);


function initQuickAdd() {
  const closeAll = (except) => {
    document.querySelectorAll('.pcard-media.is-quick').forEach((m) => {
      if (m === except) return;
      m.classList.remove('is-quick');
      m.querySelector('[data-quick-panel]')?.setAttribute('hidden', '');
      m.querySelector('[data-quick-open]')?.setAttribute('aria-expanded', 'false');
    });
  };

  const add = async (btn) => {
    const media = btn.closest('.pcard-media');
    const status = media.querySelector('[data-quick-status]');
    btn.setAttribute('aria-busy', 'true');
    try {
      const fd = new FormData();
      fd.append('id', btn.dataset.quickAdd);
      fd.append('quantity', '1');
      await addToCart(fd);
      if (status) status.textContent = 'Added to bag';
      closeAll();
    } catch (err) {
      if (status) status.textContent = (err && err.description) || 'Could not add this item';
    } finally {
      btn.removeAttribute('aria-busy');
    }
  };

  document.addEventListener('click', (e) => {
    const open = e.target.closest('[data-quick-open]');
    if (open) {
      const media = open.closest('.pcard-media');
      closeAll(media);
      const panel = media.querySelector('[data-quick-panel]');
      media.classList.add('is-quick');
      panel.hidden = false;
      open.setAttribute('aria-expanded', 'true');
      panel.querySelector('.pcard-size:not(:disabled)')?.focus();
      return;
    }
    const close = e.target.closest('[data-quick-close]');
    if (close) {
      const media = close.closest('.pcard-media');
      closeAll();
      media.querySelector('[data-quick-open]')?.focus();
      return;
    }
    const addBtn = e.target.closest('[data-quick-add]');
    if (addBtn && !addBtn.disabled) { add(addBtn); return; }
    if (!e.target.closest('.pcard-media')) closeAll();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const openMedia = document.querySelector('.pcard-media.is-quick');
      if (openMedia) { closeAll(); openMedia.querySelector('[data-quick-open]')?.focus(); }
    }
  });
}
document.addEventListener('DOMContentLoaded', initQuickAdd);


document.addEventListener('DOMContentLoaded', () => {
  const url = new URL(window.location.href);
  if (url.searchParams.get('cart') === 'open') {
    url.searchParams.delete('cart');
    window.history.replaceState({}, '', url.pathname + (url.search || '') + url.hash);
    setTimeout(() => document.dispatchEvent(new CustomEvent('cart:open')), 150);
  }
});
