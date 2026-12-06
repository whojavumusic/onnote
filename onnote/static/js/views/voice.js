// Voice: who is singing, their range, and a range test.

import { api, prefs } from '../api.js';
import { clear, h, icon, svg, toast } from '../dom.js';
import { Mic } from '../mic.js';
import { midiName } from '../theory.js';

const LO = 36, HI = 84;  // C2..C6 on the chart

export async function mount(root, app) {
  let { profile, measured } = await api.get('/api/profile');
  let draft = { ...profile };
  let test = null;  // range test in progress

  const page = h('div', { class: 'page' });
  root.append(page);

  function dirty() {
    return ['low', 'high', 'comfort_low', 'comfort_high', 'voice_type'].some((k) => draft[k] !== profile[k]);
  }

  // ---------------------------------------------------------------- chart
  function chart() {
    const rowH = 9, top = 14, left = 40, w = 300;
    const hgt = top * 2 + (HI - LO + 1) * rowH;
    const y = (m) => top + (HI - m) * rowH;              // top edge of a note's row
    const el = svg('svg', { viewBox: `0 0 ${w} ${hgt}`, role: 'img',
      'aria-label': `Range chart. Your range is ${midiName(draft.low)} to ${midiName(draft.high)}, comfortable from ${midiName(draft.comfort_low)} to ${midiName(draft.comfort_high)}.` });
    for (let m = LO; m <= HI; m++) {
      const pc = m % 12;
      if ([1, 3, 6, 8, 10].includes(pc)) el.append(svg('rect', { x: left, y: y(m), width: w - left, height: rowH, fill: 'var(--offkey)' }));
      if (pc === 0) {
        el.append(svg('rect', { x: left - 6, y: y(m) + rowH - 0.5, width: w - left + 6, height: 1, fill: 'var(--line)' }),
          svg('text', { x: left - 10, y: y(m) + rowH - 1, 'text-anchor': 'end', 'font-size': 11, fill: 'var(--ink-2)', 'font-weight': 550 }, midiName(m)));
      }
    }
    const band = (lo, hi, x, width, attrs) => svg('rect', { x, y: y(hi), width, height: (hi - lo + 1) * rowH, rx: 3, ...attrs });
    const typical = app.state.voice_types[draft.voice_type];
    const col = (i) => left + 14 + i * 84;
    el.append(
      band(typical.low, typical.high, col(0), 62, { fill: 'none', stroke: 'var(--ink-3)', 'stroke-dasharray': '3 3' }),
      band(draft.low, draft.high, col(1), 62, { fill: 'var(--line)' }),
      band(draft.comfort_low, draft.comfort_high, col(1), 62, { fill: 'var(--ink)' }),
    );
    if (measured) el.append(band(measured.low, measured.high, col(2) + 1, 60, { fill: 'none', stroke: 'var(--ink)', 'stroke-width': 2 }));
    else el.append(svg('text', { x: col(2) + 31, y: y(60), 'text-anchor': 'middle', 'font-size': 10.5, fill: 'var(--ink-3)' }, 'no takes yet'));
    const heads = [`Typical ${typical.label.toLowerCase()}`, 'Yours', 'Held in practice'];
    heads.forEach((t, i) => el.append(svg('text', { x: col(i) + 31, y: 9, 'text-anchor': 'middle', 'font-size': 10.5, 'font-weight': 600, fill: 'var(--ink-2)' }, t)));
    return el;
  }

  // ---------------------------------------------------------------- form
  function stepper(label, keyName, min, max) {
    const set = (v) => {
      draft[keyName] = Math.max(min(), Math.min(max(), v));
      draft.comfort_low = Math.max(draft.low, Math.min(draft.comfort_low, draft.high));
      draft.comfort_high = Math.max(draft.comfort_low, Math.min(draft.comfort_high, draft.high));
      render();
    };
    return [
      h('span', {}, label),
      h('div', { class: 'stepper' },
        h('button', { type: 'button', 'aria-label': `${label}: one note lower`, onclick: () => set(draft[keyName] - 1) }, icon('minus')),
        h('output', {}, midiName(draft[keyName])),
        h('button', { type: 'button', 'aria-label': `${label}: one note higher`, onclick: () => set(draft[keyName] + 1) }, icon('plus'))),
    ];
  }

  async function save(source) {
    try {
      ({ profile, measured } = await api.put('/api/profile', { ...draft, source }));
      draft = { ...profile };
      await app.refreshState();
      await app.refreshSongs();
      toast('Range saved. Song fits are updated.');
      render();
    } catch (err) { toast(err.message); }
  }

  // ---------------------------------------------------------------- range test
  async function startTest() {
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    const mic = new Mic(ctx);
    test = { ctx, mic, low: null, high: null, now: null, run: [], error: '' };
    mic.onPitch = ({ midi }) => {
      test.now = midi;
      // a note counts once it has been held within half a semitone for 0.6 s
      if (midi === null || (test.run.length && Math.abs(midi - test.run[0]) > 0.5)) test.run = [];
      if (midi !== null) test.run.push(midi);
      if (test.run.length >= 28) {
        const held = Math.round(test.run.reduce((a, b) => a + b, 0) / test.run.length);
        test.low = test.low === null ? held : Math.min(test.low, held);
        test.high = test.high === null ? held : Math.max(test.high, held);
      }
      paintTest();
    };
    try {
      await ctx.resume();
      await mic.start(prefs.micId);
    } catch (err) { test.error = err.message; }
    render();
  }

  function stopTest() {
    test?.mic.stop();
    test?.ctx.close().catch(() => {});
    test = null;
  }

  let testNote, testLow, testHigh, useBtn;
  function paintTest() {
    if (!test || !testNote) return;
    testNote.textContent = test.now === null ? '–' : midiName(test.now);
    testNote.classList.toggle('silent', test.now === null);
    testLow.textContent = test.low === null ? '–' : midiName(test.low);
    testHigh.textContent = test.high === null ? '–' : midiName(test.high);
    useBtn.disabled = test.low === null || test.high - test.low < 5;
  }

  function testPanel() {
    if (!test) {
      return h('div', { class: 'panel test' },
        h('h2', {}, 'Range test'),
        h('p', { class: 'muted', style: { maxWidth: '62ch' } }, 'Sing down to the lowest note you can hold comfortably, then up to the highest. Hold each for a second. It takes under a minute.'),
        h('div', {}, h('button', { class: 'btn', type: 'button', onclick: startTest }, icon('mic'), 'Start the range test')));
    }
    if (test.error) {
      return h('div', { class: 'panel test' }, h('h2', {}, 'Range test'),
        h('div', { class: 'notice' }, icon('warn'), h('p', {}, test.error)),
        h('div', {}, h('button', { class: 'btn', type: 'button', onclick: () => { stopTest(); render(); } }, 'Close')));
    }
    testNote = h('div', { class: 'now-note silent' }, '–');
    testLow = h('dd', {}, '–');
    testHigh = h('dd', {}, '–');
    useBtn = h('button', { class: 'btn primary', type: 'button', disabled: true, onclick: () => {
      draft.low = test.low;
      draft.high = test.high;
      // comfortable: leave out the bottom two and top three semitones
      draft.comfort_low = Math.min(test.low + 2, test.high);
      draft.comfort_high = Math.max(draft.comfort_low, test.high - 3);
      draft.voice_type = undefined;
      stopTest();
      save('range test');
    } }, 'Use this range');
    const panel = h('div', { class: 'panel test' },
      h('h2', {}, 'Listening'),
      h('p', { class: 'muted' }, 'Slide down to your lowest comfortable note and hold it. Then up to your highest and hold it.'),
      h('div', { class: 'test-live' }, testNote,
        h('dl', { class: 'kv' }, h('dt', {}, 'Lowest held'), testLow, h('dt', {}, 'Highest held'), testHigh)),
      h('div', { class: 'row-form' }, useBtn, h('button', { class: 'btn quiet', type: 'button', onclick: () => { stopTest(); render(); } }, 'Cancel')));
    paintTest();
    return panel;
  }

  // ---------------------------------------------------------------- singers
  function singersPanel() {
    const name = h('input', { type: 'text', placeholder: 'Name', 'aria-label': 'Name of the new singer', maxlength: 40 });
    const type = h('select', { 'aria-label': 'Voice type of the new singer' },
      Object.entries(app.state.voice_types).map(([k, v]) => h('option', { value: k, selected: k === 'tenor' }, v.label)));
    const switchTo = async (pid) => {
      try { stopTest(); await api.post(`/api/profiles/${pid}/activate`); await reload(); } catch (err) { toast(err.message); }
    };
    return h('div', {},
      h('ul', { class: 'panel singers' }, app.state.profiles.map((p) => {
        const active = p.id === profile.id;
        return h('li', { class: active ? 'active' : '' },
          h('span', {}, h('b', { style: { fontWeight: 600 } }, p.name), h('span', { class: 'muted small' }, `  ${app.state.voice_types[p.voice_type].label}, ${midiName(p.low)} – ${midiName(p.high)}`)),
          active ? h('span', { class: 'chip' }, 'Singing now') : h('button', { class: 'btn small', type: 'button', onclick: () => switchTo(p.id) }, 'Switch'),
          app.state.profiles.length > 1 && h('button', { class: 'btn small quiet', type: 'button', 'aria-label': `Remove ${p.name}`, onclick: async () => {
            if (!confirm(`Remove ${p.name} and their practice history?`)) return;
            try { await api.del(`/api/profiles/${p.id}`); await reload(); } catch (err) { toast(err.message); }
          } }, 'Remove'));
      })),
      h('form', { class: 'row-form', style: { marginTop: '12px' }, onsubmit: async (e) => {
        e.preventDefault();
        if (!name.value.trim()) return name.focus();
        try { stopTest(); await api.post('/api/profiles', { name: name.value, voice_type: type.value }); await reload(); toast(`${name.value.trim()} added and now singing.`); } catch (err) { toast(err.message); }
      } }, name, type, h('button', { class: 'btn', type: 'submit' }, icon('plus'), 'Add a singer')));
  }

  async function reload() {
    await app.refreshState();
    await app.refreshSongs();
    ({ profile, measured } = await api.get('/api/profile'));
    draft = { ...profile };
    render();
  }

  // ---------------------------------------------------------------- render
  function render() {
    const nameInput = h('input', { type: 'text', value: profile.name, maxlength: 40, 'aria-label': 'Singer name',
      onchange: async () => { try { await api.put('/api/profile', { ...profile, name: nameInput.value, source: profile.source }); await reload(); } catch (err) { toast(err.message); } } });
    const typeSelect = h('select', { 'aria-label': 'Voice type', onchange: () => { draft.voice_type = typeSelect.value; render(); } },
      Object.entries(app.state.voice_types).map(([k, v]) => h('option', { value: k, selected: k === draft.voice_type }, v.label)));
    const typical = app.state.voice_types[draft.voice_type];
    const offers = [];
    if (['low', 'high', 'comfort_low', 'comfort_high'].some((k) => draft[k] !== typical[k])) {
      offers.push(h('button', { class: 'btn small', type: 'button', onclick: () => { Object.assign(draft, { low: typical.low, high: typical.high, comfort_low: typical.comfort_low, comfort_high: typical.comfort_high }); render(); } }, `Use the typical ${typical.label.toLowerCase()} range`));
    }
    if (measured && (measured.low < draft.low || measured.high > draft.high)) {
      offers.push(h('button', { class: 'btn small', type: 'button', onclick: () => { draft.low = Math.min(draft.low, measured.low); draft.high = Math.max(draft.high, measured.high); render(); } }, 'Widen to what I held in practice'));
    }
    clear(page).append(
      h('div', { class: 'page-head' }, h('h1', {}, `${profile.name === 'Me' ? 'Your' : `${profile.name}'s`} voice`)),
      h('div', { class: 'voice-grid' },
        h('div', { class: 'panel ladder' }, chart()),
        h('div', { style: { display: 'grid', gap: '20px' } },
          h('div', { class: 'panel', style: { padding: '20px' } },
            h('div', { class: 'range-form' },
              h('span', {}, 'Name'), nameInput,
              h('span', {}, 'Voice type'), typeSelect,
              ...stepper('Lowest note', 'low', () => 28, () => draft.high - 5),
              ...stepper('Comfortable from', 'comfort_low', () => draft.low, () => draft.comfort_high),
              ...stepper('Comfortable to', 'comfort_high', () => draft.comfort_low, () => draft.high),
              ...stepper('Highest note', 'high', () => draft.low + 5, () => 91),
              h('div', { class: 'full row-form', style: { marginTop: '6px' } },
                h('button', { class: 'btn primary', type: 'button', disabled: !dirty(), onclick: () => save('set by hand') }, 'Save range'),
                dirty() && h('button', { class: 'btn quiet', type: 'button', onclick: () => { draft = { ...profile }; render(); } }, 'Undo changes'),
                ...offers),
              h('p', { class: 'full small muted' }, `Songs are matched against the comfortable part. ${profile.source ? `Current range: ${profile.source}.` : ''}`))),
          testPanel())),
      h('section', { class: 'section' },
        h('h2', {}, 'Singers on this computer'),
        h('p', {}, 'Everyone shares the song library. Range, scores and practice history are kept per singer.'),
        singersPanel()));
  }

  render();
  return () => stopTest();
}
