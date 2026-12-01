class LaunchpadPCM extends AudioWorkletProcessor {
  constructor(options) {
    super(); this.mode = options.processorOptions.mode;
    this.blocks = []; this.offset = 0; this.pending = new Float32Array(1024); this.used = 0;
    this.port.onmessage = event => {
      if (this.blocks.length > 24) { this.blocks = []; this.offset = 0; }
      this.blocks.push(event.data);
    };
  }
  process(inputs, outputs) {
    const output = outputs[0];
    if (this.mode === 'capture') {
      const source = inputs[0];
      if (source?.length) for (let i = 0; i < source[0].length; i++) {
        this.pending[this.used++] = source[0][i];
        this.pending[this.used++] = (source[1] || source[0])[i];
        if (this.used === this.pending.length) { this.port.postMessage(this.pending); this.pending = new Float32Array(1024); this.used = 0; }
      }
      for (const channel of output) channel.fill(0); // never play tablet microphone on real PC speakers
    } else {
      for (let i = 0; i < output[0].length; i++) {
        while (this.blocks.length && this.offset >= this.blocks[0].length) { this.blocks.shift(); this.offset = 0; }
        const block = this.blocks[0];
        output[0][i] = block ? block[this.offset++] : 0;
        if (output[1]) output[1][i] = block ? block[this.offset++] : 0;
      }
    }
    return true;
  }
}
registerProcessor('launchpad-pcm', LaunchpadPCM);
