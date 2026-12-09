import { Unzip, UnzipInflate, Zip, ZipPassThrough } from 'fflate'
import { id, type Project } from './model'

const db = new Promise<IDBDatabase>((resolve, reject) => {
  const request = indexedDB.open('randamsound', 1)
  request.onupgradeneeded = () => {
    request.result.createObjectStore('projects', {keyPath: 'id'})
    request.result.createObjectStore('assets')
  }
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})
async function read<T>(store: string, query?: string) {
  const database = await db
  return new Promise<T>((resolve, reject) => {
    const table = database.transaction(store).objectStore(store)
    const request = query === undefined ? table.getAll() : table.get(query)
    request.onsuccess = () => resolve(request.result as T)
    request.onerror = () => reject(request.error)
  })
}
export const projects = () => read<Project[]>('projects')
export const asset = async (key: string) => {
  const blob = await read<Blob | undefined>('assets', key)
  if (!blob) throw new Error('音声データが見つかりません。')
  return blob
}
export async function save(project: Project, assets: Map<string, Blob> = new Map()) {
  const snapshot = structuredClone(project)
  const database = await db
  return new Promise<void>((resolve, reject) => {
    const tx = database.transaction(['projects', 'assets'], 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    tx.objectStore('projects').put(snapshot)
    for (const [key, blob] of assets) tx.objectStore('assets').put(blob, key)
  })
}
export async function collect(removeId?: string) {
  const database = await db
  return new Promise<void>((resolve, reject) => {
    const tx = database.transaction(['projects', 'assets'], 'readwrite')
    const projects = tx.objectStore('projects')
    const assets = tx.objectStore('assets')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    if (removeId) projects.delete(removeId)
    const request = projects.getAll()
    request.onsuccess = () => {
      const used = new Set((request.result as Project[]).flatMap(p => p.tracks.flatMap(t => t.clips.map(c => c.asset))))
      const keys = assets.getAllKeys()
      keys.onsuccess = () => {
        for (const key of keys.result) if (!used.has(String(key))) assets.delete(key)
      }
    }
  })
}

export async function backup(project: Project) {
  const output: BlobPart[] = []
  let zipError: Error | null = null
  const zip = new Zip((error, data) => {
    if (error) zipError = error
    else output.push(Uint8Array.from(data).buffer)
  })
  async function add(name: string, blob: Blob) {
    const file = new ZipPassThrough(name)
    zip.add(file)
    const reader = blob.stream().getReader()
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      file.push(chunk.value)
    }
    file.push(new Uint8Array(), true)
  }
  const assets: Record<string, string> = Object.create(null)
  for (const key of new Set(project.tracks.flatMap(t => t.clips.map(c => c.asset)))) {
    const blob = await asset(key)
    assets[key] = blob.type
    await add('audio/' + key, blob)
  }
  await add('project.json', new Blob([JSON.stringify({version: 1, project, assets})]))
  zip.end()
  if (zipError) throw zipError
  return new Blob(output, {type: 'application/zip'})
}

const numberIn = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
function validProject(p: Project) {
  return p && typeof p.name === 'string' && numberIn(p.volume, 0, 1) && Array.isArray(p.tracks)
    && p.tracks.every(t => t && typeof t.name === 'string' && numberIn(t.volume, 0, 1)
      && ['interval', 'continuous', 'loop'].includes(t.mode) && ['fixed','random'].includes(t.interval)
      && ['start','end'].includes(t.basis) && ['random','different','order'].includes(t.selection)
      && typeof t.muted === 'boolean' && typeof t.solo === 'boolean'
      && numberIn(t.min, 0.05, 86400) && numberIn(t.max, 0.05, 86400)
      && (t.interval === 'fixed' || t.max >= t.min) && Array.isArray(t.clips)
      && t.clips.every(c => c && typeof c.name === 'string' && typeof c.enabled === 'boolean'
        && typeof c.asset === 'string' && /^[a-f0-9-]{36}$/.test(c.asset)
        && numberIn(c.duration, 0.001, 86400) && c.edit
        && numberIn(c.edit.start, 0, c.duration) && numberIn(c.edit.end, c.edit.start, c.duration)
        && c.edit.end > c.edit.start && numberIn(c.edit.gain, 0, 4) && numberIn(c.edit.noise, 0, 1)))
}
export async function restore(blob: Blob) {
  const files = new Map<string, BlobPart[]>()
  let total = 0
  const unzip = new Unzip(file => {
    if (files.has(file.name) || !/^(project\.json|audio\/[a-f0-9-]{36})$/.test(file.name)) {
      throw new Error('対応するバックアップ形式ではありません。')
    }
    const parts: BlobPart[] = []
    let entrySize = 0
    files.set(file.name, parts)
    file.ondata = (error, data) => {
      if (error) throw error
      total += data.length
      entrySize += data.length
      if (total > 1024 ** 3 || (file.name === 'project.json' && entrySize > 8 * 1024 ** 2)) {
        throw new Error('バックアップの展開サイズが上限を超えています。')
      }
      parts.push(Uint8Array.from(data).buffer)
    }
    file.start()
  })
  unzip.register(UnzipInflate)
  const reader = blob.stream().getReader()
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      unzip.push(chunk.value)
    }
    unzip.push(new Uint8Array(), true)
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
  const manifest = JSON.parse(await new Blob(files.get('project.json') ?? []).text())
  if (manifest?.version !== 1 || !validProject(manifest.project)) {
    throw new Error('バックアップの設定を読み取れません。')
  }
  const project: Project = manifest.project
  project.id = id()
  project.name += '（インポート）'
  const assets = new Map<string, Blob>()
  const ids = new Map<string, string>()
  for (const track of project.tracks) {
    track.id = id()
    for (const clip of track.clips) {
      clip.id = id()
      const original = clip.asset
      let key = ids.get(original)
      if (!key) {
        const parts = files.get('audio/' + original)
        if (!parts?.length) throw new Error('バックアップに必要な音声がありません。')
        const type = manifest.assets?.[original]
        key = id()
        ids.set(original, key)
        assets.set(key, new Blob(parts, {type: typeof type === 'string' ? type : ''}))
      }
      clip.asset = key
    }
  }
  await save(project, assets)
  return project
}
