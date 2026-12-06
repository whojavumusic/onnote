// Library: every song, how far its analysis has got, and how it fits the singer.

import { api } from '../api.js';
import { clear, h, icon, toast } from '../dom.js';
import { cover, fitCell, menu, rangeStrip, rangeText } from '../widgets.js';

const AUDIO_TYPES = 'audio/*,.mp3,.m4a,.flac,.wav,.aiff,.aif,.ogg,.opus';

const STAGE = {
  queued: 'Waiting',
  decoding: 'Reading the file',
  separating: 'Separating the voice',
  melody: 'Writing out the melody',
  finishing: 'Finding the key and range',
};

export function mount(root, app) {
  let sort = 'recent';

  const fileInput = h('input', { type: 'file', multiple: true, hidden: true,
    accept: AUDIO_TYPES,
    onchange: () => { app.addFiles(fileInput.files); fileInput.value = ''; } });
  const folderInput = h('input', { type: 'text', placeholder: 'Full path of a folder, for example /Users/you/Music or C:\\Users\\you\\Music', 'aria-label': 'Folder path', spellcheck: 'false' });
  const folderForm = h('form', { class: 'panel row-form', hidden: true, style: { padding: '12px 14px', marginBottom: '16px' },
    onsubmit: async (e) => {
      e.preventDefault();
      if (!folderInput.value.trim()) return;
      toast('Looking through that folder…', 60000);
      try {
        const r = await api.post('/api/songs/import-folder', { path: folderInput.value.trim() });
        toast(`${r.added.length} added, ${r.skipped.length} already in the library${r.failed.length ? `, ${r.failed.length} could not be read` : ''}.`);
        folderForm.hidden = true;
        await app.refreshSongs();
      } catch (err) { toast(err.message); }
    } },
    h('label', { for: 'folder-path', class: 'small muted', style: { flex: '1 1 100%' } },
      'Every audio file in this folder and its subfolders is added (up to 200). The files stay where they are.'),
    folderInput, h('button', { class: 'btn primary', type: 'submit' }, 'Add folder'),
    h('button', { class: 'btn quiet', type: 'button', onclick: () => { folderForm.hidden = true; } }, 'Cancel'));
  folderInput.id = 'folder-path';

  const sortSelect = h('select', { 'aria-label': 'Sort songs', onchange: () => { sort = sortSelect.value; render(app.songs); } },
    h('option', { value: 'recent' }, 'Recently added'),
    h('option', { value: 'fit' }, 'Best fit for my voice'),
    h('option', { value: 'title' }, 'Title'));
  const body = h('div', { class: 'bleed' });

  root.append(h('div', { class: 'page wide' },
    h('div', { class: 'page-head' },
      h('h1', {}, 'Library'),
      sortSelect,
      h('button', { class: 'btn', type: 'button', onclick: () => { folderForm.hidden = !folderForm.hidden; if (!folderForm.hidden) folderInput.focus(); } }, icon('folder'), 'Add a folder'),
      h('button', { class: 'btn primary', type: 'button', onclick: () => fileInput.click() }, icon('plus'), 'Add songs'),
      fileInput),
    folderForm, body));

  function sorted(songs) {
    const list = [...songs];
    if (sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title));
    if (sort === 'fit') list.sort((a, b) => (b.fit?.best.score ?? -1) - (a.fit?.best.score ?? -1));
    return list;
  }

  function render(songs) {
    clear(body);
    sortSelect.hidden = songs.length < 2;
    if (!songs.length) {
      body.append(h('div', { class: 'panel empty' },
        h('h2', {}, 'Add a recording of a song you want to sing'),
        h('ol', {},
          h('li', {}, h('strong', {}, 'Add an audio file.'), ' MP3, M4A, FLAC or WAV. Drag it onto this window or use Add songs.'),
          h('li', {}, h('strong', {}, 'Wait about a minute.'), ' OnNote separates the voice from the band, writes out the melody, and finds the key and range.'),
          h('li', {}, h('strong', {}, 'Sing it.'), ' The melody scrolls past as notes and your voice is drawn on top.')),
        h('p', { class: 'muted' }, 'Use recordings you own: a song with a clear lead vocal works best.'),
        h('div', {}, h('button', { class: 'btn primary', type: 'button', onclick: () => fileInput.click() }, icon('plus'), 'Add songs'))));
      return;
    }
    const profile = app.state.profile;
    const rows = sorted(songs).map((s) => row(s, profile));
    body.append(h('table', { class: 'songs' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, 'Song'), h('th', { scope: 'col' }, 'Key'),
        h('th', { scope: 'col' }, 'Range, against yours'), h('th', { scope: 'col' }, 'Fit'),
        h('th', { scope: 'col', style: { textAlign: 'right' } }, 'Best'), h('th', { scope: 'col' }, h('span', { class: 'skip' }, 'Actions')))),
      h('tbody', {}, rows)));
  }

  function songCell(s) {
    return h('div', { class: 'song-cell' }, cover(s),
      h('div', {}, h('div', { class: 't' }, s.title), h('div', { class: 'a' }, s.artist || 'Unknown artist')));
  }

  function row(s, profile) {
    const items = [
      { label: 'Download the melody (MIDI)', href: `/api/songs/${s.id}/midi`, download: '' },
      { label: 'Rename', onClick: () => rename(s) },
      { label: 'Analyse again', onClick: () => act(() => api.post(`/api/songs/${s.id}/reanalyze`)) },
      { label: 'Remove from the library', onClick: () => { if (confirm(`Remove “${s.title}” from the library? The original file is not deleted.`)) act(() => api.del(`/api/songs/${s.id}`)); } },
    ];
    if (s.status === 'error') {
      return h('tr', {},
        h('td', {}, songCell(s)),
        h('td', { colspan: 4 }, h('span', {}, 'Could not be analysed. ', h('span', { class: 'muted' }, s.error || ''))),
        h('td', { class: 'actions' },
          h('button', { class: 'btn small', type: 'button', onclick: () => act(() => api.post(`/api/songs/${s.id}/reanalyze`)) }, 'Try again'),
          menu(`More for ${s.title}`, items.slice(3))));
    }
    if (s.status !== 'done') {
      const pct = Math.round(100 * (s.progress ?? 0));
      return h('tr', {},
        h('td', {}, songCell(s)),
        h('td', { colspan: 4 },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
            h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': pct, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': `Analysing ${s.title}` }, h('i', { style: { width: `${pct}%` } })),
            h('span', { class: 'muted' }, `${STAGE[s.status] || s.status}${s.status === 'queued' ? '' : `, ${pct}%`}`))),
        h('td', { class: 'actions' }, menu(`More for ${s.title}`, items.slice(3))));
    }
    const a = s.analysis;
    if (!a.has_melody) {
      return h('tr', {},
        h('td', {}, songCell(s)),
        h('td', {}, a.key.name),
        h('td', { colspan: 3, class: 'muted' }, 'No sung melody was found in this recording.'),
        h('td', { class: 'actions' }, menu(`More for ${s.title}`, items.slice(1))));
    }
    const go = () => { location.hash = `#/practice/${s.id}`; };
    return h('tr', { class: 'ready', onclick: go },
      h('td', {}, songCell(s)),
      h('td', {}, a.key.name),
      h('td', {}, h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
        rangeStrip(a.range, profile), h('span', { class: 'small muted nowrap' }, rangeText(a.range)))),
      h('td', {}, fitCell(s.fit)),
      h('td', { class: 'num' }, s.practice ? `${Math.round(s.practice.best)}%` : h('span', { class: 'muted', title: 'Not practised yet' }, '–')),
      h('td', { class: 'actions' },
        h('a', { class: 'btn small primary', href: `#/practice/${s.id}`, onclick: (e) => e.stopPropagation() }, 'Sing'),
        menu(`More for ${s.title}`, items)));
  }

  /** Title and artist are what lyrics are looked up by, so a song named after its file can be put right. */
  function rename(s) {
    const title = h('input', { type: 'text', id: 'rn-title', value: s.title, required: true, maxlength: '200' });
    const artist = h('input', { type: 'text', id: 'rn-artist', value: s.artist || '', maxlength: '200' });
    const dlg = h('dialog', { class: 'dialog', 'aria-labelledby': 'rn-head' },
      h('form', { onsubmit: async (e) => {
        e.preventDefault();
        try {
          await api.patch(`/api/songs/${s.id}`, { title: title.value.trim(), artist: artist.value.trim() });
          dlg.close();
          await app.refreshSongs();
        } catch (err) { toast(err.message); }
      } },
        h('h2', { id: 'rn-head' }, 'Rename this song'),
        h('p', { class: 'muted' }, 'Lyrics are found by the title and artist, so use the names the song is released under.'),
        h('label', { class: 'field', for: 'rn-title' }, h('span', {}, 'Title'), title),
        h('label', { class: 'field', for: 'rn-artist' }, h('span', {}, 'Artist'), artist),
        h('div', { class: 'dialog-actions' },
          h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
          h('button', { class: 'btn primary', type: 'submit' }, 'Save'))));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal();
    title.select();
  }

  async function act(fn) {
    try { await fn(); await app.refreshSongs(); } catch (err) { toast(err.message); }
  }

  app.onSongs = render;
  render(app.songs);
  app.refreshSongs().catch(() => {});
}
