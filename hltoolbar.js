// Small floating toolbar for highlights:
//  - Select tool: select text → the highlight colours (and Copy) appear right above it.
//  - Highlight tool: right after highlighting, the colours appear so you can switch colour at once.
//  - Click any highlight (new or saved in the PDF) → change its colour, add a note or delete it.
// Notes are saved in the PDF (the highlight's "Contents", readable in any PDF reader);
// a small note icon on the page shows them on hover.

const hlPop = { el: null, target: null };

const ICON_NOTE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';

function annotNote(a) {
  return ((a && a.contentsObj && a.contentsObj.str) || (a && typeof a.contents === 'string' ? a.contents : '') || '').trim();
}

function annotRgb(a) {
  return a && a.color && a.color.length >= 3
    ? { r: a.color[0] / 255, g: a.color[1] / 255, b: a.color[2] / 255 }
    : HIGHLIGHT_COLORS.yellow.rgb;
}

// Which of the 4 highlighter colours is closest (null if none is close)
function nearestColorKey(rgb) {
  let best = null, bestD = Infinity;
  for (const [key, c] of Object.entries(HIGHLIGHT_COLORS)) {
    const d = Math.abs(c.rgb.r - rgb.r) + Math.abs(c.rgb.g - rgb.g) + Math.abs(c.rgb.b - rgb.b);
    if (d < bestD) { bestD = d; best = key; }
  }
  return bestD < 0.25 ? best : null;
}

function swatchHex(key) {
  return (typeof settings !== 'undefined' && settings.highlightColors && settings.highlightColors[key]) || '#fde047';
}

// ---------------------------------------------------------------------------
// The popup element
// ---------------------------------------------------------------------------

function ensureHlPop() {
  if (hlPop.el) return hlPop.el;
  const el = document.createElement('div');
  el.className = 'hl-pop hidden';
  el.innerHTML = `
    <div class="hl-pop-row">
      <div class="hl-pop-colors"></div>
      <span class="hl-pop-sep"></span>
      <button class="hl-pop-btn" data-act="note" title="Add a note">${ICON_NOTE}<span>Note</span></button>
      <button class="hl-pop-btn" data-act="copy" title="Copy the text (Ctrl+C)">${ICON_COPY}<span>Copy</span></button>
      <button class="hl-pop-btn danger" data-act="delete" title="Delete this highlight">${ICON_TRASH}</button>
    </div>
    <div class="hl-pop-note hidden">
      <textarea rows="3" placeholder="Write a note… (Ctrl+Enter to save)" spellcheck="true"></textarea>
      <div class="hl-pop-note-actions">
        <button class="tool-btn" data-act="note-cancel">Cancel</button>
        <button class="tool-btn primary" data-act="note-save">Save note</button>
      </div>
    </div>`;
  document.body.appendChild(el);
  hlPop.el = el;

  el.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    // keep the text selection alive when clicking the buttons
    if (!e.target.closest('textarea')) e.preventDefault();
  });
  el.addEventListener('click', (e) => {
    const sw = e.target.closest('.hl-pop-swatch');
    if (sw) { applyPopColor(sw.dataset.color); return; }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'note') toggleNoteEditor(true);
    else if (act === 'note-cancel') toggleNoteEditor(false);
    else if (act === 'note-save') savePopNote();
    else if (act === 'copy') copyPopSelection();
    else if (act === 'delete') deletePopTarget();
  });
  el.querySelector('textarea').addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); savePopNote(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeHlPopup(); }
  });
  return el;
}

function renderPopColors(activeKey) {
  const box = hlPop.el.querySelector('.hl-pop-colors');
  box.innerHTML = '';
  for (const key of Object.keys(HIGHLIGHT_COLORS)) {
    const b = document.createElement('button');
    b.className = `hl-pop-swatch${key === activeKey ? ' active' : ''}`;
    b.dataset.color = key;
    b.style.setProperty('--swatch', swatchHex(key));
    b.title = key === activeKey ? 'Current colour' : 'Use this colour';
    box.appendChild(b);
  }
}

// Place the popup above a rectangle given in window coordinates (below it if there's no room).
function placeHlPop(anchor) {
  const el = hlPop.el;
  const w = el.offsetWidth, h = el.offsetHeight;
  let x = anchor.left + anchor.width / 2 - w / 2;
  let y = anchor.top - h - 8;
  let below = false;
  if (y < 52) { y = anchor.bottom + 8; below = true; }
  x = Math.max(8, Math.min(window.innerWidth - w - 8, x));
  y = Math.max(8, Math.min(window.innerHeight - h - 8, y));
  el.style.left = `${Math.round(x)}px`;
  el.style.top = `${Math.round(y)}px`;
  el.classList.toggle('below', below);
  hlPop.anchor = anchor;
}

function openHlPop(target, anchor) {
  const el = ensureHlPop();
  hlPop.target = target;
  renderPopColors(target.colorKey || null);
  el.querySelector('[data-act="copy"]').classList.toggle('hidden', target.kind !== 'selection');
  el.querySelector('[data-act="delete"]').classList.toggle('hidden', target.kind === 'selection');
  const noteBtn = el.querySelector('[data-act="note"]');
  noteBtn.classList.toggle('has-note', !!target.note);
  noteBtn.querySelector('span').textContent = target.note ? 'Edit note' : 'Note';
  el.querySelector('.hl-pop-note').classList.add('hidden');
  const wasHidden = el.classList.contains('hidden');
  el.classList.remove('hidden');
  placeHlPop(anchor);
  if (wasHidden && animationsEnabled()) {
    el.classList.remove('anim-in');
    void el.offsetWidth;
    el.classList.add('anim-in');
  }
}

function closeHlPopup() {
  if (!hlPop.el || hlPop.el.classList.contains('hidden')) return;
  hlPop.el.classList.add('hidden');
  hlPop.target = null;
}

function isHlPopupOpen() {
  return !!(hlPop.el && !hlPop.el.classList.contains('hidden'));
}

// Rectangle (window coordinates) around PDF-point rects on a page that is on screen
function clientRectOf(info, pdfRects) {
  const pr = info.wrapper.getBoundingClientRect();
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const rect of pdfRects) {
    const v = pdfRectToViewport(info.viewport, rect);
    l = Math.min(l, v.left); t = Math.min(t, v.top);
    r = Math.max(r, v.left + v.width); b = Math.max(b, v.top + v.height);
  }
  if (l === Infinity) return null;
  return { left: pr.left + l, top: pr.top + t, width: r - l, height: b - t, bottom: pr.top + b, right: pr.left + r };
}

function pageInfo(paneKey, pageIndex) {
  const session = renderSessions[paneKey];
  return session && session.pages[pageIndex];
}

// ---------------------------------------------------------------------------
// Entry points (called from renderer.js on mouseup)
// ---------------------------------------------------------------------------

// Select tool: text selected in a PDF → colours + Copy above the selection
function showSelectionBar(paneKey) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !sel.toString().trim()) return;
  const range = sel.getRangeAt(0);
  const viewer = paneEls[paneKey].viewer;
  if (!viewer.contains(range.commonAncestorContainer)) return;
  const rects = [...range.getClientRects()].filter(r => r.width > 0.5 && r.height > 0.5);
  if (!rects.length) return;
  const first = rects[0];
  openHlPop({ kind: 'selection', paneKey, colorKey: null, note: '' }, first);
}

// Highlight tool: right after highlighting text
function showHlPopupForPending(paneKey, hls) {
  const last = hls[hls.length - 1];
  const info = pageInfo(paneKey, last.pageIndex);
  const anchor = info && clientRectOf(info, last.rects.slice(-1));
  if (!anchor) return;
  const tab = renderSessions[paneKey].tab;
  openHlPop({ kind: 'pending', paneKey, tab, hls, colorKey: nearestColorKey(last.color), note: hls[0].note || '' }, anchor);
}

// A click (no drag) on a page: open the popup of the highlight under the pointer, if any
async function openHlPopupAt(paneKey, info, e) {
  const session = renderSessions[paneKey];
  const tab = session && session.tab;
  if (!tab) return;
  const rect = info.wrapper.getBoundingClientRect();
  const [px, py] = info.viewport.convertToPdfPoint(e.clientX - rect.left, e.clientY - rect.top);

  for (let i = tab.highlights.length - 1; i >= 0; i--) {
    const hl = tab.highlights[i];
    if (hl.pageIndex === info.pageIndex && pointInPdfRects(hl.rects, px, py)) {
      openPendingPopup(paneKey, tab, hl);
      return;
    }
  }
  if (!info.annots) info.annots = await info.page.getAnnotations().catch(() => []);
  const hit = [...info.annots].reverse().find(a => a.subtype === 'Highlight' && pointInPdfRects(annotRects(a), px, py));
  if (hit) { openSavedPopup(paneKey, tab, info, hit); return; }
  if (state.tool === 'select') showSelectionBar(paneKey); // e.g. a double-clicked word
}

function openPendingPopup(paneKey, tab, hl) {
  const info = pageInfo(paneKey, hl.pageIndex);
  const anchor = info && clientRectOf(info, hl.rects);
  if (!anchor) return;
  openHlPop({ kind: 'pending', paneKey, tab, hls: [hl], colorKey: nearestColorKey(hl.color), note: hl.note || '' }, anchor);
}

function openSavedPopup(paneKey, tab, info, annot) {
  const anchor = clientRectOf(info, annotRects(annot));
  if (!anchor) return;
  openHlPop({
    kind: 'saved', paneKey, tab, pageIndex: info.pageIndex, annotId: annot.id,
    rgb: annotRgb(annot), colorKey: nearestColorKey(annotRgb(annot)), note: annotNote(annot)
  }, anchor);
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function updateSavedHighlight(t, change, prev) {
  const res = await window.cnedAPI.updateHighlight({ filePath: t.tab.filePath, pageIndex: t.pageIndex, annotId: t.annotId, ...change });
  if (!res.ok) { showToast(`Could not change the highlight: ${res.error}`); return false; }
  t.tab.undo.push({ kind: 'edit-saved', filePath: t.tab.filePath, pageIndex: t.pageIndex, annotId: t.annotId, prev });
  await refreshFileEverywhere(t.tab.filePath);
  return true;
}

async function undoSavedEdit(tab, action) {
  const res = await window.cnedAPI.updateHighlight({ filePath: action.filePath, pageIndex: action.pageIndex, annotId: action.annotId, ...action.prev });
  if (!res.ok) { showToast(`Could not undo: ${res.error}`); return; }
  await refreshFileEverywhere(action.filePath);
  showToast('Change undone');
}

async function applyPopColor(key) {
  const t = hlPop.target;
  const color = HIGHLIGHT_COLORS[key];
  if (!t || !color) return;
  if (t.kind === 'selection') {
    const created = createHighlightFromSelection(t.paneKey, key);
    if (created) showHlPopupForPending(t.paneKey, created);
    else closeHlPopup();
    return;
  }
  if (t.kind === 'pending') {
    for (const hl of t.hls) {
      if (!t.tab.highlights.includes(hl)) continue;
      t.tab.undo.push({ kind: 'recolor', hl, prev: { color: hl.color, css: hl.css } });
      hl.color = color.rgb;
      hl.css = color.css;
      redrawHighlightsOnPage(t.tab, hl.pageIndex);
    }
    t.colorKey = key;
    renderPopColors(key);
    return;
  }
  if (t.kind === 'saved') {
    if (t.colorKey === key) return;
    const prevRgb = t.rgb;
    t.colorKey = key;
    t.rgb = color.rgb;
    renderPopColors(key);
    await updateSavedHighlight(t, { color: color.rgb }, { color: prevRgb });
  }
}

function toggleNoteEditor(show) {
  const t = hlPop.target;
  if (!t) return;
  const box = hlPop.el.querySelector('.hl-pop-note');
  box.classList.toggle('hidden', !show);
  if (show) {
    const ta = box.querySelector('textarea');
    ta.value = t.note || '';
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
  if (hlPop.anchor) placeHlPop(hlPop.anchor);
}

async function savePopNote() {
  const t = hlPop.target;
  if (!t) return;
  const text = hlPop.el.querySelector('.hl-pop-note textarea').value.trim();
  if (t.kind === 'selection') {
    // a note on a selection: highlight it with the current colour first
    const created = createHighlightFromSelection(t.paneKey);
    if (!created) { closeHlPopup(); return; }
    t.kind = 'pending';
    t.tab = renderSessions[t.paneKey].tab;
    t.hls = created;
  }
  if (t.kind === 'pending') {
    const hl = t.hls.find(h => t.tab.highlights.includes(h));
    if (!hl) { closeHlPopup(); return; }
    if ((hl.note || '') !== text) {
      t.tab.undo.push({ kind: 'note', hl, prev: hl.note || '' });
      hl.note = text;
      redrawHighlightsOnPage(t.tab, hl.pageIndex);
    }
    closeHlPopup();
    showToast(text ? 'Note added: press Ctrl+S to save it in the PDF' : 'Note removed');
    return;
  }
  if (t.kind === 'saved') {
    const prev = t.note || '';
    closeHlPopup();
    if (prev === text) return;
    if (await updateSavedHighlight(t, { note: text }, { note: prev })) {
      showToast(text ? 'Note saved in the PDF' : 'Note removed');
    }
  }
}

function copyPopSelection() {
  const text = window.getSelection()?.toString() || '';
  if (text.trim()) {
    window.cnedAPI.copyText(text);
    showToast('Copied');
  }
  closeHlPopup();
}

async function deletePopTarget() {
  const t = hlPop.target;
  if (!t) return;
  closeHlPopup();
  if (t.kind === 'pending') {
    for (const hl of t.hls) {
      const i = t.tab.highlights.indexOf(hl);
      if (i < 0) continue;
      t.tab.highlights.splice(i, 1);
      t.tab.undo.push({ kind: 'erase-pending', hl, index: i });
      redrawHighlightsOnPage(t.tab, hl.pageIndex);
    }
    renderPaneTabs(t.paneKey);
    showToast('Highlight removed');
    return;
  }
  if (t.kind === 'saved') {
    const info = pageInfo(t.paneKey, t.pageIndex);
    const annot = info && info.annots && info.annots.find(a => a.id === t.annotId);
    const res = await window.cnedAPI.removeHighlight({ filePath: t.tab.filePath, pageIndex: t.pageIndex, annotId: t.annotId });
    if (!res.ok) { showToast(`Could not remove highlight: ${res.error}`); return; }
    if (annot) {
      t.tab.undo.push({ kind: 'erase-saved', hl: { pageIndex: t.pageIndex, rects: annotRects(annot), color: t.rgb, css: rgbToCss(t.rgb, settings.highlightOpacity), note: t.note || '' } });
    }
    await refreshFileEverywhere(t.tab.filePath);
    showToast('Highlight removed from the PDF (Ctrl+Z to bring it back)');
  }
}

// ---------------------------------------------------------------------------
// Note icons on the pages
// ---------------------------------------------------------------------------

function noteLayerOf(info) {
  if (!info.noteLayer || !info.noteLayer.isConnected) {
    info.noteLayer = document.createElement('div');
    info.noteLayer.className = 'note-layer';
    info.wrapper.appendChild(info.noteLayer);
  }
  return info.noteLayer;
}

function makeNoteBadge(info, pdfRects, note, kind, onOpen) {
  const first = pdfRectToViewport(info.viewport, pdfRects[0]);
  const badge = document.createElement('button');
  badge.className = `note-badge ${kind}`;
  badge.innerHTML = ICON_NOTE;
  badge.title = note;
  badge.style.left = `${Math.max(0, first.left - 9)}px`;
  badge.style.top = `${Math.max(0, first.top - 9)}px`;
  badge.addEventListener('mousedown', (e) => { e.stopPropagation(); e.preventDefault(); });
  badge.addEventListener('click', (e) => { e.stopPropagation(); onOpen(); });
  return badge;
}

function drawPendingNoteBadges(tab, info) {
  const layer = noteLayerOf(info);
  layer.querySelectorAll('.note-badge.pending').forEach(b => b.remove());
  for (const hl of tab.highlights) {
    if (hl.pageIndex !== info.pageIndex || !hl.note || !hl.rects.length) continue;
    layer.appendChild(makeNoteBadge(info, hl.rects, hl.note, 'pending', () => {
      const paneKey = paneOfTab(tab);
      if (paneKey) openPendingPopup(paneKey, tab, hl);
    }));
  }
}

async function drawSavedNoteBadges(info) {
  try {
    if (!info.annots) info.annots = await info.page.getAnnotations();
  } catch {
    return; // document closed meanwhile
  }
  if (!info.wrapper.isConnected) return;
  const layer = noteLayerOf(info);
  layer.querySelectorAll('.note-badge.saved').forEach(b => b.remove());
  for (const a of info.annots) {
    const note = a.subtype === 'Highlight' ? annotNote(a) : '';
    if (!note) continue;
    layer.appendChild(makeNoteBadge(info, annotRects(a), note, 'saved', () => {
      const paneKey = ['left', 'right'].find(k => renderSessions[k] && renderSessions[k].pages[info.pageIndex] === info);
      if (paneKey) openSavedPopup(paneKey, renderSessions[paneKey].tab, info, a);
    }));
  }
}

// ---------------------------------------------------------------------------
// Closing: click elsewhere, scroll, zoom, keys
// ---------------------------------------------------------------------------

window.addEventListener('mousedown', (e) => {
  if (hlPop.el && !hlPop.el.contains(e.target)) closeHlPopup();
}, true);
window.addEventListener('wheel', (e) => {
  if (hlPop.el && !hlPop.el.contains(e.target)) closeHlPopup();
}, { capture: true, passive: true });
window.addEventListener('keydown', (e) => {
  if (!isHlPopupOpen() || hlPop.el.contains(e.target)) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeHlPopup(); return; }
  if (e.ctrlKey && e.key.toLowerCase() === 'c') return; // copying the selection keeps the bar
  if (['Control', 'Shift', 'Alt'].includes(e.key)) return;
  closeHlPopup();
}, true);
window.addEventListener('resize', closeHlPopup);
document.addEventListener('scroll', (e) => {
  if (e.target && e.target.classList && e.target.classList.contains('viewer-area')) closeHlPopup();
}, true);
