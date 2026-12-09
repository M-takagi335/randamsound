const size = 1024
const hop = size / 2
const window = Float64Array.from({length: size}, (_, i) => Math.sin(Math.PI * i / size))
const reverse = Uint16Array.from({length: size}, (_, i) => {
  let result = 0
  for (let bit = 0; bit < 10; bit++) result = result * 2 + ((i >> bit) & 1)
  return result
})
const cosine = Float64Array.from({length: size / 2}, (_, i) => Math.cos(2 * Math.PI * i / size))
const sine = Float64Array.from({length: size / 2}, (_, i) => Math.sin(2 * Math.PI * i / size))
function fft(real: Float64Array, imag: Float64Array, inverse = false) {
  for (let i = 0; i < size; i++) {
    const j = reverse[i]
    if (j <= i) continue
    const r = real[i], v = imag[i]
    real[i] = real[j]; imag[i] = imag[j]
    real[j] = r; imag[j] = v
  }
  for (let width = 2; width <= size; width *= 2) {
    const half = width / 2
    for (let i = 0; i < size; i += width) for (let j = 0; j < half; j++) {
      const a = i + j, b = a + half, k = j * size / width
      const w = sine[k] * (inverse ? 1 : -1), c = cosine[k]
      const r = c * real[b] - w * imag[b], v = w * real[b] + c * imag[b]
      real[b] = real[a] - r; imag[b] = imag[a] - v
      real[a] += r; imag[a] += v
    }
  }
}

export function denoise(input: Float32Array, strength: number) {
  if (strength <= 0) return input
  const real = new Float64Array(size), imag = new Float64Array(size)
  const output = new Float32Array(input.length)
  const frames = Math.ceil(input.length / hop)
  const samples = Math.min(96, Math.max(1, frames - 1))
  const bins = Array.from({length: hop + 1}, () => new Float64Array(samples))
  function analyze(offset: number) {
    for (let i = 0; i < size; i++) real[i] = (input[offset + i] ?? 0) * window[i]
    imag.fill(0)
    fft(real, imag)
  }
  for (let sample = 0; sample < samples; sample++) {
    analyze(Math.floor(sample * Math.max(0, frames - 2) / Math.max(1, samples - 1)) * hop)
    for (let k = 0; k <= hop; k++) bins[k][sample] = real[k] ** 2 + imag[k] ** 2
  }
  // The lower spectral quantile estimates stationary noise while ignoring louder events.
  const profile = bins.map(values => values.sort()[Math.floor(samples * 0.2)] * 3.4)
  for (let offset = -hop; offset < input.length; offset += hop) {
    analyze(offset)
    for (let k = 0; k < size; k++) {
      const power = real[k] ** 2 + imag[k] ** 2
      const ratio = profile[Math.min(k, size - k)] / Math.max(power, 1e-12)
      const gain = Math.sqrt(Math.max((1 - 0.88 * strength) ** 2, 1 - strength * ratio))
      real[k] *= gain
      imag[k] *= gain
    }
    fft(real, imag, true)
    for (let i = Math.max(0, -offset); i < Math.min(size, input.length - offset); i++) {
      output[offset + i] += real[i] * window[i] / size
    }
  }
  return output
}
