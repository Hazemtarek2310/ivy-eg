function debounce(fn, wait = 280) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

export function initPredictiveSearch() {
  const enabled =
    parseInt(getComputedStyle(document.documentElement).getPropertyValue('--predictive-search-enabled'), 10) === 1;
  if (!enabled) return;

  document.querySelectorAll('[data-predictive-search]').forEach((root) => {
    const input = root.querySelector('[data-predictive-search-input]');
    const results = root.querySelector('[data-predictive-search-results]');
    const form = root.querySelector('form');

    if (!input || !results) return;

    let activeIndex = -1;

    const close = () => {
      results.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      activeIndex = -1;
    };

    const open = () => {
      results.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    };

    const render = (html) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const found = doc.querySelector('[data-ps-results]');
      results.innerHTML = found ? found.outerHTML : '';
      open();
    };

    const fetchResults = debounce(async () => {
      const q = input.value.trim();
      if (q.length < 2) {
        close();
        return;
      }

      results.setAttribute('aria-busy', 'true');
      open();

      try {
        const rootPath = window.Shopify?.routes?.root || '/';
        const url = `${rootPath}search/suggest?q=${encodeURIComponent(q)}&resources[type]=product&resources[limit]=10&resources[options][unavailable_products]=last&section_id=predictive-search`;
        const res = await fetch(url);
        if (!res.ok) throw new Error('Search failed');
        render(await res.text());
        results.removeAttribute('aria-busy');
      } catch (e) {
        console.error(e);
        close();
      }
    });

    const clearBtn = root.querySelector('[data-search-clear]');
    // The button is an X icon: it clears the text when there is some, otherwise it closes search
    const syncClear = () => { if (clearBtn) clearBtn.setAttribute('aria-label', input.value ? 'Clear search' : 'Close search'); };
    clearBtn?.addEventListener('click', () => {
      if (input.value) { input.value = ''; close(); results.innerHTML = ''; syncClear(); input.focus(); }
      else document.dispatchEvent(new CustomEvent('ivy:search-close'));
    });
    input.addEventListener('input', () => { syncClear(); fetchResults(); });
    syncClear();
    input.addEventListener('focus', () => {
      if (input.value.trim().length >= 2) fetchResults();
    });

    document.addEventListener('click', (e) => {
      if (!root.contains(e.target)) close();
    });

    input.addEventListener('keydown', (e) => {
      const items = results.querySelectorAll('[data-predictive-item]');
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        activeIndex = Math.min(activeIndex + 1, items.length - 1);
        items.forEach((el, i) => el.setAttribute('aria-selected', i === activeIndex ? 'true' : 'false'));
        items[activeIndex]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        activeIndex = Math.max(activeIndex - 1, 0);
        items.forEach((el, i) => el.setAttribute('aria-selected', i === activeIndex ? 'true' : 'false'));
        items[activeIndex]?.focus();
      } else if (e.key === 'Escape') {
        close();
      }
    });
  });
}
