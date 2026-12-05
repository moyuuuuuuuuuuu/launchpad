'use strict';

(() => {
  const root = document.documentElement;
  const themeButton = document.getElementById('theme-toggle');
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  const icons = (element) => {
    if (window.lucide) window.lucide.createIcons(element ? { root: element } : {});
  };

  function applyTheme(theme, persist = false) {
    root.dataset.theme = theme;
    const isLight = theme === 'light';
    themeButton.setAttribute('aria-label', `切换到${isLight ? '深' : '浅'}色主题`);
    themeButton.setAttribute('aria-pressed', String(isLight));
    themeButton.innerHTML = `<i data-lucide="${isLight ? 'moon' : 'sun'}" aria-hidden="true"></i>`;
    themeMeta.content = isLight ? '#f5f6fa' : '#090a0d';
    icons();
    if (persist) {
      try { localStorage.setItem('launchpad-site-theme', theme); } catch { /* Browsing without storage remains usable. */ }
    }
  }

  themeButton.addEventListener('click', () => {
    applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark', true);
  });
  applyTheme(root.dataset.theme === 'light' ? 'light' : 'dark');

  const carousel = document.querySelector('[data-carousel]');
  const stage = document.getElementById('screenshot-stage');
  const slides = Array.from(carousel.querySelectorAll('.screenshot-slide'));
  const tabs = Array.from(carousel.querySelectorAll('[data-slide]'));
  const caption = document.getElementById('slide-caption');
  const counter = carousel.querySelector('.slide-counter');
  const playButton = document.getElementById('autoplay-toggle');
  const captions = [
    '应用、系统操作和声音控制，在一块屏幕上有序展开。',
    '把打开应用、调节声音与系统操作，编排成自己的专属场景。',
    '也可以明亮一点。熟悉的操作，换上清爽的浅色主题。',
    '从背景动效到卡片材质，让启动台成为你的桌面一部分。',
  ];
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  let activeIndex = 0;
  let playing = !motionPreference.matches;
  let timer = null;
  let hovering = false;
  let visible = false;

  const dialog = document.getElementById('preview-dialog');
  const fullImage = document.getElementById('full-preview-image');
  const fullCaption = document.getElementById('full-preview-caption');

  function showSlide(index, manual = false) {
    activeIndex = (index + slides.length) % slides.length;
    slides.forEach((slide, i) => {
      const active = i === activeIndex;
      slide.hidden = !active;
      slide.classList.toggle('is-active', active);
      tabs[i].setAttribute('aria-selected', String(active));
      tabs[i].tabIndex = active ? 0 : -1;
    });
    caption.setAttribute('aria-live', manual ? 'polite' : 'off');
    caption.textContent = captions[activeIndex];
    counter.innerHTML = `${String(activeIndex + 1).padStart(2, '0')} <span>/ 04</span>`;
    if (dialog.open) updateFullPreview();
  }

  function updateTimer() {
    clearInterval(timer);
    timer = null;
    if (playing && visible && !hovering && !document.hidden && !dialog.open) {
      timer = setInterval(() => showSlide(activeIndex + 1), 6500);
    }
  }

  function setPlaying(value) {
    playing = value;
    playButton.setAttribute('aria-pressed', String(playing));
    playButton.setAttribute('aria-label', playing ? '暂停自动轮播' : '开启自动轮播');
    playButton.innerHTML = `<i data-lucide="${playing ? 'pause' : 'play'}" aria-hidden="true"></i>`;
    icons();
    updateTimer();
  }

  function selectManually(index, moveFocus = false) {
    setPlaying(false);
    showSlide(index, true);
    if (moveFocus) tabs[activeIndex].focus();
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => selectManually(i));
    tab.addEventListener('keydown', (event) => {
      const changes = { ArrowLeft: activeIndex - 1, ArrowRight: activeIndex + 1, Home: 0, End: slides.length - 1 };
      if (Object.hasOwn(changes, event.key)) {
        event.preventDefault();
        selectManually(changes[event.key], true);
      }
    });
  });
  document.getElementById('previous-slide').addEventListener('click', () => selectManually(activeIndex - 1));
  document.getElementById('next-slide').addEventListener('click', () => selectManually(activeIndex + 1));
  playButton.addEventListener('click', () => setPlaying(!playing));
  carousel.addEventListener('mouseenter', () => { hovering = true; updateTimer(); });
  carousel.addEventListener('mouseleave', () => { hovering = false; updateTimer(); });
  carousel.addEventListener('focusin', (event) => {
    if (event.target !== playButton && !playButton.contains(event.target)) setPlaying(false);
  });
  document.addEventListener('visibilitychange', updateTimer);
  motionPreference.addEventListener('change', (event) => { if (event.matches) setPlaying(false); });
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; updateTimer(); }, { threshold: 0.15 });
    observer.observe(stage);
  } else {
    visible = true;
  }

  let touchStart = null;
  stage.addEventListener('touchstart', (event) => {
    if (event.touches.length === 1) touchStart = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  }, { passive: true });
  stage.addEventListener('touchend', (event) => {
    if (!touchStart || !event.changedTouches.length) return;
    const dx = event.changedTouches[0].clientX - touchStart.x;
    const dy = event.changedTouches[0].clientY - touchStart.y;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4) selectManually(activeIndex + (dx < 0 ? 1 : -1));
    touchStart = null;
  }, { passive: true });
  stage.addEventListener('touchcancel', () => { touchStart = null; }, { passive: true });

  function updateFullPreview() {
    const image = slides[activeIndex].querySelector('img');
    fullImage.src = image.src;
    fullImage.alt = image.alt;
    fullCaption.textContent = captions[activeIndex];
  }

  document.getElementById('expand-preview').addEventListener('click', () => {
    updateFullPreview();
    dialog.showModal();
    root.classList.add('dialog-open');
    updateTimer();
  });
  document.getElementById('close-preview').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => {
    root.classList.remove('dialog-open');
    updateTimer();
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      selectManually(activeIndex + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  });

  showSlide(0);
  setPlaying(playing);
})();
