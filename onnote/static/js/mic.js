// Microphone capture and live pitch. Emits one reading per ~21 ms:
// { t: audio-clock time of the middle of the analysed window, midi | null, rms }.

import { detectPitch, PitchSmoother, WINDOW_S } from './pitch.js';

export class Mic {
  constructor(ctx) {
    this.ctx = ctx;
    this.onPitch = null;
    this.running = false;
    this.inputLatency = 0;
    this.smoother = new PitchSmoother();
  }

  /** Ask for the microphone and start listening. Throws a readable Error if it cannot. */
  async start(deviceId = '') {
    if (this.running) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('This browser cannot use the microphone on this page.');
    }
    const audio = {
      // The browser's call-quality processing bends pitch and gates quiet notes: turn it all off.
      echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1,
    };
    if (deviceId) audio.deviceId = { exact: deviceId };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio });
    } catch (err) {
      if (err.name === 'NotAllowedError') {
        throw new Error('Microphone access is blocked. Allow it for this page in the address bar, then press play again.');
      }
      if (err.name === 'NotFoundError' || err.name === 'OverconstrainedError') {
        throw new Error('No microphone was found. Plug one in or choose another in Settings.');
      }
      throw new Error(`The microphone could not be started (${err.name}).`);
    }
    const track = this.stream.getAudioTracks()[0];
    this.label = track.label;
    this.inputLatency = track.getSettings().latency || 0;

    await this.ctx.audioWorklet.addModule('/static/js/mic-worklet.js');
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'mic-tap', { numberOfOutputs: 1 });
    // Routed through a silent gain so the graph keeps pulling audio without playing the mic back.
    this.mute = this.ctx.createGain();
    this.mute.gain.value = 0;
    this.source.connect(this.node).connect(this.mute).connect(this.ctx.destination);

    const sr = this.ctx.sampleRate;
    const size = Math.round(WINDOW_S * sr);
    this.window = new Float32Array(size);
    this.node.port.onmessage = (e) => {
      const { end, samples } = e.data;
      this.window.copyWithin(0, samples.length);
      this.window.set(samples, size - samples.length);
      const reading = detectPitch(this.window, sr);
      const midi = this.smoother.push(reading);
      this.onPitch?.({ t: end - size / sr / 2, midi, rms: reading.rms });
    };
    this.running = true;
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.source?.disconnect(); this.node?.disconnect(); this.mute?.disconnect(); } catch { /* already gone */ }
    if (this.node) this.node.port.onmessage = null;
    this.running = false;
    this.smoother.reset();
  }
}

export async function listMicrophones() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'audioinput').map((d) => ({ id: d.deviceId, label: d.label || 'Microphone' }));
}
