import { denoise } from './dsp'
self.onmessage = (event: MessageEvent<{samples: Float32Array; strength: number}>) => {
  const output = denoise(event.data.samples, event.data.strength)
  postMessage(output, {transfer: [output.buffer]})
}
