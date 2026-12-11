import { app, BrowserWindow, dialog } from 'electron'
import updater from 'electron-updater'
import net from 'node:net'
import path from 'node:path'

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

let win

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
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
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
      win = new BrowserWindow({ width: 920, height: 680, title: 'Miracle Torrent', autoHideMenuBar: true, webPreferences: { spellcheck: false }, icon: path.join(app.getAppPath(), 'icon.png') })
      win.removeMenu()
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', e => e.preventDefault())
      await win.loadURL(url)
    } catch (e) {
      dialog.showErrorBox('Miracle Torrent could not start', String(e.stack || e))
      app.quit()
    }
  })
}
