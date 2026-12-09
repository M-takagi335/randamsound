class AudioClock extends AudioWorkletProcessor {
  lastTime = -1
  process() {
    if (currentTime - this.lastTime >= 0.05) {
      this.lastTime = currentTime
      this.port.postMessage(null)
    }
    return true
  }
}
registerProcessor('audio-clock', AudioClock)
