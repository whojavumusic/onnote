// Note names, and where a note sits in a key (its scale degree).

// Accidentals are written # and b: the app's typeface has no sharp or flat sign,
// and a sign borrowed from another font looks wrong at 80 px.
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export const hzToMidi = (hz) => 69 + 12 * Math.log2(hz / 440);
export const mod12 = (n) => ((Math.round(n) % 12) + 12) % 12;

// Keys written with flats: Db Eb F Ab Bb major, and C D Eb F G Bb minor.
function usesFlats(key) {
  if (!key) return false;
  return (key.mode === 'major' ? [1, 3, 5, 8, 10] : [0, 2, 3, 5, 7, 10]).includes(mod12(key.tonic));
}

/** "C#4", or "Db4" when a flat key is given: notes are spelled the way the key spells them. */
export function midiName(m, key = null) {
  const r = Math.round(m);
  return (usesFlats(key) ? FLAT_NAMES : NOTE_NAMES)[mod12(r)] + (Math.floor(r / 12) - 1);
}

/** The note without its octave: "C#", or "Db" in a flat key. */
export function pitchName(m, key = null) {
  return (usesFlats(key) ? FLAT_NAMES : NOTE_NAMES)[mod12(m)];
}

export function keyName(tonic, mode) {
  return `${(usesFlats({ tonic, mode }) ? FLAT_NAMES : NOTE_NAMES)[mod12(tonic)]} ${mode}`;
}

const SCALES = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };

// Degree names. Home is always 1 / do / Sa, in major and minor alike.
export const DEGREE_LABELS = {
  solfa: { name: 'do re mi', major: ['do', 're', 'mi', 'fa', 'sol', 'la', 'ti'], minor: ['do', 're', 'me', 'fa', 'sol', 'le', 'te'] },
  numbers: { name: '1 2 3', major: ['1', '2', '3', '4', '5', '6', '7'], minor: ['1', '2', 'b3', '4', '5', 'b6', 'b7'] },
  sargam: { name: 'Sa Re Ga', major: ['Sa', 'Re', 'Ga', 'Ma', 'Pa', 'Dha', 'Ni'], minor: ['Sa', 'Re', 'ga', 'Ma', 'Pa', 'dha', 'ni'] },
};

// Scale degree of a note in a key: index 0..6, or -1 for a note outside the scale.
export function degreeIndex(midi, key) {
  if (!key) return -1;
  return SCALES[key.mode === 'minor' ? 'minor' : 'major'].indexOf(mod12(midi - key.tonic));
}

export function degreeLabel(midi, key, system = 'solfa') {
  const i = degreeIndex(midi, key);
  if (i < 0) return '';
  const set = DEGREE_LABELS[system] || DEGREE_LABELS.solfa;
  return set[key.mode === 'minor' ? 'minor' : 'major'][i];
}

export function shiftKey(key, semitones) {
  return key ? { ...key, tonic: mod12(key.tonic + semitones) } : key;
}

// A key change of n semitones is split into what the audio does (-6..+6)
// and whole octaves that only move the notes you aim for.
export function splitShift(total) {
  let octave = Math.round(total / 12);
  let semis = total - 12 * octave;
  if (semis > 6) { semis -= 12; octave += 1; }
  if (semis < -6) { semis += 12; octave -= 1; }
  return { semis, octave };
}

export function describeShift(semis, octave) {
  const parts = [];
  if (semis) parts.push(`${Math.abs(semis)} semitone${Math.abs(semis) > 1 ? 's' : ''} ${semis < 0 ? 'down' : 'up'}`);
  if (octave) parts.push(`sung ${Math.abs(octave) > 1 ? Math.abs(octave) + ' octaves' : 'an octave'} ${octave < 0 ? 'lower' : 'higher'}`);
  return parts.length ? parts.join(', ') : 'original key';
}

// Phrases: runs of notes separated by a breath (0.45 s), capped at 10 s.
export function phrases(notes, gap = 0.45, maxLen = 10) {
  const out = [];
  let cur = null;
  for (const n of notes) {
    if (!cur || n.s - cur.e >= gap || n.e - cur.s > maxLen) {
      cur = { s: n.s, e: n.e, first: out.length ? out[out.length - 1].last + 1 : 0, last: 0 };
      cur.last = cur.first;
      out.push(cur);
    } else {
      cur.e = n.e;
      cur.last += 1;
    }
  }
  return out;
}

export function formatTime(t) {
  const s = Math.max(0, Math.floor(t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
