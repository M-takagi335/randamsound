import { createVoice, maxOverlaps, mixOutput, type Mixer, type Voice } from './audio'
import { choose, clock, nextStart, type Clip, type Project } from './model'

const sampleRate = 44100
const maxSeconds = 600
const maxEvents = 20_000
const maxSourceBytes = 160 * 1024 ** 2

function includedTracks(project: Project) {
  const solo = project.tracks.some(track => track.solo)
  return project.tracks.filter(track => !track.muted && (!solo || track.solo) &&
    track.volume > 0 && track.clips.some(clip => clip.enabled && clip.edit.gain > 0))
}

export function canExportMp3(project: Project) {
  return project.volume > 0 && includedTracks(project).length > 0
}

async function renderAudio(mixer: Mixer, project: Project, duration: number, progress: (text: string) => void) {
  const tracks = includedTracks(project)
  const ctx = new OfflineAudioContext(2, duration * sampleRate, sampleRate)
  const master = ctx.createGain()
  master.gain.value = project.volume
  mixOutput(ctx, master, ctx.destination)
  const buffers = new Map<string, AudioBuffer>()
  let sourceBytes = 0
  let events = 0
  async function getBuffer(clip: Clip) {
    const key = clip.asset + '/' + clip.edit.noise
    const cached = buffers.get(key)
    if (cached) return cached
    const buffer = await mixer.buffer(clip)
    sourceBytes += buffer.length * buffer.numberOfChannels * 4
    if (sourceBytes > maxSourceBytes) throw new Error('書き出しに使用する音声が大きすぎます。トラックや素材を減らしてください。')
    buffers.set(key, buffer)
    return buffer
  }
  for (const track of tracks) {
    progress('書き出し準備中 · ' + track.name)
    const gain = ctx.createGain()
    gain.gain.value = track.volume
    gain.connect(master)
    let active: Voice[] = []
    let previous: string | undefined
    let at = 0
    while (at < duration) {
      const clip = choose(track, previous)
      if (!clip) break
      if (++events > maxEvents) throw new Error('再生回数が上限を超えました。書き出し時間を短くするか、再生間隔を長くしてください。')
      if (events % 256 === 0) await new Promise(resolve => setTimeout(resolve, 0))
      const buffer = await getBuffer(clip)
      const loop = track.mode === 'loop'
      const voice = createVoice(ctx, clip, buffer, gain, at, loop)
      if (loop) break
      active = active.filter(other => other.end > at)
      if (active.length >= maxOverlaps) active.shift()!.source.stop(at)
      active.push(voice)
      previous = clip.id
      at = nextStart(track, at, voice.end - at)
    }
  }
  progress('音声をミックスしています…')
  return ctx.startRendering()
}

async function exportMp3(mixer: Mixer, project: Project, duration: number, progress: (text: string) => void) {
  const worker = new Worker(new URL('./mp3.worker.ts', import.meta.url), {type: 'module'})
  const parts: ArrayBuffer[] = []
  type Response = {part?: ArrayBuffer; error?: string}
  async function send(data: object, transfer: Transferable[] = []) {
    const result = await new Promise<Response>((resolve, reject) => {
      worker.onmessage = (event: MessageEvent<Response>) => resolve(event.data)
      worker.onerror = () => reject(new Error('MP3エンコーダーを実行できませんでした。'))
      worker.onmessageerror = () => reject(new Error('MP3エンコーダーとの通信に失敗しました。'))
      worker.postMessage(data, transfer)
    })
    if (result.error) throw new Error('MP3の変換に失敗しました。' + result.error)
    if (result.part?.byteLength) parts.push(result.part)
  }
  try {
    const [render, init] = await Promise.allSettled([
      renderAudio(mixer, project, duration, progress),
      send({type: 'init', sampleRate})
    ])
    if (render.status === 'rejected') throw render.reason
    if (init.status === 'rejected') throw init.reason
    const audio = render.value
    progress('MP3に変換中 · 0%')
    const chunk = 1152 * 96
    const channels = [audio.getChannelData(0), audio.getChannelData(1)]
    let percent = 0
    for (let offset = 0; offset < audio.length; offset += chunk) {
      const end = Math.min(offset + chunk, audio.length)
      const [left, right] = channels.map(channel => channel.slice(offset, end))
      await send({type: 'pcm', left, right}, [left.buffer, right.buffer])
      const current = Math.floor(end / audio.length * 100)
      if (current !== percent) progress('MP3に変換中 · ' + (percent = current) + '%')
    }
    await send({type: 'finish'})
    return new Blob(parts, {type: 'audio/mpeg'})
  } finally {
    worker.terminate()
  }
}

export function openMp3Export(mixer: Mixer, project: Project) {
  const dialog = document.createElement('dialog')
  dialog.setAttribute('aria-labelledby', 'mp3-title')
  dialog.innerHTML = `<form>
    <div class="dialog-head"><h2 id="mp3-title">全体ミックスをMP3に書き出す</h2><button type="button" data-close aria-label="閉じる">×</button></div>
    <div class="editor-body">
      <p class="editor-message">1秒～10分。再生せずに、開始位置から指定の長さを書き出します。</p>
      <div class="editor-grid">
        <label>分<input name="minutes" type="number" min="0" max="10" step="1" value="1" required autofocus></label>
        <label>秒<input name="seconds" type="number" min="0" max="59" step="1" value="0" required></label>
      </div>
      <p class="editor-message" data-message role="status"></p>
      <a class="encoder-license" href="${import.meta.env.BASE_URL}licenses/lamejs.txt" target="_blank" rel="noopener">MP3エンコーダーのライセンス</a>
    </div>
    <div class="dialog-actions dialog-footer">
      <button type="submit" class="primary">MP3を作成</button>
      <a class="download" hidden>MP3をダウンロード</a>
    </div>
  </form>`
  const form = dialog.querySelector('form')!
  const close = dialog.querySelector<HTMLButtonElement>('[data-close]')!
  const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!
  const message = form.querySelector<HTMLElement>('[data-message]')!
  const minutes = form.elements.namedItem('minutes') as HTMLInputElement
  const seconds = form.elements.namedItem('seconds') as HTMLInputElement
  const download = form.querySelector<HTMLAnchorElement>('.download')!
  let busy = false
  let url: string | undefined
  function clearDownload() {
    download.hidden = true
    download.removeAttribute('href')
    if (url) URL.revokeObjectURL(url)
    url = undefined
  }
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault() })
  dialog.addEventListener('close', () => { clearDownload(); dialog.remove() }, {once:true})
  close.onclick = () => dialog.close()
  form.onsubmit = async event => {
    event.preventDefault()
    if (busy) return
    const duration = 60 * minutes.valueAsNumber + seconds.valueAsNumber
    clearDownload()
    if (!Number.isInteger(duration) || duration < 1 || duration > maxSeconds) {
      message.classList.add('warning')
      message.textContent = '書き出し時間は1秒～10分で指定してください。'
      return
    }
    busy = true
    close.disabled = submit.disabled = minutes.disabled = seconds.disabled = true
    message.classList.remove('warning')
    const progress = (text: string) => { message.textContent = text }
    try {
      url = URL.createObjectURL(await exportMp3(mixer, project, duration, progress))
      download.href = url
      download.download = (project.name.replace(/[\\/:*?"<>|]/g, '_') || 'randamsound') + '.mp3'
      download.hidden = false
      progress(clock(duration) + ' のMP3を作成しました。')
      download.focus()
    } catch (error) {
      message.classList.add('warning')
      progress(error instanceof Error ? error.message : String(error))
    } finally {
      busy = false
      close.disabled = submit.disabled = minutes.disabled = seconds.disabled = false
    }
  }
  document.body.append(dialog)
  dialog.showModal()
}
