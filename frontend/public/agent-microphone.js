// Capture mono PCM16 at the speech provider's sample rate, including the tail
// when the user stops between two complete network frames.
class AgentMicrophone extends AudioWorkletProcessor {
  constructor({ processorOptions: { rate, frameMs } }) {
    super()
    this.rate = rate
    this.frame = new Int16Array((rate * frameMs) / 1000)
    this.offset = 0
    this.phase = 0
    this.sum = 0
    this.count = 0
    this.remaining = 60 * rate
    this.port.onmessage = () => this.finish()
  }

  finish() {
    if (this.done) return
    this.done = true
    if (this.offset)
      this.port.postMessage(this.frame.slice(0, this.offset).buffer)
    this.port.postMessage("end")
  }

  process(inputs) {
    if (this.done) return false
    const input = inputs[0]?.[0]
    if (!input) return true
    for (const sample of input) {
      this.sum += sample
      this.count++
      this.phase += this.rate
      if (this.phase < sampleRate) continue
      this.phase -= sampleRate
      const value = Math.max(-1, Math.min(1, this.sum / this.count))
      this.frame[this.offset++] = Math.round(
        value * (value < 0 ? 32768 : 32767)
      )
      this.sum = 0
      this.count = 0
      if (this.offset === this.frame.length) {
        this.port.postMessage(this.frame.buffer)
        this.offset = 0
      }
      if (--this.remaining === 0) {
        this.finish()
        return false
      }
    }
    return true
  }
}

registerProcessor("agent-microphone", AgentMicrophone)
