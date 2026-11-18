import { formatMoney } from 'ivy/money';

export function initVariantPicker() {
  document.querySelectorAll('[data-variant-picker]').forEach((picker) => {
    const productJson = picker.querySelector('[data-product-json]');
    if (!productJson) return;

    let product;
    try {
      product = JSON.parse(productJson.textContent);
    } catch {
      return;
    }

    const form = picker.closest('form') || document.querySelector('[data-product-form]');
    const idInput = form?.querySelector('[name="id"]');
    const priceEl = document.querySelector('[data-product-price]');
    const submitBtn = form?.querySelector('[type="submit"]');

    const getSelectedOptions = () => {
      const options = [];
      picker.querySelectorAll('[data-option-index]').forEach((field) => {
        if (field.tagName === 'SELECT') {
          options[parseInt(field.dataset.optionIndex, 10)] = field.value;
        } else if (field.checked) {
          options[parseInt(field.dataset.optionIndex, 10)] = field.value;
        }
      });
      return options;
    };

    const findVariant = () => {
      const selected = getSelectedOptions();
      return product.variants.find((v) => v.options.every((opt, i) => opt === selected[i]));
    };

    const update = () => {
      const variant = findVariant();
      if (!variant) return;

      if (idInput) idInput.value = variant.id;

      if (priceEl) {
        const money = (cents) => formatMoney(cents);
        const priceContainer = priceEl.querySelector('.price__container') || priceEl;
        // Packs keep showing what the pairs cost as singles, struck through
        const packCompare = parseInt(priceEl.querySelector('[data-pack-compare]')?.dataset.packCompare || '0', 10);
        const compare = Math.max(variant.compare_at_price || 0, packCompare);
        priceContainer.innerHTML = compare > variant.price
          ? `<s class="price__compare">${money(compare)}</s> <span class="price__regular">${money(variant.price)}</span>`
          : `<span class="price__regular">${money(variant.price)}</span>`;
      }

      const money2 = (cents) => formatMoney(cents);
      if (submitBtn) {
        if (!submitBtn.dataset.html) submitBtn.dataset.html = submitBtn.innerHTML;
        submitBtn.innerHTML = variant.available ? submitBtn.dataset.html : '<span>Sold out</span>';
        submitBtn.querySelectorAll('[data-atc-price]').forEach((el) => { el.textContent = money2(variant.price); });
        if (variant.available) submitBtn.dataset.html = submitBtn.innerHTML;
        submitBtn.disabled = !variant.available;
        submitBtn.setAttribute('aria-disabled', variant.available ? 'false' : 'true');
      }

      const chosen = getSelectedOptions();
      picker.querySelectorAll('[data-selected-option]').forEach((el) => {
        el.textContent = chosen[parseInt(el.dataset.selectedOption, 10)] || '';
      });

      picker.dispatchEvent(new CustomEvent('variant:change', { detail: { variant }, bubbles: true }));
    };

    picker.addEventListener('change', update);
    update();
  });
}

export function initStickyAtc() {
  const sticky = document.querySelector('[data-sticky-atc]');
  const mainForm = document.querySelector('[data-product-form]');
  if (!sticky || !mainForm) return;

  const observer = new IntersectionObserver(
    ([entry]) => {
      sticky.hidden = entry.isIntersecting;
      sticky.setAttribute('aria-hidden', entry.isIntersecting ? 'true' : 'false');
    },
    { threshold: 0, rootMargin: '0px 0px -20% 0px' }
  );

  observer.observe(mainForm);

  sticky.querySelector('[data-sticky-atc-button]')?.addEventListener('click', () => {
    mainForm.querySelector('[type="submit"]')?.click();
  });
}
