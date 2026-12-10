// Drag & drop: files from the sidebar tree, tabs (reorder / move between panes),
// and PDFs dropped from Windows Explorer.

const DRAG_FILE = 'application/x-cned-file';
const DRAG_TAB = 'application/x-cned-tab';
let dragInfo = null; // { kind: 'file', path } | { kind: 'tab', paneKey, tabId }

const PDF_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';

// A small floating "pill" that follows the cursor while dragging.
function setDragGhost(e, label) {
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost';
  ghost.innerHTML = `${PDF_ICON}<span></span>`;
  ghost.querySelector('span').textContent = label;
  document.body.appendChild(ghost);
  e.dataTransfer.setDragImage(ghost, 14, 16);
  setTimeout(() => ghost.remove(), 0);
}

function beginDrag(sourceEl) {
  document.body.classList.add('dragging');
  sourceEl.classList.add('drag-source');
}

function startFileDrag(e, path, name, row) {
  dragInfo = { kind: 'file', path };
  e.dataTransfer.setData(DRAG_FILE, path);
  e.dataTransfer.effectAllowed = 'copyMove';
  setDragGhost(e, name);
  beginDrag(row);
}

function startTabDrag(e, paneKey, tab, el) {
  dragInfo = { kind: 'tab', paneKey, tabId: tab.id };
  e.dataTransfer.setData(DRAG_TAB, tab.id);
  e.dataTransfer.effectAllowed = 'move';
  setDragGhost(e, tab.title);
  beginDrag(el);
}

function endDrag() {
  dragInfo = null;
  document.body.classList.remove('dragging');
  document.querySelectorAll('.drag-source').forEach(el => el.classList.remove('drag-source'));
  for (const paneKey of Object.keys(paneEls)) {
    hideTabIndicator(paneKey);
    hideDropZone(paneKey);
  }
}

function acceptsDrag(e) {
  return !!dragInfo || Array.from(e.dataTransfer?.types || []).includes('Files');
}

// PDFs dragged in from Windows Explorer
function droppedPdfPaths(e) {
  return Array.from(e.dataTransfer?.files || [])
    .filter(f => f.name.toLowerCase().endsWith('.pdf'))
    .map(f => window.cnedAPI.getPathForFile(f))
    .filter(Boolean);
}

// Move a tab within its pane (index) or to another pane.
async function moveTabTo(srcKey, tabId, dstKey, index) {
  const src = state.panes[srcKey];
  const tab = src.tabs.find(t => t.id === tabId);
  if (!tab) return;

  if (srcKey === dstKey) {
    if (index !== null) {
      const from = src.tabs.indexOf(tab);
      src.tabs.splice(from, 1);
      src.tabs.splice(from < index ? index - 1 : index, 0, tab);
      renderPaneTabs(srcKey);
    }
    await activateTab(srcKey, tabId);
    return;
  }

  if (!state.panes[dstKey]) dstKey = splitPane(srcKey, 'right'); // layout.js
  saveScrollPos(srcKey);
  saveScrollPos(dstKey);

  const from = src.tabs.indexOf(tab);
  src.tabs.splice(from, 1);
  const wasActive = src.activeTabId === tabId;
  if (wasActive) src.activeTabId = src.tabs[Math.min(from, src.tabs.length - 1)]?.id || null;

  const dst = state.panes[dstKey];
  dst.tabs.splice(index === null ? dst.tabs.length : Math.min(index, dst.tabs.length), 0, tab);
  dst.activeTabId = tab.id;

  setActivePane(dstKey);
  renderPaneTabs(srcKey);
  renderPaneTabs(dstKey);
  // A pane left without tabs closes (layout.js)
  const srcClosed = closePaneIfEmpty(srcKey);
  if (!srcClosed && wasActive) await renderActiveTabPdf(srcKey);
  await renderActiveTabPdf(dstKey);
  if (!srcClosed) afterActiveTabChange(srcKey);
  afterActiveTabChange(dstKey);
}

async function performDrop(e, paneKey, index) {
  const info = dragInfo;
  endDrag();
  if (info && info.kind === 'file') {
    await openPdfInPane(info.path, paneKey, true, index);
  } else if (info && info.kind === 'tab') {
    await moveTabTo(info.paneKey, info.tabId, paneKey, index);
  } else {
    for (const p of droppedPdfPaths(e)) await openPdfInPane(p, paneKey, true, index);
  }
}

// ---------------------------------------------------------------------------
// Tab bar: insertion marker between tabs
// ---------------------------------------------------------------------------
const tabIndicators = {};
const dropZones = {};

function tabInsertIndex(paneKey, clientX) {
  const tabs = [...paneEls[paneKey].tabsBar.querySelectorAll(':scope > .tab:not(.tab-exit)')];
  let index = tabs.length;
  for (let i = 0; i < tabs.length; i++) {
    const r = tabs[i].getBoundingClientRect();
    if (clientX < r.left + r.width / 2) { index = i; break; }
  }
  return { index, tabs };
}

function showTabIndicator(paneKey, clientX) {
  const { index, tabs } = tabInsertIndex(paneKey, clientX);
  const ind = tabIndicators[paneKey];
  const cr = paneEls[paneKey].container.getBoundingClientRect();
  const br = paneEls[paneKey].tabsBar.getBoundingClientRect();
  let x;
  if (!tabs.length) x = br.left + 8;
  else if (index < tabs.length) x = tabs[index].getBoundingClientRect().left - 3;
  else x = tabs[tabs.length - 1].getBoundingClientRect().right + 2;
  x = Math.max(br.left + 2, Math.min(br.right - 4, x));
  ind.style.transform = `translateX(${x - cr.left}px)`;
  ind.classList.add('show');
  return index;
}

function hideTabIndicator(paneKey) {
  tabIndicators[paneKey]?.classList.remove('show');
}

// ---------------------------------------------------------------------------
// Viewer: drop in the middle = open here; near an edge = split that pane on that side
// ---------------------------------------------------------------------------
const ZONE_LABELS = { pane: 'Open here', left: 'Open on the left', right: 'Open on the right', top: 'Open above', bottom: 'Open below' };

function dropZoneFor(paneKey, clientX, clientY) {
  const r = paneEls[paneKey].viewer.getBoundingClientRect();
  const fx = (clientX - r.left) / r.width;
  const fy = (clientY - r.top) / r.height;
  const dist = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
  const [side, d] = Object.entries(dist).sort((a, b) => a[1] - b[1])[0];
  return d < 0.25 ? side : 'pane';
}

function showDropZone(paneKey, zone) {
  const el = dropZones[paneKey];
  if (!el) return;
  el.className = `drop-zone show zone-${zone}`;
  el.querySelector('span').textContent = ZONE_LABELS[zone];
}

function hideDropZone(paneKey) {
  dropZones[paneKey]?.classList.remove('show');
}

// Drop targets of one pane (called by createPane in layout.js)
function setupPaneDnd(paneKey) {
  {
    const els = paneEls[paneKey];

    const ind = document.createElement('div');
    ind.className = 'tab-drop-indicator';
    els.container.appendChild(ind);
    tabIndicators[paneKey] = ind;

    const zone = document.createElement('div');
    zone.className = 'drop-zone';
    zone.innerHTML = `<div class="drop-zone-inner">${PDF_ICON}<span>Open here</span></div>`;
    els.container.appendChild(zone);
    dropZones[paneKey] = zone;

    // --- Tab bar
    els.tabsBar.addEventListener('dragover', (e) => {
      if (!acceptsDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = dragInfo?.kind === 'tab' ? 'move' : 'copy';
      hideDropZone(paneKey);
      showTabIndicator(paneKey, e.clientX);
      // Auto-scroll a crowded tab bar near its edges
      const br = els.tabsBar.getBoundingClientRect();
      if (e.clientX < br.left + 30) els.tabsBar.scrollLeft -= 12;
      else if (e.clientX > br.right - 30) els.tabsBar.scrollLeft += 12;
    });
    els.tabsBar.addEventListener('dragleave', (e) => {
      if (!els.tabsBar.contains(e.relatedTarget)) hideTabIndicator(paneKey);
    });
    els.tabsBar.addEventListener('drop', (e) => {
      if (!acceptsDrag(e)) return;
      e.preventDefault();
      const { index } = tabInsertIndex(paneKey, e.clientX);
      performDrop(e, paneKey, index);
    });

    // --- Viewer area
    els.viewer.addEventListener('dragover', (e) => {
      if (!acceptsDrag(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = dragInfo?.kind === 'tab' ? 'move' : 'copy';
      hideTabIndicator(paneKey);
      showDropZone(paneKey, dropZoneFor(paneKey, e.clientX, e.clientY));
    });
    els.viewer.addEventListener('dragleave', (e) => {
      if (!els.viewer.contains(e.relatedTarget)) hideDropZone(paneKey);
    });
    els.viewer.addEventListener('drop', (e) => {
      if (!acceptsDrag(e)) return;
      e.preventDefault();
      const zone = dropZoneFor(paneKey, e.clientX, e.clientY);
      const target = zone === 'pane' ? paneKey : splitPane(paneKey, zone); // layout.js
      performDrop(e, target, null);
    });
  }

}

function setupDragAndDrop() {
  // Never let a drop navigate the window away (e.g. a PDF dropped on the toolbar).
  window.addEventListener('dragover', (e) => {
    if (!e.defaultPrevented) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'none';
    }
  });
  window.addEventListener('drop', (e) => e.preventDefault());
  window.addEventListener('dragend', endDrag);
}

window.addEventListener('DOMContentLoaded', setupDragAndDrop);
