import './style.css'
import { Mixer } from './audio'
import { openEditor } from './editor'
import { openRecorder } from './record'
import { canExportMp3, openMp3Export } from './mp3'
import { id, newProject, newTrack, defaultEdit, clock, percent, type Project, type Track, type Clip } from './model'
import * as storage from './storage'

const app = document.querySelector<HTMLDivElement>('#app')!
app.innerHTML = `
  <header class="site-header"><div class="frame header-inner">
    <div class="brand"><span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span>randamsound<small>ランダム音声ミキサー</small></span></div>
    <button id="theme" type="button" class="quiet">☀ ライト</button>
  </div></header>
  <main class="frame">
    <section class="project-bar" aria-label="プロジェクト管理">
      <div><div class="caption">プロジェクト</div><h1 id="project-title">読み込み中</h1></div>
      <div class="project-actions"><select id="project-picker" aria-label="プロジェクトを切り替え"></select>
        <button id="new-project">＋ 新規</button><details id="project-menu"><summary>管理 <span aria-hidden="true">⌄</span></summary>
          <div class="menu"><button data-project="rename">名前を変更</button><button data-project="duplicate">複製</button>
          <button data-project="export">ZIPにエクスポート</button><button data-project="import">ZIPをインポート</button>
          <button data-project="remove" class="danger">プロジェクトを削除</button></div>
        </details>
        <input id="import-file" type="file" accept=".zip,application/zip" hidden>
      </div>
    </section>
    <section class="transport" aria-label="全体の再生操作">
      <div class="trans-controls"><button id="play-all" class="primary">▶ 全体再生</button>
        <button id="pause-all">Ⅱ 一時停止</button><button id="stop-all">■ 停止</button>
        <button id="mp3-export" class="outline" disabled>MP3書き出し</button></div>
      <div class="elapsed"><span class="caption"><i id="state-dot"></i><span id="play-state">停止中</span></span><strong id="elapsed">00:00</strong></div>
      <div class="master"><label for="master">マスター音量</label><output id="master-value">80%</output>
        <input id="master" type="range" min="0" max="1" step="0.01"><meter id="master-meter" aria-label="出力レベル" min="0" max="1" low=".3" high=".85" optimum=".55" value="0"></meter></div>
    </section>
    <div id="notice" role="status" hidden></div>
    <div class="track-heading"><div><h2>トラック <span id="count"></span></h2><p>トラックごとに音声と再生タイミングを設定できます。</p></div><button id="add-track" class="outline">＋ トラックを追加</button></div>
    <div id="tracks"></div>
    <footer><span id="save-status">端末内に保存</span><p>音声は端末内で処理・保存します。ブラウザデータを削除すると消えるため、必要に応じてZIPで保存してください。<br>画面ロックやバックグラウンドでは、OSやブラウザが再生を中断する場合があります。</p></footer>
  </main>`

function get<T extends HTMLElement = HTMLElement>(key: string) {
  return document.getElementById(key) as T
}
const escape = (value: string) => value.replace(/[&<>"']/g, ch =>
  ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch]!)
const tracks = get('tracks')
const picker = get<HTMLSelectElement>('project-picker')
const master = get<HTMLInputElement>('master')
const importFile = get<HTMLInputElement>('import-file')
let current: Project
let catalog: Project[] = []
let pendingSave: Promise<void> = Promise.resolve()
let noticeTimeout: ReturnType<typeof setTimeout>
let changingProject = false
let uploads = 0
const unsavedAssets = new Map<string, Blob>()

function report(message: string, error = true) {
  const notice = get('notice')
  notice.hidden = false
  notice.textContent = message
  notice.classList.toggle('error', error)
  clearTimeout(noticeTimeout)
  if (!error) noticeTimeout = setTimeout(() => { notice.hidden = true }, 5000)
}
function failure(error: unknown) {
  report(error instanceof Error ? error.message : String(error))
}
const mixer = new Mixer(report)
function projectOptions() {
  get('project-title').textContent = current.name
  picker.replaceChildren(...catalog.map(project => new Option(project.name, project.id)))
  picker.value = current.id
}
function selectProject(project: Project) {
  mixer.stop()
  current = project
  localStorage.setItem('randamsound-project', project.id)
  mixer.setProject(project)
  render()
}
function editProject(project: Project, redraw = true, assets: Map<string, Blob> = new Map()) {
  current = project
  catalog = catalog.map(p => p.id === project.id ? project : p)
  mixer.setProject(current)
  get('save-status').textContent = '保存中…'
  for (const [key, blob] of assets) unsavedAssets.set(key, blob)
  const snapshot = new Map(unsavedAssets)
  const save = storage.save(project, snapshot)
  pendingSave = save
  void save.then(() => {
    for (const key of snapshot.keys()) unsavedAssets.delete(key)
    if (pendingSave === save) get('save-status').textContent = '端末内に保存済み'
  }).catch(error => {
    get('save-status').textContent = '保存エラー'
    failure(error)
  })
  if (redraw) render()
  return save
}
function updateTrack(key: string, patch: Partial<Track>, redraw = true) {
  editProject({...current, tracks: current.tracks.map(track => track.id === key ? {...track, ...patch} : track)}, redraw)
}
function updateClip(key: string, clipId: string, patch: Partial<Clip>, redraw = true) {
  const track = current.tracks.find(t => t.id === key)
  if (track) updateTrack(key, {clips: track.clips.map(clip => clip.id === clipId ? {...clip, ...patch} : clip)}, redraw)
}
function options<T extends string>(choices: [T, string][], value: T) {
  return choices.map(([key, label]) => `<option value="${key}" ${key === value ? 'selected' : ''}>${label}</option>`).join('')
}
function clipRow(clip: Clip) {
  return `<li class="clip" data-clip="${clip.id}">
    <button data-do="preview" class="audition" aria-label="${escape(clip.name)}を試聴">▶</button>
    <span class="clip-title"><strong>${escape(clip.name)}</strong><small>${(clip.edit.end - clip.edit.start).toFixed(2)} 秒 <span data-live></span></small></span>
    <label class="clip-volume"><input type="range" min="0" max="4" step=".01" value="${clip.edit.gain}" data-field="gain" aria-label="${escape(clip.name)}の音量"><output>${percent(clip.edit.gain)}</output></label>
    <label class="include"><input type="checkbox" data-field="enabled" ${clip.enabled ? 'checked' : ''}> 再生対象</label>
    <button data-do="edit">編集</button><button data-do="clip-name">改名</button><button data-do="clip-remove" class="danger">削除</button>
  </li>`
}
function trackCard(track: Track, index: number) {
  const hasInterval = track.mode === 'interval'
  const range = track.interval === 'random'
  return `<article class="track" data-track="${track.id}">
    <div class="track-top">
      <span class="track-icon" aria-hidden="true">≋</span>
      <div class="track-name"><h3>${escape(track.name)}</h3><small data-track-status>停止中</small></div>
      <div class="track-actions">
        <button data-do="toggle" class="outline" ${track.clips.some(c => c.enabled) ? '' : 'disabled'}>▶ 再生</button>
        <button data-do="muted" aria-pressed="${track.muted}">ミュート</button><button data-do="solo" aria-pressed="${track.solo}">ソロ</button>
        <details><summary aria-label="トラック操作">•••</summary><div class="menu">
          <button data-do="track-name">名前を変更</button><button data-do="duplicate">トラックを複製</button>
          <button data-do="up" ${index === 0 ? 'disabled' : ''}>上へ移動</button><button data-do="down" ${index + 1 === current.tracks.length ? 'disabled' : ''}>下へ移動</button>
          <button data-do="remove" class="danger">トラックを削除</button></div></details>
      </div>
    </div>
    <div class="settings">
      <label>再生モード<select data-field="mode">${options([['interval','間隔指定'],['continuous','連続'],['loop','ループ']], track.mode)}</select></label>
      ${hasInterval ? `<label>間隔<select data-field="interval">${options([['fixed','固定'],['random','ランダム']], track.interval)}</select></label>
      <label>${range ? '最小（秒）' : '固定（秒）'}<input type="number" step="any" min=".05" max="86400" value="${track.min}" data-field="min" required></label>
      ${range ? `<label>最大（秒）<input type="number" step="any" min=".05" max="86400" value="${track.max}" data-field="max" required></label>` : ''}
      <label>間隔の起点<select data-field="basis">${options([['start','再生開始から'],['end','再生終了から']], track.basis)}</select></label>` : ''}
      <label>音声の選択<select data-field="selection">${options([['different','連続重複なし'],['random','完全ランダム'],['order','登録順']], track.selection)}</select></label>
      <label class="track-volume"><span>トラック音量 <output>${percent(track.volume)}</output></span><input type="range" min="0" max="1" step=".01" value="${track.volume}" data-field="volume"></label>
    </div>
    <section class="materials" aria-label="音声素材">
      <div class="materials-heading"><h4>音声素材 <span>${track.clips.length}</span></h4><div>
        <button data-do="record">● 録音</button><button data-do="upload">＋ ファイル追加</button>
        <input type="file" data-upload hidden multiple accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.webm,.opus,.flac"></div></div>
      ${track.clips.length ? `<ul>${track.clips.map(clipRow).join('')}</ul>` :
        '<div class="empty"><span aria-hidden="true">♫</span><strong>音声素材を追加</strong><small>音声ファイルをここにドロップ、またはマイクで録音</small></div>'}
    </section>
  </article>`
}
function render() {
  const focused = document.activeElement
  const focusedTrack = focused?.closest<HTMLElement>('[data-track]')?.dataset.track
  const focusField = focused instanceof HTMLElement ? focused.dataset.field : undefined
  projectOptions()
  master.value = String(current.volume)
  get('master-value').textContent = percent(current.volume)
  get('count').textContent = String(current.tracks.length)
  tracks.innerHTML = current.tracks.map(trackCard).join('') || '<p class="empty">トラックを追加すると、録音やファイル登録ができます。</p>'
  if (focusedTrack && focusField) {
    tracks.querySelector<HTMLElement>(`[data-track="${focusedTrack}"] [data-field="${focusField}"]`)?.focus({preventScroll: true})
  }
  updateStatus()
}
function updateStatus() {
  if (!current) return
  const available = current.tracks.some(t => t.clips.some(c => c.enabled))
  get<HTMLButtonElement>('play-all').disabled = !available
  get<HTMLButtonElement>('mp3-export').disabled = !canExportMp3(current)
  get<HTMLButtonElement>('pause-all').disabled = !mixer.running
  get<HTMLButtonElement>('stop-all').disabled = !mixer.running && !current.tracks.some(t => t.clips.some(c => mixer.isPreviewing(c.id)))
  get('pause-all').textContent = mixer.paused ? '▶ 再開' : 'Ⅱ 一時停止'
  get('play-state').textContent = mixer.paused ? '一時停止中' : mixer.running ? '再生中' : '停止中'
  get('state-dot').classList.toggle('active', mixer.running && !mixer.paused)
  get('elapsed').textContent = clock(mixer.elapsed)
  get<HTMLMeterElement>('master-meter').value = mixer.level
  for (const card of tracks.querySelectorAll<HTMLElement>('[data-track]')) {
    const track = current.tracks.find(t => t.id === card.dataset.track)!
    const status = mixer.status(track.id)
    const live = new Set(status?.clips)
    const names = track.clips.filter(clip => live.has(clip.id)).map(clip => clip.name)
    const next = status && Number.isFinite(status.remaining) && !(status.loading && status.remaining === 0)
      ? '次回 ' + status.remaining.toFixed(1) + ' 秒' : ''
    const text = status ? [mixer.paused ? '一時停止中' : '', names.join('・'), next || (status.loading ? '読み込み中' : 'ループ')].filter(Boolean).join(' / ') : '停止中'
    card.classList.toggle('playing', Boolean(status) && !mixer.paused)
    card.querySelector('[data-track-status]')!.textContent = text
    const toggle = card.querySelector<HTMLButtonElement>('[data-do="toggle"]')!
    toggle.textContent = status ? '■ 停止' : '▶ 再生'
    toggle.disabled = !status && !track.clips.some(c => c.enabled)
    for (const row of card.querySelectorAll<HTMLElement>('[data-clip]')) {
      const previewing = mixer.isPreviewing(row.dataset.clip!)
      row.classList.toggle('playing-clip', live.has(row.dataset.clip!) || Boolean(previewing))
      row.querySelector('[data-live]')!.textContent = live.has(row.dataset.clip!) ? '・再生中' : previewing ? '・試聴中' : ''
      const button = row.querySelector<HTMLButtonElement>('.audition')!
      button.textContent = previewing ? '■' : '▶'
      button.setAttribute('aria-label', (previewing ? '試聴を停止 ' : '試聴 ') + (row.querySelector('strong')?.textContent ?? ''))
    }
  }
}
function promptName(label: string, value: string) {
  return window.prompt(label, value)?.trim().slice(0, 120)
}
async function addFiles(key: string, files: {blob: Blob; name: string}[]) {
  if (changingProject) throw new Error('プロジェクトの処理が終わってから音声を追加してください。')
  const projectId = current.id
  uploads++
  const accepted: Clip[] = []
  const assets = new Map<string, Blob>()
  const errors: string[] = []
  try {
    for (const {blob, name} of files) {
      try {
        if (blob.size > 256 * 1024 ** 2) throw new Error('1ファイル256 MBまでです。')
        const decoded = await mixer.decode(blob)
        const duration = decoded.duration
        if (duration < 0.001) throw new Error('音声が短すぎます。')
        const asset = id()
        assets.set(asset, blob)
        accepted.push({id: id(), asset, name: name.slice(0,120), duration, enabled: true, edit: defaultEdit(duration)})
      } catch {
        errors.push(name + '（形式またはサイズを確認してください）')
      }
    }
    if (current.id !== projectId || !current.tracks.some(t => t.id === key)) return
    if (accepted.length) {
      const project = {...current, tracks: current.tracks.map(t => t.id === key ? {...t, clips: [...t.clips, ...accepted]} : t)}
      await editProject(project, true, assets)
    }
    if (errors.length) report('登録できなかった音声: ' + errors.join('、'))
    else if (accepted.length) report(accepted.length + ' 件の音声を追加しました。', false)
    if (!accepted.length && files.length === 1) throw new Error('音声を登録できませんでした。形式と録音時間を確認してください。')
  } finally {
    uploads--
  }
}
const fromFiles = (files: FileList) => [...files].map(file => ({blob: file, name: file.name.replace(/\.[^.]+$/, '') || file.name}))
tracks.addEventListener('change', event => {
  const input = event.target as HTMLInputElement | HTMLSelectElement
  const track = current.tracks.find(t => t.id === input.closest<HTMLElement>('[data-track]')?.dataset.track)
  if (!track) return
  if (input instanceof HTMLInputElement && input.files?.length) {
    void addFiles(track.id, fromFiles(input.files)).catch(failure)
    input.value = ''
    return
  }
  const field = input.dataset.field
  const clipId = input.closest<HTMLElement>('[data-clip]')?.dataset.clip
  if (field === 'enabled' && clipId && input instanceof HTMLInputElement) {
    updateClip(track.id, clipId, {enabled: input.checked}, false)
  }
  if (field === 'min' || field === 'max') {
    const value = Number(input.value)
    const min = field === 'min' ? value : track.min
    const max = field === 'max' ? value : track.max
    if (!input.value || !Number.isFinite(value) || value < .05 || value > 86400 ||
      track.interval === 'random' && min > max) {
      report('間隔は0.05～86,400秒で、最小値を最大値以下にしてください。')
      input.value = String(track[field])
      return
    }
    updateTrack(track.id, {[field]: value}, false)
  }
  if (field === 'interval') updateTrack(track.id, {interval: input.value as Track['interval'], max: Math.max(track.min, track.max)})
  if (field === 'mode') updateTrack(track.id, {mode: input.value as Track['mode']})
  if (field === 'basis') updateTrack(track.id, {basis: input.value as Track['basis']}, false)
  if (field === 'selection') updateTrack(track.id, {selection: input.value as Track['selection']}, false)
})
tracks.addEventListener('input', event => {
  const input = event.target as HTMLInputElement
  const key = input.closest<HTMLElement>('[data-track]')?.dataset.track
  if (!key || input.type !== 'range') return
  const clipId = input.closest<HTMLElement>('[data-clip]')?.dataset.clip
  const value = Number(input.value)
  const output = input.parentElement?.querySelector('output')
  if (output) output.textContent = percent(value)
  if (clipId) updateClip(key, clipId, {edit: {...current.tracks.find(t => t.id === key)!.clips.find(c => c.id === clipId)!.edit, gain: value}}, false)
  else updateTrack(key, {volume: value}, false)
})
tracks.addEventListener('click', event => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-do]')
  const card = button?.closest<HTMLElement>('[data-track]')
  const track = current.tracks.find(t => t.id === card?.dataset.track)
  if (!track || !button || !card) return
  const clip = track.clips.find(c => c.id === button.closest<HTMLElement>('[data-clip]')?.dataset.clip)
  const action = button.dataset.do
  const menu = button.closest('details')
  if (menu) menu.open = false
  if (action === 'toggle') {
    if (mixer.status(track.id)) mixer.stop(track.id)
    else void mixer.start([track]).catch(failure)
  }
  if (action === 'upload') card.querySelector<HTMLInputElement>('[data-upload]')!.click()
  if (action === 'record') void openRecorder(mixer, blob => addFiles(track.id, [{blob, name: '録音 ' + new Date().toLocaleTimeString('ja-JP')}]))
  if (action === 'muted' || action === 'solo') {
    updateTrack(track.id, {[action]: !track[action]}, false)
    button.setAttribute('aria-pressed', String(!track[action]))
  }
  if (action === 'track-name') {
    const name = promptName('トラック名', track.name)
    if (name) updateTrack(track.id, {name})
  }
  if (action === 'duplicate') {
    const copy = {...structuredClone(track), id: id(), name: track.name + '（複製）',
      clips: track.clips.map(c => ({...c, id: id()}))}
    const copyTracks = [...current.tracks]
    copyTracks.splice(copyTracks.indexOf(track) + 1, 0, copy)
    editProject({...current, tracks: copyTracks})
  }
  if (action === 'up' || action === 'down') {
    const newTracks = [...current.tracks]
    const index = newTracks.indexOf(track)
    const target = index + (action === 'up' ? -1 : 1)
    if (target >= 0 && target < newTracks.length) {
      ;[newTracks[index], newTracks[target]] = [newTracks[target], newTracks[index]]
      editProject({...current, tracks: newTracks})
    }
  }
  if (action === 'remove' && confirm(track.name + 'を削除しますか？')) {
    mixer.stop(track.id)
    mixer.stopPreview()
    editProject({...current, tracks: current.tracks.filter(t => t.id !== track.id)})
    if (!uploads) void pendingSave.then(() => storage.collect()).catch(failure)
  }
  if (!clip) return
  if (action === 'preview') {
    if (mixer.isPreviewing(clip.id)) mixer.stopPreview()
    else void mixer.audition(clip).catch(failure)
  }
  if (action === 'edit') void openEditor(mixer, clip, edit => updateClip(track.id, clip.id, {edit})).catch(failure)
  if (action === 'clip-name') {
    const name = promptName('音声素材名', clip.name)
    if (name) updateClip(track.id, clip.id, {name})
  }
  if (action === 'clip-remove' && confirm(clip.name + 'を削除しますか？')) {
    mixer.stopPreview()
    updateTrack(track.id, {clips: track.clips.filter(c => c.id !== clip.id)})
    if (!uploads) void pendingSave.then(() => storage.collect()).catch(failure)
  }
})
tracks.addEventListener('dragover', event => {
  const card = (event.target as HTMLElement).closest('[data-track]')
  if (!card || !event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  card.classList.add('drop')
})
tracks.addEventListener('dragleave', event => {
  const card = (event.target as HTMLElement).closest('[data-track]')
  if (!card?.contains(event.relatedTarget as Node | null)) card?.classList.remove('drop')
})
tracks.addEventListener('drop', event => {
  const card = (event.target as HTMLElement).closest<HTMLElement>('[data-track]')
  if (!card || !event.dataTransfer?.files.length) return
  event.preventDefault()
  card.classList.remove('drop')
  void addFiles(card.dataset.track!, fromFiles(event.dataTransfer.files)).catch(failure)
})
master.oninput = () => {
  const volume = Number(master.value)
  get('master-value').textContent = percent(volume)
  editProject({...current, volume}, false)
}

function runProject(operation: () => Promise<void>) {
  if (changingProject) return
  if (uploads) { report('音声の登録が終わってからプロジェクトを切り替えてください。'); return }
  changingProject = true
  void operation().catch(failure).finally(() => { changingProject = false; projectOptions() })
}
async function create(project: Project) {
  await storage.save(project)
  catalog.push(project)
  selectProject(project)
}
picker.onchange = () => {
  const project = catalog.find(p => p.id === picker.value)
  if (project) runProject(async () => { await pendingSave; selectProject(project) })
  picker.value = current.id
}
get('new-project').onclick = () => {
  const name = promptName('プロジェクト名', '新規プロジェクト')
  if (name) runProject(() => create(newProject(name)))
}
get('project-menu').onclick = event => {
  const action = (event.target as HTMLElement).closest<HTMLButtonElement>('button')?.dataset.project
  if (!action) return
  get<HTMLDetailsElement>('project-menu').open = false
  if (action === 'import') { importFile.click(); return }
  const project = current
  if (action === 'rename') {
    const name = promptName('プロジェクト名', project.name)
    if (name) editProject({...project, name})
  }
  if (action === 'duplicate') runProject(async () => {
    await pendingSave
    await create({...structuredClone(project), id: id(), name: project.name + '（複製）'})
  })
  if (action === 'export') runProject(async () => {
    await pendingSave
    report('バックアップを書き出しています…', false)
    const url = URL.createObjectURL(await storage.backup(project))
    const link = document.createElement('a')
    link.href = url
    link.download = project.name.replace(/[\\/:*?"<>|]/g, '_') + '.zip'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    report('バックアップを書き出しました。', false)
  })
  if (action === 'remove' && confirm(project.name + 'を削除しますか？')) runProject(async () => {
    await pendingSave
    const other = catalog.find(p => p.id !== project.id)
    if (other) selectProject(other)
    else await create(newProject())
    await storage.collect(project.id)
    catalog = catalog.filter(p => p.id !== project.id)
  })
}
importFile.onchange = () => {
  const file = importFile.files?.[0]
  importFile.value = ''
  if (!file) return
  runProject(async () => {
    report('バックアップを読み込んでいます…', false)
    const project = await storage.restore(file)
    catalog.push(project)
    selectProject(project)
    report('バックアップを読み込みました。', false)
  })
}
get('add-track').onclick = () => editProject({...current, tracks: [...current.tracks, newTrack(current.tracks.length + 1)]})
get('play-all').onclick = () => void mixer.start(current.tracks).catch(failure)
get('pause-all').onclick = () => void mixer.togglePause().catch(failure)
get('stop-all').onclick = () => mixer.stop()
get('mp3-export').onclick = () => openMp3Export(mixer, current)
const themeButton = get('theme')
function setTheme(theme: string) {
  document.documentElement.dataset.theme = theme
  themeButton.textContent = theme === 'light' ? '◐ ダーク' : '☀ ライト'
  themeButton.setAttribute('aria-label', theme === 'light' ? 'ダークモードに切り替え' : 'ライトモードに切り替え')
  localStorage.setItem('randamsound-theme', theme)
}
setTheme(localStorage.getItem('randamsound-theme') ?? 'dark')
themeButton.onclick = () => setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light')
document.addEventListener('click', event => {
  const target = event.target as HTMLElement
  for (const menu of document.querySelectorAll<HTMLDetailsElement>('details[open]')) if (!menu.contains(target)) menu.open = false
})
document.addEventListener('keydown', event => {
  if (event.code !== 'Space' || event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
    document.querySelector('dialog[open]') || (event.target as HTMLElement).closest('input,textarea,select,button,summary,[contenteditable]') || !current) return
  event.preventDefault()
  if (mixer.running) void mixer.togglePause().catch(failure)
  else void mixer.start(current.tracks).catch(failure)
})
async function initialize() {
  catalog = await storage.projects()
  const project = catalog.find(p => p.id === localStorage.getItem('randamsound-project')) ?? catalog[0]
  if (project) selectProject(project)
  else await create(newProject())
  setInterval(updateStatus, 100)
}
void initialize().catch(error => {
  failure(error)
  for (const button of document.querySelectorAll<HTMLButtonElement>('main button')) button.disabled = true
})
