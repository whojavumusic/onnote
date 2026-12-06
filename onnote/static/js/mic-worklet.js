// Runs on the audio thread: hands the microphone signal to the page in
// 1024-sample blocks, each stamped with the audio-clock time of its last sample.

class MicTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(1024);
    this.n = 0;
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (input) {
      this.block.set(input, this.n);
      this.n += input.length;
      if (this.n >= this.block.length) {
        const out = this.block;
        this.port.postMessage({ end: currentTime + input.length / sampleRate, samples: out }, [out.buffer]);
        this.block = new Float32Array(1024);
        this.n = 0;
      }
    }
    return true;
  }
}

registerProcessor('mic-tap', MicTap);
