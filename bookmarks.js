// Bookmarks: star the pages you need to come back to (Ctrl+D, or the star in the page bar).
// Saved in study.json as studyData.bookmarks = { [filePath]: [{ p: pageIndex, text, t }] }.
// The ★ view of the sidebar lists the bookmarks of every PDF; Ctrl+K finds them too.

function bookmarksOf(filePath) {
  const all = studyData.bookmarks || {};
  return Array.isArray(all[filePath]) ? all[filePath] : [];
}

function isBookmarked(filePath, pageIndex) {
  return bookmarksOf(filePath).some(b => b.p === pageIndex);
}

function allBookmarks() {
  const out = [];
  for (const [filePath, list] of Object.entries(studyData.bookmarks || {})) {
    if (!Array.isArray(list)) continue;
    for (const b of list) out.push({ filePath, ...b });
  }
  return out;
}

// First words of a page, to recognise the bookmark later
async function pageSnippet(tab, pageIndex) {
  try {
    const content = await getPageText(tab, pageIndex);
    const text = (content?.items || []).map(i => i.str).join(' ').replace(/\s+/g, ' ').trim();
    return text.length > 90 ? `${text.slice(0, 90).replace(/\s+\S*$/, '')}…` : text;
  } catch {
    return '';
  }
}

async function toggleBookmark(paneKey) {
  const tab = getActiveTab(paneKey);
  if (!tab) { showToast('Open a PDF first'); return; }
  const pageIndex = tab.currentPage - 1;
  if (!studyData.bookmarks) studyData.bookmarks = {};
  const list = bookmarksOf(tab.filePath).slice();
  const i = list.findIndex(b => b.p === pageIndex);
  if (i >= 0) {
    list.splice(i, 1);
    showToast(`Bookmark removed (page ${pageIndex + 1})`);
  } else {
    list.push({ p: pageIndex, text: await pageSnippet(tab, pageIndex), t: Date.now() });
    list.sort((a, b) => a.p - b.p);
    showToast(`Page ${pageIndex + 1} bookmarked`);
  }
  setBookmarks(tab.filePath, list);
}

function removeBookmark(filePath, pageIndex) {
  setBookmarks(filePath, bookmarksOf(filePath).filter(b => b.p !== pageIndex));
}

function setBookmarks(filePath, list) {
  if (!studyData.bookmarks) studyData.bookmarks = {};
  if (list.length) studyData.bookmarks[filePath] = list;
  else delete studyData.bookmarks[filePath];
  saveStudyData(); // subjects.js
  refreshBookmarkMarks(filePath);
}

// Update the stars everywhere the file is shown
function refreshBookmarkMarks(filePath) {
  for (const paneKey of ['left', 'right']) {
    const session = renderSessions[paneKey];
    if (session && session.tab && session.tab.filePath === filePath) {
      for (const info of session.pages) info.wrapper.classList.toggle('bookmarked', isBookmarked(filePath, info.pageIndex));
    }
    updatePagePill(paneKey);
  }
  const tab = getActiveTab();
  if (tab && tab.filePath === filePath) {
    thumbsEl.querySelectorAll('.thumb').forEach(el => el.classList.toggle('bookmarked', isBookmarked(filePath, Number(el.dataset.page))));
  }
  if (state.sidebarView === 'bookmarks') renderBookmarksView();
}

// Open a PDF (or switch to its tab) and show a page
async function openFileAtPage(filePath, pageIndex) {
  let paneKey = ['left', 'right'].find(k => state.panes[k].tabs.some(t => t.filePath === filePath));
  if (paneKey) {
    const tab = state.panes[paneKey].tabs.find(t => t.filePath === filePath);
    await activateTab(paneKey, tab.id);
  } else {
    paneKey = state.activePane;
    await openPdfInPane(filePath, paneKey, settings.openFilesIn !== 'current-tab');
    if (getActiveTab(paneKey)?.filePath !== filePath) return; // could not open it
  }
  goToPage(paneKey, pageIndex);
}

function relativeFolder(filePath) {
  const root = (state.rootFolder || '').replace(/[\\/]+$/, '');
  let rel = filePath;
  if (root && filePath.toLowerCase().startsWith(root.toLowerCase())) rel = filePath.slice(root.length + 1);
  const parts = rel.split(/[\\/]/);
  parts.pop();
  return parts.join(' › ');
}

function renderBookmarksView() {
  const box = document.getElementById('bookmarks');
  box.innerHTML = '';
  const files = Object.keys(studyData.bookmarks || {}).filter(f => bookmarksOf(f).length);
  if (!files.length) {
    box.innerHTML = '<div class="side-empty">No bookmarks yet.<br>Press <strong>Ctrl+D</strong> or the ☆ in the page bar to bookmark the page you\'re reading.</div>';
    return;
  }
  const active = getActiveTab()?.filePath;
  // The PDF you're reading first, then by subject and name
  files.sort((a, b) => (b === active) - (a === active) || a.localeCompare(b, undefined, { numeric: true }));
  const frag = document.createDocumentFragment();
  for (const filePath of files) {
    const group = document.createElement('div');
    group.className = `bm-group${filePath === active ? ' current' : ''}`;
    const head = document.createElement('div');
    head.className = 'bm-file';
    head.title = filePath;
    const color = subjectColorForPath(filePath);
    head.innerHTML = `<span class="subject-dot"></span><span class="bm-file-name"></span><span class="bm-count"></span>`;
    head.querySelector('.subject-dot').style.background = color || 'var(--text-muted)';
    head.querySelector('.bm-file-name').textContent = getBaseName(filePath).replace(/\.pdf$/i, '');
    head.querySelector('.bm-count').textContent = String(bookmarksOf(filePath).length);
    group.appendChild(head);
    for (const b of bookmarksOf(filePath)) {
      const row = document.createElement('div');
      row.className = 'bm-row';
      row.innerHTML = `<span class="bm-page"></span><span class="bm-text"></span><button class="bm-remove" title="Remove bookmark">×</button>`;
      row.querySelector('.bm-page').textContent = `p. ${b.p + 1}`;
      row.querySelector('.bm-text').textContent = b.text || 'No text on this page';
      row.title = `Page ${b.p + 1}${b.text ? `\n${b.text}` : ''}`;
      row.addEventListener('click', (e) => {
        if (e.target.closest('.bm-remove')) {
          e.stopPropagation();
          removeBookmark(filePath, b.p);
          showToast(`Bookmark removed (page ${b.p + 1})`);
          return;
        }
        openFileAtPage(filePath, b.p);
      });
      group.appendChild(row);
    }
    frag.appendChild(group);
  }
  box.appendChild(frag);
}
