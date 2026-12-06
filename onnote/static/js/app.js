// App shell: routing, the singer switcher, adding songs, and keeping the song list fresh.

import { api, prefs } from './api.js';
import { clear, h, toast } from './dom.js';
import { midiName } from './theory.js';

const VIEWS = {
  library: () => import('./views/library.js'),
  practice: () => import('./views/practice.js'),
  voice: () => import('./views/voice.js'),
  discover: () => import('./views/discover.js'),
  settings: () => import('./views/settings.js'),
};
const ACTIVE = new Set(['queued', 'decoding', 'separating', 'melody', 'finishing']);

export const app = {
  state: null,
  songs: [],
  onSongs: null,       // set by the screen that wants live song updates
  lastPracticed: null,

  async refreshState() {
    this.state = await api.get('/api/state');
    renderSinger();
    return this.state;
  },

  async refreshSongs() {
    this.songs = await api.get('/api/songs');
    this.onSongs?.(this.songs);
    schedulePoll();
    return this.songs;
  },

  /** Upload audio files and queue them for analysis. */
  async addFiles(fileList) {
    const files = [...fileList].filter((f) => f.size > 0);
    if (!files.length) return;
    toast(files.length === 1 ? `Adding ${files[0].name}…` : `Adding ${files.length} files…`, 60000);
    try {
      const r = await api.upload(files);
      const parts = [];
      if (r.added.length) parts.push(`${r.added.length} added`);
      if (r.skipped.length) parts.push(`${r.skipped.length} already in the library`);
      if (r.failed.length) parts.push(`${r.failed.length} could not be read (${r.failed[0].error})`);
      toast(parts.join(', ') + '.');
      await this.refreshSongs();
      if (currentName() !== 'library') location.hash = '#/library';
    } catch (err) {
      toast(err.message);
    }
  },

  rangeLabel(p) {
    return `${midiName(p.low)} – ${midiName(p.high)}`;
  },
};

let pollTimer;
function schedulePoll() {
  clearTimeout(pollTimer);
  if (app.songs.some((s) => ACTIVE.has(s.status))) {
    pollTimer = setTimeout(() => app.refreshSongs().catch(() => schedulePoll()), 1400);
  }
}

function renderSinger() {
  const select = document.getElementById('singer-select');
  clear(select);
  for (const p of app.state.profiles) {
    select.append(h('option', { value: p.id, selected: p.id === app.state.profile.id }, p.name));
  }
  const p = app.state.profile;
  const type = app.state.voice_types[p.voice_type]?.label || '';
  document.getElementById('singer-range').textContent = `${type}, ${app.rangeLabel(p)}`;
}

document.getElementById('singer-select').addEventListener('change', async (e) => {
  try {
    await api.post(`/api/profiles/${e.target.value}/activate`);
    await app.refreshState();
    await app.refreshSongs();
    route();  // every screen depends on who is singing
  } catch (err) {
    toast(err.message);
  }
});

// ------------------------------------------------------------ routing

let unmount = null;
let routeToken = 0;

function currentName() {
  return (location.hash.replace(/^#\/?/, '').split('?')[0].split('/')[0]) || 'library';
}

async function route() {
  const token = ++routeToken;
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [name = 'library', ...params] = path.split('/').filter(Boolean);
  const view = VIEWS[name] ? name : 'library';

  try { unmount?.(); } catch { /* the screen is going away anyway */ }
  unmount = null;
  app.onSongs = null;
  for (const a of document.querySelectorAll('[data-nav]')) {
    if (a.dataset.nav === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  const root = clear(document.getElementById('view'));
  try {
    const mod = await VIEWS[view]();
    if (token !== routeToken) return;
    const cleanup = await mod.mount(root, app, params, new URLSearchParams(query));
    if (token !== routeToken) { cleanup?.(); return; }
    unmount = cleanup || null;
  } catch (err) {
    if (token !== routeToken) return;
    clear(root).append(h('div', { class: 'page' }, h('div', { class: 'notice' }, h('p', {}, err.message))));
  }
  document.title = `${view[0].toUpperCase()}${view.slice(1)} · OnNote`;
}

window.addEventListener('hashchange', route);

// ------------------------------------------------------------ drag and drop

const drop = document.getElementById('drop');
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; drop.hidden = false; e.preventDefault(); } });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; drop.hidden = true; } });
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  drop.hidden = true;
  app.addFiles(e.dataTransfer.files);
});

// ------------------------------------------------------------ start

(async function start() {
  prefs.load();
  try {
    await app.refreshState();
    await app.refreshSongs();
  } catch (err) {
    clear(document.getElementById('view')).append(h('div', { class: 'page' }, h('div', { class: 'notice' }, h('p', {}, err.message))));
    return;
  }
  if (!location.hash) history.replaceState(null, '', '#/library');
  route();
})();
