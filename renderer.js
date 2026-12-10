// Configure PDF.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = './node_modules/pdfjs-dist/build/pdf.worker.min.js';

const HIGHLIGHT_COLORS = {
  yellow: { css: 'rgba(253, 224, 71, 0.5)', rgb: { r: 0.99, g: 0.88, b: 0.28 } },
  green:  { css: 'rgba(134, 239, 172, 0.5)', rgb: { r: 0.52, g: 0.94, b: 0.67 } },
  pink:   { css: 'rgba(249, 168, 212, 0.5)', rgb: { r: 0.98, g: 0.66, b: 0.83 } },
  blue:   { css: 'rgba(147, 197, 253, 0.5)', rgb: { r: 0.58, g: 0.77, b: 0.99 } }
};

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const DEFAULT_SCALE = 1.25;
const THUMB_WIDTH = 150;

const state = {
  rootFolder: '',
  treeData: [],
  expandedFolders: new Set(),
  searchQuery: '',
  theme: 'dark',
  nightPages: false,
  links: [],
  sidebarView: 'files',
  // true when more than one pane is open (layout.js)
  get splitMode() { return Object.keys(this.panes).length > 1; },
  activePane: 'left',
  tool: 'highlight', // 'select' | 'highlight' | 'eraser'
  activeColor: 'yellow',
  // id -> { tabs, activeTabId }; panes are created by layout.js ('left' is the first one)
  panes: {},
  // How the panes are arranged: { type: 'pane', id } | { type: 'split', dir: 'row'|'col', children, sizes }
  layout: null
};

let tabCounter = 1;
let toastTimer = null;

// DOM Elements
const sidebarEl = document.getElementById('sidebar');
const sidebarResizer = document.getElementById('sidebar-resizer');
const folderNameEl = document.getElementById('folder-name');
const folderTreeEl = document.getElementById('folder-tree');
const searchInput = document.getElementById('search-input');
const zoomLabelEl = document.getElementById('zoom-label');
const toastEl = document.getElementById('toast');
const restoreBtn = document.getElementById('btn-restore');
const thumbsEl = document.getElementById('thumbs');
const outlineEl = document.getElementById('outline');

// id -> { container, tabsBar, viewer, find, pill } (filled by createPane in layout.js)
const paneEls = {};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2400);
}

function getBaseName(filePath) {
  return filePath.split(/[\\/]/).pop();
}

function getActiveTab(paneKey = state.activePane) {
  const pane = state.panes[paneKey];
  if (!pane) return null; // pane closed meanwhile
  return pane.tabs.find(t => t.id === pane.activeTabId) || null;
}

// The pane after this one (in layout order), or null when it is the only pane
function otherPane(paneKey) {
  const keys = paneKeys();
  if (keys.length < 2) return null;
  return keys[(keys.indexOf(paneKey) + 1) % keys.length];
}

function paneOfTab(tab) {
  for (const paneKey of paneKeys()) {
    if (state.panes[paneKey].tabs.includes(tab)) return paneKey;
  }
  return null;
}

function allOpenTabsFor(filePath) {
  const result = [];
  for (const paneKey of paneKeys()) {
    for (const tab of state.panes[paneKey].tabs) {
      if (tab.filePath === filePath) result.push({ paneKey, tab });
    }
  }
  return result;
}

function isTypingTarget(el) {
  return !!(el && el.closest && el.closest('input, textarea, [contenteditable="true"]'));
}

// isEvalSupported: false keeps pdf.js compatible with the page's Content-Security-Policy.
function loadPdf(data) {
  return pdfjsLib.getDocument({ data, isEvalSupported: false }).promise;
}

function clampScale(s) {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(s * 100) / 100));
}

function rgbToCss({ r, g, b }, alpha = 0.5) {
  return `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${alpha})`;
}

// ---------------------------------------------------------------------------
// Theme, night mode, tools
// ---------------------------------------------------------------------------

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  window.cnedAPI.setTheme(theme);
}

function applyNightPages(on, persist = true) {
  state.nightPages = on;
  document.body.classList.toggle('night-pages', on);
  document.getElementById('btn-night').classList.toggle('active-icon', on);
  if (persist) window.cnedAPI.setPref('nightPages', on);
}

function setTool(tool) {
  state.tool = tool;
  document.body.dataset.tool = tool;
  const group = document.getElementById('tool-select-group');
  group.querySelectorAll('.tool-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tool === tool);
  });
  syncIndicator(group);
  if (tool !== 'select') window.getSelection()?.removeAllRanges();
}

function setActivePane(paneKey) {
  const changed = state.activePane !== paneKey;
  state.activePane = paneKey;
  for (const k of Object.keys(paneEls)) paneEls[k].container.classList.toggle('active-pane', k === paneKey);
  updateZoomLabel();
  if (changed) highlightActiveSidebarFile();
}

function updateZoomLabel() {
  const tab = getActiveTab();
  const pending = wheelZoom.paneKey === state.activePane ? wheelZoom.scale : null;
  const scale = pending ?? (tab ? tab.scale : DEFAULT_SCALE);
  zoomLabelEl.textContent = `${Math.round(scale * 100)}%`;
}

// Called whenever the active tab (or active pane) changes.
function afterActiveTabChange(paneKey) {
  if (!paneEls[paneKey]) return; // pane closed meanwhile
  highlightActiveSidebarFile();
  updateZoomLabel();
  updatePagePill(paneKey);
  const findBar = paneEls[paneKey].find.bar;
  if (!findBar.classList.contains('hidden') && !findBar.classList.contains('anim-leaving')) runFind(paneKey);
}

// ---------------------------------------------------------------------------
// Folder tree
// ---------------------------------------------------------------------------

async function loadFolder(folderPath) {
  state.rootFolder = folderPath;
  folderNameEl.textContent = getBaseName(folderPath) || folderPath;
  folderNameEl.title = folderPath;
  state.treeData = await window.cnedAPI.readFolderTree(folderPath);
  renderTree();
}

function filterTreeNodes(nodes, query) {
  if (!query) return nodes;
  const q = query.toLowerCase();
  const result = [];
  for (const node of nodes) {
    if (node.type === 'file') {
      if (node.name.toLowerCase().includes(q)) result.push(node);
    } else {
      const filteredChildren = filterTreeNodes(node.children || [], query);
      if (filteredChildren.length > 0 || node.name.toLowerCase().includes(q)) {
        result.push({ ...node, children: filteredChildren });
      }
    }
  }
  return result;
}

function renderTree() {
  folderTreeEl.innerHTML = '';
  const hiddenCount = countHiddenFolders(state.treeData); // subjects.js
  const base = state.showHiddenFolders ? state.treeData : withoutHiddenFolders(state.treeData);
  const nodes = filterTreeNodes(base, state.searchQuery);
  const frag = document.createDocumentFragment();
  if (nodes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'side-empty';
    empty.textContent = 'No PDFs found';
    frag.appendChild(empty);
  } else {
    buildTreeDom(nodes, frag);
  }
  if (hiddenCount > 0) {
    // "2 hidden folders · Show": lets you see them again (and unhide them with a right-click)
    const foot = document.createElement('button');
    foot.className = 'tree-hidden-toggle';
    foot.textContent = state.showHiddenFolders
      ? `Hide the ${hiddenCount} hidden folder${hiddenCount > 1 ? 's' : ''} again`
      : `${hiddenCount} hidden folder${hiddenCount > 1 ? 's' : ''} · Show`;
    foot.addEventListener('click', () => {
      state.showHiddenFolders = !state.showHiddenFolders;
      renderTree();
    });
    frag.appendChild(foot);
  }
  folderTreeEl.appendChild(frag);
  highlightActiveSidebarFile();
}

function buildTreeDom(nodes, parentEl) {
  for (const node of nodes) {
    if (node.type === 'folder') {
      const isExpanded = state.searchQuery.length > 0 || state.expandedFolders.has(node.path);
      const row = document.createElement('div');
      row.className = `tree-item${isExpanded ? ' expanded' : ''}${isFolderHidden(node.path) ? ' is-hidden-folder' : ''}`;
      row.title = node.name;
      row.innerHTML = `
        <svg class="chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
        <svg class="item-icon folder-badge" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        <span class="label"></span>
      `;
      row.querySelector('.label').textContent = node.name;
      if (parentEl === folderTreeEl || parentEl instanceof DocumentFragment) {
        // Top-level folder = a subject: show its colour
        const dot = document.createElement('span');
        dot.className = 'subject-dot';
        dot.style.background = subjectColor(node.name); // subjects.js
        row.insertBefore(dot, row.querySelector('.label'));
      }

      // Outer element animates its height (grid 0fr <-> 1fr), inner one clips the content.
      const childrenWrap = document.createElement('div');
      childrenWrap.className = `tree-children${isExpanded ? '' : ' collapsed'}`;
      const childrenInner = document.createElement('div');
      childrenInner.className = 'tree-children-inner';
      childrenWrap.appendChild(childrenInner);

      const toggleFolder = () => {
        if (state.expandedFolders.has(node.path)) {
          state.expandedFolders.delete(node.path);
          row.classList.remove('expanded');
          childrenWrap.classList.add('collapsed');
        } else {
          state.expandedFolders.add(node.path);
          row.classList.add('expanded');
          childrenWrap.classList.remove('collapsed');
        }
      };
      row.addEventListener('click', toggleFolder);
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showFolderContextMenu(node, toggleFolder);
      });

      parentEl.appendChild(row);
      buildTreeDom(node.children || [], childrenInner);
      parentEl.appendChild(childrenWrap);
    } else {
      const row = document.createElement('div');
      row.className = 'tree-item file-item';
      row.dataset.path = node.path;
      row.title = node.name;
      row.innerHTML = `
        <span style="width:14px;flex-shrink:0;"></span>
        <svg class="item-icon pdf-badge" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        <span class="label"></span>
      `;
      row.querySelector('.label').textContent = node.name;

      // Each file gets its own tab (or focuses its tab if already open in this pane),
      // unless the user chose "open in current tab" in Settings.
      row.addEventListener('click', () => openPdfInPane(node.path, state.activePane, settings.openFilesIn !== 'current-tab'));
      row.draggable = true;
      row.addEventListener('dragstart', (e) => startFileDrag(e, node.path, node.name, row));
      row.addEventListener('dragend', endDrag);
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showFileContextMenu(node.path);
      });
      parentEl.appendChild(row);
    }
  }
}

function highlightActiveSidebarFile() {
  const activeTab = getActiveTab();
  const activePath = activeTab ? activeTab.filePath : null;
  document.querySelectorAll('.file-item').forEach(el => {
    el.classList.toggle('active-file', el.dataset.path === activePath);
  });
  updateRestoreButton();
  refreshSidePanel();
}

// ---------------------------------------------------------------------------
// Restore original
// ---------------------------------------------------------------------------

async function updateRestoreButton() {
  const tab = getActiveTab();
  const has = tab ? await window.cnedAPI.hasBackup(tab.filePath) : false;
  // Re-check: the active tab may have changed while we were waiting.
  if (getActiveTab() === tab) restoreBtn.disabled = !has;
}

async function reloadTabDoc(tab, bytes) {
  const data = bytes ? bytes.slice() : await window.cnedAPI.readPdfBytes(tab.filePath);
  const old = tab.pdfDoc;
  tab.pdfDoc = await loadPdf(data);
  tab.docVersion++;
  if (old) old.destroy();
}

// After the file changed on disk: reload every tab showing it and redraw the visible ones.
async function refreshFileEverywhere(filePath) {
  const open = allOpenTabsFor(filePath);
  if (!open.length) return;
  const bytes = await window.cnedAPI.readPdfBytes(filePath);
  const panesToRedraw = new Set();
  for (const { paneKey, tab } of open) {
    if (state.panes[paneKey].activeTabId === tab.id) {
      saveScrollPos(paneKey);
      panesToRedraw.add(paneKey);
    }
    await reloadTabDoc(tab, bytes);
  }
  for (const paneKey of paneKeys()) {
    renderPaneTabs(paneKey);
    if (panesToRedraw.has(paneKey)) await renderActiveTabPdf(paneKey);
  }
  updateRestoreButton();
  refreshSidePanel();
}

async function restoreOriginal(filePath) {
  if (!filePath) return;
  const name = getBaseName(filePath);
  if (!(await window.cnedAPI.hasBackup(filePath))) {
    showToast(`"${name}" has no saved highlights to remove`);
    return;
  }

  const open = allOpenTabsFor(filePath);
  const unsaved = open.reduce((n, o) => n + o.tab.highlights.length, 0);
  const extra = unsaved > 0 ? `\n\n${unsaved} unsaved highlight(s) will also be discarded.` : '';
  if (!confirm(`Restore the original "${name}"?\n\nAll highlights saved into this PDF will be removed. This cannot be undone.${extra}`)) return;

  const res = await window.cnedAPI.restoreOriginal(filePath);
  if (!res.ok) {
    showToast(`Restore failed: ${res.error}`);
    return;
  }
  for (const { tab } of open) {
    tab.highlights = [];
    tab.undo = [];
  }
  await refreshFileEverywhere(filePath);
  showToast(`Restored the original "${name}"`);
}

// ---------------------------------------------------------------------------
// Right-click menus
// ---------------------------------------------------------------------------

// Animated HTML menu (see ui.js)
async function popupMenu(items, opts) {
  return showMenu(items, opts);
}

// Open in the next pane; with a single pane, split the screen first
async function openInOtherPane(filePath) {
  const target = otherPane(state.activePane) || splitPane(state.activePane, 'right');
  setActivePane(target);
  await openPdfInPane(filePath, target, true);
}

async function showFileContextMenu(filePath) {
  const hasBackup = await window.cnedAPI.hasBackup(filePath);
  const choice = await popupMenu([
    { id: 'open-tab', label: 'Open in new tab' },
    { id: 'open-replace', label: 'Open in current tab' },
    { id: 'open-other', label: state.splitMode ? 'Open in the next pane' : 'Open in split screen' },
    { id: 'open-split-down', label: 'Open in a new pane below' },
    { type: 'separator' },
    { id: 'restore', label: 'Restore original (remove saved highlights)', enabled: hasBackup },
    { type: 'separator' },
    { id: 'reveal', label: 'Show in File Explorer' },
    { id: 'copy', label: 'Copy file path' }
  ]);
  switch (choice) {
    case 'open-tab': return openPdfInPane(filePath, state.activePane, true);
    case 'open-replace': return openPdfInPane(filePath, state.activePane, false);
    case 'open-other': return openInOtherPane(filePath);
    case 'open-split-down': {
      const id = splitPane(state.activePane, 'bottom');
      return openPdfInPane(filePath, id, true);
    }
    case 'restore': return restoreOriginal(filePath);
    case 'reveal': return window.cnedAPI.showInFolder(filePath);
    case 'copy':
      await window.cnedAPI.copyText(filePath);
      return showToast('File path copied');
  }
}

async function showFolderContextMenu(node, toggleFolder) {
  const expanded = state.expandedFolders.has(node.path);
  const subject = isSubjectFolder(node); // subjects.js
  const choice = await popupMenu([
    { id: 'toggle', label: expanded ? 'Collapse' : 'Expand' },
    { id: 'expand-all', label: 'Expand all subfolders' },
    { id: 'collapse-all', label: 'Collapse all folders' },
    { type: 'separator' },
    ...(subject ? [
      { id: 'color', label: 'Change colour…' },
      { id: 'color-reset', label: 'Default colour', enabled: !!subjectColors[node.name] },
      { type: 'separator' }
    ] : []),
    isFolderHidden(node.path)
      ? { id: 'unhide', label: 'Show this folder again' }
      : { id: 'hide', label: 'Hide this folder' },
    { type: 'separator' },
    { id: 'reveal', label: 'Open in File Explorer' },
    { id: 'copy', label: 'Copy folder path' }
  ]);
  switch (choice) {
    case 'toggle': return toggleFolder();
    case 'hide':
      setFolderHidden(node.path, true); // subjects.js
      return showToast(`"${node.name}" hidden: click "Show" at the bottom of the list to see it again`);
    case 'unhide':
      setFolderHidden(node.path, false);
      return showToast(`"${node.name}" is visible again`);
    case 'color': return pickSubjectColor(node.name);
    case 'color-reset': return resetSubjectColor(node.name);
    case 'expand-all': {
      const addAll = (n) => {
        state.expandedFolders.add(n.path);
        (n.children || []).forEach(c => c.type === 'folder' && addAll(c));
      };
      addAll(node);
      return renderTree();
    }
    case 'collapse-all':
      state.expandedFolders.clear();
      return renderTree();
    case 'reveal': return window.cnedAPI.showInFolder(node.path);
    case 'copy':
      await window.cnedAPI.copyText(node.path);
      return showToast('Folder path copied');
  }
}

async function showTabContextMenu(paneKey, tab) {
  const pane = state.panes[paneKey];
  const hasBackup = await window.cnedAPI.hasBackup(tab.filePath);
  const choice = await popupMenu([
    { id: 'close', label: 'Close tab' },
    { id: 'close-others', label: 'Close other tabs', enabled: pane.tabs.length > 1 },
    { type: 'separator' },
    { id: 'move', label: state.splitMode ? 'Move to the next pane' : 'Move to split screen' },
    { id: 'split-right', label: 'Split right with this tab', enabled: pane.tabs.length > 1 || state.splitMode },
    { id: 'split-down', label: 'Split down with this tab', enabled: pane.tabs.length > 1 || state.splitMode },
    { id: 'restore', label: 'Restore original (remove saved highlights)', enabled: hasBackup },
    { type: 'separator' },
    { id: 'reveal', label: 'Show in File Explorer' },
    { id: 'copy', label: 'Copy file path' }
  ]);
  switch (choice) {
    case 'close': return closeTab(paneKey, tab.id);
    case 'close-others':
      for (const other of [...pane.tabs]) {
        if (other.id !== tab.id) await closeTab(paneKey, other.id);
      }
      return activateTab(paneKey, tab.id);
    case 'move':
      await activateTab(paneKey, tab.id);
      return moveCurrentTabAcross();
    case 'split-right':
    case 'split-down': {
      const id = splitPane(paneKey, choice === 'split-right' ? 'right' : 'bottom');
      return moveTabTo(paneKey, tab.id, id, null); // dnd.js
    }
    case 'restore': return restoreOriginal(tab.filePath);
    case 'reveal': return window.cnedAPI.showInFolder(tab.filePath);
    case 'copy':
      await window.cnedAPI.copyText(tab.filePath);
      return showToast('File path copied');
  }
}

folderTreeEl.addEventListener('contextmenu', async (e) => {
  e.preventDefault();
  const choice = await popupMenu([
    { id: 'refresh', label: 'Refresh folder' },
    { id: 'change', label: 'Change CNED folder…' },
    { id: 'collapse-all', label: 'Collapse all folders' }
  ]);
  if (choice === 'refresh') document.getElementById('btn-refresh-tree').click();
  else if (choice === 'change') document.getElementById('btn-choose-folder').click();
  else if (choice === 'collapse-all') { state.expandedFolders.clear(); renderTree(); }
});

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

// insertIndex (optional): where to put the tab in the tab bar (used by drag & drop).
async function openPdfInPane(filePath, paneKey, inNewTab, insertIndex = null) {
  if (!state.panes[paneKey]) paneKey = splitPane(state.activePane, 'right'); // e.g. 'right' asked while not split
  const pane = state.panes[paneKey];

  // Switch if already open in this pane (and move it if it was dropped somewhere)
  const existing = pane.tabs.find(t => t.filePath === filePath);
  if (existing) {
    if (insertIndex !== null) {
      const from = pane.tabs.indexOf(existing);
      pane.tabs.splice(from, 1);
      pane.tabs.splice(from < insertIndex ? insertIndex - 1 : insertIndex, 0, existing);
      renderPaneTabs(paneKey);
    }
    await activateTab(paneKey, existing.id);
    return;
  }

  try {
    const bytes = await window.cnedAPI.readPdfBytes(filePath);
    const pdfDoc = await loadPdf(bytes);

    const newTab = {
      id: `tab-${tabCounter++}`,
      filePath,
      title: getBaseName(filePath),
      pdfDoc,
      docVersion: 0,
      scale: settings.defaultZoom === 'fit-width' ? DEFAULT_SCALE : (Number(settings.defaultZoom) || DEFAULT_SCALE),
      fitMode: settings.defaultZoom === 'fit-width' ? 'width' : null,
      highlights: [], // unsaved highlights: { pageIndex, rects: [{x,y,width,height}] in PDF points, color, css }
      undo: [],
      scrollTop: 0,
      scrollLeft: 0,
      currentPage: 1,
      textCache: new Map(),   // pageIndex -> Promise<textContent>
      searchIndex: new Map(), // pageIndex -> Promise<{ norm, map, starts, lens }>
      find: null
    };

    const idx = pane.tabs.findIndex(t => t.id === pane.activeTabId);
    const oldTab = pane.tabs[idx];
    // Never replace a tab that has unsaved highlights: open beside it instead,
    // so nothing is saved (or lost) without the user deciding.
    if (!inNewTab && oldTab && oldTab.highlights.length === 0) {
      pane.tabs.splice(idx, 1, newTab);
      oldTab.pdfDoc?.destroy();
    } else {
      if (!inNewTab && oldTab) {
        showToast(`Opened in a new tab: "${oldTab.title}" has unsaved highlights`);
      }
      saveScrollPos(paneKey);
      if (insertIndex !== null) pane.tabs.splice(Math.min(insertIndex, pane.tabs.length), 0, newTab);
      else pane.tabs.push(newTab);
    }

    setActivePane(paneKey);
    pane.activeTabId = newTab.id;
    renderPaneTabs(paneKey);
    if (newTab.fitMode === 'width') {
      await fitZoom(paneKey, 'width', true);
    } else {
      await renderActiveTabPdf(paneKey);
    }
    afterActiveTabChange(paneKey);
  } catch (err) {
    showToast(`Could not open PDF: ${err.message}`);
  }
}

function createTabEl(paneKey, tab) {
  const el = document.createElement('div');
  el.className = 'tab';
  el.dataset.id = tab.id;
  el.draggable = true;

  const dot = document.createElement('span');
  dot.className = 'tab-dirty';
  dot.title = 'Unsaved highlights (Ctrl+S to save)';
  el.appendChild(dot);

  const subjectDot = document.createElement('span');
  subjectDot.className = 'tab-subject';
  el.appendChild(subjectDot);

  const title = document.createElement('span');
  title.className = 'tab-title';
  el.appendChild(title);

  const closeBtn = document.createElement('button');
  closeBtn.className = 'tab-close';
  closeBtn.textContent = '×';
  closeBtn.title = 'Close (Ctrl+W)';
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTab(paneKey, tab.id);
  });
  el.appendChild(closeBtn);

  el.addEventListener('click', () => activateTab(paneKey, tab.id));
  el.addEventListener('auxclick', (e) => {
    if (e.button === 1) closeTab(paneKey, tab.id);
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    showTabContextMenu(paneKey, tab);
  });
  el.addEventListener('dragstart', (e) => startTabDrag(e, paneKey, tab, el));
  el.addEventListener('dragend', endDrag);
  return el;
}

// Keyed update: existing tab elements are reused so tabs can slide (FLIP)
// instead of the whole bar being rebuilt; new tabs grow in, closed ones shrink away.
function renderPaneTabs(paneKey) {
  const pane = state.panes[paneKey];
  const bar = paneEls[paneKey].tabsBar;
  const existing = new Map();
  bar.querySelectorAll(':scope > .tab:not(.tab-exit)').forEach(el => existing.set(el.dataset.id, el));
  const before = flipRecord(existing.values());

  let prev = null;
  for (const tab of pane.tabs) {
    let el = existing.get(tab.id);
    if (el) {
      existing.delete(tab.id);
    } else {
      el = createTabEl(paneKey, tab);
      if (animationsEnabled()) {
        el.classList.add('tab-enter');
        el.addEventListener('animationend', () => el.classList.remove('tab-enter'), { once: true });
      }
    }
    el.classList.toggle('active', tab.id === pane.activeTabId);
    el.classList.toggle('dirty', tab.highlights.length > 0);
    el.title = tab.filePath;
    el.querySelector('.tab-title').textContent = tab.title;
    const subjColor = subjectColorForPath(tab.filePath); // subjects.js
    el.classList.toggle('has-subject', !!subjColor);
    el.querySelector('.tab-subject').style.display = subjColor ? '' : 'none';
    if (subjColor) el.style.setProperty('--c', subjColor);
    // Insert in order (only moves nodes that are out of place)
    const wanted = prev ? prev.nextSibling : bar.firstChild;
    if (wanted !== el) bar.insertBefore(el, wanted);
    prev = el;
  }

  // Tabs that disappeared: take them out of the flow and fade/shrink them away
  for (const el of existing.values()) {
    if (!animationsEnabled()) { el.remove(); continue; }
    const r = el.getBoundingClientRect();
    const br = bar.getBoundingClientRect();
    el.classList.add('tab-exit');
    el.style.position = 'absolute';
    el.style.left = `${r.left - br.left + bar.scrollLeft}px`;
    el.style.top = `${r.top - br.top}px`;
    el.style.width = `${r.width}px`;
    setTimeout(() => el.remove(), 200);
  }

  flipPlay(before);
  bar.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

async function activateTab(paneKey, tabId) {
  const pane = state.panes[paneKey];
  setActivePane(paneKey);
  if (pane.activeTabId !== tabId) {
    saveScrollPos(paneKey);
    pane.activeTabId = tabId;
    renderPaneTabs(paneKey);
    await renderActiveTabPdf(paneKey);
  }
  afterActiveTabChange(paneKey);
}

// Ctrl+Tab / Ctrl+Shift+Tab
function cycleTab(direction) {
  const pane = state.panes[state.activePane];
  if (pane.tabs.length < 2) return;
  const idx = pane.tabs.findIndex(t => t.id === pane.activeTabId);
  const next = pane.tabs[(idx + direction + pane.tabs.length) % pane.tabs.length];
  activateTab(state.activePane, next.id);
}

function saveScrollPos(paneKey) {
  const tab = getActiveTab(paneKey);
  const session = renderSessions[paneKey];
  // Only trust the viewer's scroll position once this tab's pages are laid out.
  if (tab && session && session.ready && session.tab === tab) {
    tab.scrollTop = paneEls[paneKey].viewer.scrollTop;
    tab.scrollLeft = paneEls[paneKey].viewer.scrollLeft;
  }
}

async function closeTab(paneKey, tabId) {
  const pane = state.panes[paneKey];
  const idx = pane.tabs.findIndex(t => t.id === tabId);
  if (idx === -1) return;
  const tab = pane.tabs[idx];

  if (tab.highlights.length > 0) {
    const shouldSave = confirm(`Save ${tab.highlights.length} highlight(s) in "${tab.title}" before closing?`);
    if (shouldSave) {
      await saveTabHighlights(tab, paneKey);
    }
  }

  pane.tabs.splice(idx, 1);
  const wasActive = pane.activeTabId === tabId;
  if (wasActive) {
    pane.activeTabId = pane.tabs[Math.min(idx, pane.tabs.length - 1)]?.id || null;
  }

  renderPaneTabs(paneKey);
  tab.pdfDoc?.destroy(); // free memory held by pdf.js
  if (closePaneIfEmpty(paneKey)) return; // layout.js
  if (wasActive) await renderActiveTabPdf(paneKey);
  afterActiveTabChange(paneKey);
}

// ---------------------------------------------------------------------------
// Page rendering (lazy, cancellable)
// ---------------------------------------------------------------------------

const renderSessions = { left: null, right: null };

function startRenderSession(paneKey) {
  const prev = renderSessions[paneKey];
  if (prev) {
    prev.cancelled = true;
    if (prev.observer) prev.observer.disconnect();
    prev.tasks.forEach(t => t.cancel());
  }
  const session = { cancelled: false, ready: false, observer: null, tasks: new Set(), pages: [], tab: null };
  renderSessions[paneKey] = session;
  return session;
}

function emptyStateHtml(paneKey) {
  return !state.splitMode
    ? `<div class="empty-state"><div class="empty-icon">📄</div><h2>Ready to study</h2><p>Select any PDF from your CNED sidebar to open it here.</p></div>`
    : `<div class="empty-state"><div class="empty-icon">◫</div><h2>Empty pane</h2><p>Click here, then pick a PDF in the sidebar, or drag a tab here.</p><button class="tool-btn pane-empty-close" data-close-pane="${paneKey}">Close this pane</button></div>`;
}

async function renderActiveTabPdf(paneKey, opts = {}) {
  if (!paneEls[paneKey]) return; // pane closed meanwhile
  const viewer = paneEls[paneKey].viewer;
  const tab = getActiveTab(paneKey);
  const session = startRenderSession(paneKey);

  if (!tab) {
    viewer.innerHTML = emptyStateHtml(paneKey);
    updatePagePill(paneKey);
    return;
  }
  session.tab = tab;
  const pdfDoc = tab.pdfDoc;

  // Lay out every page as an empty, correctly sized placeholder first.
  // Only getPage() is called here (cheap); canvases and text are drawn lazily.
  const frag = document.createDocumentFragment();
  const pages = [];
  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    let page;
    try {
      page = await pdfDoc.getPage(pageNum);
    } catch (err) {
      if (session.cancelled) return; // tab closed/replaced mid-render
      throw err;
    }
    if (session.cancelled) return;
    const viewport = page.getViewport({ scale: tab.scale });

    const wrapper = document.createElement('div');
    wrapper.className = 'pdf-page-wrapper';
    wrapper.dataset.page = String(pageNum - 1);
    wrapper.style.width = `${viewport.width}px`;
    wrapper.style.height = `${viewport.height}px`;
    wrapper.style.setProperty('--scale-factor', String(viewport.scale));
    wrapper.classList.toggle('bookmarked', isBookmarked(tab.filePath, pageNum - 1)); // bookmarks.js

    const hlLayer = document.createElement('div');
    hlLayer.className = 'highlight-layer';
    const searchLayer = document.createElement('div');
    searchLayer.className = 'search-layer';
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    wrapper.append(hlLayer, searchLayer, textLayer);
    frag.appendChild(wrapper);

    const info = {
      pageIndex: pageNum - 1, page, viewport, wrapper, hlLayer, searchLayer, textLayer,
      textDivs: [], textReady: false, drawPromise: null, annots: null
    };
    pages.push(info);
    drawPendingHighlights(tab, info);
  }

  session.pages = pages;
  viewer.innerHTML = '';
  viewer.appendChild(frag);

  if (opts.anchor) {
    restoreAnchor(viewer, pages, opts.anchor);
  } else {
    viewer.scrollTop = tab.scrollTop || 0;
    viewer.scrollLeft = tab.scrollLeft || 0;
  }
  session.ready = true;

  // Draw a page only once it comes near the visible area.
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const info = pages[Number(entry.target.dataset.page)];
      if (info) drawPage(info, session);
    }
  }, { root: viewer, rootMargin: '1200px 0px' });
  session.observer = observer;
  pages.forEach(p => observer.observe(p.wrapper));

  updateCurrentPage(paneKey);
}

function drawPage(info, session) {
  if (info.drawPromise) return info.drawPromise;
  const gen = info.gen || 0; // bumped when the page is re-drawn at a new zoom
  const stillValid = () => !session.cancelled && (info.gen || 0) === gen;
  info.drawPromise = (async () => {
    if (!stillValid()) return;
    const { page, viewport, wrapper } = info;
    const dpr = window.devicePixelRatio || 1;

    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    // 100%: while zooming, the canvas simply stretches with its page until it is re-drawn
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Re-draw after a zoom: the old (stretched) image stays on top until the sharp one is ready
    const stale = wrapper.querySelectorAll('canvas.stale');
    if (stale.length) canvas.classList.add('instant');
    wrapper.insertBefore(canvas, wrapper.firstChild);

    const renderTask = page.render({ canvasContext: ctx, viewport });
    session.tasks.add(renderTask);
    const canvasDone = renderTask.promise
      .then(() => {
        if (!stillValid()) { canvas.remove(); return; }
        canvas.classList.add('shown'); // fades the page in
        wrapper.querySelectorAll('canvas.stale').forEach(c => c.remove());
        drawSavedNoteBadges(info); // hltoolbar.js
      })
      .catch(err => {
        canvas.remove();
        if (err?.name !== 'RenderingCancelledException') console.error(err);
      })
      .finally(() => session.tasks.delete(renderTask));

    // Invisible, selectable text on top of the canvas
    const textDone = (async () => {
      const textContent = await getPageText(session.tab, info.pageIndex);
      if (!stillValid() || !textContent) return;
      const textTask = pdfjsLib.renderTextLayer({
        textContentSource: textContent,
        container: info.textLayer,
        viewport,
        textDivs: info.textDivs
      });
      session.tasks.add(textTask);
      try {
        await textTask.promise;
      } catch {
        return;
      } finally {
        session.tasks.delete(textTask);
      }
      if (!stillValid()) return;
      const end = document.createElement('div');
      end.className = 'endOfContent';
      info.textLayer.appendChild(end);
      info.textReady = true;
      drawSearchHits(session, info);
    })();

    await Promise.all([canvasDone, textDone]);
  })();
  return info.drawPromise;
}

// ---------------------------------------------------------------------------
// Smooth zoom: pages are resized at once (their current image stretches),
// then re-drawn sharp in place once the zoom settles. Nothing is rebuilt or blanked.
// ---------------------------------------------------------------------------

// Resize every page of the pane to a new scale, keeping `point` (or the centre) in place.
function resizePagesLive(paneKey, scale, point) {
  const session = renderSessions[paneKey];
  const tab = getActiveTab(paneKey);
  if (!session || !session.ready || !tab || session.tab !== tab || !session.pages.length) return false;
  const viewer = paneEls[paneKey].viewer;
  const anchor = captureAnchor(paneKey, point);
  for (const info of session.pages) {
    const vp = info.page.getViewport({ scale });
    info.liveViewport = vp;
    info.wrapper.style.width = `${vp.width}px`;
    info.wrapper.style.height = `${vp.height}px`;
    info.wrapper.style.setProperty('--scale-factor', String(vp.scale));
  }
  viewer.classList.add('zooming'); // hides highlight boxes etc. until they are redrawn
  if (anchor) restoreAnchor(viewer, session.pages, anchor);
  return true;
}

// After a live resize: redraw everything at the new scale, page by page as they come into view.
function redrawPagesAtNewScale(paneKey) {
  const session = renderSessions[paneKey];
  if (!session || !session.ready) return;
  const tab = session.tab;
  session.tasks.forEach(t => t.cancel());
  session.tasks.clear();
  if (session.observer) session.observer.disconnect();
  for (const info of session.pages) {
    if (info.liveViewport) { info.viewport = info.liveViewport; info.liveViewport = null; }
    info.gen = (info.gen || 0) + 1;
    info.drawPromise = null;
    info.wrapper.querySelectorAll('canvas').forEach(c => {
      if (c.classList.contains('shown')) c.classList.add('stale'); else c.remove();
    });
    info.textLayer.innerHTML = '';
    info.textDivs = [];
    info.textReady = false;
    info.searchLayer.innerHTML = '';
    if (info.noteLayer) info.noteLayer.querySelectorAll('.note-badge.saved').forEach(b => b.remove());
    drawPendingHighlights(tab, info);
  }
  paneEls[paneKey].viewer.classList.remove('zooming');
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const info = session.pages[Number(entry.target.dataset.page)];
      if (info) drawPage(info, session);
    }
  }, { root: paneEls[paneKey].viewer, rootMargin: '1200px 0px' });
  session.observer = observer;
  session.pages.forEach(p => observer.observe(p.wrapper));
  updateCurrentPage(paneKey);
}

function getPageText(tab, pageIndex) {
  if (!tab.textCache.has(pageIndex)) {
    const p = tab.pdfDoc.getPage(pageIndex + 1)
      .then(page => page.getTextContent())
      .catch(() => {
        tab.textCache.delete(pageIndex);
        return null;
      });
    tab.textCache.set(pageIndex, p);
  }
  return tab.textCache.get(pageIndex);
}

// ---------------------------------------------------------------------------
// Highlights: drawing, text-aware creation, box drawing, eraser, undo
// ---------------------------------------------------------------------------

function pdfRectToViewport(viewport, r) {
  const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([r.x, r.y, r.x + r.width, r.y + r.height]);
  return { left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}

function viewportRectToPdf(viewport, r) {
  const [x1, y1] = viewport.convertToPdfPoint(r.left, r.top);
  const [x2, y2] = viewport.convertToPdfPoint(r.right, r.bottom);
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}

function drawPendingHighlights(tab, info) {
  info.hlLayer.innerHTML = '';
  for (const hl of tab.highlights) {
    if (hl.pageIndex !== info.pageIndex) continue;
    for (const r of hl.rects) {
      const v = pdfRectToViewport(info.viewport, r);
      const box = document.createElement('div');
      box.className = hl.fresh ? 'highlight-box hl-new' : 'highlight-box';
      box.style.left = `${v.left}px`;
      box.style.top = `${v.top}px`;
      box.style.width = `${v.width}px`;
      box.style.height = `${v.height}px`;
      box.style.background = hl.css;
      info.hlLayer.appendChild(box);
    }
  }
  drawPendingNoteBadges(tab, info); // hltoolbar.js
}

function redrawHighlightsOnPage(tab, pageIndex) {
  for (const paneKey of paneKeys()) {
    const session = renderSessions[paneKey];
    if (session && session.tab === tab && session.pages[pageIndex]) {
      drawPendingHighlights(tab, session.pages[pageIndex]);
    }
  }
}

function addPendingHighlight(paneKey, tab, hl) {
  tab.highlights.push(hl);
  tab.undo.push({ kind: 'add', hl });
  hl.fresh = true; // plays the "swipe in" animation once
  redrawHighlightsOnPage(tab, hl.pageIndex);
  hl.fresh = false;
  renderPaneTabs(paneKey);
}

// Merge per-span rectangles into one rectangle per line of text.
function mergeLineRects(rects) {
  rects.sort((a, b) => (a.top - b.top) || (a.left - b.left));
  const lines = [];
  for (const r of rects) {
    const h = r.bottom - r.top;
    const line = lines.find(l => {
      const overlap = Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top);
      return overlap > 0.5 * Math.min(h, l.bottom - l.top) && r.left - l.right < h * 1.5 && l.left - r.right < h * 1.5;
    });
    if (line) {
      line.left = Math.min(line.left, r.left);
      line.right = Math.max(line.right, r.right);
      line.top = Math.min(line.top, r.top);
      line.bottom = Math.max(line.bottom, r.bottom);
    } else {
      lines.push({ ...r });
    }
  }
  return lines;
}

// Turn the current text selection into highlights (one per page, one box per line).
// Returns the new highlights, or null when nothing was selected.
function createHighlightFromSelection(paneKey, colorKey = state.activeColor) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const session = renderSessions[paneKey];
  if (!session || !session.tab) return null;
  const tab = session.tab;
  const color = HIGHLIGHT_COLORS[colorKey] || HIGHLIGHT_COLORS[state.activeColor];
  const created = [];

  for (const info of session.pages) {
    if (!info.textReady || !range.intersectsNode(info.textLayer)) continue;
    const pageRect = info.wrapper.getBoundingClientRect();
    const rects = [];
    info.textDivs.forEach((div) => {
      const node = div.firstChild;
      if (!node || node.nodeType !== Node.TEXT_NODE || !range.intersectsNode(node)) return;
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : node.length;
      if (end <= start) return;
      const r = document.createRange();
      r.setStart(node, start);
      r.setEnd(node, end);
      for (const cr of r.getClientRects()) {
        if (cr.width < 0.5 || cr.height < 0.5) continue;
        rects.push({
          left: cr.left - pageRect.left, top: cr.top - pageRect.top,
          right: cr.right - pageRect.left, bottom: cr.bottom - pageRect.top
        });
      }
    });
    if (!rects.length) continue;
    const pdfRects = mergeLineRects(rects).map(r => viewportRectToPdf(info.viewport, r));
    const hl = { pageIndex: info.pageIndex, rects: pdfRects, color: color.rgb, css: color.css };
    addPendingHighlight(paneKey, tab, hl);
    created.push(hl);
  }
  if (created.length) sel.removeAllRanges();
  return created.length ? created : null;
}

// Box highlight: for scans, images, diagrams (anything without selectable text).
function startBoxDrag(paneKey, info, e) {
  const { wrapper } = info;
  const rect = wrapper.getBoundingClientRect();
  const startX = e.clientX - rect.left;
  const startY = e.clientY - rect.top;
  const colorInfo = HIGHLIGHT_COLORS[state.activeColor];

  const selEl = document.createElement('div');
  selEl.className = 'selection-rect';
  selEl.style.background = colorInfo.css;
  selEl.style.left = `${startX}px`;
  selEl.style.top = `${startY}px`;
  wrapper.appendChild(selEl);

  const box = (ev) => {
    const x = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, ev.clientY - rect.top));
    return { left: Math.min(startX, x), top: Math.min(startY, y), right: Math.max(startX, x), bottom: Math.max(startY, y) };
  };

  const onMove = (ev) => {
    const b = box(ev);
    selEl.style.left = `${b.left}px`;
    selEl.style.top = `${b.top}px`;
    selEl.style.width = `${b.right - b.left}px`;
    selEl.style.height = `${b.bottom - b.top}px`;
  };

  const onUp = (ev) => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    selEl.remove();
    const b = box(ev);
    if (b.right - b.left > 6 && b.bottom - b.top > 6) {
      const tab = renderSessions[paneKey]?.tab;
      if (!tab) return;
      addPendingHighlight(paneKey, tab, {
        pageIndex: info.pageIndex,
        rects: [viewportRectToPdf(info.viewport, b)],
        color: colorInfo.rgb,
        css: colorInfo.css
      });
    }
  };

  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

function annotRects(a) {
  if (Array.isArray(a.quadPoints) && a.quadPoints.length) {
    return a.quadPoints.map(q => {
      const xs = q.map(p => p.x), ys = q.map(p => p.y);
      const x = Math.min(...xs), y = Math.min(...ys);
      return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
    });
  }
  const [x1, y1, x2, y2] = a.rect;
  return [{ x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }];
}

function pointInPdfRects(rects, px, py, pad = 1.5) {
  return rects.some(r => px >= r.x - pad && px <= r.x + r.width + pad && py >= r.y - pad && py <= r.y + r.height + pad);
}

async function eraseAt(paneKey, info, e) {
  const session = renderSessions[paneKey];
  const tab = session?.tab;
  if (!tab) return;
  const rect = info.wrapper.getBoundingClientRect();
  const [px, py] = info.viewport.convertToPdfPoint(e.clientX - rect.left, e.clientY - rect.top);

  // 1. Unsaved highlights (newest first)
  for (let i = tab.highlights.length - 1; i >= 0; i--) {
    const hl = tab.highlights[i];
    if (hl.pageIndex === info.pageIndex && pointInPdfRects(hl.rects, px, py)) {
      tab.highlights.splice(i, 1);
      tab.undo.push({ kind: 'erase-pending', hl, index: i });
      redrawHighlightsOnPage(tab, info.pageIndex);
      renderPaneTabs(paneKey);
      showToast('Highlight removed');
      return;
    }
  }

  // 2. Highlights saved in the PDF (real annotations)
  if (!info.annots) info.annots = await info.page.getAnnotations();
  const hit = [...info.annots].reverse().find(a => a.subtype === 'Highlight' && pointInPdfRects(annotRects(a), px, py));
  if (!hit) {
    showToast('No highlight here');
    return;
  }

  const res = await window.cnedAPI.removeHighlight({ filePath: tab.filePath, pageIndex: info.pageIndex, annotId: hit.id });
  if (!res.ok) {
    showToast(`Could not remove highlight: ${res.error}`);
    return;
  }
  const c = hit.color ? { r: hit.color[0] / 255, g: hit.color[1] / 255, b: hit.color[2] / 255 } : HIGHLIGHT_COLORS.yellow.rgb;
  tab.undo.push({ kind: 'erase-saved', hl: { pageIndex: info.pageIndex, rects: annotRects(hit), color: c, css: rgbToCss(c, settings.highlightOpacity), note: annotNote(hit) } });
  await refreshFileEverywhere(tab.filePath);
  showToast('Highlight removed from the PDF (Ctrl+Z to bring it back)');
}

function undo() {
  const tab = getActiveTab();
  if (!tab || !tab.undo.length) return;
  const action = tab.undo.pop();
  closeHlPopup(); // hltoolbar.js
  if (action.kind === 'edit-saved') {
    // colour or note changed on a highlight saved in the PDF: write the old values back
    undoSavedEdit(tab, action); // hltoolbar.js
    return;
  }
  const { hl } = action;
  if (action.kind === 'recolor') {
    hl.color = action.prev.color;
    hl.css = action.prev.css;
  } else if (action.kind === 'note') {
    hl.note = action.prev;
  } else if (action.kind === 'add') {
    const i = tab.highlights.indexOf(hl);
    if (i >= 0) tab.highlights.splice(i, 1);
  } else if (action.kind === 'erase-pending') {
    tab.highlights.splice(Math.min(action.index, tab.highlights.length), 0, hl);
  } else if (action.kind === 'erase-saved') {
    tab.highlights.push(hl);
    showToast('Highlight brought back: press Ctrl+S to save it');
  }
  redrawHighlightsOnPage(tab, hl.pageIndex);
  renderPaneTabs(state.activePane);
}

async function saveTabHighlights(tab, paneKey) {
  if (!tab || tab.highlights.length === 0) {
    showToast('No new highlights to save');
    return;
  }

  const res = await window.cnedAPI.savePdfHighlights({
    filePath: tab.filePath,
    highlights: tab.highlights.map(h => ({ pageIndex: h.pageIndex, rects: h.rects, color: h.color, opacity: settings.highlightOpacity, note: h.note || '' }))
  });

  if (res.ok) {
    tab.highlights = [];
    tab.undo = [];
    await refreshFileEverywhere(tab.filePath);
    renderPaneTabs(paneKey);
    showToast(`Saved highlights to ${tab.title}`);
  } else {
    showToast(`Save failed: ${res.error}`);
  }
}

// Mouse handling inside the viewers (delegated, one listener per pane)
let pendingTextHighlightPane = null;

function onViewerMouseDown(paneKey, e) {
  setActivePane(paneKey);
  if (e.button !== 0) return;
  const wrapper = e.target.closest('.pdf-page-wrapper');
  const session = renderSessions[paneKey];
  if (!wrapper || !session || !session.ready) return;
  const info = session.pages[Number(wrapper.dataset.page)];
  if (!info) return;
  viewerDown = { paneKey, info, x: e.clientX, y: e.clientY };

  if (state.tool === 'eraser') {
    e.preventDefault();
    eraseAt(paneKey, info, e);
    return;
  }

  const span = e.target.closest('.textLayer span');
  const onText = !!(span && span.textContent.trim());
  if (onText) {
    // Native text selection; it becomes a highlight on mouseup in highlight mode.
    info.textLayer.querySelector('.endOfContent')?.classList.add('active');
    if (state.tool === 'highlight') pendingTextHighlightPane = paneKey;
    return;
  }

  if (state.tool === 'highlight') {
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    startBoxDrag(paneKey, info, e);
  }
}

// Where the last left click in a viewer started (to tell a click from a drag)
let viewerDown = null;

window.addEventListener('mouseup', (e) => {
  document.querySelectorAll('.endOfContent.active').forEach(el => el.classList.remove('active'));
  const down = viewerDown;
  viewerDown = null;
  let created = null;
  if (pendingTextHighlightPane) {
    const paneKey = pendingTextHighlightPane;
    pendingTextHighlightPane = null;
    created = createHighlightFromSelection(paneKey);
  }
  if (!down || state.tool === 'eraser' || e.button !== 0) return;
  // hltoolbar.js: colours next to the new highlight / the selection, or the popup of a clicked highlight
  if (created) showHlPopupForPending(down.paneKey, created);
  else if (Math.hypot(e.clientX - down.x, e.clientY - down.y) < 4) openHlPopupAt(down.paneKey, down.info, e);
  else if (state.tool === 'select') showSelectionBar(down.paneKey);
});

// ---------------------------------------------------------------------------
// Find in document
// ---------------------------------------------------------------------------

const findTokens = {}; // pane id -> search generation

// Lower-case, accent-free, ligature-free, single-spaced, with a map back to original offsets.
function normalizeForSearch(str) {
  let text = '';
  const map = [];
  for (let i = 0; i < str.length; i++) {
    const n = str[i].normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
    for (const ch of n) {
      const c = /\s/.test(ch) ? ' ' : ch;
      if (c === ' ' && text.endsWith(' ')) continue;
      text += c;
      map.push(i);
    }
  }
  return { text, map };
}

function getSearchIndex(tab, pageIndex) {
  if (!tab.searchIndex.has(pageIndex)) {
    // The resolved value is also kept on the promise (p.resolved) so search hits
    // can be drawn synchronously while pages render.
    const p = getPageText(tab, pageIndex).then(tc => {
      let full = '';
      const starts = [], lens = [];
      for (const item of (tc ? tc.items : [])) {
        const s = item.str || '';
        starts.push(full.length);
        lens.push(s.length);
        full += s;
        if (item.hasEOL) full += ' ';
      }
      const { text, map } = normalizeForSearch(full);
      p.resolved = { norm: text, map, starts, lens };
      return p.resolved;
    });
    tab.searchIndex.set(pageIndex, p);
  }
  return tab.searchIndex.get(pageIndex);
}

function buildPaneOverlays(paneKey) {
  const els = paneEls[paneKey];

  // Find bar
  const bar = document.createElement('div');
  bar.className = 'find-bar hidden';
  bar.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16" y2="16"/></svg>
    <input type="text" placeholder="Find in document…" spellcheck="false" />
    <span class="find-count"></span>
    <button class="icon-btn small" data-act="prev" title="Previous (Shift+Enter)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"/></svg></button>
    <button class="icon-btn small" data-act="next" title="Next (Enter)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"/></svg></button>
    <button class="icon-btn small" data-act="close" title="Close (Esc)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
  `;
  els.container.appendChild(bar);
  const input = bar.querySelector('input');
  els.find = { bar, input, count: bar.querySelector('.find-count') };

  let debounce = null;
  input.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => runFind(paneKey), 220);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(debounce);
      stepFind(paneKey, e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeFind(paneKey);
    }
  });
  bar.addEventListener('mousedown', (e) => { e.stopPropagation(); setActivePane(paneKey); });
  bar.addEventListener('click', (e) => {
    const act = e.target.closest('button')?.dataset.act;
    if (act === 'prev') stepFind(paneKey, -1);
    else if (act === 'next') stepFind(paneKey, 1);
    else if (act === 'close') closeFind(paneKey);
  });

  // Page navigation pill
  const pill = document.createElement('div');
  pill.className = 'page-pill hidden';
  pill.innerHTML = `
    <button class="icon-btn small" data-act="prev" title="Previous page"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg></button>
    <input class="page-input" type="text" inputmode="numeric" title="Type a page number and press Enter" />
    <span class="page-total">/ 0</span>
    <button class="icon-btn small bm-star" data-act="bookmark" title="Bookmark this page (Ctrl+D)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg></button>
    <button class="icon-btn small" data-act="next" title="Next page"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg></button>
  `;
  els.container.appendChild(pill);
  const pageInput = pill.querySelector('.page-input');
  els.pill = { el: pill, input: pageInput, total: pill.querySelector('.page-total') };

  pill.addEventListener('mousedown', (e) => { e.stopPropagation(); setActivePane(paneKey); });
  pill.addEventListener('click', (e) => {
    const act = e.target.closest('button')?.dataset.act;
    const tab = getActiveTab(paneKey);
    if (!tab || !act) return;
    if (act === 'bookmark') { toggleBookmark(paneKey); return; } // bookmarks.js
    goToPage(paneKey, tab.currentPage - 1 + (act === 'next' ? 1 : -1));
  });
  pageInput.addEventListener('focus', () => pageInput.select());
  pageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const n = parseInt(pageInput.value, 10);
      if (!Number.isNaN(n)) goToPage(paneKey, n - 1);
      pageInput.blur();
    } else if (e.key === 'Escape') {
      pageInput.blur();
    }
  });
  pageInput.addEventListener('blur', () => updatePagePill(paneKey));

  // Viewer listeners
  let scrollRaf = 0;
  els.viewer.addEventListener('scroll', () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      updateCurrentPage(paneKey);
    });
  });
  els.viewer.addEventListener('mousedown', (e) => onViewerMouseDown(paneKey, e));

  // Keep "fit width / fit page" when the pane is resized
  let lastWidth = 0, lastHeight = 0, fitTimer = null;
  new ResizeObserver(() => {
    const w = els.viewer.clientWidth, h = els.viewer.clientHeight;
    if (Math.abs(w - lastWidth) < 2 && Math.abs(h - lastHeight) < 2) return;
    lastWidth = w; lastHeight = h;
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => {
      const tab = getActiveTab(paneKey);
      if (tab && tab.fitMode) fitZoom(paneKey, tab.fitMode);
    }, 150);
  }).observe(els.viewer);
}

function openFind(paneKey) {
  const { bar, input } = paneEls[paneKey].find;
  showAnimated(bar, 'anim-drop-in');
  input.focus();
  input.select();
  if (input.value.trim()) runFind(paneKey);
}

function closeFind(paneKey) {
  hideAnimated(paneEls[paneKey].find.bar, 'anim-rise-out');
  findTokens[paneKey] = (findTokens[paneKey] || 0) + 1;
  const tab = getActiveTab(paneKey);
  if (tab) tab.find = null;
  redrawAllSearchHits(paneKey);
}

async function runFind(paneKey) {
  const els = paneEls[paneKey];
  const tab = getActiveTab(paneKey);
  const token = findTokens[paneKey] = (findTokens[paneKey] || 0) + 1;
  const raw = els.find.input.value;
  const query = normalizeForSearch(raw.trim()).text;

  if (!tab || !query) {
    if (tab) tab.find = null;
    els.find.count.textContent = '';
    els.find.bar.classList.remove('no-results');
    redrawAllSearchHits(paneKey);
    return;
  }

  els.find.count.textContent = 'Searching…';
  const matches = [];
  for (let i = 0; i < tab.pdfDoc.numPages; i++) {
    const idx = await getSearchIndex(tab, i);
    if (token !== findTokens[paneKey]) return; // a newer search started
    let from = 0;
    for (;;) {
      const at = idx.norm.indexOf(query, from);
      if (at === -1) break;
      matches.push({ pageIndex: i, start: idx.map[at], end: idx.map[at + query.length - 1] + 1 });
      from = at + query.length;
    }
  }

  // Start from the first match at or after the page being read
  let current = matches.findIndex(m => m.pageIndex >= tab.currentPage - 1);
  if (current === -1 && matches.length) current = 0;
  tab.find = { matches, current };
  els.find.bar.classList.toggle('no-results', matches.length === 0);
  updateFindCount(paneKey);
  redrawAllSearchHits(paneKey);
  if (matches.length) scrollToMatch(paneKey);
}

function updateFindCount(paneKey) {
  const tab = getActiveTab(paneKey);
  const count = paneEls[paneKey].find.count;
  if (!tab || !tab.find) { count.textContent = ''; return; }
  const n = tab.find.matches.length;
  count.textContent = n ? `${tab.find.current + 1} / ${n}` : 'No results';
}

function stepFind(paneKey, dir) {
  const tab = getActiveTab(paneKey);
  if (!tab) return;
  if (!tab.find) { runFind(paneKey); return; }
  const n = tab.find.matches.length;
  if (!n) return;
  tab.find.current = (tab.find.current + dir + n) % n;
  updateFindCount(paneKey);
  redrawAllSearchHits(paneKey);
  scrollToMatch(paneKey);
}

function matchClientRects(tab, info, m) {
  const idxPromise = tab.searchIndex.get(info.pageIndex);
  if (!idxPromise || !idxPromise.resolved) return [];
  const idx = idxPromise.resolved;
  const pageRect = info.wrapper.getBoundingClientRect();
  const rects = [];
  for (let k = 0; k < idx.starts.length; k++) {
    const s = idx.starts[k], len = idx.lens[k];
    if (s >= m.end || s + len <= m.start || !len) continue;
    const div = info.textDivs[k];
    const node = div && div.firstChild;
    if (!node || !div.isConnected) continue;
    const r = document.createRange();
    r.setStart(node, Math.max(0, m.start - s));
    r.setEnd(node, Math.min(len, m.end - s));
    for (const cr of r.getClientRects()) {
      rects.push({ left: cr.left - pageRect.left, top: cr.top - pageRect.top, width: cr.width, height: cr.height });
    }
  }
  return rects;
}

function drawSearchHits(session, info) {
  info.searchLayer.innerHTML = '';
  const tab = session.tab;
  if (!tab || !tab.find || !info.textReady) return;
  tab.find.matches.forEach((m, gi) => {
    if (m.pageIndex !== info.pageIndex) return;
    for (const r of matchClientRects(tab, info, m)) {
      const box = document.createElement('div');
      box.className = `search-hit${gi === tab.find.current ? ' current' : ''}`;
      box.style.left = `${r.left - 1}px`;
      box.style.top = `${r.top - 1}px`;
      box.style.width = `${r.width + 2}px`;
      box.style.height = `${r.height + 2}px`;
      info.searchLayer.appendChild(box);
    }
  });
}

function redrawAllSearchHits(paneKey) {
  const session = renderSessions[paneKey];
  if (!session) return;
  for (const info of session.pages) {
    if (info.textReady) drawSearchHits(session, info);
  }
}

async function scrollToMatch(paneKey) {
  const tab = getActiveTab(paneKey);
  const session = renderSessions[paneKey];
  if (!tab || !tab.find || !session || session.tab !== tab || !session.ready) return;
  const m = tab.find.matches[tab.find.current];
  const info = m && session.pages[m.pageIndex];
  if (!info) return;
  await drawPage(info, session);
  if (session.cancelled) return;
  drawSearchHits(session, info);
  const rects = matchClientRects(tab, info, m);
  const viewer = paneEls[paneKey].viewer;
  const top = info.wrapper.offsetTop + (rects[0] ? rects[0].top : 0);
  viewer.scrollTop = top - viewer.clientHeight / 3;
  if (rects[0]) {
    const left = info.wrapper.offsetLeft + rects[0].left;
    if (left < viewer.scrollLeft || left > viewer.scrollLeft + viewer.clientWidth - 40) {
      viewer.scrollLeft = left - viewer.clientWidth / 3;
    }
  }
}


// ---------------------------------------------------------------------------
// Page navigation: page pill, thumbnails, table of contents
// ---------------------------------------------------------------------------

function updateCurrentPage(paneKey) {
  const session = renderSessions[paneKey];
  const tab = getActiveTab(paneKey);
  if (!session || !session.ready || !tab || session.tab !== tab || !session.pages.length) {
    updatePagePill(paneKey);
    return;
  }
  const viewer = paneEls[paneKey].viewer;
  const probe = viewer.scrollTop + viewer.clientHeight * 0.35;
  const pages = session.pages;
  let lo = 0, hi = pages.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (pages[mid].wrapper.offsetTop <= probe) lo = mid; else hi = mid - 1;
  }
  const page = lo + 1;
  if (page !== tab.currentPage) {
    tab.currentPage = page;
    if (paneKey === state.activePane) markCurrentThumb(page);
  }
  updatePagePill(paneKey);
}

function updatePagePill(paneKey) {
  const pill = paneEls[paneKey]?.pill;
  if (!pill) return;
  const tab = getActiveTab(paneKey);
  pill.el.classList.toggle('hidden', !tab);
  if (!tab) return;
  if (document.activeElement !== pill.input) pill.input.value = String(tab.currentPage);
  pill.total.textContent = `/ ${tab.pdfDoc.numPages}`;
  pill.el.querySelector('.bm-star').classList.toggle('on', isBookmarked(tab.filePath, tab.currentPage - 1)); // bookmarks.js
}

function goToPage(paneKey, pageIndex, topPdfY = null) {
  const session = renderSessions[paneKey];
  if (!session || !session.ready) return;
  const idx = Math.max(0, Math.min(session.pages.length - 1, pageIndex));
  const info = session.pages[idx];
  const viewer = paneEls[paneKey].viewer;
  let offset = -12;
  if (topPdfY !== null && topPdfY !== undefined) {
    const [, vy] = info.viewport.convertToViewportPoint(0, topPdfY);
    offset = Math.max(0, vy) - 12;
  }
  viewer.scrollTop = info.wrapper.offsetTop + offset;
  updateCurrentPage(paneKey);
}

let sidePanelKey = '';
let thumbSession = null;

function refreshSidePanel(force = false) {
  const tab = getActiveTab();
  const key = `${state.sidebarView}:${tab ? tab.id + ':' + tab.docVersion : 'none'}`;
  if (!force && key === sidePanelKey) return;
  sidePanelKey = key;
  if (state.sidebarView === 'pages') buildThumbs(tab);
  else if (state.sidebarView === 'outline') buildOutline(tab);
  else if (state.sidebarView === 'bookmarks') renderBookmarksView(); // bookmarks.js
}

function buildThumbs(tab) {
  if (thumbSession) {
    thumbSession.cancelled = true;
    thumbSession.observer?.disconnect();
    thumbSession.tasks.forEach(t => t.cancel());
  }
  thumbsEl.innerHTML = '';
  if (!tab) {
    thumbsEl.innerHTML = '<div class="side-empty">Open a PDF to see its pages</div>';
    return;
  }
  const session = { cancelled: false, tasks: new Set(), observer: null, tab };
  thumbSession = session;
  const pdfDoc = tab.pdfDoc;

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      drawThumb(session, pdfDoc, entry.target);
    }
  }, { root: thumbsEl, rootMargin: '400px 0px' });
  session.observer = observer;

  const frag = document.createDocumentFragment();
  for (let i = 0; i < pdfDoc.numPages; i++) {
    const item = document.createElement('div');
    item.className = `thumb${i + 1 === tab.currentPage ? ' current' : ''}${isBookmarked(tab.filePath, i) ? ' bookmarked' : ''}`;
    item.dataset.page = String(i);
    item.innerHTML = `<div class="thumb-canvas" style="width:${THUMB_WIDTH}px;height:${Math.round(THUMB_WIDTH * 1.414)}px"></div><span class="thumb-num">${i + 1}</span>`;
    item.addEventListener('click', () => {
      const paneKey = paneOfTab(tab);
      if (paneKey) goToPage(paneKey, i);
    });
    frag.appendChild(item);
  }
  thumbsEl.appendChild(frag);
  thumbsEl.querySelectorAll('.thumb').forEach(el => observer.observe(el));
  markCurrentThumb(tab.currentPage);
}

async function drawThumb(session, pdfDoc, item) {
  try {
    const page = await pdfDoc.getPage(Number(item.dataset.page) + 1);
    if (session.cancelled) return;
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: THUMB_WIDTH / base.width });
    const dpr = window.devicePixelRatio || 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const holder = item.querySelector('.thumb-canvas');
    holder.style.height = `${viewport.height}px`;
    holder.appendChild(canvas);
    const task = page.render({ canvasContext: ctx, viewport });
    session.tasks.add(task);
    await task.promise.then(() => canvas.classList.add('shown')).catch(() => {});
    session.tasks.delete(task);
  } catch {
    // document closed or reloaded meanwhile
  }
}

function markCurrentThumb(pageNum) {
  if (state.sidebarView !== 'pages') return;
  const tab = getActiveTab();
  if (!thumbSession || thumbSession.tab !== tab) return;
  thumbsEl.querySelectorAll('.thumb.current').forEach(el => el.classList.remove('current'));
  const el = thumbsEl.querySelector(`.thumb[data-page="${pageNum - 1}"]`);
  if (el) {
    el.classList.add('current');
    el.scrollIntoView({ block: 'nearest' });
  }
}

async function resolveDest(pdfDoc, dest) {
  const explicit = typeof dest === 'string' ? await pdfDoc.getDestination(dest) : dest;
  if (!Array.isArray(explicit)) return null;
  const ref = explicit[0];
  const pageIndex = typeof ref === 'object' && ref !== null ? await pdfDoc.getPageIndex(ref) : Number(ref);
  const kind = explicit[1] && explicit[1].name;
  let top = null;
  if (kind === 'XYZ') top = explicit[3];
  else if (kind === 'FitH' || kind === 'FitBH') top = explicit[2];
  return { pageIndex, top: typeof top === 'number' ? top : null };
}

async function buildOutline(tab) {
  outlineEl.innerHTML = '';
  if (!tab) {
    outlineEl.innerHTML = '<div class="side-empty">Open a PDF to see its contents</div>';
    return;
  }
  const outline = await tab.pdfDoc.getOutline().catch(() => null);
  if (getActiveTab() !== tab || state.sidebarView !== 'outline') return;
  if (!outline || !outline.length) {
    outlineEl.innerHTML = '<div class="side-empty">This PDF has no table of contents.<br>Use the Pages view instead.</div>';
    return;
  }
  const build = (items, parent, depth) => {
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'outline-item';
      row.style.paddingLeft = `${10 + depth * 14}px`;
      row.textContent = item.title;
      row.title = item.title;
      row.addEventListener('click', async () => {
        if (item.url) { window.cnedAPI.openExternal(item.url); return; }
        if (!item.dest) return;
        const target = await resolveDest(tab.pdfDoc, item.dest).catch(() => null);
        const paneKey = paneOfTab(tab);
        if (target && paneKey) goToPage(paneKey, target.pageIndex, target.top);
      });
      parent.appendChild(row);
      if (item.items && item.items.length) build(item.items, parent, depth + 1);
    }
  };
  build(outline, outlineEl, 0);
}

const SIDEBAR_VIEWS = ['files', 'search', 'pages', 'outline', 'bookmarks'];

function setSidebarView(view) {
  if (sidebarEl.classList.contains('collapsed')) toggleSidebar(true);
  const prevIndex = SIDEBAR_VIEWS.indexOf(state.sidebarView);
  const nextIndex = SIDEBAR_VIEWS.indexOf(view);
  state.sidebarView = view;
  const views = document.getElementById('sidebar-views');
  views.querySelectorAll('.view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  syncIndicator(views);
  for (const v of SIDEBAR_VIEWS) {
    const el = document.getElementById(`view-${v}`);
    const show = v === view;
    el.classList.toggle('hidden', !show);
    if (show && prevIndex !== nextIndex && animationsEnabled()) {
      // Slide the new view in from the side the user clicked towards
      el.classList.remove('anim-view-left', 'anim-view-right');
      void el.offsetWidth;
      el.classList.add(nextIndex > prevIndex ? 'anim-view-right' : 'anim-view-left');
    }
  }
  refreshSidePanel(true);
  if (view === 'search') document.getElementById('global-search-input').focus();
}

document.getElementById('sidebar-views').addEventListener('click', (e) => {
  const btn = e.target.closest('.view-btn');
  if (btn) setSidebarView(btn.dataset.view);
});

// ---------------------------------------------------------------------------
// Zoom
// ---------------------------------------------------------------------------

const wheelZoom = { timer: null, raf: 0, paneKey: null, scale: null, point: null };

// Like clampScale, but without rounding (rounding makes small wheel steps stick)
function clampScaleSmooth(s) {
  return Math.max(MIN_SCALE, Math.min(MAX_SCALE, s));
}

function captureAnchor(paneKey, point) {
  const session = renderSessions[paneKey];
  if (!session || !session.ready || !session.pages.length || session.tab !== getActiveTab(paneKey)) return null;
  const viewer = paneEls[paneKey].viewer;
  const vr = viewer.getBoundingClientRect();
  const cx = point ? point.clientX : vr.left + vr.width / 2;
  const cy = point ? point.clientY : vr.top + vr.height / 2;
  let best = null, bestDist = Infinity;
  for (const info of session.pages) {
    const r = info.wrapper.getBoundingClientRect();
    const dist = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0;
    if (dist < bestDist) { best = { info, r }; bestDist = dist; }
    if (dist === 0) break;
  }
  if (!best) return null;
  const { info, r } = best;
  return {
    pageIndex: info.pageIndex,
    fx: Math.max(0, Math.min(1, (cx - r.left) / r.width)),
    fy: Math.max(0, Math.min(1, (cy - r.top) / r.height)),
    vx: cx - vr.left,
    vy: cy - vr.top
  };
}

function restoreAnchor(viewer, pages, a) {
  const info = pages[a.pageIndex];
  if (!info) return;
  viewer.scrollTop = info.wrapper.offsetTop + a.fy * info.wrapper.offsetHeight - a.vy;
  viewer.scrollLeft = info.wrapper.offsetLeft + a.fx * info.wrapper.offsetWidth - a.vx;
}

// Zoom keeping the point under the mouse (or the centre of the pane) in place.
async function setZoom(paneKey, scale, point = null, fitMode = null, force = false) {
  const tab = getActiveTab(paneKey);
  if (!tab) return;
  tab.fitMode = fitMode;
  const newScale = clampScale(scale);
  if (newScale === tab.scale && !force) { updateZoomLabel(); return; }
  tab.scale = newScale;
  updateZoomLabel();
  if (resizePagesLive(paneKey, newScale, point)) {
    redrawPagesAtNewScale(paneKey);
  } else {
    await renderActiveTabPdf(paneKey, { anchor: captureAnchor(paneKey, point) });
  }
}

function zoomBy(factor) {
  const tab = getActiveTab();
  if (tab) setZoom(state.activePane, tab.scale * factor);
}

async function fitZoom(paneKey, mode, force = false) {
  const tab = getActiveTab(paneKey);
  if (!tab) return;
  const viewer = paneEls[paneKey].viewer;
  const page = await tab.pdfDoc.getPage(tab.currentPage || 1);
  const base = page.getViewport({ scale: 1 });
  const availW = viewer.clientWidth - 44;
  const availH = viewer.clientHeight - 40;
  const scale = mode === 'page' ? Math.min(availW / base.width, availH / base.height) : availW / base.width;
  const pageToShow = tab.currentPage - 1;
  await setZoom(paneKey, scale, null, mode, force);
  if (mode === 'page') goToPage(paneKey, pageToShow);
}

window.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault(); // never zoom the whole interface
  const paneEl = e.target.closest && e.target.closest('.pane');
  if (!paneEl) return;
  const paneKey = paneEl.dataset.pane;
  const tab = getActiveTab(paneKey);
  if (!tab) return;
  setActivePane(paneKey);
  if (wheelZoom.paneKey !== paneKey || wheelZoom.scale === null) {
    wheelZoom.paneKey = paneKey;
    wheelZoom.scale = tab.scale;
  }
  // Mouse wheels send big steps, touchpads many small ones: both feel even.
  const delta = Math.max(-120, Math.min(120, e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY));
  wheelZoom.scale = clampScaleSmooth(wheelZoom.scale * Math.exp(-delta * 0.0022));
  wheelZoom.point = { clientX: e.clientX, clientY: e.clientY };
  updateZoomLabel();
  // Resize at most once per frame
  if (!wheelZoom.raf) {
    wheelZoom.raf = requestAnimationFrame(() => {
      wheelZoom.raf = 0;
      if (wheelZoom.scale !== null) resizePagesLive(paneKey, wheelZoom.scale, wheelZoom.point);
    });
  }
  clearTimeout(wheelZoom.timer);
  wheelZoom.timer = setTimeout(() => {
    const t = getActiveTab(paneKey);
    const scale = wheelZoom.scale;
    wheelZoom.scale = null;
    if (!t || scale === null) return;
    t.fitMode = null;
    t.scale = clampScale(scale);
    updateZoomLabel();
    if (resizePagesLive(paneKey, t.scale, wheelZoom.point)) redrawPagesAtNewScale(paneKey);
    else renderActiveTabPdf(paneKey);
  }, 220);
}, { passive: false });

// ---------------------------------------------------------------------------
// Website shortcuts
// ---------------------------------------------------------------------------

const linksModal = document.getElementById('links-modal');
const linksRows = document.getElementById('links-rows');

async function showLinksMenu() {
  if (!state.links.length) { openLinksEditor(); return; }
  const items = state.links.map((l, i) => ({ id: `link-${i}`, label: l.name }));
  items.push({ type: 'separator' }, { id: 'edit', label: 'Edit links…' });
  const choice = await popupMenu(items, { anchor: document.getElementById('btn-links') });
  if (choice === 'edit') openLinksEditor();
  else if (choice && choice.startsWith('link-')) {
    const link = state.links[Number(choice.slice(5))];
    if (link) {
      window.cnedAPI.openExternal(link.url);
      showToast(`Opening ${link.name} in your browser`);
    }
  }
}

function addLinkRow(link = { name: '', url: '' }) {
  const row = document.createElement('div');
  row.className = 'link-row';
  row.innerHTML = `
    <input class="link-name" type="text" placeholder="Name (e.g. Planning)" maxlength="60" />
    <input class="link-url" type="text" placeholder="https://…" spellcheck="false" />
    <button class="icon-btn small" title="Remove"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
  `;
  row.querySelector('.link-name').value = link.name;
  row.querySelector('.link-url').value = link.url;
  row.querySelector('button').addEventListener('click', () => row.remove());
  linksRows.appendChild(row);
  return row;
}

function openLinksEditor() {
  linksRows.innerHTML = '';
  state.links.forEach(l => addLinkRow(l));
  if (!state.links.length) addLinkRow();
  openModal(linksModal);
  linksRows.querySelector('input')?.focus();
}

function closeLinksEditor() {
  closeModal(linksModal);
}

async function saveLinksEditor() {
  const links = [];
  let invalid = false;
  linksRows.querySelectorAll('.link-row').forEach(row => {
    const name = row.querySelector('.link-name').value.trim();
    let url = row.querySelector('.link-url').value.trim();
    row.classList.remove('invalid');
    if (!name && !url) return; // empty row: ignore
    if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
    let ok = !!name;
    try {
      const u = new URL(url);
      ok = ok && (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname;
    } catch {
      ok = false;
    }
    if (!ok) { row.classList.add('invalid'); invalid = true; return; }
    links.push({ name, url });
  });
  if (invalid) { showToast('Each link needs a name and a web address'); return; }
  state.links = await window.cnedAPI.setLinks(links);
  closeLinksEditor();
  showToast('Links saved');
}

document.getElementById('btn-links').addEventListener('click', showLinksMenu);
document.getElementById('btn-links').addEventListener('contextmenu', (e) => { e.preventDefault(); openLinksEditor(); });
document.getElementById('btn-add-link').addEventListener('click', () => addLinkRow().querySelector('input').focus());
document.getElementById('btn-links-cancel').addEventListener('click', closeLinksEditor);
document.getElementById('btn-links-save').addEventListener('click', saveLinksEditor);
linksModal.addEventListener('mousedown', (e) => { if (e.target === linksModal) closeLinksEditor(); });
linksModal.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); saveLinksEditor(); }
});

// ---------------------------------------------------------------------------
// Resizers
// ---------------------------------------------------------------------------

function setupResizer(resizerEl, onDrag) {
  resizerEl.addEventListener('mousedown', (e) => {
    e.preventDefault();
    resizerEl.classList.add('dragging');
    const onMove = (ev) => onDrag(ev);
    const onUp = () => {
      resizerEl.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

setupResizer(sidebarResizer, (e) => {
  const w = Math.max(180, Math.min(500, e.clientX));
  sidebarEl.style.setProperty('--sidebar-w', `${w}px`);
  syncIndicator(document.getElementById('sidebar-views'), true);
});


// ---------------------------------------------------------------------------
// UI event listeners
// ---------------------------------------------------------------------------

// Sidebar slides closed/open (CSS transition on width)
function toggleSidebar(forceOpen = null) {
  const open = forceOpen !== null ? forceOpen : sidebarEl.classList.contains('collapsed');
  sidebarEl.classList.toggle('collapsed', !open);
  sidebarResizer.classList.toggle('hidden', !open);
  document.getElementById('btn-toggle-sidebar').classList.toggle('active-icon', !open);
}

document.getElementById('btn-toggle-sidebar').addEventListener('click', () => toggleSidebar());

document.getElementById('btn-choose-folder').addEventListener('click', async () => {
  const folder = await window.cnedAPI.selectFolder();
  if (folder) {
    state.expandedFolders.clear();
    await loadFolder(folder);
    showToast('Folder updated');
  }
});

document.getElementById('btn-refresh-tree').addEventListener('click', async () => {
  await loadFolder(state.rootFolder);
  showToast('Folder refreshed');
});

searchInput.addEventListener('input', (e) => {
  state.searchQuery = e.target.value.trim();
  renderTree();
});

document.getElementById('btn-move-pane').addEventListener('click', () => moveCurrentTabAcross());

document.getElementById('tool-select-group').addEventListener('click', (e) => {
  const btn = e.target.closest('.tool-btn');
  if (btn) setTool(btn.dataset.tool);
});

document.getElementById('color-swatches').addEventListener('click', (e) => {
  const btn = e.target.closest('.swatch');
  if (!btn) return;
  state.activeColor = btn.dataset.color;
  document.querySelectorAll('.swatch').forEach(s => s.classList.toggle('active', s === btn));
  document.body.style.setProperty('--sel-color', HIGHLIGHT_COLORS[state.activeColor].css);
  setTool('highlight');
});

document.getElementById('btn-undo').addEventListener('click', undo);
document.getElementById('btn-save').addEventListener('click', () => {
  saveTabHighlights(getActiveTab(), state.activePane);
});
restoreBtn.addEventListener('click', () => restoreOriginal(getActiveTab()?.filePath));

document.getElementById('btn-zoom-in').addEventListener('click', () => zoomBy(1.15));
document.getElementById('btn-zoom-out').addEventListener('click', () => zoomBy(1 / 1.15));
document.getElementById('btn-fit-width').addEventListener('click', () => fitZoom(state.activePane, 'width'));
document.getElementById('btn-fit-page').addEventListener('click', () => fitZoom(state.activePane, 'page'));
document.getElementById('btn-find').addEventListener('click', () => openFind(state.activePane));
document.getElementById('btn-night').addEventListener('click', () => applyNightPages(!state.nightPages));

document.getElementById('btn-theme').addEventListener('click', () => {
  applyTheme(state.theme === 'dark' ? 'light' : 'dark');
});

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if (isModalOpen()) {
    // Esc closes the open dialog wherever the keyboard focus is
    if (e.key === 'Escape') {
      e.preventDefault();
      if (settingsModal.classList.contains('open')) closeSettings();
      else if (linksModal.classList.contains('open')) closeLinksEditor();
      else {
        const m = document.querySelector('.modal-backdrop.open[data-esc-close]');
        if (m) closeModal(m);
      }
    }
    return;
  }
  const key = e.key.toLowerCase();
  const typing = isTypingTarget(e.target);

  if (e.ctrlKey && !e.altKey) {
    if (key === 's') {
      e.preventDefault();
      saveTabHighlights(getActiveTab(), state.activePane);
    } else if (key === 'z') {
      if (typing) return; // normal text undo in fields
      e.preventDefault();
      undo();
    } else if (key === 'f' && e.shiftKey) {
      e.preventDefault();
      setSidebarView('search');
    } else if (key === 'f') {
      e.preventDefault();
      openFind(state.activePane);
    } else if (key === 'k' || (key === 'p' && !e.shiftKey)) {
      e.preventDefault();
      openPalette(); // palette.js
    } else if (key === 'd') {
      e.preventDefault();
      toggleBookmark(state.activePane); // bookmarks.js
    } else if (key === ',') {
      e.preventDefault();
      openSettings();
    } else if (key === 'b') {
      e.preventDefault();
      toggleSidebar();
    } else if (key === 'w') {
      e.preventDefault();
      const tab = getActiveTab();
      if (tab) closeTab(state.activePane, tab.id);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      cycleTab(e.shiftKey ? -1 : 1);
    } else if (key === '=' || key === '+' || e.code === 'NumpadAdd') {
      e.preventDefault();
      zoomBy(1.15);
    } else if (key === '-' || e.code === 'NumpadSubtract') {
      e.preventDefault();
      zoomBy(1 / 1.15);
    } else if (key === '0' || e.code === 'Numpad0') {
      e.preventDefault();
      setZoom(state.activePane, 1);
    } else if (key === '1') {
      e.preventDefault();
      fitZoom(state.activePane, 'width');
    } else if (key === '2') {
      e.preventDefault();
      fitZoom(state.activePane, 'page');
    }
    return;
  }

  if (e.key === 'F3') {
    e.preventDefault();
    stepFind(state.activePane, e.shiftKey ? -1 : 1);
    return;
  }

  if (typing || e.altKey || e.metaKey) return;
  if (key === 'v') setTool('select');
  else if (key === 'h') setTool('highlight');
  else if (key === 'e') setTool('eraser');
  else if (e.key === 'Escape' && state.tool === 'eraser') setTool('highlight');
});

// ---------------------------------------------------------------------------
// Closing the app: never lose unsaved highlights silently
// ---------------------------------------------------------------------------
window.cnedAPI.onCloseRequested(async () => {
  const unsaved = paneKeys().flatMap(k => state.panes[k].tabs.filter(t => t.highlights.length > 0));
  if (unsaved.length === 0) {
    window.cnedAPI.confirmClose();
    return;
  }
  await window.cnedAPI.closePending();
  const choice = await window.cnedAPI.askUnsaved(new Set(unsaved.map(t => t.filePath)).size);
  if (choice === 'cancel') {
    window.cnedAPI.closeCancelled();
    return;
  }
  if (choice === 'save') {
    const failed = [];
    for (const tab of unsaved) {
      const res = await window.cnedAPI.savePdfHighlights({
        filePath: tab.filePath,
        highlights: tab.highlights.map(h => ({ pageIndex: h.pageIndex, rects: h.rects, color: h.color, opacity: settings.highlightOpacity, note: h.note || '' }))
      });
      if (res.ok) tab.highlights = [];
      else failed.push(`${tab.title}: ${res.error}`);
    }
    if (failed.length) {
      window.cnedAPI.closeCancelled();
      alert(`Some highlights could not be saved, so the app stayed open:\n\n${failed.join('\n')}`);
      return;
    }
  }
  window.cnedAPI.confirmClose();
});

// ---------------------------------------------------------------------------
// Initialize
// ---------------------------------------------------------------------------

// Runs after every script (ui.js, renderer.js, dnd.js, search.js, settings.js) has loaded.
window.addEventListener('DOMContentLoaded', async function init() {
  initLayout(); // layout.js: the first pane

  const initial = await window.cnedAPI.getInitialState();
  initSettings(initial.settings);           // settings.js: accent, colours, toolbar, labels…
  applyTheme(initial.theme);
  applyNightPages(!!initial.nightPages, false);
  state.links = Array.isArray(initial.links) ? initial.links : [];
  setTool('highlight');
  document.body.style.setProperty('--sel-color', HIGHLIGHT_COLORS[state.activeColor].css);
  syncIndicator(document.getElementById('sidebar-views'), true);
  initUpdates(initial);                     // welcome.js
  if (initial.firstRun) {
    // welcome.js asks for the CNED folder, then loads it
    requestAnimationFrame(() => document.body.classList.add('ready'));
    startWelcome();
    return;
  }
  await loadSubjectColors();                // subjects.js
  await loadFolder(initial.rootFolder);
  // Enable transitions only after the first layout, so nothing animates on startup.
  requestAnimationFrame(() => document.body.classList.add('ready'));
  if (initial.whatsNew) setTimeout(() => showWhatsNew(initial.whatsNew), 600);
});
