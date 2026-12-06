// StemPlayer plays the app's own stems (guide vocal + backing) on the audio clock.
//
// position(ctxTime) is the song time of the sound the singer HEARS at that
// audio-clock time, which is what both the roll and the scoring need.

import { api } from './api.js';

export class StemPlayer {
  constructor(ctx) {
    this.ctx = ctx;
    this.kind = 'stems';
    this.buffers = null;
    this.nodes = [];
    this.playing = false;
    this.offset = 0;      // song time at which playback (re)started
    this.startedAt = 0;   // audio-clock time of that moment
    this.duration = 0;
    this.vocalGain = ctx.createGain();
    this.backingGain = ctx.createGain();
    this.vocalGain.connect(ctx.destination);
    this.backingGain.connect(ctx.destination);
    this.onEnded = null;
  }

  /** Load both stems in the given key (the server must already have rendered it). */
  async load(songId, semitones = 0) {
    this.pause();
    const [vocals, backing] = await Promise.all(
      ['vocals', 'instrumental'].map(async (stem) => {
        const data = await api.arrayBuffer(`/api/songs/${songId}/audio/${stem}/${semitones}`);
        return this.ctx.decodeAudioData(data);
      }),
    );
    this.buffers = { vocals, backing };
    this.duration = Math.min(vocals.duration, backing.duration);
    this.offset = Math.min(this.offset, this.duration);
  }

  get outputLatency() {
    return (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
  }

  /** Song time of the audio leaving the output at audio-clock time `ctxTime`. */
  scheduledAt(ctxTime) {
    if (!this.playing) return this.offset;
    return Math.min(this.duration, this.offset + Math.max(0, ctxTime - this.startedAt));
  }

  position(ctxTime = this.ctx.currentTime) {
    return this.scheduledAt(ctxTime - this.outputLatency);
  }

  async play() {
    if (this.playing || !this.buffers) return;
    if (this.ctx.state !== 'running') await this.ctx.resume();
    if (this.offset >= this.duration - 0.05) this.offset = 0;
    const when = this.ctx.currentTime + 0.06;
    this.nodes = [
      [this.buffers.vocals, this.vocalGain],
      [this.buffers.backing, this.backingGain],
    ].map(([buffer, gain]) => {
      const node = this.ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(gain);
      node.start(when, this.offset);
      return node;
    });
    const token = this.nodes[1];
    token.onended = () => {
      if (this.nodes[1] === token && this.playing) {  // ran to the end by itself
        this.playing = false;
        this.offset = this.duration;
        this.onEnded?.();
      }
    };
    this.startedAt = when;
    this.playing = true;
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.scheduledAt(this.ctx.currentTime);
    this.playing = false;
    for (const n of this.nodes) { n.onended = null; try { n.stop(); } catch { /* not started */ } }
    this.nodes = [];
  }

  async seek(t) {
    const was = this.playing;
    this.pause();
    this.offset = Math.max(0, Math.min(this.duration, t));
    if (was) await this.play();
  }

  setVocal(v) { this.vocalGain.gain.value = v; }
  setBacking(v) { this.backingGain.gain.value = v; }
  tick() { /* nothing to refresh */ }
  destroy() {
    this.pause();
    this.vocalGain.disconnect();
    this.backingGain.disconnect();
  }
}
