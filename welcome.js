// First-run welcome, guided tour, "What's new" and automatic-update UI.

// ---------------------------------------------------------------------------
// Welcome (shown once, when no CNED folder has been chosen yet)
// ---------------------------------------------------------------------------
const welcomeEl = document.getElementById('welcome');
const welcomeSteps = [...welcomeEl.querySelectorAll('.wl-step')];
const welcomeDots = document.getElementById('wl-dots');
let welcomeStep = 0;
let welcomeFolder = null;

function startWelcome() {
  welcomeDots.innerHTML = welcomeSteps.map(() => '<span></span>').join('');
  showWelcomeStep(0, true);
  openModal(welcomeEl);
  setTimeout(() => document.getElementById('wl-start').focus(), 50);
}

function showWelcomeStep(i, instant = false) {
  const dir = i >= welcomeStep ? 'right' : 'left';
  welcomeStep = i;
  welcomeSteps.forEach((s, n) => {
    const show = n === i;
    s.classList.toggle('hidden', !show);
    if (show && !instant && animationsEnabled()) {
      s.classList.remove('anim-view-left', 'anim-view-right');
      void s.offsetWidth;
      s.classList.add(dir === 'right' ? 'anim-view-right' : 'anim-view-left');
    }
  });
  [...welcomeDots.children].forEach((d, n) => d.classList.toggle('active', n === i));
  if (welcomeSteps[i].dataset.step === 'folder') scanForFolders();
  if (welcomeSteps[i].dataset.step === 'style') renderWelcomeStyle();
}

async function scanForFolders() {
  const list = document.getElementById('wl-folders');
  if (list.dataset.scanned) return;
  list.dataset.scanned = '1';
  list.innerHTML = '<div class="wl-scanning"><span class="wl-spinner"></span>Looking for your CNED folder…</div>';
  const found = await window.cnedAPI.findCnedFolders();
  list.innerHTML = '';
  if (!found.length) {
    list.innerHTML = '<div class="wl-none">No CNED folder found automatically. Choose it below 👇</div>';
  }
  found.forEach((f, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'wl-folder';
    b.style.animationDelay = `${i * 50}ms`;
    b.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
      <span class="wl-folder-text"><strong></strong><small></small></span>
      <span class="wl-folder-count"></span>`;
    b.querySelector('strong').textContent = f.name;
    b.querySelector('small').textContent = f.parent;
    b.querySelector('.wl-folder-count').textContent = `${f.pdfs} PDF${f.pdfs > 1 ? 's' : ''}`;
    b.title = f.path;
    b.addEventListener('click', () => pickWelcomeFolder(f.path, b));
    list.appendChild(b);
  });
  if (found.length) pickWelcomeFolder(found[0].path, list.firstElementChild);
}

function pickWelcomeFolder(folderPath, el) {
  welcomeFolder = folderPath;
  document.querySelectorAll('.wl-folder').forEach(b => b.classList.toggle('selected', b === el));
  const chosen = document.getElementById('wl-chosen');
  chosen.textContent = el ? '' : folderPath;
  chosen.classList.toggle('hidden', !!el);
  document.getElementById('wl-folder-next').disabled = !welcomeFolder;
}

function renderWelcomeStyle() {
  buildSegmented(document.getElementById('wl-theme'),
    [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }],
    state.theme, (v) => applyTheme(v));
  const wrap = document.getElementById('wl-accent');
  wrap.innerHTML = '';
  for (const hex of [null, ...ACCENT_PRESETS]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `accent-choice${hex ? '' : ' accent-default'}${settings.accent === hex ? ' active' : ''}`;
    if (hex) b.style.setProperty('--c', hex);
    b.title = hex || 'Default';
    b.addEventListener('click', () => {
      updateSetting(s => { s.accent = hex; });
      wrap.querySelectorAll('.accent-choice').forEach(x => x.classList.toggle('active', x === b));
    });
    wrap.appendChild(b);
  }
  requestAnimationFrame(() => syncIndicator(document.getElementById('wl-theme'), true));
}

async function finishWelcome(withTour) {
  if (!welcomeFolder) return;
  await window.cnedAPI.setRootFolder(welcomeFolder);
  window.cnedAPI.setPref('welcomeDone', true);
  await closeModal(welcomeEl);
  await loadStudy();
  await loadFolder(welcomeFolder);
  showHome();
  // Prepare "search in all PDFs" quietly in the background
  setTimeout(() => indexAllInBackground(), 1500);
  if (withTour) setTimeout(startTour, 350);
}

document.getElementById('wl-start').addEventListener('click', () => showWelcomeStep(1));
document.getElementById('wl-browse').addEventListener('click', async () => {
  const picked = await window.cnedAPI.selectFolder();
  if (picked) pickWelcomeFolder(picked, null);
});
document.getElementById('wl-folder-next').addEventListener('click', () => showWelcomeStep(2));
document.getElementById('wl-style-next').addEventListener('click', () => finishWelcome(true));
document.getElementById('wl-skip-tour').addEventListener('click', () => finishWelcome(false));
welcomeEl.querySelectorAll('[data-back]').forEach(b => b.addEventListener('click', () => showWelcomeStep(welcomeStep - 1)));

// ---------------------------------------------------------------------------
// Guided tour: a spotlight + bubble pointing at real buttons
// ---------------------------------------------------------------------------
const TOUR = [
  {
    target: '#folder-tree',
    title: 'Your courses',
    text: 'All your CNED PDFs are here. Click one to open it, or drag it onto the tabs. Drop it on the right side of a page to open it in split screen.'
  },
  {
    target: '#tool-select-group',
    title: 'Highlight like on paper',
    text: 'With Highlight on, select text to highlight it, or draw a box on pictures. Press Ctrl+S to save the highlights into the PDF.'
  },
  {
    target: '#btn-find',
    title: 'Find anything',
    text: 'Ctrl+F searches the open PDF. Ctrl+Shift+F searches inside every PDF of your courses at once.'
  },
  {
    target: '#btn-settings',
    title: 'Make it yours',
    text: 'Colours, toolbar order, zoom… everything is in Settings (Ctrl+,). You can replay this tour from there too.'
  }
];
let tourIndex = -1;
const tourLayer = document.getElementById('tour');

function startTour() {
  if (sidebarEl.classList.contains('collapsed')) toggleSidebar(true);
  setSidebarView('files');
  tourIndex = -1;
  tourLayer.classList.remove('hidden');
  void tourLayer.offsetWidth;
  tourLayer.classList.add('open');
  nextTourStep();
}

function nextTourStep() {
  tourIndex++;
  while (tourIndex < TOUR.length) {
    const el = document.querySelector(TOUR[tourIndex].target);
    if (el && el.offsetParent !== null) break; // skip hidden toolbar items
    tourIndex++;
  }
  if (tourIndex >= TOUR.length) return endTour();
  placeTourStep();
}

function placeTourStep() {
  const step = TOUR[tourIndex];
  const target = document.querySelector(step.target);
  const r = target.getBoundingClientRect();
  const pad = 6;
  const spot = document.getElementById('tour-spot');
  const box = { l: r.left - pad, t: r.top - pad, w: r.width + pad * 2, h: Math.min(r.height, 320) + pad * 2 };
  spot.style.transform = `translate(${box.l}px, ${box.t}px)`;
  spot.style.width = `${box.w}px`;
  spot.style.height = `${box.h}px`;

  const bubble = document.getElementById('tour-bubble');
  document.getElementById('tour-title').textContent = step.title;
  document.getElementById('tour-text').textContent = step.text;
  document.getElementById('tour-count').textContent = `${tourIndex + 1} / ${TOUR.length}`;
  document.getElementById('tour-next').textContent = tourIndex === TOUR.length - 1 ? 'Start studying' : 'Next';

  // Below the target if there is room, otherwise to its right
  const bw = 300;
  let left, top, arrow;
  if (box.t + box.h + 190 < window.innerHeight && box.h < 200) {
    left = Math.min(Math.max(12, box.l + box.w / 2 - bw / 2), window.innerWidth - bw - 12);
    top = box.t + box.h + 14;
    arrow = 'up';
  } else {
    left = box.l + box.w + 16;
    top = Math.max(12, box.t + 20);
    arrow = 'left';
  }
  bubble.dataset.arrow = arrow;
  bubble.style.left = `${left}px`;
  bubble.style.top = `${top}px`;
  bubble.style.setProperty('--arrow-x', `${Math.min(bw - 20, Math.max(20, box.l + box.w / 2 - left))}px`);
  bubble.classList.remove('tour-pop');
  void bubble.offsetWidth;
  bubble.classList.add('tour-pop');
  document.getElementById('tour-next').focus();
}

function endTour() {
  tourIndex = -1;
  tourLayer.classList.remove('open');
  setTimeout(() => tourLayer.classList.add('hidden'), 250);
}

document.getElementById('tour-next').addEventListener('click', nextTourStep);
document.getElementById('tour-skip').addEventListener('click', endTour);
tourLayer.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { e.stopPropagation(); endTour(); }
});
window.addEventListener('resize', () => { if (tourIndex >= 0) placeTourStep(); });

// ---------------------------------------------------------------------------
// What's new (first start after an update)
// ---------------------------------------------------------------------------
function showWhatsNew({ version, notes }) {
  const modal = document.getElementById('whatsnew-modal');
  document.getElementById('wn-title').textContent = `Updated to version ${version} 🎉`;
  const body = document.getElementById('wn-notes');
  body.textContent = notes || 'Improvements and fixes.';
  openModal(modal);
  document.getElementById('btn-wn-ok').focus();
}
document.getElementById('btn-wn-ok').addEventListener('click', () => closeModal(document.getElementById('whatsnew-modal')));

// ---------------------------------------------------------------------------
// Automatic updates
// ---------------------------------------------------------------------------
let updateState = { state: 'idle' };
let updateBannerDismissed = null;

function initUpdates(initial) {
  document.getElementById('set-version').textContent = `Version ${initial.version}`;
  window.cnedAPI.onUpdateStatus(onUpdateStatus);
  window.cnedAPI.getUpdateStatus().then(onUpdateStatus);
}

function onUpdateStatus(s) {
  updateState = s;
  renderUpdateStatus();
  const banner = document.getElementById('update-banner');
  if (s.state === 'ready' && updateBannerDismissed !== s.version) {
    document.getElementById('ub-text').textContent = `Version ${s.version} is ready`;
    if (banner.classList.contains('hidden')) showAnimated(banner, 'anim-slide-up');
  }
}

function renderUpdateStatus() {
  const el = document.getElementById('set-update-status');
  const btn = document.getElementById('btn-check-updates');
  if (!el) return;
  const s = updateState;
  const texts = {
    idle: s.available === false ? 'Updates work in the installed app.' : '',
    checking: 'Checking for updates…',
    none: 'You have the latest version ✓',
    downloading: `Downloading version ${s.version || ''}… ${s.percent || 0}%`,
    ready: `Version ${s.version} is ready. Restart to install it.`,
    error: s.message || 'Could not check for updates'
  };
  el.textContent = texts[s.state] ?? '';
  el.classList.toggle('error', s.state === 'error');
  btn.textContent = s.state === 'ready' ? 'Restart and update' : 'Check for updates';
  btn.classList.toggle('primary', s.state === 'ready');
  btn.disabled = s.state === 'checking' || s.state === 'downloading';
}

document.getElementById('btn-check-updates').addEventListener('click', () => {
  if (updateState.state === 'ready') window.cnedAPI.installUpdate();
  else window.cnedAPI.checkForUpdates().then(r => {
    if (r && r.ok === false && r.error) { updateState = { state: 'error', message: r.error }; renderUpdateStatus(); }
  });
});
document.getElementById('ub-restart').addEventListener('click', () => window.cnedAPI.installUpdate());
document.getElementById('ub-later').addEventListener('click', () => {
  updateBannerDismissed = updateState.version;
  hideAnimated(document.getElementById('update-banner'), 'anim-slide-down');
  showToast('The update will install when you close the app');
});
document.getElementById('btn-show-tour').addEventListener('click', async () => {
  await closeSettings();
  startTour();
});
