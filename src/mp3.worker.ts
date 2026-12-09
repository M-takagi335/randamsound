import { createEncoder, type WasmMediaEncoder } from 'wasm-media-encoders/esnext'
import encoderUrl from 'wasm-media-encoders/wasm/mp3?url&no-inline'

type Request = {type: 'init'; sampleRate: 44100} | {type: 'pcm'; left: Float32Array; right: Float32Array} | {type: 'finish'}
let encoder: WasmMediaEncoder<'audio/mpeg'>

self.onmessage = async ({data}: MessageEvent<Request>) => {
  try {
    if (data.type === 'init') {
      const url = new URL(encoderUrl, self.location.origin).href
      encoder = await createEncoder('audio/mpeg', url)
      encoder.configure({channels: 2, sampleRate: data.sampleRate, outputSampleRate: data.sampleRate, bitrate: 192})
      postMessage({})
      return
    }
    const encoded = data.type === 'pcm' ? encoder.encode([data.left, data.right]) : encoder.finalize()
    // The encoder reuses its WASM buffer on the next call.
    const part = encoded.slice().buffer
    postMessage({part}, {transfer: [part]})
  } catch (error) {
    postMessage({error: String(error)})
  }
}
