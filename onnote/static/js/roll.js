// The practice roll: a sol-fa ladder on the left, the song's notes scrolling
// right to left past a fixed playhead, and the singer's pitch drawn live.
//
// Two layouts. "octave" (the default) folds every note into one octave of twelve
// tall rows, so a semitone is big enough to see how sharp or flat the voice is.
// Which octave a note is in is not shown: a take is about the note. "range"
// gives every semitone of the song's whole range its own row.

import { cssVar } from './dom.js';
import { degreeIndex, degreeLabel, midiName, pitchName } from './theory.js';
import { BIN } from './scoring.js';

const GUTTER = 108;
const HEAD = 0.28;        // playhead position as a fraction of the roll's width
const PX_PER_S = 150;
const FONT = '"Rubik", system-ui, sans-serif';

function mix(hex, amount) {  // colour mixed toward white; amount 0..1 of the colour
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(255 - (255 - c) * amount));
  return `rgb(${ch[0]} ${ch[1]} ${ch[2]})`;
}

export class Roll {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d');
    this.notes = [];
    this.key = null;
    this.labels = 'solfa';
    this.lo = 48;
    this.hi = 72;
    this.trail = [];      // [{ t, m }] the singer's recent pitch in song time
    this.colors = null;
    this.fold = true;     // one octave; false shows the whole range
    this.base = 48;       // folded: the note on the bottom row
    this.tol = 0.5;       // semitones that count as in tune: the height of a folded bar
    this.resize();
  }

  readColors() {
    // line: the outline of an unsung bar; darker than the fill where the fill is too pale on white
    const deg = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ fill: cssVar(`--d${i}`), on: cssVar(`--d${i}-on`), line: cssVar(`--d${i}-line`) || cssVar(`--d${i}`) }));
    this.colors = {
      deg,
      off: { fill: cssVar('--dx'), on: cssVar('--dx-on'), line: cssVar('--ink-3') },
      ink: cssVar('--ink'), ink2: cssVar('--ink-2'), ink3: cssVar('--ink-3'),
      line: cssVar('--line'), line2: cssVar('--line-2'), offkey: cssVar('--offkey'), chart: cssVar('--chart'),
    };
    for (const d of [...deg, this.colors.off]) { d.tint = mix(d.fill, 0.2); d.band = mix(d.fill, 0.28); }
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  setSong(notes, key, labels, { fold = true, tolCents = 50 } = {}) {
    this.notes = notes;
    this.key = key;
    this.labels = labels;
    this.fold = fold;
    this.tol = tolCents / 100;
    this.trail = [];
    if (fold) {
      this.base = foldBase(notes, key);
    } else if (notes.length) {
      let lo = Infinity, hi = -Infinity;
      for (const n of notes) { lo = Math.min(lo, n.p); hi = Math.max(hi, n.p); }
      lo = Math.floor(lo) - 3;
      hi = Math.ceil(hi) + 3;
      const extra = 16 - (hi - lo);  // never fewer than 16 rows, or bars get too fat to read
      if (extra > 0) { lo -= Math.ceil(extra / 2); hi += Math.floor(extra / 2); }
      this.lo = lo;
      this.hi = hi;
    }
  }

  pushLive(t, midi) {
    this.trail.push({ t, m: midi });
    if (this.trail.length > 400) this.trail.splice(0, 100);
  }

  clearLive() { this.trail = []; }

  /** Folded: which octave (counted from the bottom row's note) a pitch is in. */
  group(midi) { return Math.floor((midi - this.base + 0.5) / 12); }

  /** Folded: rows above the bottom row, -0.5 to 11.5, so a slightly flat bottom note stays at the bottom. */
  folded(midi) { return midi - this.base - 12 * this.group(midi); }

  y(midi) {
    if (this.fold) return this.h - (this.folded(midi) + 0.5) * (this.h / 12);
    const row = this.h / (this.hi - this.lo + 1);
    return (this.hi + 0.5 - midi) * row;
  }

  colorFor(midi) {
    const d = degreeIndex(midi, this.key);
    return d < 0 ? this.colors.off : this.colors.deg[d];
  }

  /**
   * @param t     song time at the playhead
   * @param take  scoring state (for which parts of which notes are filled)
   * @param live  { midi | null, target: note | null, inTune } the singer right now
   * @param loop  { s, e } | null the phrase being repeated
   */
  draw(t, take, live, loop) {
    if (!this.colors) this.readColors();
    const { g, w, h, colors } = this;
    if (!w || !h) return;
    const fold = this.fold;
    const lo = fold ? this.base : this.lo, hi = fold ? this.base + 11 : this.hi;
    const rows = hi - lo + 1;
    const row = h / rows;
    const headX = GUTTER + (w - GUTTER) * HEAD;
    const x = (time) => headX + (time - t) * PX_PER_S;

    // rows: home rows are bands, other notes of the key are white, the rest are grey
    for (let m = lo; m <= hi; m++) {
      const top = this.y(m) - row / 2;
      const d = degreeIndex(m, this.key);
      g.fillStyle = d === 0 ? colors.deg[0].band : d > 0 ? colors.chart : colors.offkey;
      g.fillRect(GUTTER, top, w - GUTTER, row);
      g.fillStyle = colors.line2;
      g.fillRect(GUTTER, Math.round(top), w - GUTTER, 1);
      if (d === 0) {  // the home note is ruled off top and bottom: the one band you can find without reading
        g.fillStyle = colors.deg[0].fill;
        g.fillRect(GUTTER, Math.round(top), w - GUTTER, 2);
        g.fillRect(GUTTER, Math.round(top + row) - 2, w - GUTTER, 2);
      }
    }

    g.save();
    g.beginPath();
    g.rect(GUTTER, 0, w - GUTTER, h);
    g.clip();

    if (loop) {  // the phrase on repeat
      g.fillStyle = 'rgb(24 36 44 / 0.05)';
      g.fillRect(x(loop.s), 0, (loop.e - loop.s) * PX_PER_S, h);
      g.fillStyle = colors.ink3;
      g.fillRect(x(loop.s) - 1, 0, 2, h);
      g.fillRect(x(loop.e) - 1, 0, 2, h);
    }

    // notes
    // folded, a bar is as tall as what counts as in tune: inside the bar is on the note
    const barH = fold ? Math.max(14, Math.min(row - 6, row * 2 * this.tol)) : Math.max(6, Math.min(row - 9, 26));
    const tMin = t - (headX - GUTTER) / PX_PER_S - 1, tMax = t + (w - headX) / PX_PER_S + 1;
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (n.e < tMin) continue;
      if (n.s > tMax) break;
      const c = this.colorFor(n.p);
      const nx = x(n.s), nw = Math.max(4, (n.e - n.s) * PX_PER_S - 2), ny = this.y(n.p) - barH / 2;
      const r = Math.min(5, barH / 2, nw / 2);
      g.beginPath();
      g.roundRect(nx, ny, nw, barH, r);
      g.fillStyle = degreeIndex(n.p, this.key) === 0 ? colors.chart : c.tint;  // white on the home band, so it reads as an outline
      g.fill();
      // the part held in tune is filled solid: the finished roll is a record of the take
      const cells = take?.cells[i];
      if (cells) {
        g.save();
        g.clip();
        g.fillStyle = c.fill;
        const cw = (BIN * PX_PER_S);
        let start = -1;
        for (let k = 0; k <= cells.length; k++) {
          const on = k < cells.length && cells[k] === 2;
          if (on && start < 0) start = k;
          if (!on && start >= 0) { g.fillRect(nx + start * cw - 0.5, ny, (k - start) * cw + 1, barH); start = -1; }
        }
        g.restore();
      }
      g.lineWidth = live?.target === n ? 4 : 2;
      g.strokeStyle = c.line;
      g.beginPath();
      g.roundRect(nx, ny, nw, barH, r);
      g.stroke();
    }

    // the singer's pitch: a trail behind the playhead
    g.lineWidth = 3;
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.strokeStyle = colors.ink;
    g.beginPath();
    let pen = false, last = null;
    for (const p of this.trail) {
      const px = x(p.t);
      if (px < GUTTER - 20) continue;
      if (p.m === null || (last && (p.t - last.t > 0.12 || p.t < last.t))) pen = false;
      if (fold && last && p.m !== null && Math.abs(this.folded(p.m) - this.folded(last.m)) > 6) pen = false;  // wrapped round the octave
      if (p.m !== null) {
        const py = Math.max(4, Math.min(h - 4, this.y(p.m)));
        if (pen) g.lineTo(px, py); else g.moveTo(px, py);
        pen = true;
        last = p;
      }
    }
    g.stroke();

    // playhead
    g.fillStyle = colors.ink;
    g.fillRect(headX - 1, 0, 2, h);

    // the singer right now, and which way to move
    if (live && live.midi !== null) {
      const raw = this.y(live.midi);
      const my = Math.max(12, Math.min(h - 12, raw));
      if (live.target && !live.inTune) {
        let gap = live.target.p - live.midi;
        if (fold) gap -= 12 * Math.round(gap / 12);  // the nearest way to the note, whatever the octave
        const dir = gap > 0 ? -1 : 1;
        if (Math.abs(gap) * row > 16) {  // chevron pointing at the note
          g.lineWidth = 3;
          g.beginPath();
          g.moveTo(headX - 8, my + dir * 16);
          g.lineTo(headX, my + dir * 25);
          g.lineTo(headX + 8, my + dir * 16);
          g.stroke();
        }
      }
      g.beginPath();
      g.arc(headX, my, 11, 0, Math.PI * 2);
      g.fillStyle = '#fff';
      g.fill();
      g.beginPath();
      g.arc(headX, my, 8, 0, Math.PI * 2);
      g.fillStyle = live.inTune && live.target ? this.colorFor(live.target.p).fill : colors.ink;
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = colors.ink;
      g.stroke();
    }
    g.restore();

    this.drawLadder(row, lo, hi);
  }

  drawLadder(row, lo, hi) {
    const { g, h, colors } = this;
    g.fillStyle = colors.chart;
    g.fillRect(0, 0, GUTTER, h);
    g.fillStyle = colors.line;
    g.fillRect(GUTTER - 1, 0, 1, h);
    const chipH = Math.max(10, Math.min(row - 6, 34));
    const fs = Math.max(9, Math.min(20, chipH - 10));
    g.textBaseline = 'middle';
    for (let m = lo; m <= hi; m++) {
      const cy = this.y(m);
      const d = degreeIndex(m, this.key);
      if (d >= 0) {
        const c = colors.deg[d];
        g.fillStyle = c.fill;
        g.beginPath();
        g.roundRect(8, cy - chipH / 2, 52, chipH, 4);
        g.fill();
        g.fillStyle = c.on;
        g.font = `800 ${fs}px ${FONT}`;
        g.textAlign = 'center';
        g.fillText(degreeLabel(m, this.key, this.labels), 34, cy + 0.5);
      }
      if (d === 0 || (row >= 20 && d > 0)) {  // note names: always on home rows
        g.fillStyle = d === 0 ? colors.ink : colors.ink2;
        g.font = `${d === 0 ? 700 : 600} 14px ${FONT}`;
        g.textAlign = 'right';
        g.fillText(this.fold ? pitchName(m, this.key) : midiName(m, this.key), GUTTER - 9, cy + 0.5);
      }
    }
  }
}

/**
 * The note that goes on the bottom row of the one-octave roll. Home (do) unless
 * the tune keeps stepping across that line; then the split is put wherever the
 * fewest steps of the melody cross it, so phrases stay in one piece on screen.
 */
export function foldBase(notes, key) {
  const tonic = key ? ((Math.round(key.tonic) % 12) + 12) % 12 : 0;
  if (!notes.length) return 48 + tonic;
  let low = Infinity;
  for (const n of notes) low = Math.min(low, Math.round(n.p));
  let best = 0, bestCost = Infinity;
  for (let k = 0; k < 12; k++) {       // k: semitones above home for the bottom row
    const grp = (p) => Math.floor((Math.round(p) - tonic - k) / 12);
    let cost = 0;
    for (let i = 1; i < notes.length; i++) {
      if (notes[i].s - notes[i - 1].e < 0.45 && grp(notes[i].p) !== grp(notes[i - 1].p)) cost++;
    }
    cost += k === 0 ? 0 : notes.length * 0.03;  // home at the bottom unless moving it clearly helps
    if (cost < bestCost) { best = k; bestCost = cost; }
  }
  const pc = (tonic + best) % 12;
  return low - ((((low - pc) % 12) + 12) % 12);  // the highest such note at or below the lowest one sung
}

/** The seek bar: the whole melody in miniature, what has been played, and the loop. */
export function drawSeek(canvas, notes, duration, t, loop) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const ink = cssVar('--ink'), line = cssVar('--line'), ground = cssVar('--offkey');
  g.fillStyle = ground;
  g.fillRect(0, 0, w, h);
  if (!duration) return;
  const px = (time) => (time / duration) * w;
  if (loop) {
    g.fillStyle = 'rgb(24 36 44 / 0.12)';
    g.fillRect(px(loop.s), 0, Math.max(2, px(loop.e) - px(loop.s)), h);
  }
  let lo = Infinity, hi = -Infinity;
  for (const n of notes) { lo = Math.min(lo, n.p); hi = Math.max(hi, n.p); }
  const span = Math.max(1, hi - lo);
  for (const n of notes) {
    g.fillStyle = n.e <= t ? ink : cssVar('--ink-3');
    g.globalAlpha = n.e <= t ? 1 : 0.55;
    g.fillRect(px(n.s), 5 + (1 - (n.p - lo) / span) * (h - 13), Math.max(1.5, px(n.e) - px(n.s)), 3);
  }
  g.globalAlpha = 1;
  g.fillStyle = line;
  g.fillRect(0, h - 1, w, 1);
  g.fillStyle = ink;
  g.fillRect(Math.min(w - 2, px(t)), 0, 2, h);
}
