// Home screen: one card per subject (top-level folder of the CNED folder), the PDFs
// downloaded but never opened ("new"), when each subject was last studied, and "Continue".
// No progress bars: PDFs are downloaded as the year goes on, so totals mean nothing.

// Colours of the evaluation planner (Tailwind "400" shades)
const SUBJECT_PALETTE = [
  { re: /culture/i, color: '#4ade80' },
  { re: /bloc\s*0*1\b/i, color: '#60a5fa' },
  { re: /bloc\s*0*2\b/i, color: '#fb923c' },
  { re: /bloc\s*0*3\b/i, color: '#f472b6' },
  { re: /physique|physics/i, color: '#facc15' },
  { re: /math/i, color: '#f87171' },
  { re: /anglais|english/i, color: '#c084fc' }
];
const EXTRA_COLORS = ['#2dd4bf', '#38bdf8', '#a3e635', '#e879f9', '#fbbf24', '#818cf8', '#fb7185'];
const SHORTCUT_BY_DEFAULT = /logiciel|software|docs?\s+important|documents?\s+important/i;
const NEW_WINDOW_MS = 7 * 24 * 3600 * 1000; // on first use, PDFs downloaded in the last week count as new

let study = { since: Date.now(), files: {}, subjects: {} }; // replaced by loadStudy() at start-up
let studySaveTimer = null;
let homeVisible = false;
let homeSubjectName = null;
let lastHomeRefresh = 0;

const homeEl = document.getElementById('home');
const homeMain = document.getElementById('home-main');
const homeSubjectEl = document.getElementById('home-subject');
const btnHome = document.getElementById('btn-home');

const naturalCompare = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------
async function loadStudy() {
  const saved = await window.cnedAPI.loadStudy();
  if (saved && typeof saved === 'object') {
    study = {
      since: Number(saved.since) || Date.now() - NEW_WINDOW_MS,
      files: saved.files && typeof saved.files === 'object' ? saved.files : {},
      subjects: saved.subjects && typeof saved.subjects === 'object' ? saved.subjects : {}
    };
  } else {
    study = { since: Date.now() - NEW_WINDOW_MS, files: {}, subjects: {} };
    saveStudySoon();
  }
}

function saveStudySoon() {
  clearTimeout(studySaveTimer);
  studySaveTimer = setTimeout(() => window.cnedAPI.saveStudy(study), 500);
}

function hashString(s) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return Math.abs(h);
}

function subjectColor(name) {
  const custom = study.subjects[name]?.color;
  if (custom) return custom;
  const match = SUBJECT_PALETTE.find(p => p.re.test(name));
  return match ? match.color : EXTRA_COLORS[hashString(name) % EXTRA_COLORS.length];
}

function subjectMode(name) {
  return study.subjects[name]?.mode || (SHORTCUT_BY_DEFAULT.test(name) ? 'shortcut' : 'card');
}

function setSubjectPref(name, patch) {
  study.subjects[name] = { ...(study.subjects[name] || {}), ...patch };
  saveStudySoon();
}

// Subject (top-level folder name) of a file, or null for files outside the CNED folder
function subjectNameForPath(filePath) {
  const root = state.rootFolder;
  if (!root || !filePath) return null;
  const norm = (p) => p.replace(/[\\/]+$/, '').toLowerCase();
  const r = norm(root);
  const f = filePath.toLowerCase();
  if (!f.startsWith(r + '\\') && !f.startsWith(r + '/')) return null;
  const rest = filePath.slice(root.replace(/[\\/]+$/, '').length + 1);
  const parts = rest.split(/[\\/]/);
  return parts.length > 1 ? parts[0] : null;
}

function subjectColorForPath(filePath) {
  const name = subjectNameForPath(filePath);
  return name ? subjectColor(name) : null;
}

function buildSubjects() {
  const subjects = [];
  for (const node of state.treeData) {
    if (node.type !== 'folder') continue;
    const files = [];
    collectFiles(node.children || [], [], files);
    subjects.push({ name: node.name, path: node.path, files });
  }
  return subjects.sort((a, b) => naturalCompare(a.name, b.name));
}

// Lessons in reading order: a folder's own PDFs first, then its sub-folders.
function collectFiles(nodes, trail, out) {
  const files = nodes.filter(n => n.type === 'file').sort((a, b) => naturalCompare(a.name, b.name));
  const folders = nodes.filter(n => n.type === 'folder').sort((a, b) => naturalCompare(a.name, b.name));
  for (const f of files) {
    out.push({ path: f.path, name: f.name, title: f.name.replace(/\.pdf$/i, ''), section: trail.join(' › '), birthtimeMs: f.birthtimeMs || 0 });
  }
  for (const d of folders) collectFiles(d.children || [], [...trail, d.name], out);
}

function fileStatus(f) {
  const s = study.files[f.path] || {};
  return {
    opened: s.opened || 0,
    done: !!s.done,
    isNew: !s.opened && !s.done && (f.birthtimeMs > study.since || !!s.forceNew)
  };
}

function subjectStats(subject) {
  let newCount = 0;
  let lastFile = null;
  let lastOpened = 0;
  for (const f of subject.files) {
    const st = fileStatus(f);
    if (st.isNew) newCount++;
    if (st.opened > lastOpened) { lastOpened = st.opened; lastFile = f; }
  }
  const firstNew = subject.files.find(f => fileStatus(f).isNew);
  const section = (lastFile || firstNew || subject.files[0])?.section || '';
  return { newCount, lastFile, lastOpened, section };
}

// Next lesson: the first PDF after the last one studied that hasn't been opened or ticked.
function nextFileIn(subject, stats = subjectStats(subject)) {
  const list = subject.files;
  if (!stats.lastFile) {
    // Not started here yet: the first freshly downloaded PDF is the best guess
    const firstNew = list.find(f => fileStatus(f).isNew);
    if (firstNew) return firstNew;
  }
  const start = stats.lastFile ? list.indexOf(stats.lastFile) + 1 : 0;
  const fresh = (f) => { const s = fileStatus(f); return !s.opened && !s.done; };
  for (let i = start; i < list.length; i++) if (fresh(list[i])) return list[i];
  for (let i = 0; i < start; i++) if (fresh(list[i])) return list[i];
  return null;
}

function continueTarget(subjects) {
  let best = null;
  for (const s of subjects) {
    if (subjectMode(s.name) !== 'card') continue;
    const stats = subjectStats(s);
    if (stats.lastOpened && (!best || stats.lastOpened > best.stats.lastOpened)) best = { subject: s, stats };
  }
  if (best) {
    const next = nextFileIn(best.subject, best.stats);
    if (next) return { subject: best.subject, file: next, label: 'Up next' };
    return { subject: best.subject, file: best.stats.lastFile, label: 'Pick up where you left off' };
  }
  // Nothing studied yet: suggest the most recently downloaded new PDF
  let newest = null;
  for (const s of subjects) {
    if (subjectMode(s.name) !== 'card') continue;
    for (const f of s.files) if (fileStatus(f).isNew && (!newest || f.birthtimeMs > newest.file.birthtimeMs)) newest = { subject: s, file: f };
  }
  return newest ? { ...newest, label: 'New' } : null;
}

function relativeDay(ts) {
  if (!ts) return 'never';
  const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
  const days = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 14) return 'last week';
  if (days < 60) return `${Math.floor(days / 7)} weeks ago`;
  return `${Math.floor(days / 30)} months ago`;
}

// Called whenever a PDF becomes the active tab
function noteStudied(filePath) {
  if (!filePath) return;
  const prev = study.files[filePath] || {};
  study.files[filePath] = { ...prev, opened: Date.now() };
  saveStudySoon();
  const row = folderTreeEl.querySelector(`.file-item.is-new[data-path="${CSS.escape(filePath)}"]`);
  if (row) row.classList.remove('is-new');
}

function isNewPath(node) {
  return fileStatus({ path: node.path, birthtimeMs: node.birthtimeMs || 0 }).isNew;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
const ICON_FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
const ICON_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>';
const ICON_CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>';
const ICON_EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return 'Studying late 🌙';
  if (h < 12) return 'Good morning ☀️';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

function openTabsCount() {
  return state.panes.left.tabs.length + state.panes.right.tabs.length;
}

function renderHome(animate = true) {
  const subjects = buildSubjects();
  homeMain.innerHTML = '';
  homeMain.classList.toggle('stagger', animate && animationsEnabled());

  // Header
  const head = el('div', 'home-head');
  const titles = el('div');
  titles.appendChild(el('h1', 'home-title', greeting()));
  const cards = subjects.filter(s => subjectMode(s.name) === 'card');
  const totalNew = cards.reduce((n, s) => n + subjectStats(s).newCount, 0);
  titles.appendChild(el('p', 'home-sub', totalNew
    ? `${totalNew} new PDF${totalNew > 1 ? 's' : ''} waiting for you`
    : "You're all caught up ✓"));
  head.appendChild(titles);
  const tabsOpen = openTabsCount();
  if (tabsOpen) {
    const back = el('button', 'tool-btn home-back', `Back to your PDFs (${tabsOpen})`);
    back.addEventListener('click', () => hideHome());
    head.appendChild(back);
  }
  homeMain.appendChild(head);

  if (!subjects.length) {
    homeMain.appendChild(el('div', 'home-empty', 'No folders found in your CNED folder yet.'));
    return;
  }

  // Continue
  const target = continueTarget(subjects);
  if (target) {
    const c = el('button', 'home-continue');
    c.style.setProperty('--c', subjectColor(target.subject.name));
    c.innerHTML = `<span class="hc-play">${ICON_PLAY}</span><span class="hc-text"><small></small><strong></strong><span class="hc-trail"></span></span><span class="hc-arrow">→</span>`;
    c.querySelector('small').textContent = target.label;
    c.querySelector('strong').textContent = target.file.title;
    c.querySelector('.hc-trail').textContent = [target.subject.name, target.file.section].filter(Boolean).join(' › ');
    c.title = target.file.path;
    c.addEventListener('click', () => openFromHome(target.file.path));
    homeMain.appendChild(c);
  }

  // Subject cards
  const grid = el('div', 'home-grid');
  cards.forEach((s, i) => grid.appendChild(subjectCard(s, i)));
  homeMain.appendChild(grid);

  // Shortcuts
  const shortcuts = subjects.filter(s => subjectMode(s.name) === 'shortcut');
  if (shortcuts.length) {
    homeMain.appendChild(el('div', 'home-label', 'Shortcuts'));
    const row = el('div', 'shortcut-row');
    for (const s of shortcuts) {
      const chip = el('button', 'shortcut-chip');
      chip.style.setProperty('--c', subjectColor(s.name));
      chip.innerHTML = `${ICON_FOLDER}<span></span><small></small>`;
      chip.querySelector('span').textContent = s.name;
      chip.querySelector('small').textContent = s.files.length;
      chip.addEventListener('click', () => openSubjectView(s.name));
      chip.addEventListener('contextmenu', (e) => { e.preventDefault(); subjectMenu(s); });
      row.appendChild(chip);
    }
    homeMain.appendChild(row);
  }

  // Hidden folders
  const hidden = subjects.filter(s => subjectMode(s.name) === 'hidden');
  if (hidden.length) {
    const row = el('div', 'home-hidden');
    row.appendChild(el('span', null, 'Hidden:'));
    for (const s of hidden) {
      const chip = el('button', 'hidden-chip');
      chip.title = 'Show on the home screen again';
      chip.innerHTML = `${ICON_EYE}<span></span>`;
      chip.querySelector('span').textContent = s.name;
      chip.addEventListener('click', () => { setSubjectPref(s.name, { mode: 'card' }); renderHome(false); });
      row.appendChild(chip);
    }
    homeMain.appendChild(row);
  }
}

function subjectCard(s, i) {
  const stats = subjectStats(s);
  const card = el('div', 'subject-card');
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.dataset.subject = s.name;
  card.style.setProperty('--c', subjectColor(s.name));
  card.style.animationDelay = `${60 + i * 45}ms`;

  const top = el('div', 'sc-top');
  top.appendChild(el('span', 'sc-dot'));
  top.appendChild(el('span', 'sc-name', s.name));
  if (stats.newCount) top.appendChild(el('span', 'sc-new', `${stats.newCount} new`));
  card.appendChild(top);

  card.appendChild(el('div', 'sc-section', stats.section || (s.files.length ? ' ' : 'No PDFs yet')));
  const meta = el('div', 'sc-meta');
  meta.appendChild(el('span', null, stats.lastOpened ? `Studied ${relativeDay(stats.lastOpened)}` : 'Not started'));
  meta.appendChild(el('span', 'sc-count', `${s.files.length} PDF${s.files.length === 1 ? '' : 's'}`));
  card.appendChild(meta);

  const next = nextFileIn(s, stats);
  if (next) {
    const go = el('button', 'sc-next');
    go.innerHTML = ICON_PLAY;
    go.title = `Open next: ${next.title}`;
    go.addEventListener('click', (e) => { e.stopPropagation(); openFromHome(next.path); });
    card.appendChild(go);
  }

  card.addEventListener('click', () => openSubjectView(s.name));
  card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSubjectView(s.name); } });
  card.addEventListener('contextmenu', (e) => { e.preventDefault(); subjectMenu(s); });
  return card;
}

// ---------------------------------------------------------------------------
// Subject list view
// ---------------------------------------------------------------------------
function openSubjectView(name) {
  homeSubjectName = name;
  renderSubjectView();
  homeSubjectEl.classList.remove('hidden', 'hs-leave');
  homeMain.classList.add('hm-behind');
  if (animationsEnabled()) {
    homeSubjectEl.classList.remove('hs-enter');
    void homeSubjectEl.offsetWidth;
    homeSubjectEl.classList.add('hs-enter');
  }
  homeSubjectEl.querySelector('.hs-back')?.focus({ focusVisible: false });
}

function closeSubjectView() {
  if (!homeSubjectName) return;
  homeSubjectName = null;
  homeMain.classList.remove('hm-behind');
  renderHome(false);
  if (!animationsEnabled()) { homeSubjectEl.classList.add('hidden'); return; }
  homeSubjectEl.classList.remove('hs-enter');
  homeSubjectEl.classList.add('hs-leave');
  afterAnimation(homeSubjectEl, 300).then(() => {
    if (!homeSubjectName) homeSubjectEl.classList.add('hidden');
    homeSubjectEl.classList.remove('hs-leave');
  });
}

function renderSubjectView() {
  const subject = buildSubjects().find(s => s.name === homeSubjectName);
  homeSubjectEl.innerHTML = '';
  if (!subject) { homeSubjectName = null; homeSubjectEl.classList.add('hidden'); return; }
  const color = subjectColor(subject.name);
  homeSubjectEl.style.setProperty('--c', color);
  const stats = subjectStats(subject);

  const head = el('div', 'hs-head');
  const back = el('button', 'icon-btn hs-back');
  back.title = 'Back (Esc)';
  back.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>';
  back.addEventListener('click', closeSubjectView);
  head.appendChild(back);
  head.appendChild(el('span', 'sc-dot'));
  const t = el('div', 'hs-titles');
  t.appendChild(el('h2', null, subject.name));
  t.appendChild(el('small', null, `${subject.files.length} PDFs${stats.newCount ? ` · ${stats.newCount} new` : ''}${stats.lastOpened ? ` · studied ${relativeDay(stats.lastOpened)}` : ''}`));
  head.appendChild(t);
  const next = nextFileIn(subject, stats);
  if (next) {
    const go = el('button', 'tool-btn primary hs-next');
    go.innerHTML = `${ICON_PLAY}<span></span>`;
    go.querySelector('span').textContent = `Open next: ${next.title}`;
    go.title = next.path;
    go.addEventListener('click', () => openFromHome(next.path));
    head.appendChild(go);
  }
  homeSubjectEl.appendChild(head);

  const list = el('div', 'hs-list');
  let currentSection = null;
  let sectionHead = null;
  let sectionNew = 0;
  const flushSectionNew = () => {
    if (sectionHead && sectionNew) sectionHead.appendChild(el('span', 'hs-section-new', `${sectionNew} new`));
  };
  subject.files.forEach((f, i) => {
    if (f.section !== currentSection) {
      flushSectionNew();
      currentSection = f.section;
      sectionNew = 0;
      sectionHead = el('div', 'hs-section');
      sectionHead.appendChild(el('span', null, f.section || 'General'));
      list.appendChild(sectionHead);
    }
    const st = fileStatus(f);
    if (st.isNew) sectionNew++;
    list.appendChild(fileRow(f, st, i));
  });
  flushSectionNew();
  if (!subject.files.length) list.appendChild(el('div', 'home-empty', 'No PDFs in this folder yet.'));
  homeSubjectEl.appendChild(list);
  if (stats.lastFile) {
    requestAnimationFrame(() => list.querySelector(`.hs-row[data-path="${CSS.escape(stats.lastFile.path)}"]`)?.scrollIntoView({ block: 'center' }));
  }
}

function fileRow(f, st, i) {
  const row = el('div', `hs-row${st.isNew ? ' new' : ''}${st.done ? ' done' : ''}${st.opened && !st.done ? ' opened' : ''}`);
  row.dataset.path = f.path;
  row.title = f.path;
  row.style.animationDelay = `${Math.min(i, 14) * 18}ms`;
  const check = el('button', 'hs-check');
  check.title = st.done ? 'Mark as not done' : 'Mark as done';
  check.innerHTML = ICON_CHECK;
  check.addEventListener('click', (e) => { e.stopPropagation(); toggleDone(f.path); });
  row.appendChild(check);
  row.appendChild(el('span', 'hs-title', f.title));
  if (st.isNew) row.appendChild(el('span', 'hs-badge', 'new'));
  else if (st.done) row.appendChild(el('span', 'hs-when', 'done'));
  else if (st.opened) row.appendChild(el('span', 'hs-when', `opened ${relativeDay(st.opened)}`));
  row.addEventListener('click', () => openFromHome(f.path));
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); fileMenu(f); });
  return row;
}

function toggleDone(filePath) {
  const prev = study.files[filePath] || {};
  study.files[filePath] = { ...prev, done: !prev.done };
  saveStudySoon();
  renderSubjectView();
}

// ---------------------------------------------------------------------------
// Menus
// ---------------------------------------------------------------------------
async function subjectMenu(s) {
  const mode = subjectMode(s.name);
  const next = nextFileIn(s);
  const choice = await popupMenu([
    { id: 'open', label: 'Open' },
    { id: 'next', label: next ? `Open next: ${next.title}` : 'Nothing new to open', enabled: !!next },
    { type: 'separator' },
    { id: 'color', label: 'Change colour…' },
    mode === 'card' ? { id: 'shortcut', label: 'Show as a small shortcut' } : { id: 'card', label: 'Show as a subject card' },
    { id: 'hide', label: 'Hide from home' },
    { type: 'separator' },
    { id: 'explorer', label: 'Show in File Explorer' }
  ]);
  if (choice === 'open') openSubjectView(s.name);
  else if (choice === 'next' && next) openFromHome(next.path);
  else if (choice === 'color') pickSubjectColor(s.name);
  else if (choice === 'shortcut' || choice === 'card') { setSubjectPref(s.name, { mode: choice }); renderHome(false); }
  else if (choice === 'hide') { setSubjectPref(s.name, { mode: 'hidden' }); renderHome(false); showToast(`"${s.name}" hidden. Click it at the bottom of the home screen to show it again.`); }
  else if (choice === 'explorer') window.cnedAPI.showInFolder(s.path);
}

async function fileMenu(f) {
  const st = fileStatus(f);
  const choice = await popupMenu([
    { id: 'open', label: 'Open in new tab' },
    { id: 'split', label: 'Open in split screen' },
    { type: 'separator' },
    { id: 'done', label: st.done ? 'Mark as not done' : 'Mark as done' },
    { id: 'new', label: 'Mark as new', enabled: !st.isNew },
    { type: 'separator' },
    { id: 'explorer', label: 'Show in File Explorer' }
  ]);
  if (choice === 'open') openFromHome(f.path);
  else if (choice === 'split') { hideHome(); openPdfInPane(f.path, 'right', true); }
  else if (choice === 'done') toggleDone(f.path);
  else if (choice === 'new') {
    study.files[f.path] = { opened: 0, done: false };
    if (f.birthtimeMs <= study.since) study.files[f.path].forceNew = true;
    saveStudySoon();
    renderSubjectView();
  }
  else if (choice === 'explorer') window.cnedAPI.showInFolder(f.path);
}

function pickSubjectColor(name) {
  const input = document.createElement('input');
  input.type = 'color';
  input.value = subjectColor(name);
  input.style.cssText = 'position:fixed;left:-100px;top:-100px;opacity:0';
  document.body.appendChild(input);
  const apply = (final) => {
    setSubjectPref(name, { color: input.value });
    homeMain.querySelectorAll(`.subject-card`).forEach(c => { if (c.dataset.subject === name) c.style.setProperty('--c', input.value); });
    if (final) {
      input.remove();
      renderHome(false);
      renderPaneTabs('left');
      renderPaneTabs('right');
      renderTree();
    }
  };
  input.addEventListener('input', () => apply(false));
  input.addEventListener('change', () => apply(true));
  input.click();
}

// ---------------------------------------------------------------------------
// Show / hide
// ---------------------------------------------------------------------------
function openFromHome(filePath) {
  hideHome();
  openPdfInPane(filePath, state.activePane, true);
}

function showHome(instant = false) {
  if (!state.rootFolder) return;
  closeOpenMenu();
  // Always come back to the cards (where "Continue" is), not to the last subject list
  homeSubjectName = null;
  homeSubjectEl.classList.add('hidden');
  homeSubjectEl.classList.remove('hs-enter', 'hs-leave');
  homeMain.classList.remove('hm-behind');
  renderHome(!instant);
  homeVisible = true;
  btnHome.classList.add('active-icon');
  if (instant || !animationsEnabled()) {
    homeEl.classList.remove('hidden', 'anim-leaving', 'home-leave');
  } else {
    showAnimated(homeEl, 'home-enter');
  }
}

function hideHome() {
  if (!homeVisible) return;
  homeVisible = false;
  btnHome.classList.remove('active-icon');
  hideAnimated(homeEl, 'home-leave');
}

function toggleHome() {
  if (homeVisible) { if (openTabsCount()) hideHome(); }
  else showHome();
}

// Re-read the folder when coming back to the app (new PDFs may have been downloaded)
async function refreshHomeFromDisk() {
  if (!homeVisible || !state.rootFolder || Date.now() - lastHomeRefresh < 4000) return;
  lastHomeRefresh = Date.now();
  state.treeData = await window.cnedAPI.readFolderTree(state.rootFolder);
  renderTree();
  if (homeSubjectName) renderSubjectView();
  else renderHome(false);
}

btnHome.addEventListener('click', toggleHome);
window.addEventListener('focus', refreshHomeFromDisk);
