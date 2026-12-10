// Pane layout: any number of panes, arranged freely (side by side, above/below, corners…).
// state.layout is a tree:  { type: 'pane', id }  or  { type: 'split', dir: 'row'|'col', children, sizes }
// 'row' = children side by side, 'col' = children stacked. sizes are fractions (sum = 1).
// Panes: the first is 'left' and the second 'right' (older code and tests use those names), then p3, p4…

const PANE_MIN_PX = 140;
const ICON_CLOSE_PANE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="9" x2="15" y2="15"/><line x1="15" y1="9" x2="9" y2="15"/></svg>';

function paneKeys() {
  const out = [];
  (function walk(n) {
    if (!n) return;
    if (n.type === 'pane') out.push(n.id);
    else n.children.forEach(walk);
  })(state.layout);
  return out;
}

function newPaneId() {
  if (!state.panes.left) return 'left';
  if (!state.panes.right) return 'right';
  let n = 3;
  while (state.panes[`p${n}`]) n++;
  return `p${n}`;
}

// Builds the DOM and state of one pane (tabs bar + viewer + find bar + page bar + drop targets)
function createPane(id) {
  const section = document.createElement('section');
  section.className = 'pane';
  section.id = `pane-${id}`;
  section.dataset.pane = id;
  section.innerHTML = `
    <div class="tabs-bar" id="tabs-${id}"></div>
    <button class="pane-close" title="Close this pane (its tabs move to the pane next to it)">${ICON_CLOSE_PANE}</button>
    <div class="viewer-area" id="viewer-${id}"></div>`;
  state.panes[id] = { tabs: [], activeTabId: null };
  paneEls[id] = {
    container: section,
    tabsBar: section.querySelector('.tabs-bar'),
    viewer: section.querySelector('.viewer-area')
  };
  findTokens[id] = 0;
  buildPaneOverlays(id); // renderer.js: find bar, page bar, viewer listeners
  setupPaneDnd(id);      // dnd.js

  section.addEventListener('mousedown', () => setActivePane(id));
  // Mouse wheel scrolls a crowded tab bar sideways
  paneEls[id].tabsBar.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.deltaY === 0) return;
    e.preventDefault();
    e.currentTarget.scrollLeft += e.deltaY;
  }, { passive: false });
  section.querySelector('.pane-close').addEventListener('click', (e) => {
    e.stopPropagation();
    closePane(id, true);
  });
  paneEls[id].viewer.addEventListener('click', (e) => {
    if (e.target.closest('[data-close-pane]')) closePane(id, true);
  });
  paneEls[id].viewer.innerHTML = emptyStateHtml(id);
  return id;
}

function initLayout() {
  createPane('left');
  state.layout = { type: 'pane', id: 'left' };
  renderLayout();
}

// Where a pane sits in the tree: { node, parent, index } (parent null for the root)
function locatePane(id, node = state.layout, parent = null, index = 0) {
  if (!node) return null;
  if (node.type === 'pane') return node.id === id ? { node, parent, index } : null;
  for (let i = 0; i < node.children.length; i++) {
    const found = locatePane(id, node.children[i], node, i);
    if (found) return found;
  }
  return null;
}

// Simplify the tree: a split with one child becomes that child; a split inside a split
// of the same direction is merged into it.
function normalizeLayout(node) {
  if (!node || node.type === 'pane') return node;
  const children = [], sizes = [];
  node.children.forEach((c, i) => {
    const n = normalizeLayout(c);
    if (n.type === 'split' && n.dir === node.dir) {
      n.children.forEach((cc, j) => { children.push(cc); sizes.push(node.sizes[i] * n.sizes[j]); });
    } else {
      children.push(n);
      sizes.push(node.sizes[i]);
    }
  });
  if (children.length === 1) return children[0];
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  node.children = children;
  node.sizes = sizes.map(x => x / total);
  return node;
}

// Split a pane: a new empty pane appears on that side ('left' | 'right' | 'top' | 'bottom').
// Returns the new pane's id.
function splitPane(targetId, side = 'right') {
  if (!state.panes[targetId]) targetId = paneKeys()[0];
  const loc = locatePane(targetId);
  const id = createPane(newPaneId());
  const dir = side === 'left' || side === 'right' ? 'row' : 'col';
  const after = side === 'right' || side === 'bottom';
  const leaf = { type: 'pane', id };
  if (loc.parent && loc.parent.dir === dir) {
    // Same direction: the new pane shares the target's space
    const share = loc.parent.sizes[loc.index] / 2;
    loc.parent.sizes[loc.index] = share;
    loc.parent.children.splice(loc.index + (after ? 1 : 0), 0, leaf);
    loc.parent.sizes.splice(loc.index + (after ? 1 : 0), 0, share);
  } else {
    const split = { type: 'split', dir, children: after ? [loc.node, leaf] : [leaf, loc.node], sizes: [0.5, 0.5] };
    if (loc.parent) loc.parent.children[loc.index] = split;
    else state.layout = split;
  }
  renderLayout(id);
  setActivePane(id);
  updatePagePill(id);
  return id;
}

// Close a pane. Its tabs go to the pane next to it (moveTabs) — never lost.
function closePane(id, moveTabs = true) {
  const keys = paneKeys();
  if (keys.length < 2 || !state.panes[id]) return false;
  const i = keys.indexOf(id);
  const target = keys[i > 0 ? i - 1 : 1];
  const pane = state.panes[id];
  const moved = moveTabs ? pane.tabs.slice() : [];
  if (moved.length) {
    saveScrollPos(id);
    saveScrollPos(target);
    const dst = state.panes[target];
    dst.tabs.push(...moved);
    dst.activeTabId = pane.activeTabId || moved[0].id;
  }

  // Stop drawing, remove the pane from the tree and the page
  const session = renderSessions[id];
  if (session) {
    session.cancelled = true;
    session.observer?.disconnect();
    session.tasks.forEach(t => t.cancel());
  }
  const loc = locatePane(id);
  loc.parent.children.splice(loc.index, 1);
  loc.parent.sizes.splice(loc.index, 1);
  state.layout = normalizeLayout(state.layout);
  paneEls[id].container.remove();
  delete state.panes[id];
  delete paneEls[id];
  delete renderSessions[id];
  delete findTokens[id];
  delete tabIndicators[id]; // dnd.js
  delete dropZones[id];

  renderLayout();
  if (state.activePane === id || moved.length) setActivePane(target);
  if (moved.length) {
    renderPaneTabs(target);
    renderActiveTabPdf(target).then(() => { if (state.panes[target]) afterActiveTabChange(target); });
  }
  return true;
}

// Called when a pane lost its last tab: close it (when it isn't the only pane)
function closePaneIfEmpty(id) {
  const pane = state.panes[id];
  if (!pane || pane.tabs.length || paneKeys().length < 2) return false;
  return closePane(id, false);
}

// Put the panes on the page following state.layout (pane elements are reused, not rebuilt)
function renderLayout(newPaneId = null) {
  const root = document.querySelector('.panes-container');
  const scrolls = {};
  for (const [k, els] of Object.entries(paneEls)) scrolls[k] = [els.viewer.scrollTop, els.viewer.scrollLeft];

  const build = (node) => {
    if (node.type === 'pane') return paneEls[node.id].container;
    const box = document.createElement('div');
    box.className = `pane-split split-${node.dir}`;
    const childEls = [];
    node.children.forEach((child, i) => {
      if (i > 0) box.appendChild(makeSplitResizer(node, i - 1, box, childEls));
      const el = build(child);
      el.style.flex = `${node.sizes[i]} 1 0px`;
      childEls.push(el);
      box.appendChild(el);
    });
    return box;
  };
  const tree = build(state.layout);
  tree.style.flex = '1 1 0px';
  root.replaceChildren(tree);

  for (const [k, [top, left]] of Object.entries(scrolls)) {
    if (!paneEls[k]) continue;
    paneEls[k].viewer.scrollTop = top;
    paneEls[k].viewer.scrollLeft = left;
  }
  const multi = paneKeys().length > 1;
  document.body.classList.toggle('multi-pane', multi);
  document.getElementById('btn-split').classList.toggle('active', multi);
  // Empty panes: their message depends on whether the screen is split
  for (const k of paneKeys()) {
    if (!state.panes[k].activeTabId) paneEls[k].viewer.innerHTML = emptyStateHtml(k);
  }
  if (newPaneId && animationsEnabled()) {
    const el = paneEls[newPaneId].container;
    el.classList.add('pane-enter');
    el.addEventListener('animationend', () => el.classList.remove('pane-enter'), { once: true });
  }
}

// Draggable bar between two children of a split
function makeSplitResizer(node, i, box, childEls) {
  const bar = document.createElement('div');
  bar.className = 'resizer split-resizer';
  bar.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    bar.classList.add('dragging');
    document.body.classList.add(node.dir === 'row' ? 'resizing-col' : 'resizing-row');
    const rect = box.getBoundingClientRect();
    const total = node.dir === 'row' ? rect.width : rect.height;
    const start = node.dir === 'row' ? e.clientX : e.clientY;
    const a0 = node.sizes[i], b0 = node.sizes[i + 1];
    const min = Math.min((a0 + b0) / 2, PANE_MIN_PX / total);
    const onMove = (ev) => {
      const d = ((node.dir === 'row' ? ev.clientX : ev.clientY) - start) / total;
      const a = Math.max(min, Math.min(a0 + b0 - min, a0 + d));
      node.sizes[i] = a;
      node.sizes[i + 1] = a0 + b0 - a;
      childEls[i].style.flex = `${node.sizes[i]} 1 0px`;
      childEls[i + 1].style.flex = `${node.sizes[i + 1]} 1 0px`;
    };
    const onUp = () => {
      bar.classList.remove('dragging');
      document.body.classList.remove('resizing-col', 'resizing-row');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
  // Double-click: share the space equally again
  bar.addEventListener('dblclick', () => {
    const half = (node.sizes[i] + node.sizes[i + 1]) / 2;
    node.sizes[i] = node.sizes[i + 1] = half;
    childEls[i].style.flex = `${half} 1 0px`;
    childEls[i + 1].style.flex = `${half} 1 0px`;
  });
  return bar;
}

// ---------------------------------------------------------------------------
// Commands used by the toolbar, menus, palette and older code
// ---------------------------------------------------------------------------

// toggleSplitScreen(true): make sure there are at least 2 panes; (false): back to one pane.
function toggleSplitScreen(forceState = null) {
  const want = forceState !== null ? forceState : !state.splitMode;
  if (want && !state.splitMode) splitPane(state.activePane, 'right');
  else if (!want && state.splitMode) mergeAllPanes();
}

// Everything back into one pane (no tab is closed)
function mergeAllPanes() {
  const keys = paneKeys();
  for (const k of keys.slice(1).reverse()) closePane(k, true);
  setActivePane(paneKeys()[0]);
}

// "Move Tab": the active tab goes to the next pane (splitting the screen if needed)
async function moveCurrentTabAcross() {
  const src = state.activePane;
  const tab = getActiveTab(src);
  if (!tab) return;
  let dst = otherPane(src);
  if (!dst) {
    if (state.panes[src].tabs.length < 2) { showToast('Open another PDF first: this one would just move over'); return; }
    dst = splitPane(src, 'right');
  }
  await moveTabTo(src, tab.id, dst, null); // dnd.js
  showToast(`Moved "${tab.title}" to another pane`);
}

async function showSplitMenu() {
  const choice = await popupMenu([
    { id: 'right', label: 'Split right', hint: 'Click' },
    { id: 'bottom', label: 'Split down', hint: 'Shift+click' },
    { type: 'separator' },
    { id: 'close', label: 'Close this pane', enabled: state.splitMode },
    { id: 'merge', label: 'Back to one pane', enabled: state.splitMode }
  ], { anchor: document.getElementById('btn-split') });
  if (choice === 'right' || choice === 'bottom') splitPane(state.activePane, choice);
  else if (choice === 'close') closePane(state.activePane, true);
  else if (choice === 'merge') mergeAllPanes();
}

document.getElementById('btn-split').addEventListener('click', (e) => splitPane(state.activePane, e.shiftKey ? 'bottom' : 'right'));
document.getElementById('btn-split').addEventListener('contextmenu', (e) => { e.preventDefault(); showSplitMenu(); });
