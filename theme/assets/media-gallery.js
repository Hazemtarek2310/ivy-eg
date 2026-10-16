export function initMediaGallery() {
  document.querySelectorAll('[data-media-gallery]').forEach((gallery) => {
    const slides = gallery.querySelectorAll('[data-media-slide]');
    const thumbs = gallery.querySelectorAll('[data-media-thumb]');

    if (!slides.length) return;

    const showSlide = (index) => {
      slides.forEach((slide, i) => {
        const active = i === index;
        slide.hidden = !active;
        slide.classList.toggle('product-media-gallery__slide--active', active);
      });
      thumbs.forEach((thumb, i) => {
        const active = parseInt(thumb.dataset.mediaIndex, 10) === index;
        thumb.setAttribute('aria-current', active ? 'true' : 'false');
        thumb.classList.toggle('product-media-gallery__thumb--active', active);
      });
    };

    thumbs.forEach((thumb) => {
      thumb.addEventListener('click', (e) => {
        e.preventDefault();
        const index = parseInt(thumb.dataset.mediaIndex, 10);
        if (Number.isNaN(index)) return;
        showSlide(index);
      });
    });

    const stage = gallery.querySelector('[data-media-stage]');
    const cursor = gallery.querySelector('[data-media-cursor]');
    const prevBtn = gallery.querySelector('[data-media-prev]');
    const nextBtn = gallery.querySelector('[data-media-next]');
    const countEl = gallery.querySelector('[data-media-count]');
    let zoomed = false;
    let suppressClick = false;
    const activeIndex = () => [...slides].findIndex((s) => !s.hidden);
    const activeImage = () => gallery.querySelector('[data-media-slide]:not([hidden]) .product-media-gallery__image');

    const setZoom = (on) => {
      if (!cursor && on) return;
      zoomed = on;
      stage?.classList.toggle('is-zoomed', on);
      cursor?.classList.toggle('is-minus', on);
      if (!on) gallery.querySelectorAll('.product-media-gallery__image').forEach((i) => { i.style.transformOrigin = ''; });
    };

    const go = (to) => {
      const n = slides.length;
      if (n < 2) return;
      showSlide(((to % n) + n) % n);
      setZoom(false);
      if (countEl) countEl.textContent = `${activeIndex() + 1} / ${n}`;
    };

    prevBtn?.addEventListener('click', () => go(activeIndex() - 1));
    nextBtn?.addEventListener('click', () => go(activeIndex() + 1));
    thumbs.forEach((t) => t.addEventListener('click', () => { setZoom(false); }));

    const track = (e) => {
      const r = stage.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      if (cursor && e.pointerType !== 'touch') {
        cursor.style.transform = `translate(${px}px, ${py}px) translate(-50%, -50%)`;
        cursor.classList.toggle('is-hidden', !!e.target.closest('.product-media-gallery__nav'));
      }
      if (zoomed) {
        const img = activeImage();
        if (img) img.style.transformOrigin = `${Math.min(100, Math.max(0, (px / r.width) * 100))}% ${Math.min(100, Math.max(0, (py / r.height) * 100))}%`;
      }
    };

    let startX = null;
    stage?.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') startX = e.clientX; });
    stage?.addEventListener('pointerup', (e) => {
      if (startX === null) return;
      const dx = e.clientX - startX;
      startX = null;
      if (!zoomed && Math.abs(dx) > 40) { suppressClick = true; go(activeIndex() + (dx < 0 ? 1 : -1)); }
    });
    stage?.addEventListener('pointermove', track);
    stage?.addEventListener('pointerenter', () => cursor?.classList.add('is-on'));
    stage?.addEventListener('pointerleave', () => { cursor?.classList.remove('is-on'); if (zoomed) setZoom(false); });
    stage?.addEventListener('click', (e) => {
      if (suppressClick) { suppressClick = false; return; }
      if (e.target.closest('.product-media-gallery__nav')) return;
      if (e.target.closest('.product-media-gallery__image')) { track(e); setZoom(!zoomed); }
    });
    stage?.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(activeIndex() - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(activeIndex() + 1); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setZoom(!zoomed); }
      else if (e.key === 'Escape') setZoom(false);
    });
  });
}
