'use strict';
const { app, BrowserWindow, ipcMain, shell, Menu, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

/* =====================================================================
   WHERE THE DATA LIVES
   Live data : %APPDATA%\Schoolway\schoolway-data.json   (away from the app folder,
               so deleting / reinstalling / updating the app never touches it)
   Backups   : Documents\Schoolway Backups\               (visible, automatic)
   Extra     : a second folder the school picks (USB / other drive), optional
   ===================================================================== */
const dataDir = () => app.getPath('userData');
const dbFile = () => path.join(dataDir(), 'schoolway-data.json');
const bakFile = () => path.join(dataDir(), 'schoolway-data.bak.json');
const cfgFile = () => path.join(dataDir(), 'config.json');
const mainBackupDir = () => path.join(app.getPath('documents'), 'Schoolway Backups');

const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch (_) { return {}; } };
const writeCfg = (c) => { fs.mkdirSync(dataDir(), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(c, null, 2)); };

function loadDb() {
  for (const f of [dbFile(), bakFile()]) {           // use the previous save if the main file is damaged
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { /* try next */ }
  }
  return null;                                       // first run: page keeps its built-in demo data
}

let blockSaves = false;                              // true only while a restore is in progress
function saveDb(json) {
  JSON.parse(json);                                  // never write invalid JSON
  fs.mkdirSync(dataDir(), { recursive: true });
  const tmp = dbFile() + '.tmp';
  fs.writeFileSync(tmp, json, 'utf8');
  if (fs.existsSync(dbFile())) fs.copyFileSync(dbFile(), bakFile());
  fs.renameSync(tmp, dbFile());                      // atomic swap: a power cut cannot leave half a file
  noteSave(json);
}

/* ---------------- Automatic backups ---------------- */
const BACKUP_EVERY_MS = 5 * 60 * 1000;               // at most one backup every 5 minutes while working
const KEEP_FILES = 120;                              // about 60 days (2 files per day)
let lastBackupAt = 0, pending = null, lastBackedJson = null;

const p2 = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };

function backupTo(dir, json) {
  fs.mkdirSync(dir, { recursive: true });
  const readme = path.join(dir, 'READ ME - Schoolway backups.txt');
  if (!fs.existsSync(readme)) fs.writeFileSync(readme,
    'These are automatic backups of your Schoolway data.\r\n' +
    'DO NOT DELETE this folder.\r\n\r\n' +
    '"-first" = how the data looked at the start of that day (never overwritten).\r\n' +
    '"-latest" = the most recent save of that day.\r\n\r\n' +
    'To restore: open Schoolway > Schoolway menu > Restore from a backup... and pick a file.\r\n' +
    'Tip: copy this folder to a flash disk once a week.\r\n');
  const first = path.join(dir, `Schoolway-backup-${today()}-first.json`);
  if (!fs.existsSync(first)) fs.writeFileSync(first, json, 'utf8');
  const latest = path.join(dir, `Schoolway-backup-${today()}-latest.json`);
  fs.writeFileSync(latest + '.tmp', json, 'utf8');
  fs.renameSync(latest + '.tmp', latest);
  const old = fs.readdirSync(dir).filter((f) => /^Schoolway-backup-\d{4}-\d\d-\d\d-(first|latest)\.json$/.test(f)).sort();
  for (const f of old.slice(0, Math.max(0, old.length - KEEP_FILES))) { try { fs.unlinkSync(path.join(dir, f)); } catch (_) {} }
}

function backupNow(json) {
  json = json || pending || (fs.existsSync(dbFile()) ? fs.readFileSync(dbFile(), 'utf8') : null);
  if (!json) return { ok: false, results: [], note: 'No data saved yet.' };
  const dirs = [mainBackupDir()];
  const extra = readCfg().extraBackupDir;
  if (extra) dirs.push(extra);
  const results = dirs.map((dir) => { try { backupTo(dir, json); return { dir, ok: true }; } catch (e) { return { dir, ok: false, error: e.message }; } });
  lastBackedJson = json; lastBackupAt = Date.now(); pending = null;
  return { ok: results.some((r) => r.ok), results };
}

function noteSave(json) {
  if (json === lastBackedJson) return;
  pending = json;
  if (Date.now() - lastBackupAt > BACKUP_EVERY_MS) backupNow(json);
}

/* ---------------- IPC ---------------- */
ipcMain.handle('db:load', () => loadDb());
ipcMain.handle('db:save', (_e, json) => { if (typeof json !== 'string') throw new Error('bad payload'); if (!blockSaves) saveDb(json); return true; });
ipcMain.handle('app:version', () => app.getVersion());

/* ---------------- Window + menu ---------------- */
let win = null;

function describeResults(r) {
  if (!r.results.length) return r.note || '';
  return r.results.map((x) => (x.ok ? 'Saved to: ' : 'FAILED (is the drive plugged in?): ') + x.dir).join('\n');
}

function restoreFromBackup() {
  const picked = dialog.showOpenDialogSync(win, {
    title: 'Pick a backup file to restore', defaultPath: mainBackupDir(),
    filters: [{ name: 'Schoolway backup', extensions: ['json'] }], properties: ['openFile'],
  });
  if (!picked || !picked[0]) return;
  let json;
  try { json = fs.readFileSync(picked[0], 'utf8'); const o = JSON.parse(json); if (!o || typeof o !== 'object' || !Array.isArray(o.stu)) throw new Error('not a Schoolway backup'); }
  catch (e) { dialog.showErrorBox('Cannot restore', 'That file is not a valid Schoolway backup.\n' + e.message); return; }
  const ok = dialog.showMessageBoxSync(win, {
    type: 'warning', buttons: ['Restore this backup', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Restore backup',
    message: 'Replace ALL current data with this backup?',
    detail: picked[0] + '\n\nYour current data is saved first, so you can undo this by restoring "-before-restore" from the backup folder.',
  });
  if (ok !== 0) return;
  blockSaves = true;
  try {
    if (fs.existsSync(dbFile())) {
      const keep = path.join(mainBackupDir(), `Schoolway-before-restore-${today()}-${Date.now()}.json`);
      fs.mkdirSync(mainBackupDir(), { recursive: true }); fs.copyFileSync(dbFile(), keep);
    }
    const tmp = dbFile() + '.tmp'; fs.writeFileSync(tmp, json, 'utf8'); fs.copyFileSync(dbFile(), bakFile()); fs.renameSync(tmp, dbFile());
    lastBackedJson = null; pending = null;
  } catch (e) { blockSaves = false; dialog.showErrorBox('Restore failed', e.message); return; }
  win.webContents.once('did-finish-load', () => { setTimeout(() => { blockSaves = false; }, 3000); });
  win.webContents.reloadIgnoringCache();
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Schoolway', submenu: [
      { label: 'Backup now', accelerator: 'CmdOrCtrl+B', click: () => { const r = backupNow(); dialog.showMessageBox(win, { type: r.ok ? 'info' : 'error', title: 'Backup', message: r.ok ? 'Backup done.' : 'Backup problem.', detail: describeResults(r) }); } },
      { label: 'Open backup folder', click: () => { fs.mkdirSync(mainBackupDir(), { recursive: true }); shell.openPath(mainBackupDir()); } },
      { label: 'Also back up to another drive / flash disk...', click: () => {
          const d = dialog.showOpenDialogSync(win, { title: 'Pick a folder on a flash disk or another drive', properties: ['openDirectory', 'createDirectory'] });
          if (d && d[0]) { writeCfg({ ...readCfg(), extraBackupDir: path.join(d[0], 'Schoolway Backups') }); const r = backupNow(pending || undefined); dialog.showMessageBox(win, { type: 'info', title: 'Extra backup', message: 'Extra backup location set.', detail: describeResults(r) }); }
      } },
      { label: 'Restore from a backup...', click: restoreFromBackup },
      { label: 'Where is my data?', click: () => dialog.showMessageBox(win, { type: 'info', title: 'Where is my data?', message: 'Your data is safe and saved automatically.',
          detail: 'Live data:\n' + dbFile() + '\n\nAutomatic backups:\n' + mainBackupDir() + '\n\nExtra backup:\n' + (readCfg().extraBackupDir || '(not set - use the menu to add a flash disk)') + '\n\nDeleting or reinstalling the Schoolway program does NOT delete your data.' }) },
      { type: 'separator' }, { role: 'quit', label: 'Exit' },
    ] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
  ]));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 360, minHeight: 600,
    show: false, backgroundColor: '#f3f6fd', title: 'Schoolway',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) { e.preventDefault(); if (/^(https?|mailto):/i.test(url)) shell.openExternal(url); } });
}

/* ---------------- Lifecycle ---------------- */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    try { backupNow(); } catch (_) {}                // one backup at every start
    if (app.isPackaged) {
      try { const { autoUpdater } = require('electron-updater'); autoUpdater.autoDownload = true; autoUpdater.checkForUpdatesAndNotify().catch(() => {}); } catch (_) {}
    }
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });
  app.on('before-quit', () => { try { if (pending) backupNow(); } catch (_) {} });  // final backup on exit
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}

module.exports = { loadDb, saveDb, backupNow, noteSave, mainBackupDir };  // used by tests
