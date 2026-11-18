// "You may also like": swaps the fallback list for Shopify's own recommendations for this product.
// The fallback stays when Shopify returns nothing (new stores have no recommendations yet) or the request fails.
class ProductRecommendations extends HTMLElement {
  connectedCallback() {
    if (this._started) return;
    this._started = true;
    const url = this.dataset.url;
    if (!url) return;
    const limit = parseInt(this.dataset.limit, 10) || 4;
    const exclude = this.dataset.excludeGroups || '';

    fetch(url)
      .then((res) => (res.ok ? res.text() : ''))
      .then((html) => {
        if (!html) return;
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const cards = [...doc.querySelectorAll('[data-recs-grid] [data-pcard]')]
          .filter((card) => !(card.dataset.group && exclude.includes(`|${card.dataset.group}|`)))
          .slice(0, limit);
        if (cards.length < Math.min(limit, 2)) return;
        const grid = this.querySelector('[data-recs-grid]');
        if (!grid) return;
        grid.replaceChildren(...cards.map((card) => document.importNode(card, true)));
        this.dataset.source = 'shopify';
      })
      .catch(() => {});
  }
}

if (!customElements.get('product-recommendations')) {
  customElements.define('product-recommendations', ProductRecommendations);
}
