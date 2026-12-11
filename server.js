import express from 'express'
import WebTorrent from 'webtorrent'
import parseTorrent from 'parse-torrent'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT) || 4321
const DEFAULT_DIR = process.env.DOWNLOAD_DIR || path.join(os.homedir(), 'Downloads', 'MiracleTorrent')
const OLD_DATA = path.join(DEFAULT_DIR, '.state')
const DATA = process.env.STATE_DIR || OLD_DATA
const STATE = path.join(DATA, 'torrents.json')
const SETTINGS = path.join(DATA, 'settings.json')
fs.mkdirSync(DATA, { recursive: true })
// Bring over the list saved by version 1.0, which lived inside the download folder.
if (DATA !== OLD_DATA && !fs.existsSync(STATE) && fs.existsSync(path.join(OLD_DATA, 'torrents.json'))) {
  fs.cpSync(OLD_DATA, DATA, { recursive: true })
}

const settings = { downloadDir: DEFAULT_DIR, uploadLimit: -1 }
try { Object.assign(settings, JSON.parse(fs.readFileSync(SETTINGS, 'utf8'))) } catch (e) {
  if (e.code !== 'ENOENT') console.error('Could not read settings:', e.message)
}
const saveSettings = () => fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2))

// Filled in by the desktop app (main.js).
export const desktop = { version: null, pickFolder: null, update: null, updateAction: null, notice: null }

// A magnet link or .torrent file opened from outside the app.
export async function addExternal (target) {
  try {
    await add(target.startsWith('magnet:') ? target : fs.readFileSync(target))
    desktop.notice = null
  } catch (e) { desktop.notice = { id: Date.now(), text: e.message } }
}

// Extra public trackers find more peers. The engine skips them for private torrents.
const TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce'
]
const client = new WebTorrent({ maxConns: 150, uploadLimit: settings.uploadLimit, tracker: { announce: TRACKERS } })
client.on('error', e => console.error('Torrent engine:', e.message))

// infoHash -> { hash, name, source, paused, done, length, files, error }
const items = new Map()
const save = () => fs.writeFileSync(STATE, JSON.stringify([...items.values()], null, 2))
const live = hash => client.torrents.find(t => t.infoHash === hash)

function start (item) {
  item.paused = false
  item.error = null
  const source = item.source.startsWith('magnet:') ? item.source : fs.readFileSync(path.join(DATA, item.source))
  fs.mkdirSync(item.dir, { recursive: true })
  const t = client.add(source, { path: item.dir, strategy: 'rarest' })
  t.on('metadata', () => {
    item.name = t.name
    item.length = t.length
    item.files = t.files.map(f => f.path)
    save()
  })
  t.on('ready', () => { item.done = t.done; save() })
  t.on('done', () => { item.done = true; save() })
  t.on('error', e => { item.error = e.message; item.paused = true; save() })
}

const stop = (hash, destroyStore = false) => new Promise(resolve => {
  const t = live(hash)
  if (!t) return resolve()
  t.destroy({ destroyStore }, () => resolve())
})

async function add (input) {
  const parsed = await parseTorrent(input)
  const hash = parsed.infoHash
  if (!hash) throw new Error('Not a valid torrent')
  if (items.has(hash)) throw new Error('This torrent is already in the list')
  let source = input
  if (typeof input !== 'string') {
    source = hash + '.torrent'
    fs.writeFileSync(path.join(DATA, source), input)
  }
  const item = { hash, dir: settings.downloadDir, name: parsed.name || hash, source, paused: false, done: false, length: parsed.length || 0, files: [], error: null }
  items.set(hash, item)
  save()
  start(item)
}

function view (item) {
  const t = live(item.hash)
  const done = t ? t.done : item.done
  return {
    hash: item.hash,
    name: item.name,
    size: item.length,
    error: item.error,
    status: item.error ? 'error' : item.paused ? (item.done ? 'completed' : 'paused') : done ? 'seeding' : t?.ready ? 'downloading' : 'connecting',
    progress: t?.ready ? t.progress : item.done ? 1 : 0,
    down: t && !done ? t.downloadSpeed : 0,
    up: t ? t.uploadSpeed : 0,
    peers: t ? t.numPeers : 0,
    eta: t && !done && t.downloadSpeed > 0 ? t.timeRemaining / 1000 : null
  }
}

const app = express()

// Only this computer's own page may control the app.
app.use((req, res, next) => {
  const okHost = [`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)
  if (!okHost || (req.method !== 'GET' && req.headers['x-app'] !== '1')) return res.sendStatus(403)
  next()
})
app.use(express.static(path.join(ROOT, 'public')))

app.get('/api/torrents', (req, res) => res.json({
  dir: settings.downloadDir,
  uploadLimit: settings.uploadLimit,
  version: desktop.version,
  update: desktop.update,
  notice: desktop.notice,
  torrents: [...items.values()].map(view)
}))

app.post('/api/choose-folder', express.json(), async (req, res) => {
  try {
    let dir = req.body?.path
    if (!dir) {
      if (!desktop.pickFolder) return res.json({ needPath: true })
      dir = await desktop.pickFolder(settings.downloadDir)
      if (!dir) return res.json({ ok: true })
    }
    if (!path.isAbsolute(dir)) throw new Error('Enter the full folder path')
    fs.mkdirSync(dir, { recursive: true })
    fs.accessSync(dir, fs.constants.W_OK)
    settings.downloadDir = path.resolve(dir)
    saveSettings()
    res.json({ ok: true })
  } catch (e) { res.status(400).json({ error: 'Could not use that folder: ' + e.message }) }
})

app.post('/api/upload-limit', express.json(), (req, res) => {
  const limit = Number(req.body?.limit)
  if (!Number.isInteger(limit) || limit < -1) return res.status(400).json({ error: 'Invalid limit' })
  settings.uploadLimit = limit
  client.throttleUpload(limit)
  saveSettings()
  res.json({ ok: true })
})

app.post('/api/update', (req, res) => {
  desktop.updateAction?.()
  res.json({ ok: true })
})

app.post('/api/magnet', express.json(), async (req, res) => {
  const magnet = String(req.body?.magnet || '').trim()
  if (!magnet.startsWith('magnet:?')) return res.status(400).json({ error: 'Paste a link that starts with magnet:?' })
  try { await add(magnet); res.json({ ok: true }) } catch (e) { res.status(400).json({ error: e.message }) }
})

app.post('/api/file', express.raw({ type: '*/*', limit: '10mb' }), async (req, res) => {
  try { await add(req.body); res.json({ ok: true }) } catch (e) { res.status(400).json({ error: e.message }) }
})

app.post('/api/torrents/:hash/:action', async (req, res) => {
  const item = items.get(req.params.hash)
  if (!item) return res.sendStatus(404)
  const { action } = req.params
  if (action === 'pause') {
    item.paused = true
    await stop(item.hash)
  } else if (action === 'resume') {
    if (!live(item.hash)) start(item)
  } else if (action === 'remove' || action === 'delete') {
    items.delete(item.hash)
    await stop(item.hash, action === 'delete')
    if (action === 'delete') {
      for (const f of item.files) {
        const full = path.resolve(item.dir, f)
        if (!full.startsWith(path.resolve(item.dir) + path.sep)) continue
        fs.rmSync(full, { force: true })
      }
    }
    if (!item.source.startsWith('magnet:')) fs.rmSync(path.join(DATA, item.source), { force: true })
  } else return res.sendStatus(404)
  save()
  res.json({ ok: true })
})

app.post('/api/open-folder', (req, res) => {
  const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  fs.mkdirSync(settings.downloadDir, { recursive: true })
  execFile(cmd, [settings.downloadDir], () => {})
  res.json({ ok: true })
})

export const ready = new Promise((resolve, reject) => app.listen(PORT, '127.0.0.1', err => {
  if (err) return reject(err)
  resolve(`http://localhost:${PORT}`)
  console.log(`\nMiracle Torrent is running: http://localhost:${PORT}\nDownloads go to: ${settings.downloadDir}\n`)
  try {
    for (const item of JSON.parse(fs.readFileSync(STATE, 'utf8'))) {
      item.dir ||= DEFAULT_DIR
      items.set(item.hash, item)
      if (!item.paused) {
        try { start(item) } catch (e) { item.error = e.message; item.paused = true }
      }
    }
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('Could not restore list:', e.message)
  }
}))
