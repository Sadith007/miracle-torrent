import { app, BrowserWindow, dialog, shell } from 'electron'
import updater from 'electron-updater'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

let win
let openTarget = null
const queued = []

// Windows passes a clicked magnet link or .torrent file as a command-line argument.
const findTargets = (argv, cwd) => argv.slice(1).flatMap(a => {
  if (a.startsWith('magnet:?')) return [a]
  if (!a.toLowerCase().endsWith('.torrent')) return []
  const file = path.resolve(cwd, a)
  return fs.existsSync(file) ? [file] : []
})
const handle = targets => targets.forEach(t => openTarget ? openTarget(t) : queued.push(t))

function setupUpdates (desktop) {
  desktop.version = app.getVersion()
  if (!app.isPackaged) return
  const { autoUpdater } = updater
  const show = (state, text) => { desktop.update = { state, text } }
  let state = 'idle'
  const set = (s, text) => { state = s; show(s, text) }
  autoUpdater.on('checking-for-update', () => set('busy', 'Checking for updates...'))
  autoUpdater.on('update-available', i => set('busy', `Downloading version ${i.version}...`))
  autoUpdater.on('update-not-available', () => set('idle', 'You have the latest version'))
  autoUpdater.on('update-downloaded', i => set('ready', `Version ${i.version} is ready`))
  autoUpdater.on('error', e => { console.error(e); set('idle', 'Could not check for updates') })
  const check = () => { if (state === 'idle') autoUpdater.checkForUpdates().catch(() => {}) }
  desktop.updateAction = () => state === 'ready' ? autoUpdater.quitAndInstall() : check()
  check()
  setInterval(check, 6 * 60 * 60 * 1000)
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  handle(findTargets(process.argv, process.cwd()))
  app.on('second-instance', (e, argv, cwd) => {
    handle(findTargets(argv, cwd))
    if (win) { if (win.isMinimized()) win.restore(); win.focus() }
  })
  app.on('open-url', (e, url) => { e.preventDefault(); handle([url]) })
  app.on('window-all-closed', () => app.quit())
  app.whenReady().then(async () => {
    try {
      process.env.PORT = String(await freePort())
      process.env.DOWNLOAD_DIR ||= path.join(app.getPath('downloads'), 'MiracleTorrent')
      process.env.STATE_DIR = path.join(app.getPath('userData'), 'state')
      const server = await import('./server.js')
      const url = await server.ready
      server.desktop.pickFolder = async current => {
        const r = await dialog.showOpenDialog(win, { title: 'Choose download folder', defaultPath: current, properties: ['openDirectory', 'createDirectory'] })
        return r.canceled ? null : r.filePaths[0]
      }
      setupUpdates(server.desktop)
      if (app.isPackaged) app.setAsDefaultProtocolClient('magnet')
      openTarget = server.addExternal
      queued.splice(0).forEach(openTarget)
      win = new BrowserWindow({ width: 920, height: 680, title: 'Miracle Torrent', autoHideMenuBar: true, webPreferences: { spellcheck: false }, icon: path.join(app.getAppPath(), 'icon.png') })
      win.removeMenu()
      // Website links open in the normal browser, never inside the app.
      win.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('https://')) shell.openExternal(url)
        return { action: 'deny' }
      })
      win.webContents.on('will-navigate', e => e.preventDefault())
      await win.loadURL(url)
    } catch (e) {
      dialog.showErrorBox('Miracle Torrent could not start', String(e.stack || e))
      app.quit()
    }
  })
}
