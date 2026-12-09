import type { Mixer } from './audio'
import { clock } from './model'

export async function openRecorder(mixer: Mixer, save: (blob: Blob) => Promise<void>) {
  const dialog = document.createElement('dialog')
  dialog.innerHTML = `<div class="dialog-head"><div><div class="caption">音声素材</div><h2>マイク録音</h2></div><button data-close aria-label="閉じる">×</button></div>
    <div class="editor-body"><strong class="record-time">00:00</strong><label class="record-meter">入力レベル <meter aria-label="マイク入力レベル" min="0" max="1" low=".15" high=".85" optimum=".55" value="0"></meter></label>
    <label class="record-noise"><input type="checkbox" checked> マイクのノイズ抑制を使用</label>
    <p class="editor-message" role="status">録音を開始するとマイクの使用許可を求められます。</p></div>
    <div class="dialog-actions dialog-footer"><button data-cancel>キャンセル</button><span></span><button data-start class="primary">● 録音開始</button><button data-save disabled>■ 停止して追加</button></div>`
  const find = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!
  const start = find<HTMLButtonElement>('[data-start]')
  const stop = find<HTMLButtonElement>('[data-save]')
  const suppress = find<HTMLInputElement>('input')
  const message = find('p')
  const time = find('.record-time')
  const meter = find<HTMLMeterElement>('meter')
  let stream: MediaStream | undefined
  let recorder: MediaRecorder | undefined
  let source: MediaStreamAudioSourceNode | undefined
  let animation = 0
  let closed = false
  let keep = false
  const release = () => {
    cancelAnimationFrame(animation)
    stream?.getTracks().forEach(track => track.stop())
    source?.disconnect()
  }
  const close = () => dialog.close()
  dialog.addEventListener('close', () => {
    closed = true
    keep = false
    if (recorder?.state === 'recording') recorder.stop()
    release()
    dialog.remove()
  }, {once: true})
  find('[data-close]').onclick = close
  find('[data-cancel]').onclick = close
  start.onclick = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      message.textContent = '録音にはHTTPSまたはlocalhostとMediaRecorder対応ブラウザが必要です。'
      return
    }
    if (mixer.paused) { message.textContent = '全体の一時停止を解除してから録音してください。'; return }
    start.disabled = suppress.disabled = true
    message.textContent = 'マイクの許可を待っています…'
    try {
      // Resume inside the click gesture, in particular for Safari.
      const unlock = mixer.unlock()
      void unlock.catch(() => {})
      stream = await navigator.mediaDevices.getUserMedia({audio: {
        noiseSuppression: suppress.checked, echoCancellation: false, autoGainControl: false
      }})
      if (closed) { release(); return }
      await unlock
      if (closed) { release(); return }
      const analyser = mixer.ctx.createAnalyser()
      analyser.fftSize = 512
      source = mixer.ctx.createMediaStreamSource(stream)
      source.connect(analyser)
      const formats = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']
      const mimeType = formats.find(format => MediaRecorder.isTypeSupported(format))
      recorder = new MediaRecorder(stream, mimeType ? {mimeType} : undefined)
      const parts: Blob[] = []
      recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data) }
      recorder.onerror = () => {
        keep = false
        release()
        start.disabled = suppress.disabled = false
        stop.disabled = true
        message.textContent = '録音中にエラーが発生しました。'
      }
      recorder.onstop = async () => {
        release()
        stop.disabled = true
        if (closed || !keep) return
        message.textContent = '録音した素材を保存しています…'
        try {
          const blob = new Blob(parts, {type: recorder?.mimeType || parts[0]?.type})
          if (!blob.size) throw new Error('録音データが空です。')
          await save(blob)
          close()
        } catch (error) {
          message.textContent = String(error)
          start.disabled = suppress.disabled = false
        }
      }
      recorder.start(1000)
      stop.disabled = false
      message.textContent = '録音中'
      const began = performance.now()
      const data = new Float32Array(analyser.fftSize)
      function display() {
        analyser.getFloatTimeDomainData(data)
        meter.value = data.reduce((max, n) => Math.max(max, Math.abs(n)), 0)
        time.textContent = clock((performance.now() - began) / 1000)
        animation = requestAnimationFrame(display)
      }
      display()
    } catch {
      release()
      if (!closed) {
        start.disabled = suppress.disabled = false
        message.textContent = 'マイクを開始できませんでした。ブラウザの権限と入力デバイスを確認してください。'
      }
    }
  }
  stop.onclick = () => {
    if (recorder?.state !== 'recording') return
    keep = true
    stop.disabled = true
    recorder.stop()
    release()
  }
  document.body.append(dialog)
  dialog.showModal()
}
