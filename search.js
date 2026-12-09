// "Search in all PDFs": a text index of every PDF in the CNED folder.
// Each PDF's text is extracted once (pdf.js worker), stored in userData/text-index.json,
// and re-read only when the file's modification time or size changes.

const textIndex = {
  entries: null,          // { [path]: { mtime, size, pages: [string] } }
  norm: new Map(),        // path -> { mtime, pages: [normalized string] } (memory only)
  inflight: new Map(),    // path -> Promise (avoid reading a PDF twice at once)
  saveTimer: null
};
let searchToken = 0;

const gsInput = document.getElementById('global-search-input');
const gsStatus = document.getElementById('gs-status');
const gsResults = document.getElementById('gs-results');
const gsProgress = document.getElementById('gs-progress');
const gsProgressBar = gsProgress.querySelector('.gs-progress-bar');

async function ensureIndexLoaded() {
  if (!textIndex.entries) textIndex.entries = (await window.cnedAPI.loadTextIndex()) || {};
}

function scheduleIndexSave() {
  clearTimeout(textIndex.saveTimer);
  textIndex.saveTimer = setTimeout(() => window.cnedAPI.saveTextIndex(textIndex.entries), 1500);
}

function allPdfFiles(nodes = state.treeData, trail = []) {
  const out = [];
  for (const n of nodes) {
    if (n.type === 'folder') out.push(...allPdfFiles(n.children || [], [...trail, n.name]));
    else out.push({ ...n, folder: trail.join(' › ') });
  }
  return out;
}

function isFresh(entry, f) {
  return !!entry && entry.mtime === f.mtimeMs && entry.size === f.size;
}

// Fast normalisation (same rules as normalizeForSearch, without the offset map)
function normFast(str) {
  return str.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ');
}

async function extractPdfText(filePath) {
  const bytes = await window.cnedAPI.readPdfBytes(filePath);
  const doc = await loadPdf(bytes);
  try {
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const tc = await (await doc.getPage(i)).getTextContent();
      pages.push(tc.items.map(it => (it.str || '') + (it.hasEOL ? '\n' : '')).join(''));
    }
    return pages;
  } finally {
    doc.destroy();
  }
}

// Returns the index entry for a file, reading the PDF if needed.
async function indexFile(f) {
  await ensureIndexLoaded();
  const cached = textIndex.entries[f.path];
  if (isFresh(cached, f)) return cached;
  if (!textIndex.inflight.has(f.path)) {
    const p = (async () => {
      let pages = [];
      try { pages = await extractPdfText(f.path); } catch { /* protected or broken PDF: no text */ }
      const entry = { mtime: f.mtimeMs, size: f.size, pages };
      textIndex.entries[f.path] = entry;
      textIndex.norm.delete(f.path);
      scheduleIndexSave();
      return entry;
    })().finally(() => textIndex.inflight.delete(f.path));
    textIndex.inflight.set(f.path, p);
  }
  return textIndex.inflight.get(f.path);
}

function normalizedPages(path, entry) {
  const cached = textIndex.norm.get(path);
  if (cached && cached.mtime === entry.mtime) return cached.pages;
  const pages = entry.pages.map(normFast);
  textIndex.norm.set(path, { mtime: entry.mtime, pages });
  return pages;
}

function setProgress(done, total) {
  if (total === 0 || done >= total) {
    gsProgress.classList.add('hidden');
    return;
  }
  gsProgress.classList.remove('hidden');
  gsProgressBar.style.width = `${Math.round((done / total) * 100)}%`;
}

// Snippet around one match, with the matched words wrapped in <mark> (built with DOM, never innerHTML).
function buildSnippet(pageText, query, occurrence) {
  const { text, map } = normalizeForSearch(pageText);
  let at = -1, from = 0;
  for (let k = 0; k <= occurrence; k++) {
    at = text.indexOf(query, from);
    if (at === -1) return null;
    from = at + query.length;
  }
  const start = map[at];
  const end = map[at + query.length - 1] + 1;
  const before = pageText.slice(Math.max(0, start - 45), start).replace(/\s+/g, ' ');
  const match = pageText.slice(start, end);
  const after = pageText.slice(end, end + 70).replace(/\s+/g, ' ');
  const el = document.createElement('span');
  el.className = 'gs-snippet';
  el.append((start > 45 ? '…' : '') + before.trimStart());
  const mark = document.createElement('mark');
  mark.textContent = match;
  el.append(mark, after.trimEnd() + (end + 70 < pageText.length ? '…' : ''));
  return el;
}

function renderFileResult(f, hits, total, rawQuery, normQuery) {
  const group = document.createElement('div');
  group.className = 'gs-file';

  const head = document.createElement('div');
  head.className = 'gs-file-head';
  head.title = `Open ${f.name}`;
  head.innerHTML = `${PDF_ICON}<span class="gs-name"></span><span class="gs-count"></span>`;
  head.querySelector('.gs-name').textContent = f.name;
  head.querySelector('.gs-count').textContent = String(total);
  head.addEventListener('click', () => openSearchResult(f.path, hits[0].page, rawQuery));
  group.appendChild(head);

  if (f.folder) {
    const folder = document.createElement('div');
    folder.className = 'gs-folder';
    folder.textContent = f.folder;
    group.appendChild(folder);
  }

  const entry = textIndex.entries[f.path];
  for (const h of hits) {
    const snippet = buildSnippet(entry.pages[h.page], normQuery, h.occurrence);
    if (!snippet) continue;
    const row = document.createElement('div');
    row.className = 'gs-hit';
    const page = document.createElement('span');
    page.className = 'gs-page';
    page.textContent = `p. ${h.page + 1}`;
    row.append(page, snippet);
    row.addEventListener('click', () => openSearchResult(f.path, h.page, rawQuery));
    group.appendChild(row);
  }
  if (total > hits.length) {
    const more = document.createElement('div');
    more.className = 'gs-more';
    more.textContent = `+ ${total - hits.length} more in this PDF`;
    more.addEventListener('click', () => openSearchResult(f.path, hits[0].page, rawQuery));
    group.appendChild(more);
  }
  gsResults.appendChild(group);
}

async function runGlobalSearch() {
  const token = ++searchToken;
  const rawQuery = gsInput.value.trim();
  const normQuery = normalizeForSearch(rawQuery).text;
  gsResults.innerHTML = '';

  if (normQuery.length < 2) {
    gsStatus.textContent = rawQuery ? 'Type at least 2 letters' : 'Search the text of every PDF in your CNED folder.';
    setProgress(0, 0);
    return;
  }

  await ensureIndexLoaded();
  const files = allPdfFiles();
  let totalMatches = 0, filesWithMatches = 0, done = 0;
  const needReading = files.filter(f => !isFresh(textIndex.entries[f.path], f)).length;

  for (const f of files) {
    if (token !== searchToken) return;
    const fresh = isFresh(textIndex.entries[f.path], f);
    if (!fresh) {
      gsStatus.textContent = `Reading PDFs… ${done + 1} / ${needReading}`;
      setProgress(done, needReading);
    }
    const entry = await indexFile(f);
    if (!fresh) done++;
    if (token !== searchToken) return;

    const pages = normalizedPages(f.path, entry);
    const hits = [];
    let count = 0;
    pages.forEach((text, page) => {
      let from = 0, occurrence = 0;
      for (;;) {
        const at = text.indexOf(normQuery, from);
        if (at === -1) break;
        count++;
        if (hits.length < 3) hits.push({ page, occurrence });
        occurrence++;
        from = at + normQuery.length;
      }
    });
    if (count) {
      totalMatches += count;
      filesWithMatches++;
      renderFileResult(f, hits, count, rawQuery, normQuery);
    }
    if (fresh && files.indexOf(f) % 25 === 24) await new Promise(r => setTimeout(r, 0)); // stay responsive
  }

  setProgress(0, 0);
  gsStatus.textContent = totalMatches
    ? `${totalMatches} result${totalMatches > 1 ? 's' : ''} in ${filesWithMatches} PDF${filesWithMatches > 1 ? 's' : ''}`
    : `No results in ${files.length} PDF${files.length > 1 ? 's' : ''}`;
}

// Open a result: the PDF in the active pane, at that page, with the in-document search showing the match.
async function openSearchResult(filePath, pageIndex, query) {
  const paneKey = state.activePane;
  await openPdfInPane(filePath, paneKey, true);
  const tab = getActiveTab(paneKey);
  if (!tab || tab.filePath !== filePath) return;
  goToPage(paneKey, pageIndex);
  tab.currentPage = pageIndex + 1;
  const find = paneEls[paneKey].find;
  find.input.value = query;
  showAnimated(find.bar, 'anim-drop-in');
  await runFind(paneKey);
}

// Read every PDF in the background the first time the Search view is opened,
// so later searches are instant.
let backgroundIndexing = false;
async function indexAllInBackground() {
  if (backgroundIndexing) return;
  backgroundIndexing = true;
  try {
    await ensureIndexLoaded();
    const files = allPdfFiles().filter(f => !isFresh(textIndex.entries[f.path], f));
    for (let i = 0; i < files.length; i++) {
      if (!gsInput.value.trim()) {
        gsStatus.textContent = `Preparing search… ${i + 1} / ${files.length} PDFs`;
        setProgress(i, files.length);
      }
      await indexFile(files[i]);
    }
    if (!gsInput.value.trim()) {
      setProgress(0, 0);
      gsStatus.textContent = 'Search the text of every PDF in your CNED folder.';
    }
  } finally {
    backgroundIndexing = false;
  }
}

let gsDebounce = null;
gsInput.addEventListener('input', () => {
  clearTimeout(gsDebounce);
  gsDebounce = setTimeout(runGlobalSearch, 250);
});
gsInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { clearTimeout(gsDebounce); runGlobalSearch(); }
  else if (e.key === 'Escape') { gsInput.value = ''; runGlobalSearch(); }
});
document.querySelector('.view-btn[data-view="search"]').addEventListener('click', () => {
  if (!gsInput.value.trim()) gsStatus.textContent = 'Search the text of every PDF in your CNED folder.';
  indexAllInBackground();
});
