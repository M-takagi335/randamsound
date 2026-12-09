import encoderUrl from '../node_modules/@breezystack/lamejs/dist/lamejs.js?url&no-inline'
import type { Mp3Encoder } from '@breezystack/lamejs'

type Request = {type: 'init'; sampleRate: number} | {type: 'pcm'; left: Float32Array; right: Float32Array} | {type: 'finish'}
let encoder: Mp3Encoder
const frameSize = 1152

function pcm16(channel: Float32Array, start: number, end: number) {
  const pcm = new Int16Array(end - start)
  for (let i = start; i < end; i++) {
    const sample = Math.max(-1, Math.min(1, channel[i]))
    pcm[i - start] = Math.round(sample * (sample < 0 ? 32768 : 32767))
  }
  return pcm
}

self.onmessage = async ({data}: MessageEvent<Request>) => {
  try {
    const parts: ArrayBuffer[] = []
    if (data.type === 'init') {
      const url = new URL(encoderUrl, self.location.origin).href
      const {Mp3Encoder: Encoder} = await import(/* @vite-ignore */ url) as typeof import('@breezystack/lamejs')
      encoder = new Encoder(2, data.sampleRate, 192)
    } else if (data.type === 'pcm') {
      for (let start = 0; start < data.left.length; start += frameSize) {
        const end = Math.min(start + frameSize, data.left.length)
        const frame = encoder.encodeBuffer(pcm16(data.left, start, end), pcm16(data.right, start, end))
        if (frame.length) parts.push(Uint8Array.from(frame).buffer)
      }
    } else {
      const tail = encoder.flush()
      if (tail.length) parts.push(Uint8Array.from(tail).buffer)
    }
    postMessage({parts}, {transfer: parts})
  } catch (error) {
    postMessage({error: String(error)})
  }
}
