// Run with: node --test tests/js
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPitch, PitchSmoother } from '../../onnote/static/js/pitch.js';
import { Take } from '../../onnote/static/js/scoring.js';
import * as theory from '../../onnote/static/js/theory.js';

const SR = 48000;
const N = Math.round(0.064 * SR);

// A voice-like tone: harmonics shaped by a formant, optional noise.
function tone(hz, { n = N, sr = SR, noise = 0, weakFundamental = false } = {}) {
  const x = new Float32Array(n);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let k = 1; k * hz < 5000; k++) {
      const formant = 1 / (1 + ((k * hz - 700) / 250) ** 2) + 0.05;
      v += (weakFundamental && k === 1 ? 0.1 : 1) * formant * Math.sin((2 * Math.PI * k * hz * i) / sr);
    }
    x[i] = 0.2 * v + noise * rand();
  }
  return x;
}

const cents = (hz, ref) => 1200 * Math.log2(hz / ref);

test('pitch is accurate across the singing range', () => {
  for (const midi of [40, 45, 48, 52, 57, 60, 64, 67, 72, 76, 81]) {
    const hz = 440 * 2 ** ((midi - 69) / 12);
    for (const sr of [48000, 44100]) {
      const r = detectPitch(tone(hz, { sr, n: Math.round(0.064 * sr) }), sr);
      assert.ok(Math.abs(cents(r.hz, hz)) < 8, `midi ${midi} at ${sr}: off by ${cents(r.hz, hz).toFixed(1)} cents`);
      assert.ok(r.clarity > 0.9, `midi ${midi}: clarity ${r.clarity}`);
    }
  }
});

test('a detuned note reads as detuned', () => {
  const hz = 220 * 2 ** (30 / 1200);  // A3 + 30 cents
  assert.ok(Math.abs(cents(detectPitch(tone(hz), SR).hz, 220) - 30) < 5);
});

test('a weak fundamental does not cause an octave error', () => {
  for (const hz of [130.8, 196, 261.6, 392]) {
    const r = detectPitch(tone(hz, { weakFundamental: true }), SR);
    assert.ok(Math.abs(cents(r.hz, hz)) < 10, `${hz} Hz read as ${r.hz.toFixed(1)}`);
  }
});

test('noise and silence are not mistaken for singing', () => {
  const s = new PitchSmoother();
  assert.equal(s.push(detectPitch(new Float32Array(N), SR)), null);
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const level of [0.005, 0.02, 0.08, 0.3]) {  // hiss, breath, a loud consonant
    for (let i = 0; i < 10; i++) {
      const noise = Float32Array.from({ length: N }, () => level * rand());
      assert.equal(s.push(detectPitch(noise, SR)), null, `noise at ${level} read as a note`);
    }
  }
  // singing over light noise still reads
  const quiet = new PitchSmoother();
  const sung = quiet.push(detectPitch(tone(220, { noise: 0.01 }), SR));
  assert.ok(sung !== null && Math.abs(sung - 57) < 0.1);
});

test('a note held for a long time stays detected', () => {
  const s = new PitchSmoother();
  const frame = detectPitch(tone(330), SR);
  let voiced = 0;
  for (let i = 0; i < 700; i++) if (s.push(frame) !== null) voiced++;   // 15 seconds without a breath
  assert.equal(voiced, 700);
});

test('the smoother removes a one-frame octave jump', () => {
  const s = new PitchSmoother();
  const frame = (hz) => ({ hz, clarity: 0.95, rms: 0.1 });
  s.push(frame(220)); s.push(frame(220));
  assert.ok(Math.abs(s.push(frame(440)) - 57) < 0.01);   // blip ignored
  assert.ok(Math.abs(s.push(frame(220)) - 57) < 0.01);
});

const NOTES = [
  { s: 1.0, e: 2.0, p: 57 }, { s: 2.0, e: 2.5, p: 60 }, { s: 3.5, e: 4.5, p: 64 }, { s: 4.5, e: 5.5, p: 62 },
];
function sing(take, from, to, pitchAt) {
  for (let t = from; t < to; t += 0.0213) take.add(t, pitchAt(t));
}

test('a perfect take scores 100 and a silent one 0', () => {
  const perfect = new Take(NOTES);
  sing(perfect, 0, 6, (t) => NOTES.find((n) => t >= n.s && t < n.e)?.p ?? null);
  const r = perfect.summary();
  assert.equal(Math.round(r.score), 100);
  assert.deepEqual([r.notesHit, r.notesTotal], [4, 4]);
  assert.ok(Math.abs(r.meanCents) < 1);

  const silent = new Take(NOTES);
  sing(silent, 0, 6, () => null);
  assert.equal(silent.summary().score, 0);
});

test('flat singing is caught, and the direction is reported', () => {
  const flat = new Take(NOTES);
  sing(flat, 0, 6, (t) => { const n = NOTES.find((x) => t >= x.s && t < x.e); return n ? n.p - 0.7 : null; });
  const r = flat.summary();
  assert.ok(r.score < 5, `score ${r.score}`);
  assert.ok(r.meanCents < -60 && r.meanCents > -80);
  // 30 cents flat is within tolerance by default, but not on the strict setting
  const near = (tol) => { const t = new Take(NOTES, { tolCents: tol }); sing(t, 0, 6, (x) => { const n = NOTES.find((y) => x >= y.s && x < y.e); return n ? n.p - 0.3 : null; }); return t.summary().score; };
  assert.ok(near(50) > 95 && near(25) < 5);
});

test('singing slightly late still counts, half a note scores about half', () => {
  const late = new Take(NOTES);
  sing(late, 0, 6, (t) => NOTES.find((n) => t - 0.06 >= n.s && t - 0.06 < n.e)?.p ?? null);
  assert.ok(late.summary().score > 90, `late score ${late.summary().score}`);

  const half = new Take([{ s: 1, e: 3, p: 60 }]);
  sing(half, 1, 2, () => 60);
  sing(half, 2, 3.1, () => null);
  const r = half.summary();
  assert.ok(r.score > 50 && r.score < 65, `half score ${r.score}`);  // 50% held / 85% needed
});

test('an octave below counts, unless a take is told to be strict about octaves', () => {
  const strict = new Take(NOTES, { anyOctave: false }), loose = new Take(NOTES);  // any octave counts unless turned off
  for (const t of [strict, loose]) sing(t, 0, 6, (x) => { const n = NOTES.find((y) => x >= y.s && x < y.e); return n ? n.p - 12 : null; });
  assert.equal(strict.summary().score, 0);
  assert.ok(loose.summary().score > 95);
});

test('only notes that have gone by are scored; a loop can be cleared', () => {
  const t = new Take(NOTES);
  sing(t, 0, 2.6, (x) => NOTES.find((n) => x >= n.s && x < n.e)?.p ?? null);
  assert.equal(t.summary().notesTotal, 2);
  assert.equal(Math.round(t.summary().score), 100);
  t.clearRange(0.9, 2.6);
  assert.equal(t.summary().score, 0);
  const byDegree = t.summary(6, (n) => theory.degreeIndex(n.p, { tonic: 9, mode: 'minor' })).byDegree;
  assert.deepEqual(Object.keys(byDegree).sort(), ['0', '2']);  // only A and C were sung through (A minor)
});

test('notes skipped by starting mid-song are not counted against the singer', () => {
  const t = new Take(NOTES);
  sing(t, 3.4, 6, (x) => NOTES.find((n) => x >= n.s && x < n.e)?.p ?? null);  // joined at the third note
  const r = t.summary();
  assert.equal(r.notesTotal, 2);
  assert.equal(Math.round(r.score), 100);
});

test('degrees, shifts and phrases', () => {
  const am = { tonic: 9, mode: 'minor' };
  assert.equal(theory.degreeLabel(57, am, 'solfa'), 'do');
  assert.equal(theory.degreeLabel(60, am, 'solfa'), 'me');
  assert.equal(theory.degreeLabel(60, am, 'numbers'), 'b3');
  assert.equal(theory.degreeLabel(60, am, 'sargam'), 'ga');
  assert.equal(theory.degreeLabel(61, am, 'solfa'), '');            // C sharp is outside A minor
  assert.equal(theory.degreeIndex(64, { tonic: 0, mode: 'major' }), 2);
  assert.equal(theory.midiName(60), 'C4');
  assert.equal(theory.keyName(10, 'major'), 'Bb major');
  assert.equal(theory.midiName(61), 'C#4');
  assert.equal(theory.midiName(63, { tonic: 7, mode: 'minor' }), 'Eb4');   // G minor is a flat key
  assert.equal(theory.midiName(63, { tonic: 11, mode: 'minor' }), 'D#4');  // B minor is a sharp key
  assert.deepEqual(theory.splitShift(-12), { semis: 0, octave: -1 });
  assert.deepEqual(theory.splitShift(-14), { semis: -2, octave: -1 });
  assert.deepEqual(theory.splitShift(7), { semis: -5, octave: 1 });
  assert.deepEqual(theory.splitShift(3), { semis: 3, octave: 0 });
  assert.equal(theory.describeShift(-2, -1), '2 semitones down, sung an octave lower');
  assert.deepEqual(theory.phrases(NOTES).map((p) => [p.first, p.last]), [[0, 1], [2, 3]]);
  assert.equal(theory.formatTime(83.4), '1:23');
  // a phrase counts as soon as one of its notes has gone by
  const t = new Take(NOTES);
  sing(t, 0, 2.1, () => 50);
  assert.deepEqual(t.phraseScores(theory.phrases(NOTES)).map((p) => Math.round(p.score)), [0]);
});

test('lyrics: the current line, the next words, and the pace of untimed lyrics', async () => {
  const { lineAt, nextWords, sungShare, toText } = await import('../../onnote/static/js/lyrics.js');
  const lines = [{ t: 5, text: 'one' }, { t: 9, text: '' }, { t: 12, text: 'two' }];
  assert.equal(lineAt(lines, 4.9), -1);
  assert.equal(lineAt(lines, 5), 0);
  assert.equal(lineAt(lines, 11.9), 1);
  assert.equal(lineAt(lines, 99), 2);
  assert.equal(nextWords(lines, -1).text, 'one');
  assert.equal(nextWords(lines, 0).text, 'two');
  assert.equal(nextWords(lines, 2), null);
  const share = sungShare([{ s: 10, e: 12 }, { s: 50, e: 52 }]);
  assert.equal(share(0), 0);
  assert.equal(share(11), 0.25);
  assert.equal(share(30), 0.5);   // nothing moves during the instrumental stretch
  assert.equal(share(60), 1);
  assert.equal(toText({ status: 'synced', lines: [{ t: 65.5, text: 'hey' }] }), '[01:05.50] hey');
});

test('the one-octave roll splits the octave where the melody crosses least', async () => {
  globalThis.window ??= { devicePixelRatio: 1 };
  const { foldBase } = await import('../../onnote/static/js/roll.js');
  const tune = (ps) => ps.map((p, i) => ({ s: i * 0.5, e: i * 0.5 + 0.45, p }));
  const C = { tonic: 0, mode: 'major' };
  // do to sol and back never crosses home: home stays on the bottom row
  assert.equal(foldBase(tune([60, 62, 64, 67, 64, 62, 60]), C), 60);
  // a tune that rocks between ti below and do would be cut in two there, so the split moves
  const rocking = tune([59, 60, 59, 60, 59, 60, 62, 64, 62, 60, 59, 60]);
  const base = foldBase(rocking, C);
  assert.notEqual(((base % 12) + 12) % 12, 0);
  assert.ok(base <= 59 && base > 59 - 12);
  const crossings = rocking.filter((n, i) => i && Math.floor((n.p - base) / 12) !== Math.floor((rocking[i - 1].p - base) / 12)).length;
  assert.equal(crossings, 0);
});

test('a note sung in full but behind the song is still credited in full', () => {
  // quick notes, each sung 140 ms late and held as long as written
  const quick = Array.from({ length: 12 }, (_, i) => ({ s: 1 + i * 0.4, e: 1 + i * 0.4 + 0.36, p: 60 + [0, 2, 4, 5, 7, 5, 4, 2, 0, 0, 0, 4][i] }));
  const lateBy = (lag) => (x) => quick.find((n) => x - lag >= n.s && x - lag < n.e)?.p ?? null;
  const late = new Take(quick);
  sing(late, 0, 7, lateBy(0.14));
  const r = late.summary();
  assert.ok(r.score > 95, `late take scored ${r.score}`);
  assert.equal(r.notesHit, 12);
  const off = late.timingOffset();
  assert.ok(off >= 0.1 && off <= 0.18, `offset ${off}`);
  // in time: nothing to correct
  const onTime = new Take(quick);
  sing(onTime, 0, 7, lateBy(0));
  assert.ok(onTime.summary().score > 99);
  assert.equal(onTime.timingOffset(), null);
  // half a second behind is a different matter: not rescued
  const wayLate = new Take(quick);
  sing(wayLate, 0, 7, lateBy(0.5));
  assert.ok(wayLate.summary().score < 60, `way late scored ${wayLate.summary().score}`);
  // the wrong note held late earns nothing
  const wrong = new Take(quick);
  sing(wrong, 0, 7, (x) => { const p = lateBy(0.14)(x); return p === null ? null : p + 1; });
  assert.ok(wrong.summary().score < 35, `wrong notes scored ${wrong.summary().score}`);
});
