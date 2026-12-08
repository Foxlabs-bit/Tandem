'use strict';
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, dialog, shell, clipboard, powerSaveBlocker, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { SyncNode } = require('./core/node');
const auth = require('./core/auth');

let win = null, tray = null, node = null, quitting = false;
const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const loadCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch { return null; } };
const saveCfg = c => { fs.mkdirSync(path.dirname(cfgFile()), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(c, null, 2)); };
let cfg = loadCfg();

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', showWindow);

function showWindow() {
  if (!win) createWindow();
  if (process.platform === 'darwin') app.dock.show();
  win.show(); win.focus();
}
function createWindow() {
  win = new BrowserWindow({
    width: 760, height: 640, minWidth: 600, minHeight: 480, title: 'Tandem', show: false,
    titleBarStyle: 'hiddenInset', backgroundColor: '#111318',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); if (process.platform === 'darwin') app.dock.hide(); } }); // keep syncing in menu bar
  win.on('closed', () => { win = null; });
}

function send(ch, payload) { try { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); } catch {} }

async function startNode() {
  if (node) { await node.stop(); node = null; }
  if (!cfg) return;
  const stateDir = path.join(app.getPath('userData'), 'state-' + crypto.createHash('sha1').update(cfg.root).digest('hex').slice(0, 10));
  node = new SyncNode({ root: cfg.root, stateDir, deviceId: cfg.deviceId, name: cfg.name, key: cfg.key, servers: cfg.servers || [], lan: true, wan: !!cfg.wan });
  node.on('status', s => { send('status', s); updateTray(s); updateAwake(s.busy); });
  node.on('log', l => send('log', l));
  node.on('config', c => { cfg.servers = c.servers; cfg.wan = !!c.wan; saveCfg(cfg); });
  await node.start();
}

// Keep the Mac from idle-sleeping while a transfer is running (optional, on by default).
let blockerId = null;
function updateAwake(busy) {
  const want = busy && cfg && cfg.keepAwake !== false;
  if (want && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
  else if (!want && blockerId !== null) { powerSaveBlocker.stop(blockerId); blockerId = null; }
}

let lastTray = '';
function updateTray(s) {
  if (!tray) return;
  const online = s.peers.filter(p => ['synced', 'syncing', 'idle'].includes(p.status)).length;
  const title = s.busy ? ' ⟳' : (s.peers.some(p => p.status === 'error') ? ' ⚠' : '');
  tray.setTitle(title);
  const label = s.busy ? 'Syncing…' : (online ? `Up to date · ${online} device${online > 1 ? 's' : ''}` : 'Waiting for another device…');
  if (label === lastTray) return; lastTray = label;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label, enabled: false }, { type: 'separator' },
    { label: 'Open Sync Folder', click: () => cfg && shell.openPath(cfg.root) },
    { label: 'Sync Now', click: () => node && node.syncAll() },
    { label: 'Show Tandem…', click: showWindow },
    { type: 'separator' },
    { label: 'Quit Tandem', click: () => { quitting = true; app.quit(); } },
  ]));
}

app.whenReady().then(async () => {
  if (process.platform === 'darwin') app.dock.setIcon(nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')));
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'build', 'trayTemplate.png')));
  tray.setToolTip('Tandem');
  tray.on('click', showWindow);
  updateTray({ busy: false, peers: [] });
  // Launch at login: switched on once by default so both Macs overlap as often as possible.
  if (cfg && !cfg.loginInit) { app.setLoginItemSettings({ openAtLogin: true }); cfg.loginInit = true; saveCfg(cfg); }
  // Sync right after wake / unlock, once the network has had a moment to come back.
  const onWake = () => setTimeout(() => node && node.syncAll(), 4000);
  powerMonitor.on('resume', onWake);
  powerMonitor.on('unlock-screen', onWake);
  createWindow();
  if (cfg) startNode().catch(e => dialog.showErrorBox('Tandem', String(e.stack || e)));
});
app.on('before-quit', async e => {
  quitting = true;
  if (node) { e.preventDefault(); const n = node; node = null; await n.stop(); app.quit(); }
});
app.on('window-all-closed', () => {});
app.on('activate', showWindow);

// ---------- IPC ----------
ipcMain.handle('get-state', async () => ({
  configured: !!cfg,
  cfg: cfg && { name: cfg.name, root: cfg.root, key: cfg.key, servers: cfg.servers || [] },
  status: node ? node.status() : null,
  logs: node ? node.logs.slice(0, 100) : [],
  login: app.getLoginItemSettings().openAtLogin,
  keepAwake: !cfg || cfg.keepAwake !== false,
  defaultName: os.hostname().replace(/\.local$/, ''),
}));
ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], title: 'Choose the folder to sync' });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('generate-key', () => auth.newKey());
ipcMain.handle('setup', async (_e, { name, root, key }) => {
  if (!root || !key || !name) throw new Error('Name, folder and pairing key are required');
  cfg = { deviceId: auth.newId(), name: name.trim(), root, key: key.trim(), servers: [], loginInit: true };
  app.setLoginItemSettings({ openAtLogin: true });
  saveCfg(cfg);
  await startNode();
  return true;
});
ipcMain.handle('add-server', (_e, url) => { node && node.addServer(url); return true; });
ipcMain.handle('remove-server', (_e, url) => { node && node.removeServer(url); return true; });
ipcMain.handle('set-wan', async (_e, on) => { if (node) { on ? node.enableWan() : await node.disableWan(); } return true; });
ipcMain.handle('sync-now', () => { node && node.syncAll(); return true; });
ipcMain.handle('open-folder', () => cfg && shell.openPath(cfg.root));
ipcMain.handle('copy', (_e, t) => { clipboard.writeText(t); return true; });
ipcMain.handle('list-trash', () => node ? node.engine.listTrash() : []);
ipcMain.handle('restore', async (_e, id) => node.engine.restoreFromTrash(id));
ipcMain.handle('set-keepawake', (_e, on) => { cfg.keepAwake = !!on; saveCfg(cfg); updateAwake(node ? node.busy : false); return true; });
ipcMain.handle('set-login', (_e, on) => { app.setLoginItemSettings({ openAtLogin: !!on }); return true; });
ipcMain.handle('reset', async () => {
  if (node) { await node.stop(); node = null; }
  cfg = null; try { fs.unlinkSync(cfgFile()); } catch {}
  return true;
});
