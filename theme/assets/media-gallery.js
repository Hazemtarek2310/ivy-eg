export function initMediaGallery() {
  document.querySelectorAll('[data-media-gallery]').forEach((gallery) => {
    const slides = gallery.querySelectorAll('[data-media-slide]');
    const thumbs = gallery.querySelectorAll('[data-media-thumb]');
    const zoomBtn = gallery.querySelector('[data-media-zoom]');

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

    const stage = gallery.querySelector('.product-media-gallery__main');
    let zoomed = false;
    const activeImage = () => gallery.querySelector('[data-media-slide]:not([hidden]) .product-media-gallery__image');

    const setZoom = (on) => {
      zoomed = on;
      stage?.classList.toggle('is-zoomed', on);
      zoomBtn?.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (!on) gallery.querySelectorAll('.product-media-gallery__image').forEach((i) => { i.style.transformOrigin = ''; });
    };

    const track = (e) => {
      if (!zoomed) return;
      const img = activeImage();
      if (!img) return;
      const r = stage.getBoundingClientRect();
      const x = Math.min(100, Math.max(0, ((e.clientX - r.left) / r.width) * 100));
      const y = Math.min(100, Math.max(0, ((e.clientY - r.top) / r.height) * 100));
      img.style.transformOrigin = `${x}% ${y}%`;
    };

    zoomBtn?.addEventListener('click', () => setZoom(!zoomed));
    stage?.addEventListener('click', (e) => {
      if (e.target.closest('.product-media-gallery__image')) { track(e); setZoom(!zoomed); }
    });
    stage?.addEventListener('pointermove', track);
    stage?.addEventListener('pointerleave', () => { if (zoomed) setZoom(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && zoomed) setZoom(false); });
    thumbs.forEach((t) => t.addEventListener('click', () => setZoom(false)));
  });
}
