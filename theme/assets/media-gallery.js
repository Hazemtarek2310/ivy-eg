export function initMediaGallery() {
  document.querySelectorAll('[data-media-gallery]').forEach((gallery) => {
    const slides = [...gallery.querySelectorAll('[data-media-slide]')];
    const thumbs = [...gallery.querySelectorAll('[data-media-thumb]')];
    const stage = gallery.querySelector('[data-media-stage]');
    const cursor = gallery.querySelector('[data-media-cursor]');
    if (!slides.length || !stage) return;

    let zoomedSlide = null;
    let current = 0;

    const markActive = (index) => {
      current = index;
      thumbs.forEach((thumb) => {
        const active = parseInt(thumb.dataset.mediaIndex, 10) === index;
        thumb.setAttribute('aria-current', active ? 'true' : 'false');
        thumb.classList.toggle('product-media-gallery__thumb--active', active);
      });
    };

    const setZoom = (slide) => {
      if (zoomedSlide) {
        zoomedSlide.classList.remove('is-zoomed');
        const img = zoomedSlide.querySelector('.product-media-gallery__image');
        if (img) img.style.transformOrigin = '';
      }
      zoomedSlide = slide && slide !== zoomedSlide ? slide : null;
      if (zoomedSlide) zoomedSlide.classList.add('is-zoomed');
      cursor?.classList.toggle('is-minus', !!zoomedSlide);
    };

    // Clicking a thumbnail scrolls the page to that photo
    thumbs.forEach((thumb) => {
      thumb.addEventListener('click', (e) => {
        e.preventDefault();
        const index = parseInt(thumb.dataset.mediaIndex, 10);
        const slide = slides[index];
        if (!slide) return;
        setZoom(null);
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        slide.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start', inline: 'start' });
        markActive(index);
      });
    });

    // The thumbnail strip follows the photo that is on screen
    if ('IntersectionObserver' in window && slides.length > 1) {
      const visible = new Map();
      const io = new IntersectionObserver(
        (entries) => {
          entries.forEach((e) => visible.set(e.target, e.intersectionRatio));
          let best = null;
          let bestRatio = 0;
          slides.forEach((s, i) => {
            const r = visible.get(s) || 0;
            if (r > bestRatio) { bestRatio = r; best = i; }
          });
          if (best !== null && best !== current && bestRatio > 0.35) markActive(best);
        },
        { threshold: [0.35, 0.5, 0.65, 0.8, 1] }
      );
      slides.forEach((s) => io.observe(s));
    }

    // "+" cursor and click-to-zoom with pan
    const slideAt = (target) => target.closest('[data-media-slide]');
    stage.addEventListener('pointermove', (e) => {
      const r = stage.getBoundingClientRect();
      if (cursor && e.pointerType !== 'touch') {
        cursor.style.transform = `translate(${e.clientX - r.left}px, ${e.clientY - r.top}px) translate(-50%, -50%)`;
      }
      if (zoomedSlide) {
        const img = zoomedSlide.querySelector('.product-media-gallery__image');
        const sr = zoomedSlide.getBoundingClientRect();
        if (img) img.style.transformOrigin = `${Math.min(100, Math.max(0, ((e.clientX - sr.left) / sr.width) * 100))}% ${Math.min(100, Math.max(0, ((e.clientY - sr.top) / sr.height) * 100))}%`;
      }
    });
    stage.addEventListener('pointerenter', () => cursor?.classList.add('is-on'));
    stage.addEventListener('pointerleave', () => { cursor?.classList.remove('is-on'); setZoom(null); });
    stage.addEventListener('click', (e) => {
      const slide = slideAt(e.target);
      if (slide && e.target.closest('.product-media-gallery__image')) setZoom(slide);
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setZoom(null); });

    markActive(0);
  });
}
