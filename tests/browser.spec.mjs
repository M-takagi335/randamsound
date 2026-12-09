import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'

function wav(name, duration, frequency) {
  const sampleRate = 8000
  const samples = Math.round(duration * sampleRate)
  const bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(sampleRate, 24)
  bytes.writeUInt32LE(sampleRate * 2, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(samples * 2, 40)
  let rng = 5728
  for (let i = 0; i < samples; i++) {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    const t = i / sampleRate
    const sample = t > .12 && t < duration - .1 ? 14000 * Math.sin(t * 2 * Math.PI * frequency) : 0
    bytes.writeInt16LE(Math.round(sample + 1800 * (rng / 2 ** 31 - 1)), 44 + i * 2)
  }
  return {name, mimeType: 'audio/wav', buffer: bytes}
}

async function field(locator, name, value) {
  const input = locator.locator('[data-field="' + name + '"]')
  await input.fill(String(value))
  await input.press('Tab')
}
async function projectMenu(page, name) {
  await page.locator('#project-menu summary').click()
  await page.getByRole('button', {name, exact: true}).click()
}
test.beforeEach(async ({page}) => {
  await page.addInitScript(() => {
    window.voices = []
    const start = AudioBufferSourceNode.prototype.start
    const stop = AudioBufferSourceNode.prototype.stop
    const records = new WeakMap()
    AudioBufferSourceNode.prototype.start = function (...args) {
      const record = {at: args[0], offset: args[1], duration: args[2], length: this.buffer.duration, loop: this.loop, stopped: false}
      records.set(this, record)
      window.voices.push(record)
      return start.apply(this, args)
    }
    AudioBufferSourceNode.prototype.stop = function (...args) {
      const record = records.get(this)
      if (record) record.stopped = true
      return stop.apply(this, args)
    }
  })
  await page.goto('/')
  await expect(page.getByRole('heading', {name: '新規プロジェクト'})).toBeVisible()
})
test('mixes a long loop and fixed/random effects, changes live settings, pauses and cancels scheduled voices', async ({page}) => {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const effects = page.locator('.track').first()
  await effects.locator('[data-upload]').setInputFiles([wav('低い音.wav', .9, 330), wav('高い音.wav', 1.1, 660)])
  await expect(effects.locator('.clip')).toHaveCount(2)
  await page.getByRole('button', {name: '＋ トラックを追加'}).click()
  const music = page.locator('.track').nth(1)
  await music.locator('[data-upload]').setInputFiles(wav('3分の環境音.wav', 180, 220))
  await expect(music.locator('.clip')).toHaveCount(1)
  await music.locator('[data-field="mode"]').selectOption('loop')
  await effects.locator('[data-field="interval"]').selectOption('fixed')
  await field(effects, 'min', .35)
  await page.getByRole('button', {name:'▶ 全体再生'}).click()
  const effectVoices = () => page.evaluate(() => window.voices.filter(voice => !voice.loop))
  await expect.poll(async () => (await effectVoices()).length).toBeGreaterThanOrEqual(4)
  const fixed = await effectVoices()
  expect(fixed[0].length).not.toEqual(fixed[1].length)
  expect(fixed[1].at - fixed[0].at).toBeCloseTo(.35, 2)
  expect(fixed[2].at - fixed[1].at).toBeCloseTo(.35, 2)
  await expect.poll(() => page.evaluate(() => window.voices.some(v => v.loop && v.length >= 179))).toBeTruthy()
  await expect(music).toHaveClass(/playing/)
  await expect.poll(async () => Number(await page.locator('#master-meter').getAttribute('value'))).toBeGreaterThan(.005)
  const level = async () => Number(await page.locator('#master-meter').getAttribute('value'))
  await effects.getByRole('button', {name:'ソロ', exact:true}).click()
  await effects.locator('[data-field="gain"]').first().fill('0')
  await effects.locator('[data-field="gain"]').last().fill('0')
  await expect.poll(level).toBeLessThan(.001)
  await effects.locator('[data-field="gain"]').first().fill('1')
  await effects.locator('[data-field="gain"]').last().fill('1')
  await expect.poll(level).toBeGreaterThan(.005)
  await effects.locator('[data-field="volume"]').fill('0')
  await expect.poll(level).toBeLessThan(.001)
  await effects.locator('[data-field="volume"]').fill('.7')
  await effects.getByRole('button', {name:'ソロ', exact:true}).click()
  await page.locator('#master').fill('0')
  await expect.poll(level).toBeLessThan(.001)
  await page.locator('#master').fill('.8')
  await effects.locator('[data-field="interval"]').selectOption('random')
  await field(effects, 'min', .28)
  await field(effects, 'max', .48)
  const baseline = (await effectVoices()).length + 1
  await expect.poll(async () => (await effectVoices()).length).toBeGreaterThanOrEqual(baseline + 4)
  const random = (await effectVoices()).slice(baseline)
  for (let i = 1; i < random.length; i++) {
    expect(random[i].at - random[i - 1].at).toBeGreaterThanOrEqual(.28 - .001)
    expect(random[i].at - random[i - 1].at).toBeLessThanOrEqual(.48 + .03)
  }
  await page.locator('#pause-all').click()
  await expect(page.locator('#play-state')).toHaveText('一時停止中')
  const elapsed = await page.locator('#elapsed').textContent()
  await page.waitForTimeout(1100)
  await expect(page.locator('#elapsed')).toHaveText(elapsed)
  await page.locator('#pause-all').click()
  await expect(page.locator('#play-state')).toHaveText('再生中')
  await page.locator('#stop-all').click()
  await expect(page.locator('#play-state')).toHaveText('停止中')
  const stopped = await page.evaluate(() => window.voices.length)
  await page.waitForTimeout(650)
  expect(await page.evaluate(() => window.voices.length)).toBe(stopped)
  expect(await page.evaluate(() => window.voices.every(voice => voice.stopped))).toBeTruthy()
  expect(errors).toEqual([])
})
test('records with microphone permission, edits nondestructively, persists and restores a ZIP on mobile layout', async ({page, context}) => {
  await context.grantPermissions(['microphone'])
  await page.setViewportSize({width: 390, height: 844})
  const track = page.locator('.track').first()
  await track.getByRole('button', {name:'● 録音'}).click()
  await page.getByRole('button', {name:'● 録音開始'}).click()
  await expect(page.getByRole('dialog').getByText('録音中', {exact: true})).toBeVisible()
  await expect(page.locator('.record-time')).not.toHaveText('00:00')
  await page.getByRole('button', {name:'■ 停止して追加'}).click()
  await expect(track.locator('.clip')).toHaveCount(1)
  await track.locator('[data-upload]').setInputFiles(wav('編集する音.wav', 2, 500))
  await expect(track.locator('.clip')).toHaveCount(2)
  const clip = track.locator('.clip').nth(1)
  await clip.getByRole('button', {name:'編集', exact:true}).click()
  const editor = page.getByRole('dialog')
  await expect(editor.getByText(/ピーク/)).toBeVisible()
  await field(editor, 'start', .25)
  await field(editor, 'end', 1.25)
  await editor.locator('[data-field="gain"]').fill('4')
  await expect(editor.getByText(/クリッピング/)).toBeVisible()
  await editor.locator('[data-field="noise"]').fill('.65')
  await expect(editor.getByText(/ピーク .*dBFS/)).toBeVisible()
  await editor.getByRole('button', {name:'処理後を試聴'}).click()
  await expect.poll(() => page.evaluate(() => window.voices.at(-1)?.offset)).toBe(.25)
  await expect.poll(() => page.evaluate(() => window.voices.at(-1)?.duration)).toBe(1)
  await editor.getByRole('button', {name:'編集を確定'}).click()
  await expect(editor).toHaveCount(0)
  await expect(clip.getByText('1.00 秒')).toBeVisible()
  await expect(page.locator('#save-status')).toHaveText('端末内に保存済み')
  await page.reload()
  await expect(track.locator('.clip')).toHaveCount(2)
  await expect(track.getByText('1.00 秒')).toBeVisible()
  const download = page.waitForEvent('download')
  await projectMenu(page, 'ZIPにエクスポート')
  const zip = await download
  const path = await zip.path()
  expect(path).toBeTruthy()
  await page.locator('#import-file').setInputFiles(path)
  await expect(page.locator('#project-title')).toHaveText(/インポート/)
  await expect(track.locator('.clip')).toHaveCount(2)
  await expect(track.getByText('1.00 秒')).toBeVisible()
  await page.getByRole('button', {name:'ライトモードに切り替え'}).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
})

test('drops audio and manages tracks, material inclusion and projects using saved data', async ({page}) => {
  const track = page.locator('.track').first()
  const wavPayload = wav('素材.wav', 1, 440).buffer.toString('base64')
  const transfer = await page.evaluateHandle(data => {
    const transfer = new DataTransfer()
    const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0))
    transfer.items.add(new File([bytes], '素材.wav', {type:'audio/wav'}))
    return transfer
  }, wavPayload)
  await track.dispatchEvent('dragover', {dataTransfer: transfer})
  await track.dispatchEvent('drop', {dataTransfer: transfer})
  await transfer.dispose()
  await expect(track.locator('.clip')).toHaveCount(1)
  const include = track.getByRole('checkbox', {name:'再生対象'})
  await include.uncheck()
  await expect(page.locator('#play-all')).toBeDisabled()
  await include.check()
  await expect(page.locator('#play-all')).toBeEnabled()
  await track.locator('summary').click()
  await track.getByRole('button', {name:'トラックを複製'}).click()
  const copy = page.locator('.track').nth(1)
  await expect(copy).toContainText('（複製）')
  await copy.locator('summary').click()
  await copy.getByRole('button', {name:'上へ移動'}).click()
  await expect(track).toContainText('（複製）')
  await projectMenu(page, '複製')
  await expect(page.locator('#project-title')).toHaveText('新規プロジェクト（複製）')
  await page.locator('#project-picker').selectOption({label:'新規プロジェクト'})
  await expect(page.locator('#project-title')).toHaveText('新規プロジェクト')
  page.once('dialog', dialog => dialog.accept())
  await projectMenu(page, 'プロジェクトを削除')
  await expect(page.locator('#project-title')).toHaveText('新規プロジェクト（複製）')
  await expect(page.locator('.clip')).toHaveCount(2)
  await track.locator('summary').click()
  page.once('dialog', dialog => dialog.accept())
  await track.getByRole('button', {name:'トラックを削除'}).click()
  await expect(page.locator('.track')).toHaveCount(1)
  await page.getByRole('button', {name:'▶ 全体再生'}).click()
  await expect.poll(() => page.evaluate(() => window.voices.length)).toBeGreaterThan(0)
})

test('exports a 1-minute 3-second MP3 on demand without starting live playback', async ({page}) => {
  await expect(page.getByRole('button', {name:'MP3書き出し'})).toBeDisabled()
  const track = page.locator('.track').first()
  await track.locator('[data-upload]').setInputFiles(wav('ループ.wav', 2, 440))
  await track.locator('[data-field="mode"]').selectOption('loop')
  await page.getByRole('button', {name:'＋ トラックを追加'}).click()
  const muted = page.locator('.track').nth(1)
  await muted.locator('[data-upload]').setInputFiles(wav('ミュート.wav', 1, 660))
  await expect(muted.locator('.clip')).toHaveCount(1)
  await muted.getByRole('button', {name:'ミュート', exact:true}).click()

  await page.getByRole('button', {name:'MP3書き出し'}).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('spinbutton', {name:'分', exact:true}).fill('0')
  await dialog.getByRole('button', {name:'MP3を作成'}).click()
  await expect(dialog.getByText(/書き出し時間は1秒/)).toBeVisible()
  await dialog.getByRole('spinbutton', {name:'分', exact:true}).fill('1')
  await dialog.getByRole('spinbutton', {name:'秒', exact:true}).fill('3')
  if (process.env.MP3_BENCHMARK) {
    await dialog.locator('[data-message]').evaluate(status => {
      const start = performance.now()
      window.mp3Phases = {}
      new MutationObserver(() => {
        const stage = status.textContent.split(' · ')[0]
        window.mp3Phases[stage] ??= Math.round(performance.now() - start)
      }).observe(status, {childList: true})
    })
  }
  await dialog.getByRole('button', {name:'MP3を作成'}).click()
  const link = dialog.getByRole('link', {name:'MP3をダウンロード'})
  await expect(link).toBeVisible({timeout: 30_000})
  const downloadPromise = page.waitForEvent('download')
  const downloadStarted = performance.now()
  await link.click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('新規プロジェクト.mp3')
  const mp3 = await readFile(await download.path())
  if (process.env.MP3_BENCHMARK) {
    console.log('MP3 timing (ms)', await page.evaluate(() => window.mp3Phases),
      'download', Math.round(performance.now() - downloadStarted))
  }
  expect(mp3[0]).toBe(0xff)
  const result = await page.evaluate(async data => {
    const context = new OfflineAudioContext(2, 1, 44100)
    const audio = await context.decodeAudioData(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer)
    const samples = audio.getChannelData(0)
    const rate = audio.sampleRate
    function amplitude(frequency, time) {
      let sine = 0, cosine = 0
      const length = Math.floor(rate * .2)
      for (let i = 0; i < length; i++) {
        const t = 2 * Math.PI * frequency * i / rate
        const sample = samples[Math.floor(time * rate) + i]
        sine += sample * Math.sin(t)
        cosine += sample * Math.cos(t)
      }
      return 2 * Math.hypot(sine, cosine) / length
    }
    return {duration: audio.duration, active: amplitude(440, .3), quiet: amplitude(660, .3),
      stillLooping: amplitude(440, 62.3), voices: window.voices}
  }, mp3.toString('base64'))
  expect(Math.abs(result.duration - 63)).toBeLessThan(.1)
  expect(result.active).toBeGreaterThan(.1)
  expect(result.quiet).toBeLessThan(.005)
  expect(result.stillLooping).toBeGreaterThan(.1)
  expect(result.voices).toHaveLength(1)
  await expect(page.locator('#play-state')).toHaveText('停止中')
})
