const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('cnedAPI', {
  getInitialState: () => ipcRenderer.invoke('get-initial-state'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  readFolderTree: (folderPath) => ipcRenderer.invoke('read-folder-tree', folderPath),
  readPdfBytes: (filePath) => ipcRenderer.invoke('read-pdf-bytes', filePath),
  savePdfHighlights: (payload) => ipcRenderer.invoke('save-pdf-highlights', payload),
  setTheme: (theme) => ipcRenderer.invoke('set-theme', theme),
  hasBackup: (filePath) => ipcRenderer.invoke('has-backup', filePath),
  restoreOriginal: (filePath) => ipcRenderer.invoke('restore-original', filePath),
  showInFolder: (targetPath) => ipcRenderer.invoke('show-in-folder', targetPath),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  removeHighlight: (payload) => ipcRenderer.invoke('remove-highlight', payload),
  updateHighlight: (payload) => ipcRenderer.invoke('update-highlight', payload),
  setPref: (key, value) => ipcRenderer.invoke('set-pref', key, value),
  setLinks: (links) => ipcRenderer.invoke('set-links', links),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  loadTextIndex: () => ipcRenderer.invoke('load-text-index'),
  saveTextIndex: (index) => ipcRenderer.invoke('save-text-index', index),
  // Subject colours (study.json)
  loadStudy: () => ipcRenderer.invoke('load-study'),
  saveStudy: (data) => ipcRenderer.invoke('save-study', data),
  // First-run welcome
  findCnedFolders: () => ipcRenderer.invoke('find-cned-folders'),
  setRootFolder: (folderPath) => ipcRenderer.invoke('set-root-folder', folderPath),
  // Updates
  getUpdateStatus: () => ipcRenderer.invoke('get-update-status'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onUpdateStatus: (callback) => {
    const listener = (_, status) => callback(status);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  },
  // Closing with unsaved highlights
  onCloseRequested: (callback) => ipcRenderer.on('close-requested', () => callback()),
  closePending: () => ipcRenderer.invoke('close-pending'),
  closeCancelled: () => ipcRenderer.invoke('close-cancelled'),
  confirmClose: () => ipcRenderer.invoke('confirm-close'),
  askUnsaved: (count) => ipcRenderer.invoke('ask-unsaved', count),
  // Path of a file dropped from Windows Explorer
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  }
});
