'use strict';
const { app, BrowserWindow, ipcMain, shell, Menu, dialog } = require('electron');
app.setAppUserModelId('com.brytma.schoolway');   // same id as the installer: correct name and icon on the taskbar and in notifications
const path = require('path');
const fs = require('fs');
const { Store, canon } = require('./store');
const { hashPin, verifyPin } = require('./pinhash');

/* =====================================================================
   WHERE THE DATA LIVES
   Database : %APPDATA%\Schoolway\schoolway.db   (SQLite, away from the app folder,
              so deleting / reinstalling / updating the app never touches it)
   Backups  : Documents\Schoolway Backups\        (visible, automatic, .db files)
   Extra    : a second folder the school picks (USB / other drive), optional
   ===================================================================== */
const dataDir = () => app.getPath('userData');
const dbPath = () => path.join(dataDir(), 'schoolway.db');
const oldJson = () => path.join(dataDir(), 'schoolway-data.json');
const oldJsonBak = () => path.join(dataDir(), 'schoolway-data.bak.json');
const cfgFile = () => path.join(dataDir(), 'config.json');
const mainBackupDir = () => path.join(app.getPath('documents'), 'Schoolway Backups');

const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch (_) { return {}; } };
const writeCfg = (c) => { fs.mkdirSync(dataDir(), { recursive: true }); fs.writeFileSync(cfgFile(), JSON.stringify(c, null, 2)); };

const p2 = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const BACKUP_NAME = /^Schoolway-backup-\d{4}-\d\d-\d\d-(first|latest)\.(db|json)$/;

/* ---------------- Open the database (migrate / recover if needed) ---------------- */
let store = null;
let startupNotice = null;                            // message shown once after the window opens

function readLegacyJson() {
  for (const f of [oldJson(), oldJsonBak()]) { try { return { obj: JSON.parse(fs.readFileSync(f, 'utf8')), file: f }; } catch (_) {} }
  return null;
}

function newestBackup() {
  try {
    const files = fs.readdirSync(mainBackupDir()).filter((f) => BACKUP_NAME.test(f)).sort().reverse();
    // prefer the newest .db, then fall back to old .json backups
    return files.find((f) => f.endsWith('.db')) || files[0] || null;
  } catch (_) { return null; }
}

function readSnapshotFile(file) {
  if (file.toLowerCase().endsWith('.db')) return Store.readSnapshot(file);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function openStore() {
  fs.mkdirSync(dataDir(), { recursive: true });
  const file = dbPath();
  let s = null; let problem = null;
  try {
    s = new Store(file);
    const qc = s.quickCheck();
    if (qc !== 'ok') { problem = 'integrity check failed: ' + qc; s.close(); s = null; }
  } catch (e) { problem = e.message; if (s) s.close(); s = null; }

  if (!s) {                                          // damaged database: set it aside, never delete it
    const stamp = `${today()}-${Date.now()}`;
    for (const ext of ['', '-wal', '-shm']) { try { fs.renameSync(file + ext, path.join(dataDir(), `schoolway.damaged-${stamp}.db${ext}`)); } catch (_) {} }
    s = new Store(file);
    const nb = newestBackup();
    if (nb) {
      try { s.replaceAll(readSnapshotFile(path.join(mainBackupDir(), nb))); startupNotice = { type: 'warning', message: 'Schoolway found a problem with its data file and restored your latest backup.', detail: `Restored: ${nb}\nThe damaged file was kept in ${dataDir()} for support.\n(${problem})` }; }
      catch (e) { startupNotice = { type: 'error', message: 'The data file was damaged and the backup could not be read.', detail: `Please contact the developers before doing anything else.\n${e.message}` }; }
    } else {
      startupNotice = { type: 'error', message: 'The data file was damaged and no backup was found.', detail: `The damaged file was kept in ${dataDir()}.\n(${problem})` };
    }
    return s;
  }

  if (!s.hasData()) {                                // first run on SQLite: bring over data from the old JSON file
    const legacy = readLegacyJson();
    if (legacy && legacy.obj && typeof legacy.obj === 'object') {
      try {
        s.replaceAll(legacy.obj);
        if (canon(s.load()) !== canon(legacy.obj)) throw new Error('verification mismatch');   // prove nothing was lost
        fs.renameSync(legacy.file, path.join(dataDir(), `schoolway-data.migrated-${today()}.json`));
        startupNotice = { type: 'info', message: 'Your data was upgraded to the new Schoolway database.', detail: 'Everything was checked and nothing was lost. The old file was kept as a safety copy.' };
      } catch (e) {
        s.replaceAll({});
        startupNotice = { type: 'error', message: 'Could not upgrade the old data file.', detail: `Your old data is untouched at ${legacy.file}.\nPlease contact the developers.\n${e.message}` };
      }
    }
  }
  return s;
}

/* ---------------- Saving + automatic backups ---------------- */
let blockSaves = false;                              // true only while a restore is in progress
let changeCount = 0, lastBackedChange = -1, lastBackupAt = 0;
const BACKUP_EVERY_MS = 5 * 60 * 1000;               // at most one backup every 5 minutes while working
const KEEP_FILES = 120;                              // about 60 days (2 files per day)

function backupTo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const readme = path.join(dir, 'READ ME - Schoolway backups.txt');
  if (!fs.existsSync(readme)) fs.writeFileSync(readme,
    'These are automatic backups of your Schoolway data.\r\n' +
    'DO NOT DELETE this folder.\r\n\r\n' +
    '"-first" = how the data looked at the start of that day (never overwritten).\r\n' +
    '"-latest" = the most recent save of that day.\r\n\r\n' +
    'To restore: open Schoolway > Schoolway menu > Restore from a backup... and pick a file.\r\n' +
    'Tip: copy this folder to a flash disk once a week.\r\n');
  const first = path.join(dir, `Schoolway-backup-${today()}-first.db`);
  if (!fs.existsSync(first)) store.backupTo(first);
  store.backupTo(path.join(dir, `Schoolway-backup-${today()}-latest.db`));
  const old = fs.readdirSync(dir).filter((f) => BACKUP_NAME.test(f)).sort();
  for (const f of old.slice(0, Math.max(0, old.length - KEEP_FILES))) { try { fs.unlinkSync(path.join(dir, f)); } catch (_) {} }
}

function backupNow(force) {
  if (!store || !store.hasData()) return { ok: false, results: [], note: 'No data saved yet.' };
  if (!force && changeCount === lastBackedChange) return { ok: true, results: [{ dir: mainBackupDir(), ok: true }], skipped: true };
  const dirs = [mainBackupDir()];
  const extra = readCfg().extraBackupDir;
  if (extra) dirs.push(extra);
  const results = dirs.map((dir) => { try { backupTo(dir); return { dir, ok: true }; } catch (e) { return { dir, ok: false, error: e.message }; } });
  lastBackedChange = changeCount; lastBackupAt = Date.now();
  return { ok: results.some((r) => r.ok), results };
}

function onSaved() {
  changeCount++;
  if (Date.now() - lastBackupAt > BACKUP_EVERY_MS) { try { backupNow(); } catch (_) {} }
}

/* ---------------- IPC ---------------- */
ipcMain.handle('db:load', () => store.load());
ipcMain.handle('db:save', (_e, json) => {
  if (typeof json !== 'string') throw new Error('bad payload');
  if (blockSaves) return true;
  const n = store.save(JSON.parse(json));
  if (n > 0) onSaved();
  return true;
});
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('pin:hash', (_e, pin) => hashPin(pin));
ipcMain.handle('pin:verify', (_e, stored, pin) => verifyPin(stored, pin));

/* ---------------- Window + menu ---------------- */
let win = null;

function describeResults(r) {
  if (!r.results.length) return r.note || '';
  return r.results.map((x) => (x.ok ? 'Saved to: ' : 'FAILED (is the drive plugged in?): ') + x.dir).join('\n');
}

function restoreFromBackup() {
  const picked = dialog.showOpenDialogSync(win, {
    title: 'Pick a backup file to restore', defaultPath: mainBackupDir(),
    filters: [{ name: 'Schoolway backup', extensions: ['db', 'json'] }], properties: ['openFile'],
  });
  if (!picked || !picked[0]) return;
  let snap;
  try { snap = readSnapshotFile(picked[0]); if (!snap || typeof snap !== 'object' || !Array.isArray(snap.stu)) throw new Error('not a Schoolway backup'); }
  catch (e) { dialog.showErrorBox('Cannot restore', 'That file is not a valid Schoolway backup.\n' + e.message); return; }
  const ok = dialog.showMessageBoxSync(win, {
    type: 'warning', buttons: ['Restore this backup', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Restore backup',
    message: 'Replace ALL current data with this backup?',
    detail: picked[0] + '\n\nYour current data is saved first (file name starts with "Schoolway-before-restore"), so you can undo this.',
  });
  if (ok !== 0) return;
  blockSaves = true;
  try {
    fs.mkdirSync(mainBackupDir(), { recursive: true });
    store.backupTo(path.join(mainBackupDir(), `Schoolway-before-restore-${today()}-${Date.now()}.db`));
    store.replaceAll(snap);
    changeCount++;
  } catch (e) { blockSaves = false; dialog.showErrorBox('Restore failed', e.message); return; }
  win.webContents.once('did-finish-load', () => { setTimeout(() => { blockSaves = false; }, 3000); });
  win.webContents.reloadIgnoringCache();
}

function buildMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Schoolway', submenu: [
      { label: 'Backup now', accelerator: 'CmdOrCtrl+B', click: () => { const r = backupNow(true); dialog.showMessageBox(win, { type: r.ok ? 'info' : 'error', title: 'Backup', message: r.ok ? 'Backup done.' : 'Backup problem.', detail: describeResults(r) }); } },
      { label: 'Open backup folder', click: () => { fs.mkdirSync(mainBackupDir(), { recursive: true }); shell.openPath(mainBackupDir()); } },
      { label: 'Also back up to another drive / flash disk...', click: () => {
          const d = dialog.showOpenDialogSync(win, { title: 'Pick a folder on a flash disk or another drive', properties: ['openDirectory', 'createDirectory'] });
          if (d && d[0]) { writeCfg({ ...readCfg(), extraBackupDir: path.join(d[0], 'Schoolway Backups') }); const r = backupNow(true); dialog.showMessageBox(win, { type: 'info', title: 'Extra backup', message: 'Extra backup location set.', detail: describeResults(r) }); }
      } },
      { label: 'Restore from a backup...', click: restoreFromBackup },
      { label: 'Where is my data?', click: () => dialog.showMessageBox(win, { type: 'info', title: 'Where is my data?', message: 'Your data is safe and saved automatically.',
          detail: 'Database:\n' + dbPath() + '\n\nAutomatic backups:\n' + mainBackupDir() + '\n\nExtra backup:\n' + (readCfg().extraBackupDir || '(not set - use the menu to add a flash disk)') + '\n\nDeleting or reinstalling the Schoolway program does NOT delete your data.' }) },
      { label: 'About Schoolway', click: () => dialog.showMessageBox(win, { type: 'info', title: 'About Schoolway', message: 'Schoolway  ' + app.getVersion(),
          detail: 'School fees, marks, report cards and records.\nWorks offline and backs itself up.\n\nBuilt in Uganda by Bright Ma and Peter K\nmuhumuzabright26@gmail.com\npeterkirabira209@gmail.com' }) },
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
  win.webContents.once('did-finish-load', () => {
    if (startupNotice) { const n = startupNotice; startupNotice = null; dialog.showMessageBox(win, { type: n.type, title: 'Schoolway', message: n.message, detail: n.detail }); }
  });
}

/* ---------------- Lifecycle ---------------- */
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    try { store = openStore(); }
    catch (e) { dialog.showErrorBox('Schoolway cannot open its data', e.message + '\n\nPlease contact the developers.'); app.quit(); return; }
    buildMenu();
    createWindow();
    try { backupNow(); } catch (_) {}                // one backup at every start
    if (app.isPackaged) {
      try { const { autoUpdater } = require('electron-updater'); autoUpdater.autoDownload = true; autoUpdater.checkForUpdatesAndNotify().catch(() => {}); } catch (_) {}
    }
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });
  app.on('before-quit', () => { try { backupNow(); } catch (_) {} try { store && store.close(); } catch (_) {} });  // final backup on exit
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}

module.exports = { openStore, backupNow, onSaved, mainBackupDir, _setStore: (s) => { store = s; }, _getNotice: () => startupNotice };  // used by tests
