// Pieces shared by several screens.

import { h, icon, svg } from './dom.js';
import { describeShift, midiName, splitShift } from './theory.js';

export function cover(song, cls = 'cover') {
  const src = song.has_cover ? `/api/songs/${song.id}/cover` : song.image;
  if (src) return h('img', { class: cls, src, alt: '', loading: 'lazy' });
  return h('div', { class: cls }, icon('note'));
}

const AXIS_LO = 36, AXIS_HI = 84;  // C2..C6

/**
 * A song's range against the singer's, on one shared pitch axis.
 * Thin line: lowest to highest note. Thick bar: where most of the song sits.
 * Shaded band behind: the singer's comfortable range, lighter for the full range.
 */
export function rangeStrip(range, profile, shift = 0, width = 180) {
  const hgt = 26, x = (m) => 1 + ((Math.max(AXIS_LO, Math.min(AXIS_HI, m)) - AXIS_LO) / (AXIS_HI - AXIS_LO)) * (width - 2);
  const el = svg('svg', { class: 'strip', width, height: hgt, viewBox: `0 0 ${width} ${hgt}`, role: 'img',
    'aria-label': `Song range ${midiName(range.low + shift)} to ${midiName(range.high + shift)}; your range ${midiName(profile.low)} to ${midiName(profile.high)}` });
  el.append(
    svg('rect', { x: x(profile.low), y: 3, width: x(profile.high) - x(profile.low), height: hgt - 6, rx: 3, fill: 'var(--line-2)' }),
    svg('rect', { x: x(profile.comfort_low), y: 3, width: x(profile.comfort_high) - x(profile.comfort_low), height: hgt - 6, rx: 3, fill: 'var(--line)' }),
    svg('rect', { x: x(range.low + shift), y: hgt / 2 - 1, width: Math.max(2, x(range.high + shift) - x(range.low + shift)), height: 2, fill: 'var(--ink)' }),
    svg('rect', { x: x(range.low + shift) - 1, y: hgt / 2 - 5, width: 2, height: 10, fill: 'var(--ink)' }),
    svg('rect', { x: x(range.high + shift) - 1, y: hgt / 2 - 5, width: 2, height: 10, fill: 'var(--ink)' }),
    svg('rect', { x: x(range.tess_low + shift), y: hgt / 2 - 4, width: Math.max(3, x(range.tess_high + shift) - x(range.tess_low + shift)), height: 8, rx: 2, fill: 'var(--ink)' }),
  );
  return el;
}

export function rangeText(range, shift = 0) {
  return `${midiName(range.low + shift)} – ${midiName(range.high + shift)}`;
}

const FIT_WORDS = { 'great fit': 'Great fit', 'good fit': 'Good fit', 'a stretch': 'A stretch', 'out of range': 'Out of range' };

/** "Good fit" plus, when another key is better, how to get there. */
export function fitCell(fit) {
  if (!fit) return h('span', { class: 'muted' }, '–');
  const o = fit.original, b = fit.best;
  const el = h('div', { class: 'fit' }, FIT_WORDS[o.label] || o.label);
  if (b.shift !== 0) el.append(h('small', {}, `${FIT_WORDS[b.label]} ${howToSing(b.shift)}`));
  return el;
}

/** "3 semitones down, sung an octave lower" for a total shift in semitones. */
export function howToSing(shift) {
  return describeShift(splitShift(shift).semis, 0);  // the octave is the singer's choice
}

/** Comfortable / stretch / out of range as one stacked bar. */
export function fitBar(f) {
  const pct = (v) => `${Math.round(v * 100)}%`;
  return h('div', { class: 'fitbar', role: 'img',
    'aria-label': `${pct(f.comfortable)} comfortable, ${pct(f.stretch)} a stretch, ${pct(f.out)} out of range` },
    h('i', { class: 'c', style: { width: pct(f.comfortable) } }),
    h('i', { class: 's', style: { width: pct(f.stretch) } }),
    h('i', { class: 'o', style: { width: pct(f.out) } }),
  );
}

export function fitLegend() {
  const sw = (cls) => h('span', { class: 'fitbar' }, h('i', { class: cls, style: { width: '100%' } }));
  return h('p', { class: 'legend' },
    h('span', {}, sw('c'), 'in your comfortable range'),
    h('span', {}, sw('s'), 'a stretch'),
    h('span', {}, sw('o'), 'out of range'),
  );
}

/** A "..." button with a small menu. items: [{ label, onClick } | { label, href }] */
export function menu(label, items) {
  const list = h('div', { class: 'menu-list', hidden: true, role: 'menu' });
  const btn = h('button', { class: 'btn quiet icon-only', type: 'button', 'aria-label': label, 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, icon('more'));
  const close = () => { list.hidden = true; btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', onDoc, true); document.removeEventListener('keydown', onKey, true); };
  const onDoc = (e) => { if (!wrap.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') { close(); btn.focus(); } };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!list.hidden) return close();
    list.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('click', onDoc, true);
    document.addEventListener('keydown', onKey, true);
    list.querySelector('button, a')?.focus();
  });
  for (const item of items.filter(Boolean)) {
    const el = item.href
      ? h('a', { href: item.href, role: 'menuitem', download: item.download }, item.label)
      : h('button', { type: 'button', role: 'menuitem', onclick: (e) => { e.stopPropagation(); close(); item.onClick(); } }, item.label);
    list.append(el);
  }
  const wrap = h('div', { class: 'menu', onclick: (e) => e.stopPropagation() }, btn, list);
  return wrap;
}

export function errorPage(message, backHref = '#/library', backLabel = 'Back to the library') {
  return h('div', { class: 'page' },
    h('div', { class: 'notice' }, icon('warn'), h('p', {}, message), h('a', { class: 'btn', href: backHref }, backLabel)));
}
