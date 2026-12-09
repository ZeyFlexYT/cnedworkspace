const { app, BrowserWindow, ipcMain, dialog, Menu, shell, clipboard, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { PDFDocument, PDFName, PDFString, PDFHexString, PDFRef } = require('pdf-lib');

// Keep settings in the same folder whatever the app's display name is
// (renaming the app must not lose anyone's settings, links or search index).
// STUDY_WS_USER_DATA lets tests run with a separate, throw-away profile.
app.setPath('userData', process.env.STUDY_WS_USER_DATA || path.join(app.getPath('appData'), 'cned-study-workspace'));
app.setAppUserModelId('io.github.zeyflexyt.cnedworkspace');

// One window only: opening the app again focuses the existing one.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.quit();

let mainWindow;
const configPath = path.join(app.getPath('userData'), 'config.json');

function loadConfig() {
  try {
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf-8').replace(/^﻿/, ''));
    }
  } catch (err) {
    console.error('Failed to read config:', err);
  }
  return {};
}

function saveConfig(data) {
  try {
    const existing = loadConfig();
    fs.writeFileSync(configPath, JSON.stringify({ ...existing, ...data }, null, 2), 'utf-8');
  } catch (err) {
    console.error('Failed to save config:', err);
  }
}

function detectDefaultCnedFolder() {
  const cfg = loadConfig();
  if (cfg.rootFolder && fs.existsSync(cfg.rootFolder)) {
    return cfg.rootFolder;
  }
  const home = os.homedir();
  const candidates = [
    path.join(home, 'CNED'),
    path.join(home, 'Documents', 'CNED'),
    path.join(home, 'Desktop', 'CNED'),
    path.join(home, 'OneDrive', 'CNED'),
    path.join(home, 'OneDrive', 'Documents', 'CNED')
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
      return dir;
    }
  }
  return home;
}

function scanFolderTree(dirPath, depth = 0) {
  if (depth > 8) return [];
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const folders = [];
  const files = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const children = scanFolderTree(fullPath, depth + 1);
      folders.push({
        type: 'folder',
        name: entry.name,
        path: fullPath,
        children
      });
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.pdf')) {
      let stat = null;
      try { stat = fs.statSync(fullPath); } catch { /* unreadable: still list it */ }
      files.push({
        type: 'file',
        name: entry.name,
        path: fullPath,
        mtimeMs: stat ? stat.mtimeMs : 0, // used to know when the search index is stale
        size: stat ? stat.size : 0
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  return [...folders, ...files];
}

function createWindow() {
  const cfg = loadConfig();
  const isLight = cfg.theme === 'light';
  nativeTheme.themeSource = isLight ? 'light' : 'dark'; // native menus follow the app theme

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: isLight ? '#f7f7f8' : '#141519',
    icon: path.join(__dirname, 'build', 'icon.png'),
    title: 'Bedrock',
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    titleBarOverlay: {
      color: isLight ? '#f0f1f4' : '#1a1c22',
      symbolColor: isLight ? '#1f2328' : '#d8dce6',
      height: 44
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });


  // Closing: let the page check for unsaved highlights first.
  mainWindow.on('close', (e) => {
    if (allowClose || mainWindow.webContents.isCrashed()) return;
    e.preventDefault();
    mainWindow.webContents.send('close-requested');
    // If the page doesn't answer (frozen), close anyway after a few seconds.
    clearTimeout(closeFallbackTimer);
    closeFallbackTimer = setTimeout(() => finishClose(), 4000);
  });
  mainWindow.loadFile('index.html');
}

let allowClose = false;
let closeFallbackTimer = null;
let installAfterClose = false;

function finishClose() {
  clearTimeout(closeFallbackTimer);
  allowClose = true;
  if (installAfterClose && updater) {
    // Silent install, then reopen the app: no installer wizard to click through.
    updater.quitAndInstall(true, true);
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.close();
  }
}

ipcMain.handle('close-pending', () => clearTimeout(closeFallbackTimer)); // page is handling it
ipcMain.handle('close-cancelled', () => { clearTimeout(closeFallbackTimer); installAfterClose = false; });
ipcMain.handle('confirm-close', () => { finishClose(); });

ipcMain.handle('ask-unsaved', async (_, count) => {
  clearTimeout(closeFallbackTimer);
  const scripted = process.env.STUDY_WS_TEST_UNSAVED_ANSWER; // automated tests only
  if (['save', 'discard', 'cancel'].includes(scripted)) return scripted;
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Unsaved highlights',
    message: count === 1 ? 'You have unsaved highlights in 1 PDF.' : `You have unsaved highlights in ${count} PDFs.`,
    detail: 'Save them before closing?',
    buttons: ['Save and close', "Close without saving", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    noLink: true
  });
  return ['save', 'discard', 'cancel'][response];
});

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  // Replace Electron's default menu: its zoom/reload accelerators (Ctrl +/-/0, Ctrl+R)
  // would zoom the whole interface or reload and lose unsaved highlights.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Developer', submenu: [{ role: 'toggleDevTools', accelerator: 'Ctrl+Shift+I' }] }
  ]));
  createWindow();
  setupAutoUpdates();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// IPC Handlers
ipcMain.handle('get-initial-state', () => {
  const cfg = loadConfig();
  const version = app.getVersion();
  // "What's new" is shown once, on the first start after an update.
  let whatsNew = null;
  if (cfg.lastVersion && cfg.lastVersion !== version) {
    whatsNew = { version, notes: cfg.pendingNotes && cfg.pendingNotes.version === version ? cfg.pendingNotes.notes : '' };
  }
  saveConfig({ lastVersion: version, pendingNotes: null });
  return {
    firstRun: !cfg.rootFolder && !cfg.welcomeDone,
    whatsNew,
    version,
    rootFolder: detectDefaultCnedFolder(),
    theme: cfg.theme || 'dark',
    nightPages: !!cfg.nightPages,
    settings: cfg.settings && typeof cfg.settings === 'object' ? cfg.settings : {},
    links: Array.isArray(cfg.links) ? cfg.links : DEFAULT_LINKS
  };
});

ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select your CNED folder',
    properties: ['openDirectory']
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const folderPath = result.filePaths[0];
  saveConfig({ rootFolder: folderPath });
  return folderPath;
});

ipcMain.handle('read-folder-tree', (_, folderPath) => {
  return scanFolderTree(folderPath);
});

ipcMain.handle('read-pdf-bytes', async (_, filePath) => {
  const buf = await fs.promises.readFile(filePath);
  return new Uint8Array(buf);
});

// Keep an untouched copy of the PDF the first time it is modified.
// Stored in a dot-folder next to the file, which the folder scanner skips.
async function ensureBackup(filePath) {
  const backupPath = backupPathFor(filePath);
  if (!fs.existsSync(backupPath)) {
    await fs.promises.mkdir(path.dirname(backupPath), { recursive: true });
    await fs.promises.copyFile(filePath, backupPath, fs.constants.COPYFILE_EXCL);
  }
}

async function writeAtomically(filePath, bytes) {
  const tempPath = filePath + '.tmp';
  await fs.promises.writeFile(tempPath, bytes);
  await fs.promises.rename(tempPath, filePath);
}

const DEFAULT_HIGHLIGHT_OPACITY = 0.5;
const num = (v) => Math.round(v * 1000) / 1000;

// Adds a real PDF /Highlight annotation (removable in any PDF reader).
// h = { pageIndex, rects: [{ x, y, width, height }] in PDF points, color: { r, g, b } in 0..1 }
function clampOpacity(o) {
  return typeof o === 'number' ? Math.min(0.8, Math.max(0.2, o)) : DEFAULT_HIGHLIGHT_OPACITY;
}

// Appearance stream of a highlight: coloured boxes with Multiply blending, so text stays crisp and dark.
// rects: [{ x, y, width, height }] in PDF points; returns { ap, rect, quadPoints } or null.
function highlightAppearance(ctx, rects, color, opacity) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const quadPoints = [];
  let ops = '';
  for (const r of rects) {
    const x1 = num(r.x), y1 = num(r.y), x2 = num(r.x + r.width), y2 = num(r.y + r.height);
    minX = Math.min(minX, x1); minY = Math.min(minY, y1);
    maxX = Math.max(maxX, x2); maxY = Math.max(maxY, y2);
    // QuadPoints order used by Acrobat & pdf.js: top-left, top-right, bottom-left, bottom-right
    quadPoints.push(x1, y2, x2, y2, x1, y1, x2, y1);
    ops += `${x1} ${y1} ${num(x2 - x1)} ${num(y2 - y1)} re f\n`;
  }
  if (!quadPoints.length) return null;
  const { r, g, b } = color;
  const rect = [minX, minY, maxX, maxY];
  const appearance = ctx.stream(`/GS0 gs ${num(r)} ${num(g)} ${num(b)} rg\n${ops}`, {
    Type: 'XObject',
    Subtype: 'Form',
    BBox: rect,
    Resources: { ExtGState: { GS0: { Type: 'ExtGState', CA: opacity, ca: opacity, BM: 'Multiply' } } }
  });
  return { ap: ctx.register(appearance), rect, quadPoints };
}

function setAnnotNote(dict, note) {
  const text = typeof note === 'string' ? note.trim() : '';
  if (text) dict.set(PDFName.of('Contents'), PDFHexString.fromText(text.slice(0, 5000)));
  else dict.delete(PDFName.of('Contents'));
}

// Adds a real PDF /Highlight annotation (removable in any PDF reader).
// h = { pageIndex, rects, color: { r, g, b } in 0..1, opacity?, note? }
function addHighlightAnnotation(pdfDoc, page, h) {
  const ctx = pdfDoc.context;
  const opacity = clampOpacity(h.opacity);
  const look = highlightAppearance(ctx, h.rects, h.color, opacity);
  if (!look) return;
  const { r, g, b } = h.color;
  const annot = ctx.obj({
    Type: 'Annot',
    Subtype: 'Highlight',
    Rect: look.rect,
    QuadPoints: look.quadPoints,
    C: [num(r), num(g), num(b)],
    CA: opacity,
    F: 4, // print
    AP: { N: look.ap },
    P: page.ref
  });
  annot.set(PDFName.of('NM'), PDFString.of(`cned-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`));
  annot.set(PDFName.of('T'), PDFHexString.fromText('Bedrock'));
  annot.set(PDFName.of('M'), PDFString.fromDate(new Date()));
  setAnnotNote(annot, h.note);
  page.node.addAnnot(ctx.register(annot));
}

// Finds an annotation of a page from pdf.js's id ("<objNum>R" or "<objNum>R<gen>").
function findAnnotRef(page, annotId) {
  const m = /^(\d+)R(\d*)$/.exec(annotId || '');
  if (!m || !page) return null;
  const objNum = Number(m[1]);
  const gen = m[2] ? Number(m[2]) : 0;
  const annots = page.node.Annots();
  if (!annots) return null;
  for (let i = 0; i < annots.size(); i++) {
    const ref = annots.get(i);
    if (ref instanceof PDFRef && ref.objectNumber === objNum && ref.generationNumber === gen) return ref;
  }
  return null;
}

const numbersOf = (arr) => (arr && arr.asArray ? arr.asArray().map(n => (n && n.asNumber ? n.asNumber() : NaN)) : []);

// Changes the colour and/or the note of a highlight already saved in the PDF.
ipcMain.handle('update-highlight', async (_, { filePath, pageIndex, annotId, color, note }) => {
  try {
    await ensureBackup(filePath);
    const pdfDoc = await PDFDocument.load(await fs.promises.readFile(filePath), { ignoreEncryption: true });
    const page = pdfDoc.getPages()[pageIndex];
    const ref = findAnnotRef(page, annotId);
    if (!ref) return { ok: false, error: 'Highlight not found' };
    const ctx = pdfDoc.context;
    const dict = ctx.lookup(ref);

    if (color) {
      const q = numbersOf(dict.lookup(PDFName.of('QuadPoints')));
      const rects = [];
      for (let i = 0; i + 7 < q.length; i += 8) {
        const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]], ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]];
        const x = Math.min(...xs), y = Math.min(...ys);
        rects.push({ x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y });
      }
      if (!rects.length) {
        const [x1, y1, x2, y2] = numbersOf(dict.lookup(PDFName.of('Rect')));
        rects.push({ x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) });
      }
      const caObj = dict.lookup(PDFName.of('CA'));
      const opacity = clampOpacity(caObj && caObj.asNumber ? caObj.asNumber() : undefined);
      const look = highlightAppearance(ctx, rects, color, opacity);
      if (look) {
        const oldAp = dict.lookup(PDFName.of('AP'));
        const oldN = oldAp && oldAp.get ? oldAp.get(PDFName.of('N')) : null;
        if (oldN instanceof PDFRef) ctx.delete(oldN); // don't leave the old look behind in the file
        dict.set(PDFName.of('C'), ctx.obj([num(color.r), num(color.g), num(color.b)]));
        dict.set(PDFName.of('AP'), ctx.obj({ N: look.ap }));
      }
    }
    if (note !== undefined) setAnnotNote(dict, note);
    dict.set(PDFName.of('M'), PDFString.fromDate(new Date()));
    await writeAtomically(filePath, await pdfDoc.save());
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('save-pdf-highlights', async (_, { filePath, highlights }) => {
  try {
    await ensureBackup(filePath);
    const pdfDoc = await PDFDocument.load(await fs.promises.readFile(filePath), { ignoreEncryption: true });
    const pages = pdfDoc.getPages();
    for (const h of highlights) {
      const page = pages[h.pageIndex];
      if (page) addHighlightAnnotation(pdfDoc, page, h);
    }
    await writeAtomically(filePath, await pdfDoc.save());
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// Removes one highlight annotation. annotId is pdf.js's id: "<objNum>R" or "<objNum>R<gen>".
ipcMain.handle('remove-highlight', async (_, { filePath, pageIndex, annotId }) => {
  try {
    const m = /^(\d+)R(\d*)$/.exec(annotId || '');
    if (!m) return { ok: false, error: 'This highlight cannot be removed' };
    const objNum = Number(m[1]);
    const gen = m[2] ? Number(m[2]) : 0;

    await ensureBackup(filePath);
    const pdfDoc = await PDFDocument.load(await fs.promises.readFile(filePath), { ignoreEncryption: true });
    const page = pdfDoc.getPages()[pageIndex];
    const annots = page && page.node.Annots();
    if (!annots) return { ok: false, error: 'Highlight not found' };

    let target = null;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (ref instanceof PDFRef && ref.objectNumber === objNum && ref.generationNumber === gen) target = ref;
    }
    if (!target) return { ok: false, error: 'Highlight not found' };

    const dict = pdfDoc.context.lookup(target);
    const popup = dict && dict.get(PDFName.of('Popup'));
    page.node.removeAnnot(target);
    pdfDoc.context.delete(target);
    if (popup instanceof PDFRef) {
      page.node.removeAnnot(popup);
      pdfDoc.context.delete(popup);
    }
    await writeAtomically(filePath, await pdfDoc.save());
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// Simple preferences (whitelisted keys only)
const PREF_KEYS = new Set(['nightPages', 'settings', 'welcomeDone']);

// ---------- First-run welcome: find likely CNED folders ----------
function countPdfs(dir, budget, depth = 0) {
  let n = 0;
  if (depth > 6 || budget.left <= 0) return 0;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    if (--budget.left <= 0) break;
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'AppData') continue;
    if (e.isFile() && e.name.toLowerCase().endsWith('.pdf')) n++;
    else if (e.isDirectory()) n += countPdfs(path.join(dir, e.name), budget, depth + 1);
  }
  return n;
}

// Root folders of the other drives (D:, G:, USB keys…). A slow or disconnected
// network drive gets a short timeout so it can't freeze the search.
async function driveRoots() {
  const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const probe = (l) => Promise.race([
    fs.promises.access(`${l}:\\`).then(() => `${l}:\\`, () => null),
    new Promise(r => setTimeout(() => r(null), 1500))
  ]);
  return (await Promise.all(letters.map(probe))).filter(Boolean);
}

ipcMain.handle('find-cned-folders', async () => {
  const home = os.homedir();
  const bases = [
    ...(process.platform === 'win32' ? await driveRoots() : []),
    home,
    path.join(home, 'Documents'),
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    path.join(home, 'OneDrive'),
    path.join(home, 'OneDrive', 'Documents'),
    path.join(home, 'OneDrive', 'Desktop'),
    path.join(home, 'OneDrive', 'Bureau')
  ];
  const seen = new Set();
  const found = [];
  const consider = (dir) => {
    const key = dir.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const pdfs = countPdfs(dir, { left: 20000 });
    if (pdfs > 0) found.push({ path: dir, name: path.basename(dir), parent: path.dirname(dir), pdfs });
  };
  for (const base of bases) {
    let entries;
    try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = path.join(base, e.name);
      if (/cned/i.test(e.name)) consider(full);
      else {
        // one level deeper, e.g. Documents\School\CNED
        let sub;
        try { sub = fs.readdirSync(full, { withFileTypes: true }); } catch { continue; }
        for (const s of sub) if (s.isDirectory() && /cned/i.test(s.name)) consider(path.join(full, s.name));
      }
    }
  }
  found.sort((a, b) => b.pdfs - a.pdfs);
  return found.slice(0, 6);
});

ipcMain.handle('set-root-folder', (_, folderPath) => {
  try {
    if (typeof folderPath === 'string' && fs.statSync(folderPath).isDirectory()) {
      saveConfig({ rootFolder: folderPath });
      return true;
    }
  } catch { /* not a folder */ }
  return false;
});

// ---------- Automatic updates (GitHub Releases) ----------
let updater = null;
let updateStatus = { state: 'idle' };

function sendUpdateStatus(status) {
  updateStatus = status;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update-status', status);
}

function plainNotes(notes) {
  if (!notes) return '';
  const text = Array.isArray(notes) ? notes.map(n => n.note || '').join('\n') : String(notes);
  return text
    .replace(/<\/(p|li|h\d|div)>|<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4000);
}

function setupAutoUpdates() {
  // Only the installed app updates itself (or a test build pointed at a test server).
  const testFeed = process.env.STUDY_WS_UPDATE_URL;
  if (!app.isPackaged && !testFeed) return;
  try {
    updater = require('electron-updater').autoUpdater;
  } catch (err) {
    console.error('Updater unavailable:', err);
    return;
  }
  if (testFeed) {
    updater.forceDevUpdateConfig = !app.isPackaged;
    updater.setFeedURL({ provider: 'generic', url: testFeed });
  }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => sendUpdateStatus({ state: 'checking' }));
  updater.on('update-not-available', () => sendUpdateStatus({ state: 'none' }));
  updater.on('update-available', (info) => sendUpdateStatus({ state: 'downloading', version: info.version, percent: 0 }));
  updater.on('download-progress', (p) => sendUpdateStatus({ state: 'downloading', version: updateStatus.version, percent: Math.round(p.percent) }));
  updater.on('update-downloaded', (info) => {
    saveConfig({ pendingNotes: { version: info.version, notes: plainNotes(info.releaseNotes) } });
    sendUpdateStatus({ state: 'ready', version: info.version });
  });
  updater.on('error', (err) => sendUpdateStatus({ state: 'error', message: friendlyUpdateError(err) }));

  const cfg = loadConfig();
  const auto = !(cfg.settings && cfg.settings.autoUpdate === false);
  if (auto) setTimeout(() => updater.checkForUpdates().catch(() => {}), 4000);
}

function friendlyUpdateError(err) {
  const msg = String(err && err.message || err);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::|EAI_AGAIN|ECONNRESET/i.test(msg)) return 'No internet connection';
  if (/404/.test(msg)) return 'No published version found yet';
  return 'Could not check for updates';
}

ipcMain.handle('get-update-status', () => ({ ...updateStatus, version: app.getVersion(), available: !!updater }));

ipcMain.handle('check-for-updates', async () => {
  if (!updater) return { ok: false, error: 'Updates only work in the installed app' };
  try {
    await updater.checkForUpdates();
    return { ok: true };
  } catch (err) {
    sendUpdateStatus({ state: 'error', message: friendlyUpdateError(err) });
    return { ok: false };
  }
});

ipcMain.handle('install-update', () => {
  if (updater && updateStatus.state === 'ready') {
    // Close through the normal path, so unsaved highlights are checked first.
    installAfterClose = true;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    return true;
  }
  return false;
});
ipcMain.handle('set-pref', (_, key, value) => {
  if (PREF_KEYS.has(key)) saveConfig({ [key]: value });
});

// Website shortcuts
const DEFAULT_LINKS = [{ name: 'CNED', url: 'https://www.cned.fr' }];

function isWebUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

ipcMain.handle('set-links', (_, links) => {
  const clean = (Array.isArray(links) ? links : [])
    .map(l => ({ name: String(l.name || '').trim().slice(0, 60), url: String(l.url || '').trim() }))
    .filter(l => l.name && isWebUrl(l.url));
  saveConfig({ links: clean });
  return clean;
});

ipcMain.handle('open-external', (_, url) => {
  if (isWebUrl(url)) shell.openExternal(url);
});

// Backups of untouched PDFs live in a hidden-from-the-app dot-folder next to each file.
function backupPathFor(filePath) {
  return path.join(path.dirname(filePath), '.cned-originals', path.basename(filePath));
}

ipcMain.handle('has-backup', (_, filePath) => fs.existsSync(backupPathFor(filePath)));

ipcMain.handle('restore-original', async (_, filePath) => {
  try {
    const backupPath = backupPathFor(filePath);
    if (!fs.existsSync(backupPath)) return { ok: false, error: 'No original copy found' };
    const tempPath = filePath + '.tmp';
    await fs.promises.copyFile(backupPath, tempPath);
    await fs.promises.rename(tempPath, filePath);
    // The file is pristine again, so the next save will create a fresh backup.
    await fs.promises.unlink(backupPath);
    const backupDir = path.dirname(backupPath);
    if ((await fs.promises.readdir(backupDir)).length === 0) await fs.promises.rmdir(backupDir);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// Text index for "search in all PDFs": { [filePath]: { mtime, size, pages: [string] } }
const textIndexPath = path.join(app.getPath('userData'), 'text-index.json');

ipcMain.handle('load-text-index', async () => {
  try {
    return JSON.parse(await fs.promises.readFile(textIndexPath, 'utf-8'));
  } catch {
    return {};
  }
});

ipcMain.handle('save-text-index', async (_, index) => {
  try {
    await writeAtomically(textIndexPath, JSON.stringify(index));
    return true;
  } catch (err) {
    console.error('Failed to save text index:', err);
    return false;
  }
});

// Subject colours chosen by the user: { subjects: { [folderName]: '#rrggbb' } }
const studyPath = path.join(app.getPath('userData'), 'study.json');

ipcMain.handle('load-study', async () => {
  try {
    return JSON.parse((await fs.promises.readFile(studyPath, 'utf-8')).replace(/^﻿/, ''));
  } catch {
    return null;
  }
});

ipcMain.handle('save-study', async (_, data) => {
  try {
    await writeAtomically(studyPath, JSON.stringify(data));
    return true;
  } catch (err) {
    console.error('Failed to save study data:', err);
    return false;
  }
});

ipcMain.handle('show-in-folder', (_, targetPath) => {
  if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
    shell.openPath(targetPath);
  } else {
    shell.showItemInFolder(targetPath);
  }
});

ipcMain.handle('copy-text', (_, text) => clipboard.writeText(String(text)));

ipcMain.handle('set-theme', (_, theme) => {
  saveConfig({ theme });
  nativeTheme.themeSource = theme === 'light' ? 'light' : 'dark';
  if (mainWindow && mainWindow.setTitleBarOverlay) {
    const isLight = theme === 'light';
    mainWindow.setTitleBarOverlay({
      color: isLight ? '#f0f1f4' : '#1a1c22',
      symbolColor: isLight ? '#1f2328' : '#d8dce6',
      height: 44
    });
  }
});
