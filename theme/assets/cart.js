import { formatMoney } from 'ivy/money';

// Pack savings always read in whole pounds ("Save 250 EGP"), whatever the store's money format is.
const egp = (cents) => `${Math.round(cents / 100).toLocaleString('en-US')} EGP`;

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

// ---- Pack savings (numbers come from snippets/ivy-packs.liquid, rendered into the cart drawer) ----
let packData = null;
export function packInfo() {
  if (packData) return packData;
  let d = {};
  try {
    d = JSON.parse(document.querySelector('[data-ivy-packs]')?.textContent || '{}');
  } catch (e) {
    d = {};
  }
  packData = {
    single: Number(d.single) || 0,
    singles: (d.singles || []).map(String),
    packs: (d.packs || []).filter((p) => p && p.size > 1).sort((a, b) => a.size - b.size || a.price - b.price),
    // Ready-made packs ("Cotton Candy - Pack of 2"): they show a saving but are never suggested by the pack nudge
    fixed: (d.fixed || []).filter((p) => p && p.size > 1),
  };
  return packData;
}

// Pairs in a cart line when it is a pack, else 0. Builder lines say "_pack: Pack of 3"; otherwise match the product page.
export function packSize(item, data = packInfo()) {
  const m = /(\d+)/.exec((item && item.properties && item.properties._pack) || '');
  if (m) return parseInt(m[1], 10);
  const path = String((item && item.url) || '').split('?')[0];
  const pack = data.packs.find((p) => p.url === path) || (data.fixed || []).find((p) => p.url === path);
  return pack ? pack.size : 0;
}

// Money saved on one line: a pack against buying the same pairs as singles, otherwise any discount.
export function lineSaving(item, data = packInfo()) {
  const size = packSize(item, data);
  if (size > 1) {
    if (!data.single) return 0;
    return Math.max(0, data.single * size * item.quantity - item.final_line_price);
  }
  return Math.max(0, (item.original_line_price || 0) - (item.final_line_price || 0));
}

export function cartSaving(cart, data = packInfo()) {
  return (cart.items || []).reduce((sum, item) => sum + lineSaving(item, data), 0);
}

// With 2 or more single pairs in the cart, the pack worth suggesting (and what it saves), else null.
// Pack offer, built from every pair already in the cart: single pairs, ready-made packs ("Pack of 2")
// and build-your-own packs. It only ever suggests spending more, never a cheaper basket:
//   2 singles (700)  -> "Add 1 more pair for just 100 EGP and get a pack of 3. You save 250 EGP."
//   pack of 3 (800)  -> "Upgrade to a pack of 4: add 1 more pair for just 200 EGP."
//   3 singles (1,050) -> "Add 1 more pair and get a pack of 4 for 1,000 EGP, less than your 3 pairs cost now."
// It always asks for more pairs; no "swap" offers for the same number of pairs.
function cartUnits(cart, data) {
  const units = [];
  (cart.items || []).forEach((i) => {
    const size = packSize(i, data);
    const isSingle = !size && data.singles.includes(String(i.product_id));
    if (!size && !isSingle) return;
    const each = i.final_line_price / i.quantity;
    for (let k = 0; k < i.quantity; k++) units.push({ pairs: size || 1, cost: each, pack: size > 1 ? size : 0 });
  });
  return units;
}

export function packNudge(cart, data = packInfo()) {
  if (!data.single || !data.packs.length) return null;
  const units = cartUnits(cart, data);
  const pairs = units.reduce((n, u) => n + u.pairs, 0);
  if (pairs < 2) return null;
  const next = data.packs.find((p) => p.size > pairs);
  if (!next) return null;
  const add = next.size - pairs;
  const addCost = Math.round(next.price - units.reduce((n, u) => n + u.cost, 0));
  // addCost <= 0 (e.g. 3 singles 1,050 -> pack of 4 1,000) is still offered: the customer takes one
  // more pair. Plain swaps (same number of pairs) never come up, because next.size > pairs.
  if (addCost > 0 && addCost >= data.single * add) return null; // no better than adding single pairs
  const save = data.single * next.size - next.price;
  if (save <= 0) return null;
  return { pack: next, pairs, add, addCost, save, hasPack: units.some((u) => u.pack) };
}

export function packNudgeText(n) {
  const more = `${n.add} more ${n.add === 1 ? 'pair' : 'pairs'}`;
  if (n.addCost <= 0) {
    return `Add ${more} and get a pack of ${n.pack.size} for ${egp(n.pack.price)}, less than your ${n.pairs} pairs cost now. You save ${egp(n.save)}.`;
  }
  return n.hasPack
    ? `Upgrade to a pack of ${n.pack.size}: add ${more} for just ${egp(n.addCost)}.`
    : `Add ${more} for just ${egp(n.addCost)} and get a pack of ${n.pack.size}. You save ${egp(n.save)}.`;
}

function updateSavings(cart) {
  const el = document.querySelector('[data-cart-savings]');
  if (!el) return;
  const save = cart.item_count ? cartSaving(cart) : 0;
  el.hidden = save <= 0;
  el.innerHTML = save > 0 ? `<span>You're saving</span><strong>${egp(save)}</strong>` : '';
}

function updatePackNudge(cart) {
  const el = document.querySelector('[data-cart-pack-nudge]');
  if (!el) return;
  const n = cart.item_count ? packNudge(cart) : null;
  el.hidden = !n;
  el.innerHTML = n
    ? `<span>${packNudgeText(n)}</span> <a href="${esc(n.pack.url)}">Build your pack of ${n.pack.size}</a>`
    : '';
}

// ---- Suggestions: Shopify recommendations for the newest cart item, minus what is already in the cart ----
const recsCache = new Map();
let recsSeq = 0;
let recsShown = '';

async function updateRecs(cart) {
  const box = document.querySelector('[data-cart-recs]');
  const list = box?.querySelector('[data-cart-recs-list]');
  if (!box || !list) return;
  const seq = ++recsSeq;
  if (!cart.items || !cart.items.length) {
    box.hidden = true;
    return;
  }
  const base = cart.items[0].product_id;
  if (!recsCache.has(base)) {
    const url = `${box.dataset.url}?section_id=cart-recs&product_id=${base}&limit=10&intent=related`;
    recsCache.set(base, fetch(url).then((r) => (r.ok ? r.text() : '')).catch(() => ''));
  }
  const html = await recsCache.get(base);
  if (seq !== recsSeq) return;
  const inCart = new Set(cart.items.map((i) => String(i.product_id)));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const cards = [...doc.querySelectorAll('[data-pcard]')].filter((c) => !inCart.has(c.dataset.productId)).slice(0, 4);
  const key = cards.map((c) => c.dataset.productId).join(',');
  if (!cards.length) {
    box.hidden = true;
    list.innerHTML = '';
    recsShown = '';
    return;
  }
  if (key !== recsShown) {
    list.replaceChildren(...cards.map((c) => document.importNode(c, true)));
    recsShown = key;
  }
  box.hidden = false;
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

// Quantity stepper + remove, shared by every cart line
function actionsHtml(item) {
  const qtyLabel = document.querySelector('[data-cart-quantity-label]')?.textContent || '';
  const removeLabel = document.querySelector('[data-cart-remove-label]')?.textContent || 'Remove';
  const atMax = maxByKey.has(item.key) && item.quantity >= maxByKey.get(item.key);
  return `
        <div class="cart-drawer__item-actions">
          <div class="quantity" data-quantity>
            <button type="button" class="quantity__button" data-quantity-minus aria-label="Decrease quantity of ${esc(item.product_title)}"><span aria-hidden="true">−</span></button>
            <input type="number" class="quantity__input" value="${item.quantity}" min="0" inputmode="numeric" data-quantity-input data-line-key="${item.key}" aria-label="${esc(qtyLabel)}: ${esc(item.product_title)}">
            <button type="button" class="quantity__button" data-quantity-plus aria-label="Increase quantity of ${esc(item.product_title)}"${atMax ? ' disabled aria-disabled="true"' : ''}><span aria-hidden="true">+</span></button>
          </div>
          <button type="button" class="cart-drawer__remove" data-remove-line="${item.key}" aria-label="${esc(removeLabel)}: ${esc(item.product_title)}">${esc(removeLabel)}</button>
        </div>
        ${msgByKey.has(item.key) ? `<p class="cart-drawer__item-msg" role="alert">${msgByKey.get(item.key)}</p>` : ''}`;
}

// Line price, with the old price struck through when there is a discount, and the unit price when qty > 1
function priceHtml(item) {
  const compare = item.original_line_price > item.final_line_price ? `<s class="cart-drawer__item-was">${formatMoney(item.original_line_price)}</s>` : '';
  return `<p class="cart-drawer__item-price">${compare}<span>${formatMoney(item.final_line_price)}</span></p>`;
}
function unitHtml(item) {
  return item.quantity > 1 ? `<p class="cart-drawer__item-unit">${formatMoney(item.final_price)} each</p>` : '';
}

function lineHtml(item) {
  const save = packSize(item) > 1 && lineSaving(item) > 0 ? `<p class="cart-drawer__item-save">Save ${egp(lineSaving(item))} vs ${packSize(item) * item.quantity} singles</p>` : '';
  return `
    <div class="cart-drawer__item" data-cart-item data-key="${item.key}" role="listitem">
      <a href="${item.url}" class="cart-drawer__item-media" tabindex="-1" aria-hidden="true">
        ${item.image ? `<img src="${item.image}&width=200" alt="" class="cart-drawer__item-image" loading="lazy" width="80" height="100">` : ''}
      </a>
      <div class="cart-drawer__item-details">
        <div class="cart-drawer__item-top">
          <a href="${item.url}" class="cart-drawer__item-title">${esc(item.product_title)}</a>
          ${priceHtml(item)}
        </div>
        ${item.variant_title && item.variant_title !== 'Default Title' ? `<p class="cart-drawer__item-variant">${esc(item.variant_title)}</p>` : ''}
        ${propsHtml(item)}
        ${unitHtml(item)}
        ${save}${actionsHtml(item)}
      </div>
    </div>`;
}

function packLineHtml(item) {
  const { count, merged } = packItems(item);
  return `
    <div class="cart-drawer__item cart-drawer__item--pack" data-cart-item data-key="${item.key}" role="listitem">
      <a href="${item.url}" class="cart-drawer__item-media" tabindex="-1" aria-hidden="true">
        ${item.image ? `<img src="${item.image}&width=200" alt="" class="cart-drawer__item-image" loading="lazy" width="80" height="100">` : ''}
      </a>
      <div class="cart-drawer__item-details">
        <div class="cart-drawer__item-top">
          <a href="${item.url}" class="cart-drawer__item-title">${esc(item.product_title)}</a>
          ${priceHtml(item)}
        </div>
        ${item.product_type ? `<p class="cart-drawer__item-variant">${esc(item.product_type)}</p>` : ''}
        ${lineSaving(item) > 0 ? `<p class="cart-drawer__item-save">Save ${egp(lineSaving(item))} vs ${packSize(item) * item.quantity} singles</p>` : ''}
        <details class="cart-drawer__pack-items">
          <summary><span>Show ${count} ${count === 1 ? 'item' : 'items'}</span><span class="cart-drawer__pack-chev" aria-hidden="true"></span></summary>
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
        ${unitHtml(item)}${actionsHtml(item)}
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
  const title = document.querySelector('[data-cart-drawer-count]');
  if (title) title.textContent = cart.item_count > 0 ? `(${cart.item_count})` : '';
  const noteWrap = document.querySelector('[data-cart-note-wrap]');
  if (noteWrap) noteWrap.hidden = cart.item_count === 0;
  updateFreeShippingBar(cart);
  updateSavings(cart);
  updatePackNudge(cart);
  updateRecs(cart);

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

  container.innerHTML = cart.items.map((item) => (item.properties && item.properties._pack ? packLineHtml(item) : lineHtml(item))).join('');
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

  // Order note: saved as the customer types (it is also sent with the checkout button)
  let noteTimer;
  document.addEventListener('input', (e) => {
    const note = e.target.closest && e.target.closest('[data-cart-note]');
    if (!note) return;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => {
      fetch('/cart/update.js', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ note: note.value }) }).catch(() => {});
    }, 600);
  });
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
