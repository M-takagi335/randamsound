export interface Edit { start: number; end: number; noise: number; gain: number }
export interface Clip { id: string; asset: string; name: string; duration: number; enabled: boolean; edit: Edit }
export interface Track {
  id: string; name: string; clips: Clip[]; volume: number; muted: boolean; solo: boolean;
  mode: 'interval' | 'continuous' | 'loop';
  interval: 'fixed' | 'random'; min: number; max: number;
  basis: 'start' | 'end'; selection: 'random' | 'different' | 'order';
}
export interface Project { id: string; name: string; volume: number; tracks: Track[] }
export const id = () => crypto.randomUUID()
export const newTrack = (n: number): Track => ({
  id: id(), name: 'トラック ' + n, clips: [], volume: 0.7, muted: false, solo: false,
  mode: 'interval', interval: 'random', min: 3, max: 5, basis: 'start', selection: 'different'
})
export const newProject = (name = '新規プロジェクト'): Project => ({
  id: id(), name, volume: 0.8, tracks: [newTrack(1)]
})
export const defaultEdit = (duration: number): Edit => ({start: 0, end: duration, noise: 0, gain: 1})
export function choose(track: Track, previous?: string, random = Math.random) {
  const clips = track.clips.filter(clip => clip.enabled)
  if (track.selection === 'order') {
    return clips[(clips.findIndex(clip => clip.id === previous) + 1) % clips.length]
  }
  const choices = track.selection === 'different' && clips.length > 1
    ? clips.filter(clip => clip.id !== previous) : clips
  return choices[Math.floor(random() * choices.length)]
}
export const delay = (track: Track, random = Math.random) => track.interval === 'fixed'
  ? track.min : track.min + (track.max - track.min) * random()
export const nextStart = (track: Track, start: number, duration: number, random = Math.random) =>
  track.mode === 'continuous' ? start + duration
    : start + (track.basis === 'end' ? duration : 0) + delay(track, random)
export const clock = (s: number) => {
  const seconds = Math.max(0, Math.floor(s))
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':')
}
export const percent = (n: number) => Math.round(n * 100) + '%'
export function peakOf(channels: Float32Array[], start = 0, end = channels[0].length) {
  let peak = 0
  for (const data of channels) for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(data[i]))
  return peak
}
