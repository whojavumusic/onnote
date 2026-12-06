// Scores a take: which parts of which notes were sung in tune.
// Pure logic (no audio, no DOM) so it can be tested on its own.

export const BIN = 0.02;         // seconds per scoring cell
const FULL_MARKS = 0.85;         // a note held in tune for 85% of its length scores 100

const LATE = 0.25;             // a note sung this long after it sounded is still credited to it
const EARLY = 0.08;            // and one begun this much ahead of it

export class Take {
  /**
   * @param notes [{s, e, p}] start, end (seconds) and target pitch (MIDI, may be fractional)
   * @param opts  tolCents: how close counts as in tune; timeTol: how far from a note an
   *              off-pitch frame is still judged against it; anyOctave: accept the right
   *              note in any octave (the default: a take is about the note, not the octave)
   */
  constructor(notes, { tolCents = 50, timeTol = 0.08, anyOctave = true } = {}) {
    this.notes = notes;
    this.tol = tolCents / 100;
    this.timeTol = timeTol;
    this.anyOctave = anyOctave;
    // per note: one cell per 20 ms. 0 = not sung, 1 = sung off pitch, 2 = sung in tune
    this.cells = notes.map((n) => new Uint8Array(Math.max(1, Math.round((n.e - n.s) / BIN))));
    // notes that went by while the singer was being listened to; skipped ones are not scored
    this.heard = new Uint8Array(notes.length);
    // Singers come in behind the note. Per note: the cell where the first in-time, in-tune
    // frame landed (-1: none yet), and how many of the cells before it have been made up
    // since by holding the note on after it ended. Likewise for coming in ahead.
    this.firstHit = new Int32Array(notes.length).fill(-1);
    this.madeUp = new Int32Array(notes.length);
    this.ahead = new Int32Array(notes.length);
    this.frames = [];     // [t, midi] of every sung frame, for estimating the timing offset
    this.errSum = 0;      // signed error (semitones) over frames sung against a note
    this.errCount = 0;
    this.reached = 0;     // furthest song time sung through
    this.cursor = 0;
  }

  error(midi, target) {
    let err = midi - target;
    if (this.anyOctave) err -= 12 * Math.round(err / 12);
    return err;
  }

  /** Index of the first note that ends after t (notes are sorted by time). */
  _seek(t) {
    let i = this.cursor;
    if (i >= this.notes.length || (i > 0 && this.notes[i - 1].e > t)) i = 0;
    while (i < this.notes.length && this.notes[i].e <= t) i++;
    this.cursor = i;
    return i;
  }

  /** The note sounding at t, or the next one if t falls in a gap. */
  targetAt(t) {
    const i = this._seek(t);
    return i < this.notes.length ? { index: i, note: this.notes[i], active: this.notes[i].s <= t } : null;
  }

  /** The cell a frame held past a note's end pays back, or -1 if the note is owed nothing. */
  _lateCell(i) {
    const cells = this.cells[i];
    const lead = this.firstHit[i] < 0 ? cells.length : this.firstHit[i];  // cells missed by coming in late
    return this.madeUp[i] < lead ? this.madeUp[i] : -1;
  }

  /**
   * One microphone frame: the singer's pitch (MIDI, or null when silent) at song time t.
   * Returns { index, err, inTune } for the note it was judged against, or null.
   *
   * A frame in tune with the note sounding now fills that note where it is. A frame still
   * on the note that has just ended fills the part of that note missed by coming in late,
   * so a note sung in full but a little behind the song scores in full.
   */
  add(t, midi) {
    if (t > this.reached) this.reached = t;
    const at = this._seek(t);
    if (at < this.notes.length && this.notes[at].s <= t) this.heard[at] = 1;
    if (midi === null) return null;
    if (this.frames.length < 60000) this.frames.push(t, midi);

    let inside = null, late = null, early = null, nearest = null, nearestGap = Infinity;
    for (let i = this._seek(t - LATE); i < this.notes.length && this.notes[i].s <= t + EARLY; i++) {
      const note = this.notes[i];
      const err = this.error(midi, note.p);
      const ok = Math.abs(err) <= this.tol;
      const cand = { index: i, err, ok };
      if (note.s <= t && t < note.e) inside = cand;
      else if (ok && t >= note.e && !late && this._lateCell(i) >= 0) late = cand;
      else if (ok && t < note.s && !early && this.ahead[i] < Math.min(this.cells[i].length, Math.round(EARLY / BIN))) early = cand;
      const gap = t < note.s ? note.s - t : t >= note.e ? t - note.e : 0;
      if (gap < nearestGap) { nearest = cand; nearestGap = gap; }
    }

    let judged = null;
    // Still holding the last note, which was begun late: pay that back first, even when the
    // next note is the same pitch, or a run of repeated notes would lose every late start.
    if (late && this.firstHit[late.index] >= 0 || (late && !(inside && inside.ok))) {
      const k = this._lateCell(late.index);
      this.cells[late.index][k] = 2;
      this.madeUp[late.index] += 1;
      judged = late;
    } else if (inside && inside.ok) {
      const note = this.notes[inside.index], cells = this.cells[inside.index];
      const k = Math.min(cells.length - 1, Math.floor((t - note.s) / BIN));
      if (this.firstHit[inside.index] < 0) this.firstHit[inside.index] = k;
      // a frame lasts about a cell; fill its neighbour too so 21 ms frames leave no gaps
      for (const j of [k, k + 1]) if (j < cells.length) cells[j] = 2;
      judged = inside;
    } else if (early) {  // came in ahead of the note: counts toward the end of it, left early
      const cells = this.cells[early.index];
      cells[cells.length - 1 - this.ahead[early.index]] = 2;
      this.ahead[early.index] += 1;
      judged = early;
    } else {
      judged = inside || (nearestGap <= this.timeTol ? nearest : null);
      if (!judged) return null;
      const note = this.notes[judged.index], cells = this.cells[judged.index];
      const tc = Math.min(Math.max(t, note.s), note.e - 1e-6);
      const k = Math.min(cells.length - 1, Math.floor((tc - note.s) / BIN));
      for (const j of [k, k + 1]) if (j < cells.length) cells[j] = Math.max(cells[j], 1);
    }
    if (Math.abs(judged.err) < 3) {  // further off is a different note, not a tuning error
      this.errSum += judged.err;
      this.errCount += 1;
    }
    return { index: judged.index, err: judged.err, inTune: judged.ok };
  }

  /**
   * How far behind (+) or ahead (-) of the song the singing ran over the whole take, in
   * seconds: the shift at which the most sung frames land in tune on their notes. Null when
   * there is too little singing to say, or no shift is clearly better than none.
   */
  timingOffset() {
    const n = this.frames.length / 2;
    if (n < 150) return null;
    const hits = (lag) => {
      let count = 0, i = 0;
      for (let f = 0; f < this.frames.length; f += 2) {
        const t = this.frames[f] - lag;
        if (i > 0 && this.notes[i - 1].e > t) i = 0;
        while (i < this.notes.length && this.notes[i].e <= t) i++;
        if (i < this.notes.length && this.notes[i].s <= t && Math.abs(this.error(this.frames[f + 1], this.notes[i].p)) <= this.tol) count++;
      }
      return count;
    };
    const base = hits(0);
    let best = 0, bestHits = base;
    for (let ms = -100; ms <= 300; ms += 20) {
      const h = hits(ms / 1000);
      if (h > bestHits) { best = ms / 1000; bestHits = h; }
    }
    if (Math.abs(best) < 0.06 || bestHits < base * 1.08 + 10) return null;
    return best;
  }

  /** Forget what was sung between two song times (before a loop repeats). */
  clearRange(t0, t1) {
    this.notes.forEach((n, i) => {
      if (n.e > t0 && n.s < t1) { this.cells[i].fill(0); this.firstHit[i] = -1; this.madeUp[i] = 0; this.ahead[i] = 0; }
    });
  }

  coverage(i) {
    const c = this.cells[i];
    let hit = 0;
    for (let k = 0; k < c.length; k++) if (c[k] === 2) hit++;
    return hit / c.length;
  }

  noteScore(i) { return Math.min(1, this.coverage(i) / FULL_MARKS); }

  /**
   * Result over the notes that have gone by while listening (up to `until`, default: as far as the take got).
   * score is 0..100, weighted by note length.
   */
  summary(until = this.reached, degreeOf = null) {
    let dur = 0, got = 0, hitNotes = 0, total = 0;
    const byPitch = {}, byDegree = {};
    this.notes.forEach((n, i) => {
      if (n.e > until + 1e-6 || !this.heard[i]) return;
      const len = n.e - n.s, s = this.noteScore(i);
      dur += len;
      got += len * s;
      total += 1;
      if (this.coverage(i) >= 0.6) hitNotes += 1;
      const key = Math.round(n.p);
      const bp = (byPitch[key] ||= { total: 0, hit: 0 });
      bp.total += len;
      bp.hit += len * this.coverage(i);
      if (degreeOf) {
        const d = degreeOf(n);
        const bd = (byDegree[d] ||= { total: 0, got: 0 });
        bd.total += len;
        bd.got += len * s;
      }
    });
    return {
      score: dur > 0 ? (100 * got) / dur : 0,
      notesHit: hitNotes,
      notesTotal: total,
      seconds: dur,
      meanCents: this.errCount ? (100 * this.errSum) / this.errCount : 0,
      byPitch,
      byDegree,
    };
  }

  /** Score of each phrase ({first, last} note indices) over its notes that have gone by. */
  phraseScores(phraseList, until = this.reached) {
    const out = [];
    for (const p of phraseList) {
      let dur = 0, got = 0;
      for (let i = p.first; i <= p.last; i++) {
        if (this.notes[i].e > until + 1e-6) break;
        if (!this.heard[i]) continue;
        const len = this.notes[i].e - this.notes[i].s;
        dur += len;
        got += len * this.noteScore(i);
      }
      if (dur > 0) out.push({ ...p, score: (100 * got) / dur });
    }
    return out;
  }
}
