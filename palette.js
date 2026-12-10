// Command palette (Ctrl+K): type to open any PDF, jump to a bookmark or run any command.
// "> text" shows commands only; a number goes to that page of the PDF you're reading.

const paletteEl = document.getElementById('palette');
const paletteInput = document.getElementById('palette-input');
const paletteList = document.getElementById('palette-list');
let paletteItems = [];
let paletteIndex = 0;

const ICONS = {
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>',
  tab: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9h18"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
  cmd: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>',
  page: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/></svg>',
  link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>'
};

function paletteCommands() {
  const tab = getActiveTab();
  const cmds = [
    { label: 'Bookmark this page', hint: 'Ctrl+D', need: 'tab', run: () => toggleBookmark(state.activePane) },
    { label: 'Show bookmarks', run: () => setSidebarView('bookmarks') },
    { label: 'Save highlights to the PDF', hint: 'Ctrl+S', need: 'tab', run: () => saveTabHighlights(getActiveTab(), state.activePane) },
    { label: 'Undo', hint: 'Ctrl+Z', need: 'tab', run: () => undo() },
    { label: 'Select tool', hint: 'V', run: () => setTool('select') },
    { label: 'Highlight tool', hint: 'H', run: () => setTool('highlight') },
    { label: 'Eraser tool', hint: 'E', run: () => setTool('eraser') },
    ...Object.keys(HIGHLIGHT_COLORS).map((key, i) => ({
      label: `Highlighter colour ${i + 1}`, swatch: swatchHex(key),
      run: () => document.querySelector(`.swatch[data-color="${key}"]`)?.click()
    })),
    { label: 'Find in this PDF', hint: 'Ctrl+F', need: 'tab', run: () => openFind(state.activePane) },
    { label: 'Search in all PDFs', hint: 'Ctrl+Shift+F', run: () => setSidebarView('search') },
    { label: 'Split right (new pane beside this one)', run: () => splitPane(state.activePane, 'right') },
    { label: 'Split down (new pane below this one)', run: () => splitPane(state.activePane, 'bottom') },
    ...(state.splitMode ? [
      { label: 'Close this pane', run: () => closePane(state.activePane, true) },
      { label: 'Back to one pane (close all splits)', run: () => mergeAllPanes() }
    ] : []),
    { label: 'Move tab to the next pane', need: 'tab', run: () => moveCurrentTabAcross() },
    { label: 'Close tab', hint: 'Ctrl+W', need: 'tab', run: () => closeTab(state.activePane, getActiveTab().id) },
    { label: 'Zoom in', hint: 'Ctrl +', need: 'tab', run: () => zoomBy(1.15) },
    { label: 'Zoom out', hint: 'Ctrl -', need: 'tab', run: () => zoomBy(1 / 1.15) },
    { label: 'Actual size (100%)', hint: 'Ctrl+0', need: 'tab', run: () => setZoom(state.activePane, 1) },
    { label: 'Fit width', hint: 'Ctrl+1', need: 'tab', run: () => fitZoom(state.activePane, 'width') },
    { label: 'Fit whole page', hint: 'Ctrl+2', need: 'tab', run: () => fitZoom(state.activePane, 'page') },
    { label: state.nightPages ? 'Night mode for pages: off' : 'Night mode for pages: on', run: () => applyNightPages(!state.nightPages) },
    { label: state.theme === 'dark' ? 'Light theme' : 'Dark theme', run: () => applyTheme(state.theme === 'dark' ? 'light' : 'dark') },
    { label: 'Show / hide the sidebar', hint: 'Ctrl+B', run: () => toggleSidebar() },
    { label: 'Show files', run: () => setSidebarView('files') },
    { label: 'Show pages', need: 'tab', run: () => setSidebarView('pages') },
    { label: 'Show table of contents', need: 'tab', run: () => setSidebarView('outline') },
    { label: 'Restore the original PDF (remove saved highlights)', need: 'tab', run: () => restoreOriginal(getActiveTab()?.filePath) },
    { label: 'Refresh the folder', run: async () => { await loadFolder(state.rootFolder); showToast('Folder refreshed'); } },
    { label: 'Settings', hint: 'Ctrl+,', run: () => openSettings() },
    { label: 'Edit website links', run: () => openLinksEditor() },
    ...state.links.map(l => ({ label: `Open ${l.name}`, sub: l.url, icon: 'link', run: () => window.cnedAPI.openExternal(l.url) }))
  ];
  return cmds.filter(c => c.need !== 'tab' || tab).map(c => ({ kind: 'cmd', icon: c.icon || 'cmd', ...c }));
}

function allPdfFiles() {
  const out = [];
  const walk = (nodes) => {
    for (const n of nodes) {
      if (n.type === 'file') out.push(n);
      else walk(n.children || []);
    }
  };
  walk(withoutHiddenFolders(state.treeData || []));
  return out;
}

// Fuzzy match: every query word must appear (in order of its letters) in the text.
// Higher score = better (whole words and starts of words count more).
function fuzzyScore(text, query) {
  const t = text.toLowerCase();
  let score = 0;
  for (const word of query.split(/\s+/).filter(Boolean)) {
    const at = t.indexOf(word);
    if (at >= 0) {
      score += 10 + word.length * 2;
      if (at === 0 || /[\s\-_.,()›/\\]/.test(t[at - 1])) score += 8;
      continue;
    }
    // letters in order
    let pos = -1, gaps = 0;
    for (const ch of word) {
      const next = t.indexOf(ch, pos + 1);
      if (next < 0) return -1;
      if (pos >= 0) gaps += next - pos - 1;
      pos = next;
    }
    score += Math.max(1, word.length * 2 - gaps * 0.5);
  }
  return score;
}

function normalizeQuery(s) {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

function buildPaletteItems(raw) {
  const tab = getActiveTab();
  let q = raw.trim();
  const commandsOnly = q.startsWith('>');
  if (commandsOnly) q = q.slice(1).trim();
  const query = normalizeQuery(q);
  const items = [];

  // A page number
  if (!commandsOnly && tab && /^\d+$/.test(q)) {
    const n = Math.min(tab.pdfDoc.numPages, Math.max(1, parseInt(q, 10)));
    items.push({ kind: 'page', icon: 'page', label: `Go to page ${n}`, sub: tab.title, score: 1e9, run: () => goToPage(state.activePane, n - 1) });
  }

  const cmds = paletteCommands();
  if (!query) {
    if (commandsOnly) return cmds;
    // Nothing typed: open tabs, bookmarks of this PDF, then commands
    for (const k of paneKeys()) {
      for (const t of state.panes[k].tabs) {
        if (t === tab) continue;
        items.push({ kind: 'tab', icon: 'tab', label: t.title.replace(/\.pdf$/i, ''), sub: 'Open tab', color: subjectColorForPath(t.filePath), run: () => activateTab(k, t.id) });
      }
    }
    if (tab) {
      for (const b of bookmarksOf(tab.filePath)) {
        items.push({ kind: 'bookmark', icon: 'star', label: `Page ${b.p + 1}`, sub: b.text || tab.title, run: () => goToPage(state.activePane, b.p) });
      }
    }
    return items.concat(cmds);
  }

  for (const c of cmds) {
    const s = fuzzyScore(normalizeQuery(c.label), query);
    if (s > 0) items.push({ ...c, score: s + (commandsOnly ? 0 : 1) });
  }
  if (!commandsOnly) {
    const openPaths = new Set(paneKeys().flatMap(k => state.panes[k].tabs.map(t => t.filePath)));
    for (const f of allPdfFiles()) {
      const folder = relativeFolder(f.path);
      const name = f.name.replace(/\.pdf$/i, '');
      let s = fuzzyScore(normalizeQuery(name), query);
      if (s < 0) { s = fuzzyScore(normalizeQuery(`${folder} ${name}`), query); if (s > 0) s *= 0.6; }
      if (s > 0) {
        items.push({
          kind: 'file', icon: 'file', label: name, sub: folder || 'CNED folder', color: subjectColorForPath(f.path),
          score: s + 3 + (openPaths.has(f.path) ? 2 : 0),
          run: () => openPdfInPane(f.path, state.activePane, settings.openFilesIn !== 'current-tab')
        });
      }
    }
    for (const b of allBookmarks()) {
      const fileName = getBaseName(b.filePath).replace(/\.pdf$/i, '');
      const s = fuzzyScore(normalizeQuery(`${fileName} page ${b.p + 1} ${b.text || ''}`), query);
      if (s > 0) {
        items.push({
          kind: 'bookmark', icon: 'star', label: `${fileName} · page ${b.p + 1}`, sub: b.text || 'Bookmark',
          color: subjectColorForPath(b.filePath), score: s * 0.6,
          run: () => openFileAtPage(b.filePath, b.p)
        });
      }
    }
  }
  items.sort((a, b) => b.score - a.score);
  return items.slice(0, 60);
}

function renderPalette() {
  paletteItems = buildPaletteItems(paletteInput.value);
  paletteIndex = Math.min(paletteIndex, Math.max(0, paletteItems.length - 1));
  paletteList.innerHTML = '';
  if (!paletteItems.length) {
    paletteList.innerHTML = '<div class="palette-empty">Nothing found</div>';
    return;
  }
  const frag = document.createDocumentFragment();
  let lastKind = null;
  const KIND_TITLES = { tab: 'Open tabs', bookmark: 'Bookmarks', cmd: 'Commands', file: 'PDFs', page: '' };
  const grouped = !paletteInput.value.trim() || paletteInput.value.trim() === '>';
  paletteItems.forEach((item, i) => {
    if (grouped && item.kind !== lastKind && KIND_TITLES[item.kind]) {
      const h = document.createElement('div');
      h.className = 'palette-group';
      h.textContent = KIND_TITLES[item.kind];
      frag.appendChild(h);
    }
    lastKind = item.kind;
    const row = document.createElement('div');
    row.className = `palette-item${i === paletteIndex ? ' active' : ''}`;
    row.setAttribute('role', 'option');
    row.dataset.index = String(i);
    row.innerHTML = `<span class="pi-icon">${ICONS[item.icon] || ICONS.cmd}</span><span class="pi-main"><span class="pi-label"></span><span class="pi-sub"></span></span><span class="pi-hint"></span>`;
    row.querySelector('.pi-label').textContent = item.label;
    row.querySelector('.pi-sub').textContent = item.sub || '';
    if (item.hint) row.querySelector('.pi-hint').textContent = item.hint;
    if (item.color) {
      const dot = document.createElement('span');
      dot.className = 'subject-dot';
      dot.style.background = item.color;
      row.querySelector('.pi-label').prepend(dot);
    }
    if (item.swatch) {
      const sw = document.createElement('span');
      sw.className = 'pi-swatch';
      sw.style.background = item.swatch;
      row.querySelector('.pi-hint').appendChild(sw);
    }
    frag.appendChild(row);
  });
  paletteList.appendChild(frag);
  paletteList.querySelector('.palette-item.active')?.scrollIntoView({ block: 'nearest' });
}

function movePalette(dir) {
  if (!paletteItems.length) return;
  paletteIndex = (paletteIndex + dir + paletteItems.length) % paletteItems.length;
  paletteList.querySelectorAll('.palette-item').forEach(el => el.classList.toggle('active', Number(el.dataset.index) === paletteIndex));
  paletteList.querySelector('.palette-item.active')?.scrollIntoView({ block: 'nearest' });
}

function openPalette() {
  if (paletteEl.classList.contains('open')) { closePalette(); return; }
  closeHlPopup();
  paletteInput.value = '';
  paletteIndex = 0;
  renderPalette();
  openModal(paletteEl);
  paletteInput.focus();
}

function closePalette() {
  closeModal(paletteEl);
}

async function runPaletteItem(i) {
  const item = paletteItems[i];
  if (!item) return;
  await closePalette();
  try {
    await item.run();
  } catch (err) {
    showToast(`Could not do that: ${err.message}`);
  }
}

paletteInput.addEventListener('input', () => { paletteIndex = 0; renderPalette(); });
paletteInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); movePalette(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); movePalette(-1); }
  else if (e.key === 'PageDown') { e.preventDefault(); movePalette(Math.min(8, paletteItems.length - 1 - paletteIndex) || 0); }
  else if (e.key === 'PageUp') { e.preventDefault(); movePalette(-Math.min(8, paletteIndex) || 0); }
  else if (e.key === 'Enter') { e.preventDefault(); runPaletteItem(paletteIndex); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePalette(); }
  else if (e.ctrlKey && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'p')) { e.preventDefault(); closePalette(); }
});
paletteList.addEventListener('mousemove', (e) => {
  const row = e.target.closest('.palette-item');
  if (!row) return;
  const i = Number(row.dataset.index);
  if (i !== paletteIndex) { paletteIndex = i; movePalette(0); }
});
paletteList.addEventListener('click', (e) => {
  const row = e.target.closest('.palette-item');
  if (row) runPaletteItem(Number(row.dataset.index));
});
paletteEl.addEventListener('mousedown', (e) => { if (e.target === paletteEl) closePalette(); });
