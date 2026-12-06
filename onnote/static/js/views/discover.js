// Discover: what to sing next, measured from the singer's own recordings.

import { api } from '../api.js';
import { clear, h } from '../dom.js';
import { cover, fitBar, fitLegend, howToSing, rangeStrip, rangeText } from '../widgets.js';

export async function mount(root) {
  const page = h('div', { class: 'page wide' }, h('div', { class: 'page-head' }, h('h1', {}, 'Discover')), h('p', { class: 'muted' }, 'Working out what fits…'));
  root.append(page);
  const data = await api.get('/api/suggestions');
  const profile = data.profile;
  const whose = profile.name === 'Me' ? 'your' : `${profile.name}'s`;

  clear(page).append(h('div', { class: 'page-head' }, h('h1', {}, `Songs for ${whose} voice`)));

  // ---------------------------------------------------------------- measured
  const measured = h('section', { class: 'bleed' });
  if (!data.analysed.length) {
    measured.append(h('div', { class: 'panel empty' },
      h('h2', {}, 'Nothing has been analysed yet'),
      h('p', { class: 'muted' }, 'Add recordings in the Library. Each one is measured against this range, and the ones that sit inside it rise to the top here.'),
      h('div', {}, h('a', { class: 'btn primary', href: '#/library' }, 'Go to the Library'))));
  } else {
    measured.append(
      h('h2', {}, 'Measured from your recordings'),
      h('p', { class: 'muted', style: { marginTop: '4px', marginBottom: '12px', maxWidth: '72ch' } },
        'How much of each melody falls inside the range. When another key fits better, the bar shows the fit in that key.'),
      fitLegend(),
      h('table', { class: 'songs' },
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col' }, 'Song'), h('th', { scope: 'col' }, 'Sing it'),
          h('th', { scope: 'col' }, 'Fit in that key'), h('th', { scope: 'col' }, 'Range in that key'),
          h('th', { scope: 'col', style: { textAlign: 'right' } }, 'Best'), h('th', { scope: 'col' }, h('span', { class: 'skip' }, 'Actions')))),
        h('tbody', {}, data.analysed.map((s) => {
          const b = s.fit.best;
          return h('tr', { class: 'ready', onclick: () => { location.hash = `#/practice/${s.id}`; } },
            h('td', {}, h('div', { class: 'song-cell' }, cover(s),
              h('div', {}, h('div', { class: 't' }, s.title), h('div', { class: 'a' }, `${s.artist || 'Unknown artist'} · ${s.key}`)))),
            h('td', { style: { minWidth: '22ch' } }, b.shift === 0 ? 'In the original key' : (([first, ...rest]) => first.toUpperCase() + rest.join(''))(howToSing(b.shift))),
            h('td', {}, h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, fitBar(b), h('span', { class: 'small muted nowrap' }, `${Math.round(b.comfortable * 100)}% comfortable`))),
            h('td', {}, h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, rangeStrip(s.range, profile, b.shift, 140), h('span', { class: 'small muted nowrap' }, rangeText(s.range, b.shift)))),
            h('td', { class: 'num' }, s.practice ? `${Math.round(s.practice.best)}%` : h('span', { class: 'muted' }, '–')),
            h('td', { class: 'actions' }, h('a', { class: 'btn small primary', href: `#/practice/${s.id}`, onclick: (e) => e.stopPropagation() }, 'Sing')));
        }))));
  }
  page.append(measured);
}
