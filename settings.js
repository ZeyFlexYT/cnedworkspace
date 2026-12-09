// Settings: colours, toolbar order & visibility, labels, reading defaults, animations.
// Stored in config.json under "settings"; every change applies live.

const TOOLBAR_ITEMS = [
  { id: 'layout', label: 'Split screen & Move tab' },
  { id: 'tools', label: 'Select / Highlight / Eraser' },
  { id: 'colors', label: 'Highlighter colours' },
  { id: 'undo', label: 'Undo' },
  { id: 'save', label: 'Save & Restore original' },
  { id: 'zoom', label: 'Zoom' },
  { id: 'fit', label: 'Fit width / Fit page' },
  { id: 'find', label: 'Find in document' },
  { id: 'night', label: 'Night mode for pages' },
  { id: 'theme', label: 'Dark / light theme' },
  { id: 'links', label: 'Website links' }
];

const ACCENT_PRESETS = ['#7c8cff', '#4f9dff', '#22c3d6', '#34d399', '#fbbf24', '#fb923c', '#f472b6', '#a78bfa'];

const DEFAULT_SETTINGS = {
  accent: null, // null = theme default
  highlightColors: { yellow: '#fde047', green: '#86efac', pink: '#f9a8d4', blue: '#93c5fd' },
  highlightOpacity: 0.5,
  toolbar: TOOLBAR_ITEMS.map(i => ({ id: i.id, visible: true })),
  buttonLabels: 'auto', // auto | always | never
  defaultZoom: '1.25',  // fit-width | 1 | 1.25 | 1.5
  openFilesIn: 'new-tab', // new-tab | current-tab
  animations: true,
  autoUpdate: true
};

let settings = structuredClone(DEFAULT_SETTINGS);
let settingsSaveTimer = null;

function mergeSettings(saved) {
  const s = structuredClone(DEFAULT_SETTINGS);
  if (!saved || typeof saved !== 'object') return s;
  if (typeof saved.accent === 'string' && /^#[0-9a-f]{6}$/i.test(saved.accent)) s.accent = saved.accent;
  for (const k of Object.keys(s.highlightColors)) {
    const v = saved.highlightColors?.[k];
    if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) s.highlightColors[k] = v;
  }
  if (typeof saved.highlightOpacity === 'number') s.highlightOpacity = Math.min(0.8, Math.max(0.2, saved.highlightOpacity));
  if (Array.isArray(saved.toolbar)) {
    const known = new Set(TOOLBAR_ITEMS.map(i => i.id));
    const seen = new Set();
    const list = [];
    for (const t of saved.toolbar) {
      if (t && known.has(t.id) && !seen.has(t.id)) { list.push({ id: t.id, visible: t.visible !== false }); seen.add(t.id); }
    }
    for (const i of TOOLBAR_ITEMS) if (!seen.has(i.id)) list.push({ id: i.id, visible: true });
    s.toolbar = list;
  }
  if (['auto', 'always', 'never'].includes(saved.buttonLabels)) s.buttonLabels = saved.buttonLabels;
  if (['fit-width', '1', '1.25', '1.5'].includes(saved.defaultZoom)) s.defaultZoom = saved.defaultZoom;
  if (['new-tab', 'current-tab'].includes(saved.openFilesIn)) s.openFilesIn = saved.openFilesIn;
  if (typeof saved.animations === 'boolean') s.animations = saved.animations;
  if (typeof saved.autoUpdate === 'boolean') s.autoUpdate = saved.autoUpdate;
  return s;
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

function applySettings() {
  const root = document.documentElement;

  // Accent colour (overrides the theme's default accent)
  if (settings.accent) {
    const { r, g, b } = hexToRgb(settings.accent);
    const rgb = `${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}`;
    root.style.setProperty('--accent', settings.accent);
    root.style.setProperty('--accent-soft', `rgba(${rgb}, 0.16)`);
    root.style.setProperty('--accent-border', `rgba(${rgb}, 0.35)`);
  } else {
    root.style.removeProperty('--accent');
    root.style.removeProperty('--accent-soft');
    root.style.removeProperty('--accent-border');
  }

  // Highlighter colours
  for (const [key, hex] of Object.entries(settings.highlightColors)) {
    const rgb = hexToRgb(hex);
    HIGHLIGHT_COLORS[key] = { rgb, css: rgbToCss(rgb, settings.highlightOpacity) };
    const sw = document.querySelector(`.swatch[data-color="${key}"]`);
    if (sw) sw.style.setProperty('--swatch', hex);
  }
  document.body.style.setProperty('--sel-color', HIGHLIGHT_COLORS[state.activeColor].css);

  // Toolbar order & visibility (the settings button always stays last)
  const bar = document.getElementById('toolbar');
  for (const t of settings.toolbar) {
    const el = bar.querySelector(`[data-tb="${t.id}"]`);
    if (!el) continue;
    bar.appendChild(el);
    el.classList.toggle('tb-hidden', !t.visible);
  }
  bar.appendChild(bar.querySelector('[data-tb="settings"]'));

  document.body.classList.toggle('labels-always', settings.buttonLabels === 'always');
  document.body.classList.toggle('labels-never', settings.buttonLabels === 'never');
  document.body.classList.toggle('no-anim', !settings.animations);

  requestAnimationFrame(() => {
    fitToolbar();
    syncIndicator(document.getElementById('tool-select-group'), true);
  });
}

// "Auto" labels: show text on buttons only when everything fits on one line.
function fitToolbar() {
  const bar = document.getElementById('toolbar');
  document.body.classList.remove('tb-compact');
  if (settings.buttonLabels !== 'always' && bar.scrollWidth > bar.clientWidth + 1) {
    document.body.classList.add('tb-compact');
  }
  syncIndicator(document.getElementById('tool-select-group'), true);
}

let fitToolbarTimer = null;
new ResizeObserver(() => {
  clearTimeout(fitToolbarTimer);
  fitToolbarTimer = setTimeout(fitToolbar, 60);
}).observe(document.querySelector('.topbar'));

function saveSettingsSoon() {
  clearTimeout(settingsSaveTimer);
  settingsSaveTimer = setTimeout(() => window.cnedAPI.setPref('settings', settings), 300);
}

function updateSetting(mutator) {
  mutator(settings);
  applySettings();
  saveSettingsSoon();
}

function initSettings(saved) {
  settings = mergeSettings(saved);
  applySettings();
}

// ---------------------------------------------------------------------------
// Settings window
// ---------------------------------------------------------------------------
const settingsModal = document.getElementById('settings-modal');

// Segmented control with a sliding indicator
function buildSegmented(container, options, value, onChange) {
  container.innerHTML = '<span class="seg-indicator"></span>';
  container.classList.add('segmented', 'seg-box');
  for (const opt of options) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `seg-btn${opt.value === value ? ' active' : ''}`;
    b.textContent = opt.label;
    b.addEventListener('click', () => {
      container.querySelectorAll('.seg-btn').forEach(x => x.classList.toggle('active', x === b));
      syncIndicator(container);
      onChange(opt.value);
    });
    container.appendChild(b);
  }
}

function bindSwitch(input, value, onChange) {
  input.checked = value;
  input.onchange = () => onChange(input.checked);
}

function renderAccentChoices() {
  const wrap = document.getElementById('set-accent');
  wrap.innerHTML = '';
  const def = document.createElement('button');
  def.type = 'button';
  def.className = `accent-choice accent-default${settings.accent ? '' : ' active'}`;
  def.title = 'Theme default';
  def.addEventListener('click', () => { updateSetting(s => { s.accent = null; }); renderAccentChoices(); });
  wrap.appendChild(def);
  for (const hex of ACCENT_PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `accent-choice${settings.accent === hex ? ' active' : ''}`;
    b.style.setProperty('--c', hex);
    b.title = hex;
    b.addEventListener('click', () => { updateSetting(s => { s.accent = hex; }); renderAccentChoices(); });
    wrap.appendChild(b);
  }
  const custom = document.createElement('label');
  const isCustom = settings.accent && !ACCENT_PRESETS.includes(settings.accent);
  custom.className = `accent-choice accent-custom${isCustom ? ' active' : ''}`;
  custom.title = 'Pick any colour';
  if (isCustom) custom.style.setProperty('--c', settings.accent);
  const input = document.createElement('input');
  input.type = 'color';
  input.value = settings.accent || '#7c8cff';
  input.addEventListener('input', () => { updateSetting(s => { s.accent = input.value; }); custom.style.setProperty('--c', input.value); });
  input.addEventListener('change', renderAccentChoices);
  custom.appendChild(input);
  wrap.appendChild(custom);
}

function renderHighlightColors() {
  const wrap = document.getElementById('set-hl-colors');
  wrap.innerHTML = '';
  for (const key of Object.keys(settings.highlightColors)) {
    const label = document.createElement('label');
    label.className = 'hl-color';
    label.title = 'Click to change this colour';
    label.style.setProperty('--c', settings.highlightColors[key]);
    const input = document.createElement('input');
    input.type = 'color';
    input.value = settings.highlightColors[key];
    input.addEventListener('input', () => {
      label.style.setProperty('--c', input.value);
      updateSetting(s => { s.highlightColors[key] = input.value; });
      updateHighlightPreview();
    });
    label.appendChild(input);
    wrap.appendChild(label);
  }
  const opacity = document.getElementById('set-hl-opacity');
  opacity.value = String(settings.highlightOpacity);
  opacity.oninput = () => {
    updateSetting(s => { s.highlightOpacity = Number(opacity.value); });
    updateHighlightPreview();
  };
  updateHighlightPreview();
}

function updateHighlightPreview() {
  const prev = document.getElementById('set-hl-preview');
  prev.innerHTML = '';
  const words = ['Le théorème', 'de Pythagore', 'est une', 'relation'];
  Object.keys(settings.highlightColors).forEach((key, i) => {
    const span = document.createElement('span');
    span.textContent = words[i];
    span.style.background = HIGHLIGHT_COLORS[key].css;
    prev.appendChild(span);
    prev.append(' ');
  });
}

function renderToolbarList() {
  const list = document.getElementById('set-toolbar');
  list.innerHTML = '';
  for (const t of settings.toolbar) {
    const meta = TOOLBAR_ITEMS.find(i => i.id === t.id);
    const row = document.createElement('div');
    row.className = 'tb-row';
    row.dataset.id = t.id;
    row.draggable = true;
    row.innerHTML = `
      <span class="tb-grip" title="Drag to reorder"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></span>
      <span class="tb-label"></span>
      <label class="switch" title="Show in the toolbar"><input type="checkbox" /><span></span></label>
    `;
    row.querySelector('.tb-label').textContent = meta.label;
    const cb = row.querySelector('input');
    cb.checked = t.visible;
    row.classList.toggle('off', !t.visible);
    cb.addEventListener('change', () => {
      row.classList.toggle('off', !cb.checked);
      updateSetting(s => { s.toolbar.find(x => x.id === t.id).visible = cb.checked; });
    });
    list.appendChild(row);
  }
}

// Drag-to-reorder for the toolbar list, with rows sliding out of the way (FLIP)
(function setupToolbarSorting() {
  const list = document.getElementById('set-toolbar');
  let dragging = null;
  list.addEventListener('dragstart', (e) => {
    dragging = e.target.closest('.tb-row');
    if (!dragging) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragging.dataset.id);
    requestAnimationFrame(() => dragging && dragging.classList.add('sorting'));
  });
  list.addEventListener('dragover', (e) => {
    if (!dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const over = e.target.closest('.tb-row');
    if (!over || over === dragging) return;
    const r = over.getBoundingClientRect();
    const after = e.clientY > r.top + r.height / 2;
    const ref = after ? over.nextSibling : over;
    if (ref === dragging || dragging.nextSibling === ref) return;
    const before = flipRecord(list.querySelectorAll('.tb-row'));
    list.insertBefore(dragging, ref);
    flipPlay(before, 180);
  });
  list.addEventListener('drop', (e) => e.preventDefault());
  list.addEventListener('dragend', () => {
    if (!dragging) return;
    dragging.classList.remove('sorting');
    dragging = null;
    const order = [...list.querySelectorAll('.tb-row')].map(r => r.dataset.id);
    updateSetting(s => { s.toolbar.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)); });
  });
})();

function renderSettingsForm() {
  buildSegmented(document.getElementById('set-theme'),
    [{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }],
    state.theme, (v) => applyTheme(v));
  renderAccentChoices();
  bindSwitch(document.getElementById('set-animations'), settings.animations, (v) => updateSetting(s => { s.animations = v; }));
  renderHighlightColors();
  renderToolbarList();
  buildSegmented(document.getElementById('set-labels'),
    [{ value: 'auto', label: 'Auto' }, { value: 'always', label: 'Always' }, { value: 'never', label: 'Icons only' }],
    settings.buttonLabels, (v) => updateSetting(s => { s.buttonLabels = v; }));
  buildSegmented(document.getElementById('set-zoom'),
    [{ value: 'fit-width', label: 'Fit width' }, { value: '1', label: '100%' }, { value: '1.25', label: '125%' }, { value: '1.5', label: '150%' }],
    settings.defaultZoom, (v) => updateSetting(s => { s.defaultZoom = v; }));
  buildSegmented(document.getElementById('set-open'),
    [{ value: 'new-tab', label: 'In a new tab' }, { value: 'current-tab', label: 'In the current tab' }],
    settings.openFilesIn, (v) => updateSetting(s => { s.openFilesIn = v; }));
  bindSwitch(document.getElementById('set-night'), state.nightPages, (v) => applyNightPages(v));
  bindSwitch(document.getElementById('set-autoupdate'), settings.autoUpdate, (v) => updateSetting(s => { s.autoUpdate = v; }));
  renderUpdateStatus();
}

function openSettings() {
  renderSettingsForm();
  openModal(settingsModal);
  requestAnimationFrame(() => settingsModal.querySelectorAll('.seg-box').forEach(c => syncIndicator(c, true)));
  document.getElementById('btn-settings-done').focus();
}

function closeSettings() {
  return closeModal(settingsModal);
}

document.getElementById('btn-settings').addEventListener('click', openSettings);
document.getElementById('btn-settings-done').addEventListener('click', closeSettings);
document.getElementById('btn-settings-reset').addEventListener('click', () => {
  if (!confirm('Reset all settings (colours, toolbar, labels, reading options) to their defaults?')) return;
  settings = structuredClone(DEFAULT_SETTINGS);
  applySettings();
  saveSettingsSoon();
  renderSettingsForm();
  requestAnimationFrame(() => settingsModal.querySelectorAll('.seg-box').forEach(c => syncIndicator(c, true)));
});
document.getElementById('btn-toolbar-reset').addEventListener('click', () => {
  updateSetting(s => { s.toolbar = structuredClone(DEFAULT_SETTINGS.toolbar); });
  renderToolbarList();
  // rows are new elements: let them cascade in
  document.querySelectorAll('#set-toolbar .tb-row').forEach((r, i) => {
    r.style.animationDelay = `${i * 18}ms`;
    r.classList.add('anim-row-in');
  });
});
settingsModal.addEventListener('mousedown', (e) => { if (e.target === settingsModal) closeSettings(); });
