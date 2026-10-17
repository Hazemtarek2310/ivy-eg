import { formatMoney } from 'ivy/money';

const CART_SECTION_ID = 'cart-drawer';
async function fetchCart() {
  const res = await fetch(`${window.Shopify?.routes?.root || '/'}cart.js`);
  if (!res.ok) throw new Error('Cart fetch failed');
  return res.json();
}

async function cartChange(body) {
  const res = await fetch(`${window.Shopify?.routes?.root || '/'}cart/change.js`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw err;
  }
  return res.json();
}

function updateFreeShippingBar(cart) {
  const bar = document.querySelector('[data-free-shipping-bar]');
  if (!bar) return;

  const threshold = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--free-shipping-threshold'), 10);
  const showBar = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--show-free-shipping-bar'), 10) === 1;
  if (!showBar || !threshold) {
    bar.hidden = true;
    return;
  }

  const total = cart.total_price;
  const fill = bar.querySelector('[data-free-shipping-fill]');
  const message = bar.querySelector('[data-free-shipping-message]');
  const percent = Math.min(100, (total / threshold) * 100);

  if (fill) fill.style.inlineSize = `${percent}%`;

  if (message) {
    if (total >= threshold) {
      message.textContent = message.dataset.qualified || message.textContent;
      message.dataset.state = 'qualified';
    } else {
      const remaining = threshold - total;
      const template = message.dataset.remainingTemplate;
      if (template) {
        message.textContent = template.replace('__AMOUNT__', formatMoney(remaining));
      }
      message.dataset.state = 'remaining';
    }
  }

  bar.hidden = false;
}

function updateCartCount(count) {
  document.querySelectorAll('[data-cart-count]').forEach((el) => {
    el.textContent = count;
    el.hidden = count < 1;
    el.setAttribute('aria-label', count.toString());
  });
}

function esc(t) {
  const d = document.createElement('div');
  d.textContent = t == null ? '' : String(t);
  return d.innerHTML;
}

function propsHtml(item) {
  const entries = Object.entries(item.properties || {}).filter(([k, v]) => k && !k.startsWith('_') && v !== '' && v != null);
  if (!entries.length) return '';
  return `<ul class="cart-drawer__item-props">${entries.map(([k, v]) => `<li>${esc(k)}: ${esc(v)}</li>`).join('')}</ul>`;
}

function packItems(item) {
  const props = item.properties || {};
  const rows = Object.keys(props)
    .map((k) => ({ k, m: /^Item (\d+)$/.exec(k) }))
    .filter((r) => r.m)
    .sort((a, b) => parseInt(a.m[1], 10) - parseInt(b.m[1], 10))
    .map((r) => {
      const raw = String(props[r.k] || '');
      const mm = /^(.*) \((.*)\)$/.exec(raw);
      return { title: mm ? mm[1] : raw, variant: mm ? mm[2] : '', image: props[`_Img ${r.m[1]}`] || '' };
    });
  // merge identical entries: "2 × Black Essential Basics"
  const merged = [];
  rows.forEach((r) => {
    const found = merged.find((x) => x.title === r.title && x.variant === r.variant);
    if (found) found.qty += 1;
    else merged.push({ ...r, qty: 1 });
  });
  return { count: rows.length, merged };
}

function packLineHtml(item) {
  const { count, merged } = packItems(item);
  const qtyLabel = document.querySelector('[data-cart-quantity-label]')?.textContent || '';
  const removeLabel = document.querySelector('[data-cart-remove-label]')?.textContent || '';
  const compare = item.original_line_price > item.final_line_price ? `<s class="cart-drawer__item-was">${formatMoney(item.original_line_price)}</s>` : '';
  return `
    <div class="cart-drawer__item cart-drawer__item--pack" data-cart-item data-key="${item.key}">
      <div class="cart-drawer__item-media">
        ${item.image ? `<img src="${item.image}&width=160" alt="" class="cart-drawer__item-image" loading="lazy" width="80" height="100">` : ''}
      </div>
      <div class="cart-drawer__item-details">
        <div class="cart-drawer__pack-top">
          <a href="${item.url}" class="cart-drawer__item-title">${esc(item.product_title)}</a>
          <p class="cart-drawer__item-price">${compare}${formatMoney(item.final_line_price)}</p>
        </div>
        ${item.product_type ? `<p class="cart-drawer__item-variant">${esc(item.product_type)}</p>` : ''}
        <details class="cart-drawer__pack-items">
          <summary><span>Show ${count} items</span><span class="cart-drawer__pack-chev" aria-hidden="true"></span></summary>
          <ul>
            ${merged
              .map(
                (m) => `<li>
                  ${m.image ? `<img src="${esc(m.image)}" alt="" width="40" height="52" loading="lazy">` : '<span class="cart-drawer__pack-ph"></span>'}
                  <span><span class="cart-drawer__pack-name">${m.qty} × ${esc(m.title)}</span>${m.variant ? `<span class="cart-drawer__pack-var">${esc(m.variant)}</span>` : ''}</span>
                </li>`
              )
              .join('')}
          </ul>
        </details>
        <div class="cart-drawer__item-actions">
          <div class="quantity" data-quantity>
            <button type="button" class="quantity__button" data-quantity-minus aria-label="−"><span aria-hidden="true">−</span></button>
            <input type="number" class="quantity__input" value="${item.quantity}" min="0" data-quantity-input data-line-key="${item.key}" aria-label="${esc(qtyLabel)}">
            <button type="button" class="quantity__button" data-quantity-plus aria-label="+"${maxByKey.has(item.key) && item.quantity >= maxByKey.get(item.key) ? ' disabled aria-disabled="true"' : ''}><span aria-hidden="true">+</span></button>
          </div>
          <button type="button" class="cart-drawer__remove" data-remove-line="${item.key}">${esc(removeLabel)}</button>
        </div>
        ${msgByKey.has(item.key) ? `<p class="cart-drawer__item-msg" role="alert">${msgByKey.get(item.key)}</p>` : ''}
      </div>
    </div>`;
}

function renderCartDrawer(cart) {
  const container = document.querySelector('[data-cart-drawer-items]');
  const empty = document.querySelector('[data-cart-drawer-empty]');
  const footer = document.querySelector('[data-cart-drawer-footer]');
  const subtotal = document.querySelector('[data-cart-subtotal]');

  if (!container) return;

  updateCartCount(cart.item_count);
  updateFreeShippingBar(cart);

  if (subtotal) {
    subtotal.textContent = formatMoney(cart.total_price);
  }

  if (cart.item_count === 0) {
    container.innerHTML = '';
    if (empty) empty.hidden = false;
    if (footer) footer.hidden = true;
    return;
  }

  if (empty) empty.hidden = true;
  if (footer) footer.hidden = false;

  container.innerHTML = cart.items
    .map(
      (item) => (item.properties && item.properties._pack ? packLineHtml(item) : `
    <div class="cart-drawer__item" data-cart-item data-key="${item.key}">
      <div class="cart-drawer__item-media">
        ${
          item.image
            ? `<img src="${item.image}&width=160" alt="${item.title.replace(/"/g, '&quot;')}" class="cart-drawer__item-image" loading="lazy" width="80" height="80">`
            : ''
        }
      </div>
      <div class="cart-drawer__item-details">
        <a href="${item.url}" class="cart-drawer__item-title">${item.product_title}</a>
        ${item.variant_title && item.variant_title !== 'Default Title' ? `<p class="cart-drawer__item-variant">${item.variant_title}</p>` : ''}
        ${propsHtml(item)}
        <p class="cart-drawer__item-price">${formatMoney(item.final_line_price)}</p>
        <div class="cart-drawer__item-actions">
          <div class="quantity" data-quantity>
            <button type="button" class="quantity__button" data-quantity-minus aria-label="−"><span aria-hidden="true">−</span></button>
            <input type="number" class="quantity__input" value="${item.quantity}" min="0" data-quantity-input data-line-key="${item.key}" aria-label="${document.querySelector('[data-cart-quantity-label]')?.textContent || ''}">
            <button type="button" class="quantity__button" data-quantity-plus aria-label="+"${maxByKey.has(item.key) && item.quantity >= maxByKey.get(item.key) ? ' disabled aria-disabled="true"' : ''}><span aria-hidden="true">+</span></button>
          </div>
          <button type="button" class="cart-drawer__remove" data-remove-line="${item.key}">${document.querySelector('[data-cart-remove-label]')?.textContent || ''}</button>
        </div>
        ${msgByKey.has(item.key) ? `<p class="cart-drawer__item-msg" role="alert">${msgByKey.get(item.key)}</p>` : ''}
      </div>
    </div>`)
    )
    .join('');
}

export async function refreshCart() {
  try {
    const cart = await fetchCart();
    renderCartDrawer(cart);
    return cart;
  } catch (e) {
    console.error(e);
    return null;
  }
}

const maxByKey = new Map();
const msgByKey = new Map();

async function changeLine(key, quantity) {
  const cart = await cartChange({ id: key, quantity });
  maxByKey.delete(key);
  msgByKey.delete(key);
  renderCartDrawer(cart);
  return cart;
}

// Same as changeLine, but when Shopify refuses (for example not enough stock)
// the drawer snaps back to the real quantity and explains why.
async function safeChange(key, quantity) {
  document.querySelector(`[data-cart-item][data-key="${key}"]`)?.setAttribute('aria-busy', 'true');
  try {
    return await changeLine(key, quantity);
  } catch (err) {
    const cart = await refreshCart();
    const item = cart?.items.find((i) => i.key === key);
    if (item) {
      maxByKey.set(key, item.quantity);
      msgByKey.set(key, item.quantity === 1 ? 'Only 1 available' : `Only ${item.quantity} available`);
      renderCartDrawer(cart);
    }
    return null;
  }
}

function openDrawer() {
  const drawer = document.querySelector('[data-cart-drawer]');
  const overlay = document.querySelector('[data-cart-drawer-overlay]');
  if (!drawer) return;
  drawer.classList.add('is-open');
  overlay?.classList.add('is-visible');
  drawer.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  trapFocus(drawer);
}

function closeDrawer() {
  const drawer = document.querySelector('[data-cart-drawer]');
  const overlay = document.querySelector('[data-cart-drawer-overlay]');
  if (!drawer) return;
  drawer.classList.remove('is-open');
  overlay?.classList.remove('is-visible');
  drawer.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

function trapFocus(element) {
  const focusable = element.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  first?.focus();

  element.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Tab') return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    },
    { once: true }
  );
}

export function initCartDrawer() {
  const cartType = getComputedStyle(document.documentElement).getPropertyValue('--cart-type').trim();
  if (cartType === 'page') return;

  document.querySelectorAll('[data-cart-open]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      refreshCart().then(() => openDrawer());
    });
  });

  document.querySelectorAll('[data-cart-drawer-close]').forEach((btn) => {
    btn.addEventListener('click', closeDrawer);
  });

  document.querySelector('[data-cart-drawer-overlay]')?.addEventListener('click', closeDrawer);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
  });

  document.addEventListener('click', async (e) => {
    const minus = e.target.closest('[data-quantity-minus]');
    const plus = e.target.closest('[data-quantity-plus]');
    const remove = e.target.closest('[data-remove-line]');
    const input = e.target.closest('[data-quantity-input]');

    if (remove) {
      e.preventDefault();
      await safeChange(remove.dataset.removeLine, 0);
      return;
    }

    if (minus || plus) {
      e.preventDefault();
      const wrap = e.target.closest('[data-cart-item]');
      const field = wrap?.querySelector('[data-quantity-input]');
      if (!field) return;
      let qty = parseInt(field.value, 10) || 0;
      qty = minus ? Math.max(0, qty - 1) : qty + 1;
      await safeChange(field.dataset.lineKey, qty);
      return;
    }

    if (input && e.type === 'change') {
      const qty = Math.max(0, parseInt(input.value, 10) || 0);
      await safeChange(input.dataset.lineKey, qty);
    }
  });

  document.addEventListener(
    'change',
    async (e) => {
      const input = e.target.closest('[data-quantity-input]');
      if (!input) return;
      const qty = Math.max(0, parseInt(input.value, 10) || 0);
      await safeChange(input.dataset.lineKey, qty);
    },
    true
  );

  document.addEventListener('cart:refresh', () => refreshCart());
  document.addEventListener('cart:open', () => {
    refreshCart().then(() => openDrawer());
  });

  refreshCart();
}

export async function addToCart(formData) {
  const root = window.Shopify?.routes?.root || '/';
  const res = await fetch(`${root}cart/add.js`, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: formData instanceof FormData ? formData : JSON.stringify(formData),
  });
  if (!res.ok) throw await res.json();
  const cart = await refreshCart();
  document.dispatchEvent(new CustomEvent('cart:open'));
  return cart;
}

export { CART_SECTION_ID };
