// Subject colours: each top-level folder of the CNED folder (BLOC 1, Math, …) gets a colour,
// shown as a dot next to the folder in the sidebar and on the tabs of its PDFs.
// Right-click a top-level folder → "Change colour…" to pick another one.

// Colours of the evaluation planner (Tailwind "400" shades)
const SUBJECT_PALETTE = [
  { re: /culture/i, color: '#4ade80' },
  { re: /bloc\s*0*1\b/i, color: '#60a5fa' },
  { re: /bloc\s*0*2\b/i, color: '#fb923c' },
  { re: /bloc\s*0*3\b/i, color: '#f472b6' },
  { re: /physique|physics/i, color: '#facc15' },
  { re: /math/i, color: '#f87171' },
  { re: /anglais|english/i, color: '#c084fc' }
];
const EXTRA_COLORS = ['#2dd4bf', '#38bdf8', '#a3e635', '#e879f9', '#fbbf24', '#818cf8', '#fb7185'];

// { [folderName]: '#rrggbb' } chosen by the user (saved in study.json)
let subjectColors = {};
// Everything kept in study.json: { subjects, bookmarks } (bookmarks.js uses studyData.bookmarks)
let studyData = {};

async function loadSubjectColors() {
  const saved = await window.cnedAPI.loadStudy();
  studyData = saved && typeof saved === 'object' ? saved : {};
  subjectColors = {};
  // study.json of 1.1.0 kept { subjects: { name: { color, mode } } }
  for (const [name, v] of Object.entries(studyData.subjects || {})) {
    const color = typeof v === 'string' ? v : v?.color;
    if (/^#[0-9a-f]{6}$/i.test(color || '')) subjectColors[name] = color;
  }
}

function saveStudyData() {
  studyData.subjects = subjectColors;
  window.cnedAPI.saveStudy(studyData);
}

function saveSubjectColors() {
  saveStudyData();
}

function hashString(s) {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return Math.abs(h);
}

function subjectColor(name) {
  if (subjectColors[name]) return subjectColors[name];
  const match = SUBJECT_PALETTE.find(p => p.re.test(name));
  return match ? match.color : EXTRA_COLORS[hashString(name) % EXTRA_COLORS.length];
}

// Subject (top-level folder name) of a file, or null for files outside a subject folder
function subjectNameForPath(filePath) {
  const root = (state.rootFolder || '').replace(/[\\/]+$/, '');
  if (!root || !filePath) return null;
  const f = filePath.toLowerCase();
  const r = root.toLowerCase();
  if (!f.startsWith(r + '\\') && !f.startsWith(r + '/')) return null;
  const parts = filePath.slice(root.length + 1).split(/[\\/]/);
  return parts.length > 1 ? parts[0] : null;
}

function subjectColorForPath(filePath) {
  const name = subjectNameForPath(filePath);
  return name ? subjectColor(name) : null;
}

function isSubjectFolder(node) {
  return state.treeData.some(n => n.path === node.path);
}

// Folders hidden from the sidebar (right-click a folder → "Hide folder"), kept in study.json
const samePath = (a, b) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

function hiddenFolders() {
  return Array.isArray(studyData.hiddenFolders) ? studyData.hiddenFolders : [];
}

function isFolderHidden(folderPath) {
  return hiddenFolders().some(p => samePath(p, folderPath));
}

function setFolderHidden(folderPath, hidden) {
  const list = hiddenFolders().filter(p => !samePath(p, folderPath));
  if (hidden) list.push(folderPath);
  studyData.hiddenFolders = list;
  saveStudyData();
  renderTree();
}

// The tree without hidden folders (other nodes are kept as they are)
function withoutHiddenFolders(nodes) {
  if (!hiddenFolders().length) return nodes;
  return nodes
    .filter(n => !(n.type === 'folder' && isFolderHidden(n.path)))
    .map(n => (n.type === 'folder' ? { ...n, children: withoutHiddenFolders(n.children || []) } : n));
}

function countHiddenFolders(nodes) {
  let n = 0;
  for (const node of nodes) {
    if (node.type !== 'folder') continue;
    if (isFolderHidden(node.path)) n++;
    else n += countHiddenFolders(node.children || []);
  }
  return n;
}

function pickSubjectColor(name) {
  const input = document.createElement('input');
  input.type = 'color';
  input.value = subjectColor(name);
  input.style.cssText = 'position:fixed;left:-100px;top:-100px;opacity:0';
  document.body.appendChild(input);
  const apply = () => {
    subjectColors[name] = input.value;
    renderTree();
    renderPaneTabs('left');
    renderPaneTabs('right');
  };
  input.addEventListener('input', apply);
  input.addEventListener('change', () => { apply(); saveSubjectColors(); input.remove(); });
  input.click();
}

function resetSubjectColor(name) {
  delete subjectColors[name];
  saveSubjectColors();
  renderTree();
  renderPaneTabs('left');
  renderPaneTabs('right');
}
