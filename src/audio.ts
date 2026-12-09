import { asset } from './storage'
import { choose, nextStart, type Clip, type Project, type Track } from './model'

export type Voice = {source: AudioBufferSourceNode; gain: GainNode; clipId: string; when: number; end: number}
export const maxOverlaps = 32
export function mixOutput(ctx: BaseAudioContext, master: GainNode, destination: AudioNode) {
  const limiter = ctx.createDynamicsCompressor()
  limiter.threshold.value = -8
  limiter.knee.value = 3
  limiter.ratio.value = 20
  limiter.attack.value = 0.003
  const clipper = ctx.createWaveShaper()
  clipper.curve = Float32Array.from({length: 4097}, (_, i) => Math.max(-0.99, Math.min(0.99, i / 2048 - 1)))
  master.connect(limiter).connect(clipper).connect(destination)
}

export function createVoice(ctx: BaseAudioContext, clip: Clip, buffer: AudioBuffer,
  destination: AudioNode, when: number, loop: boolean): Voice {
  const source = ctx.createBufferSource()
  const gain = ctx.createGain()
  const {edit} = clip
  const end = Math.min(buffer.duration, edit.end)
  if (end <= edit.start) throw new Error('有効な再生範囲を設定してください。')
  source.buffer = buffer
  source.loop = loop
  source.loopStart = edit.start
  source.loopEnd = end
  gain.gain.value = edit.gain
  source.connect(gain).connect(destination)
  if (loop) source.start(when, edit.start)
  else source.start(when, edit.start, end - edit.start)
  return {source, gain, clipId: clip.id, when, end: loop ? Infinity : when + end - edit.start}
}
type Playback = {
  track: Track; gain: GainNode; voices: Set<Voice>; at: number; previous?: string;
  loading: boolean; revision: number
}
type Cached = {promise: Promise<AudioBuffer>; bytes: number}
export class Mixer {
  private context?: AudioContext
  private master?: GainNode
  private analyser?: AnalyserNode
  private worklet?: AudioWorkletNode
  private workletConnected = false
  private timer?: ReturnType<typeof setInterval>
  private cache = new Map<string, Cached>()
  private playing = new Map<string, Playback>()
  private starting = new Map<string, symbol>()
  private preview?: Voice
  private project?: Project
  private started?: number
  private meter = new Float32Array(512)
  paused = false
  constructor(private report: (text: string) => void) {}

  get ctx() {
    if (this.context) return this.context
    const ctx = this.context = new AudioContext()
    this.master = ctx.createGain()
    this.analyser = ctx.createAnalyser()
    this.analyser.fftSize = this.meter.length
    mixOutput(ctx, this.master, this.analyser)
    this.analyser.connect(ctx.destination)
    if (this.project) this.master.gain.value = this.project.volume
    if (ctx.audioWorklet) void ctx.audioWorklet.addModule(import.meta.env.BASE_URL + 'audio-clock.js').then(() => {
      this.worklet = new AudioWorkletNode(ctx, 'audio-clock', {numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1]})
      this.worklet.port.onmessage = () => this.tick()
      this.syncWorklet()
    }).catch(() => {})
    return ctx
  }
  async unlock() {
    if (this.ctx.state !== 'running') await this.ctx.resume()
    this.paused = false
  }
  private syncWorklet() {
    if (!this.worklet || !this.context) return
    const needed = this.playing.size > 0
    if (needed === this.workletConnected) return
    if (needed) this.worklet.connect(this.context.destination)
    else this.worklet.disconnect()
    this.workletConnected = needed
  }
  decode(blob: Blob) {
    return blob.arrayBuffer().then(data => this.ctx.decodeAudioData(data))
  }
  buffer(clip: Clip, noise = clip.edit.noise): Promise<AudioBuffer> {
    const key = clip.asset + '/' + noise
    const cached = this.cache.get(key)
    if (cached) {
      this.cache.delete(key)
      this.cache.set(key, cached)
      return cached.promise
    }
    const entry: Cached = {bytes: 0, promise: Promise.resolve().then(async () => {
      const original = noise ? await this.buffer(clip, 0) : await this.decode(await asset(clip.asset))
      const buffer = noise ? await this.processNoise(original, noise) : original
      entry.bytes = buffer.length * buffer.numberOfChannels * 4
      let total = [...this.cache.values()].reduce((sum, item) => sum + item.bytes, 0)
      for (const [oldKey, old] of this.cache) {
        if (total <= 96 * 1024 ** 2) break
        if (oldKey === key || !old.bytes) continue
        total -= old.bytes
        this.cache.delete(oldKey)
      }
      if (entry.bytes > 96 * 1024 ** 2) this.cache.delete(key)
      return buffer
    }).catch(error => {
      this.cache.delete(key)
      throw error
    })}
    this.cache.set(key, entry)
    return entry.promise
  }
  private async processNoise(original: AudioBuffer, strength: number) {
    const {length, numberOfChannels, sampleRate} = original
    const result = this.ctx.createBuffer(numberOfChannels, length, sampleRate)
    const worker = new Worker(new URL('./noise.worker.ts', import.meta.url), {type: 'module'})
    try {
      for (let channel = 0; channel < numberOfChannels; channel++) {
        const samples = original.getChannelData(channel).slice()
        const output = await new Promise<Float32Array<ArrayBuffer>>((resolve, reject) => {
          worker.onmessage = event => resolve(event.data)
          worker.onerror = () => reject(new Error('ノイズ除去処理に失敗しました。'))
          worker.postMessage({samples, strength}, [samples.buffer])
        })
        result.copyToChannel(output, channel)
      }
      return result
    } finally {
      worker.terminate()
    }
  }
  setProject(project: Project) {
    this.project = project
    if (this.master) this.master.gain.setTargetAtTime(project.volume, this.ctx.currentTime, 0.02)
    for (const [key, playback] of this.playing) {
      const track = project.tracks.find(t => t.id === key)
      if (!track) {
        this.stop(key)
        continue
      }
      const old = playback.track
      const clipChanged = old.clips.some(clip => {
        const current = track.clips.find(c => c.id === clip.id)
        return (!current?.enabled && clip.enabled) || current && (
          current.edit.start !== clip.edit.start || current.edit.end !== clip.edit.end ||
          current.edit.noise !== clip.edit.noise
        )
      })
      const modeChanged = track.mode !== old.mode
      const timingChanged = modeChanged || track.interval !== old.interval || track.min !== old.min
        || track.max !== old.max || track.basis !== old.basis || track.selection !== old.selection
      const additions = track.clips.some(c => c.enabled && !old.clips.some(o => o.id === c.id && o.enabled))
      if (timingChanged || clipChanged || additions) {
        playback.revision++
        const now = this.ctx.currentTime
        let last: Voice | undefined
        for (const voice of playback.voices) {
          const current = track.clips.find(c => c.id === voice.clipId)
          const prior = old.clips.find(c => c.id === voice.clipId)
          if (!current?.enabled || modeChanged || voice.when > now || !prior ||
            current.edit.start !== prior.edit.start || current.edit.end !== prior.edit.end || current.edit.noise !== prior.edit.noise) {
            this.kill(voice)
            playback.voices.delete(voice)
          } else if (!last || voice.when > last.when) last = voice
        }
        playback.previous = last?.clipId ?? playback.previous
        playback.at = last ? track.mode === 'loop' ? Infinity :
          Math.max(now + 0.03, nextStart(track, last.when, last.end - last.when)) : now + 0.03
      }
      playback.track = track
      for (const voice of playback.voices) {
        const clip = track.clips.find(c => c.id === voice.clipId)
        if (clip) voice.gain.gain.setTargetAtTime(clip.edit.gain, this.ctx.currentTime, 0.015)
      }
    }
    this.updateGains()
    this.tick()
  }
  private updateGains() {
    const solo = this.project?.tracks.some(track => track.solo)
    for (const {track, gain} of this.playing.values()) {
      gain.gain.setTargetAtTime(track.muted || (solo && !track.solo) ? 0 : track.volume, this.ctx.currentTime, 0.02)
    }
  }
  async start(tracks: Track[]) {
    const token = Symbol()
    for (const track of tracks) this.starting.set(track.id, token)
    try {
      await this.unlock()
    } catch (error) {
      for (const track of tracks) if (this.starting.get(track.id) === token) this.starting.delete(track.id)
      throw error
    }
    this.stopPreview()
    const now = this.ctx.currentTime
    for (const requested of tracks) {
      if (this.starting.get(requested.id) !== token) continue
      this.starting.delete(requested.id)
      const track = this.project?.tracks.find(t => t.id === requested.id)
      if (!track?.clips.some(c => c.enabled) || this.playing.has(track.id)) continue
      const gain = this.ctx.createGain()
      gain.gain.value = 0
      gain.connect(this.master!)
      this.playing.set(track.id, {track, gain, voices: new Set(), at: now + 0.05, loading: false, revision: 0})
    }
    if (!this.playing.size) return
    this.syncWorklet()
    this.started ??= now
    this.updateGains()
    this.timer ??= setInterval(() => this.tick(), 35)
    this.tick()
  }
  private tick() {
    if (this.paused || this.context?.state !== 'running') return
    const now = this.context.currentTime
    for (const state of this.playing.values()) {
      if (state.loading || state.at > now + 0.24) continue
      const clip = choose(state.track, state.previous)
      if (clip) void this.schedule(state, clip)
      else this.stop(state.track.id)
    }
  }
  private async schedule(state: Playback, clip: Clip) {
    state.loading = true
    const {revision} = state
    try {
      const buffer = await this.buffer(clip)
      if (revision !== state.revision || this.playing.get(state.track.id) !== state) return
      const current = state.track.clips.find(c => c.id === clip.id)!
      const when = Math.max(state.at, this.ctx.currentTime + 0.02)
      const loop = state.track.mode === 'loop'
      const voice = createVoice(this.ctx, current, buffer, state.gain, when, loop)
      const overlapping = [...state.voices].filter(other => other.end > when)
      if (overlapping.length >= maxOverlaps) {
        const oldest = overlapping[0]
        this.kill(oldest)
        state.voices.delete(oldest)
      }
      state.voices.add(voice)
      voice.source.onended = () => {
        state.voices.delete(voice)
        this.kill(voice)
      }
      state.previous = current.id
      state.at = loop ? Infinity : nextStart(state.track, when, voice.end - when)
    } catch (error) {
      if (revision === state.revision && this.playing.get(state.track.id) === state) {
        this.stop(state.track.id)
        this.report(state.track.name + 'の再生に失敗しました。' + String(error))
      }
    } finally {
      state.loading = false
      if (this.playing.get(state.track.id) === state) queueMicrotask(() => this.tick())
    }
  }
  private kill(voice: Voice) {
    voice.source.onended = null
    try { voice.source.stop() } catch { /* already ended */ }
    voice.source.disconnect()
    voice.gain.disconnect()
  }
  stop(key?: string) {
    if (key) this.starting.delete(key)
    else this.starting.clear()
    for (const [id, state] of this.playing) {
      if (key && key !== id) continue
      state.revision++
      for (const voice of state.voices) this.kill(voice)
      state.voices.clear()
      state.gain.disconnect()
      this.playing.delete(id)
    }
    if (!key) this.stopPreview()
    if (this.playing.size) return
    this.syncWorklet()
    this.started = undefined
    clearInterval(this.timer)
    this.timer = undefined
    this.paused = false
  }
  async togglePause() {
    if (!this.playing.size) return
    if (this.paused) {
      await this.unlock()
      this.tick()
    } else {
      this.stopPreview()
      this.paused = true
      await this.ctx.suspend()
    }
  }
  private previewRevision = 0
  private previewPending?: string
  async audition(clip: Clip) {
    this.stopPreview()
    const revision = this.previewRevision
    if (this.paused) throw new Error('全体の一時停止を解除してから試聴してください。')
    this.previewPending = clip.id
    try {
      await this.unlock()
      const buffer = await this.buffer(clip)
      if (revision !== this.previewRevision) return
      const voice = createVoice(this.ctx, clip, buffer, this.master!, this.ctx.currentTime + 0.02, false)
      this.preview = voice
      voice.source.onended = () => this.stopPreview()
    } finally {
      if (revision === this.previewRevision) this.previewPending = undefined
    }
  }
  stopPreview() {
    this.previewRevision++
    this.previewPending = undefined
    if (this.preview) this.kill(this.preview)
    this.preview = undefined
  }
  isPreviewing(clipId: string) { return this.preview?.clipId === clipId || this.previewPending === clipId }
  status(trackId: string) {
    const state = this.playing.get(trackId)
    const now = this.context?.currentTime ?? 0
    return state && {
      clips: [...state.voices].filter(v => v.when <= now && v.end > now).map(v => v.clipId),
      remaining: Math.max(0, Math.min(state.at, ...[...state.voices].filter(v => v.when > now).map(v => v.when)) - now),
      loading: state.loading
    }
  }
  get running() { return this.playing.size > 0 }
  get elapsed() { return this.started === undefined ? 0 : this.ctx.currentTime - this.started }
  get level() {
    if (this.context?.state !== 'running') return 0
    this.analyser?.getFloatTimeDomainData(this.meter)
    return this.meter.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
  }
}
