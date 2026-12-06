// Settings: how takes are judged, the microphone, where data is kept.

import { prefs } from '../api.js';
import { clear, h, slider } from '../dom.js';
import { listMicrophones } from '../mic.js';
import { DEGREE_LABELS } from '../theory.js';

export async function mount(root, app) {
  const page = h('div', { class: 'page' });
  root.append(page);
  await app.refreshState();
  const mics = await listMicrophones().catch(() => []);

  function seg(label, options, current, onPick) {
    const group = h('div', { class: 'seg', role: 'group', 'aria-label': label });
    for (const [value, text] of options) {
      group.append(h('button', { type: 'button', 'aria-pressed': String(value === current), onclick: () => { onPick(value); render(); } }, text));
    }
    return group;
  }

  function judgingSection() {
    const offset = slider({ min: -150, max: 250, step: 10, value: prefs.offsetMs, 'aria-label': 'Timing correction in milliseconds', style: { maxWidth: '280px' } }, (v) => { prefs.set('offsetMs', v); offsetOut.textContent = `${v > 0 ? '+' : ''}${v} ms`; });
    const offsetOut = h('output', { style: { minWidth: '7ch', fontWeight: 600 } }, `${prefs.offsetMs > 0 ? '+' : ''}${prefs.offsetMs} ms`);
    return h('div', { class: 'set' },
      h('h2', {}, 'How takes are judged'),
      h('div', { class: 'row-form' }, h('span', { style: { flex: '0 0 190px' } }, 'Names on the ladder'),
        seg('Names on the ladder', Object.entries(DEGREE_LABELS).map(([k, v]) => [k, v.name]), prefs.labels, (v) => prefs.set('labels', v))),
      h('div', { class: 'row-form' }, h('span', { style: { flex: '0 0 190px' } }, 'How close counts as in tune'),
        seg('How close counts as in tune', [[80, 'Relaxed'], [50, 'Normal'], [25, 'Strict']], prefs.tolCents, (v) => prefs.set('tolCents', v)),
        h('span', { class: 'small muted' }, `Within ${prefs.tolCents} cents (${prefs.tolCents === 50 ? 'half' : prefs.tolCents === 25 ? 'a quarter' : 'four fifths'} of a semitone).`)),
      h('div', { class: 'row-form' }, h('span', { style: { flex: '0 0 190px' } }, 'Timing correction'), offset, offsetOut),
      h('p', { class: 'small muted', style: { maxWidth: '72ch' } }, 'Leave timing at 0 with wired headphones. If your voice line is drawn late against the notes, as it is with Bluetooth headphones, raise it until they line up (Bluetooth is usually +150 to +250 ms).'));
  }

  function micSection() {
    const select = h('select', { id: 'mic', onchange: () => prefs.set('micId', select.value) },
      h('option', { value: '', selected: !prefs.micId }, 'System default'),
      mics.filter((m) => m.id && m.id !== 'default').map((m) => h('option', { value: m.id, selected: m.id === prefs.micId }, m.label)));
    return h('div', { class: 'set' },
      h('h2', {}, 'Microphone'),
      h('div', { class: 'row-form' }, h('label', { for: 'mic', style: { flex: '0 0 190px' } }, 'Use this microphone'), select),
      h('p', { class: 'small muted', style: { maxWidth: '72ch' } }, 'Microphone names appear after the browser has been allowed to use the microphone once. Wear headphones while singing: if the microphone hears the song, it cannot tell your voice from the singer\'s.'));
  }

  function render() {
    clear(page).append(
      h('div', { class: 'page-head' }, h('h1', {}, 'Settings')),
      h('div', { class: 'panel settings' }, judgingSection(), micSection(),
        h('div', { class: 'set' }, h('h2', {}, 'Where things are kept'),
          h('p', {}, 'Songs, stems, ranges and practice history: ', h('code', {}, app.state.data_folder)),
          h('p', { class: 'small muted' }, `OnNote ${app.state.version}. Everything stays on this computer. The only thing sent out is a song's title, artist and length, to look up its lyrics on lrclib.net.`))));
  }
  render();
}
