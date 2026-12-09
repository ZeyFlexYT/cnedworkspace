// Small UI kit shared by the app: animated menus, modals, FLIP slides, sliding indicators.
// Loaded before renderer.js; everything here is a plain global.

function animationsEnabled() {
  return !document.body.classList.contains('no-anim');
}

// Wait for an element's CSS transition/animation to finish (with a safety timeout).
function afterAnimation(el, maxMs = 400) {
  if (!animationsEnabled()) return Promise.resolve();
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      el.removeEventListener('transitionend', onEnd);
      el.removeEventListener('animationend', onEnd);
      resolve();
    };
    const onEnd = (e) => { if (e.target === el) finish(); };
    el.addEventListener('transitionend', onEnd);
    el.addEventListener('animationend', onEnd);
    setTimeout(finish, maxMs);
  });
}

// Show an element that uses the .hidden class, playing its "pop-in" animation.
function showAnimated(el, cls = 'anim-pop-in') {
  if (!el.classList.contains('hidden') && !el.classList.contains('anim-leaving')) return;
  el.classList.remove('hidden', 'anim-leaving', 'anim-pop-out', 'anim-fade-out');
  el.classList.remove(cls);
  void el.offsetWidth; // restart the animation
  el.classList.add(cls);
  afterAnimation(el).then(() => el.classList.remove(cls));
}

// Hide an element with an exit animation, then set .hidden.
function hideAnimated(el, cls = 'anim-pop-out') {
  if (el.classList.contains('hidden')) return Promise.resolve();
  if (!animationsEnabled()) { el.classList.add('hidden'); return Promise.resolve(); }
  el.classList.add('anim-leaving', cls);
  return afterAnimation(el, 300).then(() => {
    if (el.classList.contains('anim-leaving')) {
      el.classList.remove('anim-leaving', cls);
      el.classList.add('hidden');
    }
  });
}

// ---------------------------------------------------------------------------
// FLIP: animate elements from their old position to their new one after a DOM change.
// ---------------------------------------------------------------------------
function flipRecord(elements) {
  const map = new Map();
  for (const el of elements) map.set(el, el.getBoundingClientRect());
  return map;
}

function flipPlay(before, duration = 220) {
  if (!animationsEnabled()) return;
  for (const [el, first] of before) {
    if (!el.isConnected) continue;
    const last = el.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
    el.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
      { duration, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
    );
  }
}

// ---------------------------------------------------------------------------
// Sliding background "pill" behind the active button of a segmented control.
// The container needs a child .seg-indicator and buttons with .active.
// ---------------------------------------------------------------------------
function syncIndicator(container, instant = false) {
  const ind = container.querySelector(':scope > .seg-indicator');
  const active = container.querySelector(':scope > .active');
  if (!ind) return;
  if (!active || active.offsetParent === null) { ind.style.opacity = '0'; return; }
  if (instant) ind.style.transition = 'none';
  ind.style.opacity = '1';
  ind.style.width = `${active.offsetWidth}px`;
  ind.style.height = `${active.offsetHeight}px`;
  ind.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
  if (instant) { void ind.offsetWidth; ind.style.transition = ''; }
}

// ---------------------------------------------------------------------------
// Context menus (HTML, animated, keyboard friendly)
// items: [{ id, label, enabled?, hint? } | { type: 'separator' }]
// opts: { x, y } or { anchor: Element } ; resolves to the chosen id or null.
// ---------------------------------------------------------------------------
const lastPointer = { x: 100, y: 100 };
window.addEventListener('mousedown', (e) => { lastPointer.x = e.clientX; lastPointer.y = e.clientY; }, true);
window.addEventListener('contextmenu', (e) => { lastPointer.x = e.clientX; lastPointer.y = e.clientY; }, true);

let openMenuState = null;

function closeOpenMenu() {
  if (openMenuState) openMenuState.finish(null);
}

function showMenu(items, opts = {}) {
  closeOpenMenu();
  return new Promise((resolve) => {
    const menu = document.createElement('div');
    menu.className = 'ctx-menu';
    menu.setAttribute('role', 'menu');

    const buttons = [];
    for (const item of items) {
      if (item.type === 'separator') {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        menu.appendChild(sep);
        continue;
      }
      const btn = document.createElement('button');
      btn.className = 'ctx-item';
      btn.setAttribute('role', 'menuitem');
      btn.disabled = item.enabled === false;
      btn.dataset.id = item.id;
      const label = document.createElement('span');
      label.textContent = item.label;
      btn.appendChild(label);
      if (item.hint) {
        const hint = document.createElement('span');
        hint.className = 'ctx-hint';
        hint.textContent = item.hint;
        btn.appendChild(hint);
      }
      btn.addEventListener('click', () => finish(item.id));
      btn.addEventListener('mouseenter', () => { if (!btn.disabled) btn.focus({ preventScroll: true }); });
      menu.appendChild(btn);
      if (!btn.disabled) buttons.push(btn);
    }
    document.body.appendChild(menu);

    // Position: under an anchor element, or at the pointer; keep inside the window.
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    let x, y, originY = 'top', originX = 'left';
    if (opts.anchor) {
      const r = opts.anchor.getBoundingClientRect();
      x = r.left; y = r.bottom + 6;
    } else {
      x = opts.x ?? lastPointer.x; y = opts.y ?? lastPointer.y;
    }
    if (x + mw > window.innerWidth - 8) { x = Math.max(8, x - mw); originX = 'right'; }
    if (y + mh > window.innerHeight - 8) { y = Math.max(8, y - mh); originY = 'bottom'; }
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.style.transformOrigin = `${originY} ${originX}`;
    requestAnimationFrame(() => menu.classList.add('open'));
    (buttons[0] || menu).focus({ preventScroll: true });

    const onKey = (e) => {
      const i = buttons.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); buttons[(i + 1) % buttons.length]?.focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length]?.focus(); }
      else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); finish(null); }
      e.stopPropagation();
    };
    const onOutside = (e) => { if (!menu.contains(e.target)) finish(null); };
    const onBlur = () => finish(null);
    const onWheel = (e) => { if (!menu.contains(e.target)) finish(null); };

    let finished = false;
    function finish(id) {
      if (finished) return;
      finished = true;
      openMenuState = null;
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onOutside, true);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('resize', onBlur);
      menu.classList.remove('open');
      menu.classList.add('closing');
      afterAnimation(menu, 220).then(() => menu.remove());
      resolve(id);
    }

    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onOutside, true);
    window.addEventListener('blur', onBlur);
    window.addEventListener('wheel', onWheel, true);
    window.addEventListener('resize', onBlur);
    openMenuState = { finish, el: menu };
  });
}

// ---------------------------------------------------------------------------
// Modals: backdrop fades, dialog pops in; closing reverses.
// ---------------------------------------------------------------------------
function openModal(backdrop) {
  backdrop.classList.remove('hidden', 'closing');
  void backdrop.offsetWidth;
  backdrop.classList.add('open');
}

function closeModal(backdrop) {
  if (backdrop.classList.contains('hidden')) return Promise.resolve();
  backdrop.classList.remove('open');
  backdrop.classList.add('closing');
  return afterAnimation(backdrop.querySelector('.modal') || backdrop, 260).then(() => {
    if (backdrop.classList.contains('closing')) {
      backdrop.classList.remove('closing');
      backdrop.classList.add('hidden');
    }
  });
}

function isModalOpen() {
  return !!document.querySelector('.modal-backdrop.open');
}
