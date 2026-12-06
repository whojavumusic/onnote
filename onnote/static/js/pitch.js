// Live pitch detection for the microphone: the YIN algorithm on a 64 ms window.
// Pure functions so the same code runs in the page and in the tests.

export const FMIN = 65;    // C2
export const FMAX = 1100;  // about C6
export const WINDOW_S = 0.064;

// Halve the sample rate (3-tap low-pass, then drop every other sample).
function decimate2(x) {
  const n = x.length >> 1;
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const j = 2 * i;
    y[i] = 0.25 * (j > 0 ? x[j - 1] : x[0]) + 0.5 * x[j] + 0.25 * (j + 1 < x.length ? x[j + 1] : x[j]);
  }
  return y;
}

/**
 * Pitch of one window of audio.
 * Returns { hz, clarity (0..1), rms }. hz is 0 when no clear pitch is found.
 */
export function detectPitch(samples, sampleRate, threshold = 0.15) {
  let x = samples, sr = sampleRate;
  if (sr >= 32000) { x = decimate2(x); sr /= 2; }

  let energy = 0;
  for (let i = 0; i < x.length; i++) energy += x[i] * x[i];
  const rms = Math.sqrt(energy / x.length);
  if (rms < 1e-4) return { hz: 0, clarity: 0, rms };

  const tauMax = Math.min(Math.floor(sr / FMIN), (x.length >> 1) - 1);
  const tauMin = Math.max(2, Math.floor(sr / FMAX));
  const w = x.length - tauMax;

  // difference function, normalised by its running mean (YIN steps 2 and 3)
  const d = new Float32Array(tauMax + 1);
  let running = 0, best = -1, bestVal = Infinity;
  d[0] = 1;
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let j = 0; j < w; j++) {
      const diff = x[j] - x[j + tau];
      sum += diff * diff;
    }
    running += sum;
    d[tau] = running > 0 ? (sum * tau) / running : 1;
  }
  // first dip under the threshold, followed down to its minimum
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (d[tau] < threshold) {
      while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++;
      best = tau;
      bestVal = d[tau];
      break;
    }
  }
  if (best < 0) {  // no clear dip: take the global minimum and report low clarity
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (d[tau] < bestVal) { bestVal = d[tau]; best = tau; }
    }
  }
  if (best <= 0) return { hz: 0, clarity: 0, rms };

  // parabolic interpolation around the minimum for sub-sample accuracy
  let tau = best;
  if (best > tauMin && best < tauMax) {
    const a = d[best - 1], b = d[best], c = d[best + 1];
    const denom = a - 2 * b + c;
    if (Math.abs(denom) > 1e-12) tau = best + (0.5 * (a - c)) / denom;
  }
  const clarity = Math.max(0, Math.min(1, 1 - bestVal));
  return { hz: sr / tau, clarity, rms };
}

/**
 * Turns a stream of detections into a steady reading: gates out breath and
 * room noise, and removes single-frame octave jumps.
 */
export class PitchSmoother {
  constructor() {
    this.recent = [];
    this.floor = 0.003;  // running estimate of the room's noise level
  }

  push({ hz, clarity, rms }) {
    // The noise floor drops quickly to any quieter frame and rises only on frames
    // with no clear pitch. A held note, however long, must never raise it.
    if (rms < this.floor) this.floor += 0.2 * (rms - this.floor);
    else if (clarity < 0.5) this.floor = Math.min(0.05, this.floor + 0.02 * (rms - this.floor));
    const voiced = hz > 0 && clarity >= 0.8 && rms > Math.max(0.006, 3 * this.floor);
    const midi = voiced ? 69 + 12 * Math.log2(hz / 440) : null;
    this.recent.push(midi);
    if (this.recent.length > 3) this.recent.shift();
    if (midi === null) return null;
    const vals = this.recent.filter((v) => v !== null);
    if (vals.length < 2) return midi;
    // an isolated jump of about an octave is a detection slip: use the median
    const sorted = [...vals].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    return Math.abs(midi - median) > 9 ? median : midi;
  }

  reset() { this.recent = []; }
}
