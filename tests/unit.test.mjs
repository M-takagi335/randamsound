import { test } from 'node:test'
import assert from 'node:assert/strict'
import { choose, defaultEdit, delay, newTrack, nextStart } from '../src/model.ts'
import { denoise } from '../src/dsp.ts'

const clip = id => ({id, asset: id, name: id, duration: 1, enabled: true, edit: defaultEdit(1)})

test('fixed, random, end-relative and continuous schedules', () => {
  const track = newTrack(1)
  assert.equal(delay(track, () => 0), 3)
  assert.equal(delay(track, () => .999), 4.998)
  assert.equal(nextStart(track, 1, 9, () => .5), 5)
  assert.equal(nextStart({...track, basis: 'end'}, 1, 9, () => .5), 14)
  assert.equal(nextStart({...track, interval: 'fixed', min: .25}, 1, 9), 1.25)
  assert.equal(nextStart({...track, mode: 'continuous'}, 1, 9), 10)
})

test('random selection honors exclusions and handles the single-clip case', () => {
  const one = clip('one'), two = clip('two'), disabled = {...clip('three'), enabled:false}
  const track = {...newTrack(1), clips: [one, two, disabled]}
  assert.equal(choose(track, 'one', () => 0), two)
  assert.equal(choose(track, 'two', () => .99), one)
  assert.equal(choose({...track, selection:'random'}, 'one', () => 0), one)
  assert.equal(choose({...track, selection:'order'}, 'one'), two)
  assert.equal(choose({...track, selection:'order'}, 'two'), one)
  assert.equal(choose({...track, clips: [two]}, 'two'), two)
  assert.equal(choose({...track, clips: [disabled]}), undefined)
})

test('spectral denoising attenuates noise and retains a stronger short tone', () => {
  const rate = 16000, signal = new Float32Array(rate)
  let rng = 3456
  for (let i = 0; i < rate; i++) {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    signal[i] = .09 * (rng / 2 ** 31 - 1) + .045 * Math.sin(i * 2 * Math.PI * 250 / rate)
    if (i >= 6800 && i < 9500) signal[i] += .58 * Math.sin(i * 2 * Math.PI * 1500 / rate)
  }
  const result = denoise(signal, .95)
  const rms = (data, a, b) => Math.sqrt(data.slice(a, b).reduce((sum,x) => sum + x*x, 0) / (b-a))
  assert.ok(rms(result, 1800, 5800) < .68 * rms(signal, 1800, 5800))
  assert.ok(rms(result, 7400, 9000) > .88 * rms(signal, 7400, 9000))
  assert.equal(denoise(signal, 0), signal)
})
