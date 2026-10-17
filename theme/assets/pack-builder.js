(function () {
  var root = document.querySelector('[data-pack-builder]');
  if (!root) return;

  var data;
  try { data = JSON.parse(root.querySelector('[data-pack-data]').textContent); } catch (e) { return; }
  var products = data.products || [];
  var prices = { 3: parseFloat(root.dataset.price3) || 800, 4: parseFloat(root.dataset.price4) || 1000 };

  var els = {
    designs: root.querySelector('[data-designs]'),
    picked: root.querySelector('[data-picked]'),
    options: root.querySelector('[data-options]'),
    qty: root.querySelector('[data-qty]'),
    minus: root.querySelector('[data-qty-minus]'),
    plus: root.querySelector('[data-qty-plus]'),
    addPack: root.querySelector('[data-add-to-pack]'),
    msg: root.querySelector('[data-msg]'),
    slots: root.querySelector('[data-slots]'),
    count: root.querySelector('[data-count]'),
    buy: root.querySelector('[data-add-to-cart]'),
    total: root.querySelector('[data-total]'),
    tabs: root.querySelectorAll('[data-pack-size]')
  };

  var state = { size: 3, product: products[0] || null, sel: [], qty: 1, slots: [] };

  function money(units) {
    var cents = Math.round(units * 100);
    var fmt = (window.theme && window.theme.moneyFormat) || '{{amount}}';
    function group(v, dec, th, dot) {
      var parts = (v / 100).toFixed(dec).split('.');
      var whole = parts[0].replace(/(\d)(?=(\d\d\d)+(?!\d))/g, '$1' + th);
      return parts[1] ? whole + dot + parts[1] : whole;
    }
    return fmt.replace(/\{\{\s*(\w+)\s*\}\}/, function (_, k) {
      if (k === 'amount_no_decimals') return group(cents, 0, ',', '.');
      if (k === 'amount_with_comma_separator') return group(cents, 2, '.', ',');
      if (k === 'amount_no_decimals_with_comma_separator') return group(cents, 0, '.', ',');
      return group(cents, 2, ',', '.');
    });
  }

  function esc(t) { var d = document.createElement('div'); d.textContent = t == null ? '' : t; return d.innerHTML; }

  function selectProduct(p) {
    state.product = p;
    var av = p.variants.filter(function (v) { return v.available; })[0] || p.variants[0];
    state.sel = av ? av.options.slice() : p.options.map(function (o) { return o.values[0]; });
    state.qty = 1;
  }

  function variantFor(p, sel) {
    return p.variants.filter(function (v) {
      return v.options.every(function (o, i) { return o === sel[i]; });
    })[0] || null;
  }

  function inPack(variantId) {
    return state.slots.filter(function (s) { return s.variant.id === variantId; }).length;
  }

  function valueAvailable(p, optIndex, value) {
    return p.variants.some(function (v) {
      if (!v.available || v.options[optIndex] !== value) return false;
      return v.options.every(function (o, j) { return j === optIndex || o === state.sel[j]; });
    });
  }

  function anyAvailable(p) { return p.variants.some(function (v) { return v.available; }); }

  function setMsg(t) { els.msg.textContent = t || ''; }

  function renderDesigns() {
    els.designs.innerHTML = products.map(function (p) {
      var on = state.product && state.product.id === p.id;
      var ok = anyAvailable(p);
      return '<button type="button" class="pb__design' + (on ? ' is-on' : '') + (ok ? '' : ' is-out') + '" role="radio" aria-checked="' + on + '" data-design="' + p.id + '" aria-label="' + esc(p.title) + (ok ? '' : ', sold out') + '">' +
        (p.image ? '<img src="' + esc(p.image) + '" alt="" loading="lazy" width="66" height="66">' : '') + '</button>';
    }).join('');
    var p = state.product;
    els.picked.innerHTML = p ? '<p class="pb__name">' + esc(p.title) + '</p>' + (p.type ? '<p class="pb__type">' + esc(p.type) + '</p>' : '') : '';
  }

  function renderOptions() {
    var p = state.product;
    if (!p) { els.options.innerHTML = ''; return; }
    els.options.innerHTML = p.options.map(function (o, i) {
      if (o.values.length < 2) return '';
      return '<fieldset class="pb__opt"><legend>' + esc(o.name) + ' <span>' + esc(state.sel[i]) + '</span></legend><div class="pb__chips">' +
        o.values.map(function (v) {
          var on = state.sel[i] === v;
          var ok = valueAvailable(p, i, v);
          return '<button type="button" class="pb__chip' + (on ? ' is-on' : '') + (ok ? '' : ' is-out') + '" aria-pressed="' + on + '" data-opt="' + i + '" data-val="' + esc(v) + '">' + esc(v) + '</button>';
        }).join('') + '</div></fieldset>';
    }).join('');
  }

  function renderSlots() {
    var html = '';
    for (var i = 0; i < state.size; i++) {
      var s = state.slots[i];
      if (s) {
        var label = s.product.title + ' ' + s.variant.options.join(' / ');
        html += '<li><button type="button" class="pb__slot is-filled" data-remove="' + i + '" aria-label="Remove ' + esc(label) + '">' +
          (s.product.image ? '<img src="' + esc(s.product.image) + '" alt="" width="100" height="100">' : '') +
          '<span class="pb__slot-x" aria-hidden="true">&times;</span></button><p class="pb__slot-cap">' + esc(s.variant.options.filter(function (o) { return o !== 'Default Title'; }).join(' / ')) + '</p></li>';
      } else {
        html += '<li><span class="pb__slot" aria-hidden="true"></span></li>';
      }
    }
    els.slots.innerHTML = html;
    els.count.textContent = state.slots.length + ' / ' + state.size;
  }

  function refresh() {
    var p = state.product;
    var v = p ? variantFor(p, state.sel) : null;
    var remaining = state.size - state.slots.length;
    var left = v ? Math.max(0, v.max - inPack(v.id)) : 0;
    var cap = Math.max(0, Math.min(remaining, left));
    if (state.qty > cap && cap > 0) state.qty = cap;
    if (state.qty < 1) state.qty = 1;
    els.qty.textContent = state.qty;
    els.minus.disabled = state.qty <= 1;
    els.plus.disabled = state.qty >= cap;
    var can = !!(v && v.available && cap >= state.qty && cap > 0);
    els.addPack.disabled = !can;
    if (!v || !v.available) setMsg(p && !anyAvailable(p) ? 'Sold out' : 'This combination is sold out');
    else if (remaining === 0) setMsg('Your pack is full');
    else if (left === 0) setMsg('You have added all that is in stock');
    else setMsg('');
    var full = state.slots.length === state.size;
    els.buy.disabled = !full;
    els.total.textContent = '- ' + money(prices[state.size]);
    renderSlots();
    renderOptions();
    renderDesigns();
  }

  root.addEventListener('click', function (e) {
    var t;
    if ((t = e.target.closest('[data-pack-size]'))) {
      state.size = parseInt(t.dataset.packSize, 10);
      els.tabs.forEach(function (b) { var on = b === t; b.classList.toggle('is-active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
      if (state.slots.length > state.size) { state.slots = state.slots.slice(0, state.size); }
      refresh(); return;
    }
    if ((t = e.target.closest('[data-design]'))) {
      var p = products.filter(function (x) { return String(x.id) === t.dataset.design; })[0];
      if (p) { selectProduct(p); refresh(); }
      return;
    }
    if ((t = e.target.closest('[data-opt]'))) {
      state.sel[parseInt(t.dataset.opt, 10)] = t.dataset.val; state.qty = 1; refresh(); return;
    }
    if (e.target.closest('[data-qty-minus]')) { state.qty = Math.max(1, state.qty - 1); refresh(); return; }
    if (e.target.closest('[data-qty-plus]')) { state.qty += 1; refresh(); return; }
    if (e.target.closest('[data-add-to-pack]')) {
      var v = variantFor(state.product, state.sel);
      if (!v) return;
      for (var i = 0; i < state.qty; i++) state.slots.push({ product: state.product, variant: v });
      state.qty = 1; refresh();
      els.msg.textContent = state.slots.length === state.size ? 'Your pack is full. Add it to your cart.' : state.slots.length + ' of ' + state.size + ' selected';
      return;
    }
    if ((t = e.target.closest('[data-remove]'))) {
      state.slots.splice(parseInt(t.dataset.remove, 10), 1); refresh(); return;
    }
    if (e.target.closest('[data-add-to-cart]')) { addToCart(); }
  });

  function addToCart() {
    if (state.slots.length !== state.size) return;
    var grouped = {};
    state.slots.forEach(function (s) { grouped[s.variant.id] = (grouped[s.variant.id] || 0) + 1; });
    var label = 'Pack of ' + state.size;
    var items = Object.keys(grouped).map(function (id) { return { id: parseInt(id, 10), quantity: grouped[id], properties: { _pack: label } }; });
    els.buy.disabled = true; els.buy.setAttribute('aria-busy', 'true');
    var rootPath = (window.Shopify && window.Shopify.routes && window.Shopify.routes.root) || '/';
    fetch(rootPath + 'cart/add.js', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ items: items }) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw j; return j; }); })
      .then(function () {
        state.slots = []; refresh(); setMsg('Added to your bag');
        document.dispatchEvent(new CustomEvent('cart:open'));
      })
      .catch(function (err) {
        setMsg((err && (err.description || err.message)) || 'Could not add this pack. Please try again.');
        els.buy.disabled = state.slots.length !== state.size;
      })
      .then(function () { els.buy.removeAttribute('aria-busy'); });
  }

  if (state.product) selectProduct(state.product);
  refresh();
})();
