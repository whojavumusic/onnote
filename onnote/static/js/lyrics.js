// Lyrics: which line is being sung, and how far through the singing a moment is.

/** Index of the timed line current at time t (seconds), or -1 before the first one. */
export function lineAt(lines, t) {
  let lo = 0, hi = lines.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= t) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return at;
}

/** The next line with words after index i, or null. */
export function nextWords(lines, i) {
  for (let k = i + 1; k < lines.length; k++) if (lines[k].text) return lines[k];
  return null;
}

/**
 * For lyrics without times: a function giving the share (0 to 1) of the song's
 * singing that has gone by at time t. Words go by while notes are sung, not
 * during the instrumental stretches, so this follows untimed lyrics far better
 * than the clock does.
 */
export function sungShare(notes) {
  const ends = [];
  let total = 0;
  for (const n of notes) { total += n.e - n.s; ends.push(total); }
  return (t) => {
    if (!total) return 0;
    let done = 0;
    for (let i = 0; i < notes.length; i++) {
      if (notes[i].e <= t) { done = ends[i]; continue; }
      if (notes[i].s < t) done = ends[i] - (notes[i].e - t);
      break;
    }
    return Math.min(1, done / total);
  };
}

/** Timed lines back to .lrc text, for editing. */
export function toText(lyrics) {
  if (!lyrics?.lines) return '';
  if (lyrics.status !== 'synced') return lyrics.lines.map((l) => l.text).join('\n');
  return lyrics.lines.map((l) => {
    const m = Math.floor(l.t / 60), s = l.t - 60 * m;
    return `[${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}] ${l.text}`;
  }).join('\n');
}
