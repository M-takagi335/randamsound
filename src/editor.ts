import type { Mixer } from './audio'
import { defaultEdit, type Clip, type Edit } from './model'

export async function openEditor(mixer: Mixer, clip: Clip, commit: (edit: Edit) => void) {
  mixer.stopPreview()
  const dialog = document.createElement('dialog')
  dialog.innerHTML = `<div class="dialog-head"><div><div class="caption">音声編集</div><h2></h2></div><button data-close aria-label="閉じる">×</button></div>
    <div class="editor-body">
      <label class="zoom">波形ズーム<input type="range" min="1" max="32" value="1" step="1" data-zoom aria-label="波形ズーム"><output data-scale>1×</output></label>
      <canvas aria-label="音声波形。選択範囲の端をドラッグできます。"></canvas>
      <label class="zoom">表示位置<input type="range" min="0" max="1" value="0" step=".001" data-pan aria-label="波形の表示位置" disabled></label>
      <div class="editor-grid"><label>開始（秒）<input type="number" min="0" step="any" data-field="start"></label>
        <label>終了（秒）<input type="number" min="0" step="any" data-field="end"></label><button data-silence>前後の無音を除く</button></div>
      <div class="editor-grid"><label>ノイズ除去の強度<input type="range" min="0" max="1" step=".01" data-field="noise"><output data-noise></output></label>
        <label>素材の音量<input type="range" min="0" max="4" step=".01" data-field="gain"><output data-gain></output></label></div>
      <div class="dialog-actions"><button data-before>処理前を試聴</button><button data-after>処理後を試聴</button><button data-stop>試聴停止</button></div>
      <p data-message role="status" class="editor-message">波形を読み込んでいます…</p>
    </div><div class="dialog-actions dialog-footer"><button data-reset>編集をリセット</button><span></span><button data-cancel>キャンセル</button><button class="primary" data-save>編集を確定</button></div>`
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!
  find('h2').textContent = clip.name
  const message = find('[data-message]')
  const field = (name: string) => find<HTMLInputElement>('[data-field=' + name + ']')
  const canvas = find<HTMLCanvasElement>('canvas')
  const zoom = find<HTMLInputElement>('[data-zoom]')
  const pan = find<HTMLInputElement>('[data-pan]')
  const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button')].filter(b => !b.matches('[data-close],[data-cancel]'))
  const toggle = (disabled: boolean) => buttons.forEach(b => { b.disabled = disabled })
  const close = () => dialog.close()
  let closed = false
  let check = 0
  let audition = 0
  const resize = new ResizeObserver(() => draw())
  dialog.addEventListener('close', () => {
    closed = true
    mixer.stopPreview()
    resize.disconnect()
    dialog.remove()
  }, {once: true})
  find('[data-close]').onclick = close
  find('[data-cancel]').onclick = close
  document.body.append(dialog)
  dialog.showModal()
  toggle(true)
  let original: AudioBuffer
  try { original = await mixer.buffer(clip, 0) } catch (error) {
    message.textContent = '音声を読み込めませんでした。' + String(error)
    return
  }
  if (closed) return
  let edit = {...clip.edit}
  const channels = Array.from({length: original.numberOfChannels}, (_, i) => original.getChannelData(i))
  const view = () => {
    const width = clip.duration / Number(zoom.value)
    return {width, start: (clip.duration - width) * Number(pan.value)}
  }
  function draw() {
    if (closed) return
    const rect = canvas.getBoundingClientRect()
    const columns = Math.max(1, Math.round(rect.width))
    const height = Math.max(1, Math.round(rect.height))
    const dpr = Math.min(2, window.devicePixelRatio)
    canvas.width = columns * dpr
    canvas.height = height * dpr
    const context = canvas.getContext('2d')!
    context.scale(dpr, dpr)
    const {start, width} = view()
    const x = (seconds: number) => (seconds - start) / width * columns
    const first = x(edit.start), last = x(edit.end)
    const theme = getComputedStyle(dialog)
    context.fillStyle = theme.getPropertyValue('--wave-selection')
    context.fillRect(first, 0, last - first, height)
    context.strokeStyle = theme.getPropertyValue('--line')
    context.beginPath()
    context.moveTo(0, height / 2)
    context.lineTo(columns, height / 2)
    context.stroke()
    context.strokeStyle = theme.getPropertyValue('--wave-line')
    context.beginPath()
    for (let i = 0; i < columns; i++) {
      const a = Math.floor((start + i / columns * width) * original.sampleRate)
      const b = Math.min(original.length, Math.ceil((start + (i + 1) / columns * width) * original.sampleRate))
      const step = Math.max(1, Math.floor((b - a) / 96))
      let lo = 0, hi = 0
      for (const data of channels) for (let sample = a; sample < b; sample += step) {
        lo = Math.min(lo, data[sample])
        hi = Math.max(hi, data[sample])
      }
      context.moveTo(i + .5, height * (0.5 - hi * 0.43))
      context.lineTo(i + .5, height * (0.5 - lo * 0.43) + .5)
    }
    context.stroke()
    context.fillStyle = theme.getPropertyValue('--accent-text')
    for (const handle of [first, last]) {
      if (handle < 0 || handle > columns) continue
      const edge = Math.max(0, Math.min(columns - 3, handle - 1))
      context.fillRect(edge, 0, 3, height)
      context.fillRect(Math.max(0, Math.min(columns - 10, handle - 5)), 6, 10, 15)
    }
  }
  async function checkPeak() {
    const request = ++check
    const snapshot = {...edit}
    message.textContent = snapshot.noise ? '処理後のピークを計算中…' : 'ピークを計算中…'
    try {
      const audio = await mixer.buffer(clip, snapshot.noise)
      let peak = 0
      const a = Math.floor(snapshot.start * audio.sampleRate)
      const b = Math.min(audio.length, Math.ceil(snapshot.end * audio.sampleRate))
      for (let c = 0; c < audio.numberOfChannels; c++) {
        const data = audio.getChannelData(c)
        for (let offset = a; offset < b; offset += 262144) {
          for (let i = offset; i < Math.min(offset + 262144, b); i++) peak = Math.max(peak, Math.abs(data[i]))
          if (b - a > 262144) await new Promise(resolve => setTimeout(resolve, 0))
          if (request !== check || closed) return
        }
      }
      if (request !== check || closed) return
      const level = peak * snapshot.gain
      message.textContent = (level > 1 ? 'クリッピングの可能性があります。' : '') + 'ピーク ' +
        (level ? (20 * Math.log10(level)).toFixed(1) + ' dBFS' : '−∞ dBFS')
      message.classList.toggle('warning', level > 1)
    } catch (error) {
      if (request === check && !closed) message.textContent = String(error)
    }
  }
  let peakTimer: ReturnType<typeof setTimeout>
  function sync(refreshPeak = true) {
    field('start').value = String(Number(edit.start.toFixed(6)))
    field('end').value = String(Number(edit.end.toFixed(6)))
    field('end').max = String(clip.duration)
    field('start').max = String(clip.duration)
    field('noise').value = String(edit.noise)
    field('gain').value = String(edit.gain)
    find('[data-noise]').textContent = Math.round(edit.noise * 100) + '%'
    find('[data-gain]').textContent = Math.round(edit.gain * 100) + '%'
    draw()
    if (refreshPeak) {
      check++
      clearTimeout(peakTimer)
      peakTimer = setTimeout(() => { if (!closed) void checkPeak() }, 300)
    }
  }
  const minimumLength = Math.min(clip.duration, .001)
  function setStartEnd(which: 'start' | 'end', value: number, peak = true) {
    edit[which] = which === 'start' ? Math.min(edit.end - minimumLength, Math.max(0, value))
      : Math.max(edit.start + minimumLength, Math.min(clip.duration, value))
    sync(peak)
  }
  for (const key of ['start', 'end'] as const) {
    field(key).onchange = () => {
      const value = field(key).valueAsNumber
      if (Number.isFinite(value)) setStartEnd(key, value)
      else sync(false)
    }
  }
  for (const key of ['gain', 'noise'] as const) field(key).oninput = () => {
    edit[key] = Number(field(key).value)
    sync()
  }
  zoom.oninput = () => {
    pan.disabled = zoom.value === '1'
    find('[data-scale]').textContent = zoom.value + '×'
    draw()
  }
  pan.oninput = draw
  let handle: 'start' | 'end' | undefined
  function pointerTime(event: PointerEvent) {
    const bounds = canvas.getBoundingClientRect()
    const {start, width} = view()
    return start + (event.clientX - bounds.left) / bounds.width * width
  }
  canvas.onpointerdown = event => {
    const time = pointerTime(event)
    handle = Math.abs(time - edit.start) < Math.abs(time - edit.end) ? 'start' : 'end'
    canvas.setPointerCapture(event.pointerId)
    setStartEnd(handle, time, false)
  }
  canvas.onpointermove = event => { if (handle) setStartEnd(handle, pointerTime(event), false) }
  canvas.onlostpointercapture = () => { handle = undefined; sync() }
  find('[data-silence]').onclick = async () => {
    const button = find<HTMLButtonElement>('[data-silence]')
    button.disabled = true
    message.textContent = '無音部分を検出中…'
    const threshold = 0.0032
    let first = original.length, last = -1
    for (const samples of channels) {
      for (let i = 0; i < first; i++) {
        if (Math.abs(samples[i]) >= threshold) { first = i; break }
        if (i && i % 262144 === 0) await new Promise(resolve => setTimeout(resolve, 0))
        if (closed) return
      }
      for (let i = samples.length - 1; i > last; i--) {
        if (Math.abs(samples[i]) >= threshold) { last = i; break }
        if (i % 262144 === 0) await new Promise(resolve => setTimeout(resolve, 0))
        if (closed) return
      }
    }
    button.disabled = false
    if (last < first) { message.textContent = '無音以外の範囲を検出できませんでした。'; return }
    edit.start = Math.max(0, first / original.sampleRate - .015)
    edit.end = Math.min(clip.duration, (last + 1) / original.sampleRate + .015)
    sync()
  }
  async function preview(after: boolean) {
    const request = ++audition
    try {
      await mixer.audition({...clip, edit: after ? {...edit} : {...edit, noise: 0, gain: 1}})
    } catch (error) {
      if (!closed && request === audition) message.textContent = String(error)
    }
  }
  find('[data-before]').onclick = () => void preview(false)
  find('[data-after]').onclick = () => void preview(true)
  find('[data-stop]').onclick = () => { audition++; mixer.stopPreview() }
  find('[data-reset]').onclick = () => { edit = defaultEdit(clip.duration); sync() }
  find('[data-save]').onclick = async () => {
    const snapshot = {...edit}
    toggle(true)
    try {
      if (snapshot.noise) {
        message.textContent = 'ノイズ除去を処理しています…'
        await mixer.buffer(clip, snapshot.noise)
      }
      if (!closed) { commit(snapshot); close() }
    } catch (error) {
      message.textContent = String(error)
      toggle(false)
    }
  }
  toggle(false)
  resize.observe(canvas)
  sync()
}
