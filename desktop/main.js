// Wordless for the desktop: opens .docx files from this computer in Wordless and saves them back.
// Each window shows docs.sixthdaystudios.com. Opening a file sends a copy to Wordless, edits it there
// (with anyone you share the link with), and writes every save back over the file on this computer.
const { app, BrowserWindow, Menu, Notification, dialog, ipcMain, net, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { startSync } = require('./sync');

const BASE = (process.env.WORDLESS_URL || 'https://docs.sixthdaystudios.com').replace(/\/$/, '');
const ORIGIN = new URL(BASE).origin;
const PROTOCOL = 'wordless';

if (!app.requestSingleInstanceLock()) { app.quit(); return; }
if (process.defaultApp) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
else app.setAsDefaultProtocolClient(PROTOCOL);

const windows = new Map();   // webContents id -> { win, filePath, docId, sync }
const syncs = new Set();     // files still being saved back, including ones whose window is closed
let signInState = null;      // the state of the sign-in we started in the browser
let waitingForSignIn = [];   // windows to carry on once signed in

// ---- talking to Wordless with this app's sign-in -----------------------------------------
function request(method, urlPath, { binary = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = net.request({ method, url: BASE + urlPath, useSessionCookies: true, redirect: 'manual' });
    req.on('redirect', () => { req.abort(); reject(Object.assign(new Error('signed out'), { status: 401 })); });
    req.on('response', (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const out = { status: res.statusCode, headers: res.headers, buf };
        if (binary) return resolve(out);
        try { out.json = JSON.parse(buf.toString('utf8') || '{}'); } catch { out.json = {}; }
        resolve(out);
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}
const api = {
  async state(id) {
    const r = await request('GET', `/api/device/${id}`);
    if (r.status === 404) return null;
    if (r.status !== 200) throw new Error(r.status === 401 ? 'Signed out of Wordless' : `Wordless answered ${r.status}`);
    return r.json;
  },
  async file(id) {
    const r = await request('GET', `/api/device/${id}/file`, { binary: true });
    if (r.status !== 200) throw new Error(`Couldn't fetch the saved document (${r.status})`);
    const v = [].concat(r.headers['x-wordless-version'] || [])[0];
    return { version: Number(v), data: r.buf };
  },
  async done(id) {
    const r = await request('POST', `/api/device/${id}/done`);
    if (r.status === 404) return { removed: true };
    return r.json;
  },
};
async function signedIn() {
  try { return (await request('GET', '/api/me')).status === 200; } catch { return null; }   // null: can't reach Wordless
}

// ---- windows -----------------------------------------------------------------------------
function page(name) { return path.join(__dirname, 'pages', name); }

function newWindow(filePath) {
  const win = new BrowserWindow({
    width: 1280, height: 860, show: false, autoHideMenuBar: true, title: 'Wordless',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  const rec = { win, filePath: filePath || null, docId: null, sync: null };
  const id = win.webContents.id;
  windows.set(id, rec);
  win.once('ready-to-show', () => win.show());
  win.on('page-title-updated', (e, title) => {
    if (rec.filePath) { e.preventDefault(); win.setTitle(`${path.basename(rec.filePath)} - Wordless`); }
    else if (!title || title === 'about:blank') e.preventDefault();
  });
  win.on('closed', () => {
    windows.delete(id);
    if (rec.sync) rec.sync.windowClosed();
    maybeQuit();
  });
  // Links to other sites open in the normal browser. Google won't let anyone sign in inside an app,
  // so linking Google Drive happens in the browser too.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (sameSite(url)) return { action: 'allow' };
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).pathname.startsWith('/connect/google') && sameSite(url)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });
  return rec;
}
const sameSite = (url) => { try { return new URL(url).origin === ORIGIN; } catch { return false; } };

async function show(rec) {
  const ok = await signedIn();
  if (ok === null) return rec.win.loadFile(page('offline.html'));
  if (!ok) { waitingForSignIn.push(rec); return rec.win.loadFile(page('signin.html')); }
  rec.win.loadURL(rec.filePath ? `${BASE}/desktop` : `${BASE}/`);
}

function openFile(filePath) {
  filePath = path.resolve(filePath);
  for (const rec of windows.values()) {
    if (rec.filePath && rec.filePath.toLowerCase() === filePath.toLowerCase()) { rec.win.show(); rec.win.focus(); return; }
  }
  show(newWindow(filePath));
}
function openHome() {
  const home = [...windows.values()].find((r) => !r.filePath);
  if (home) { home.win.show(); home.win.focus(); return; }
  show(newWindow(null));
}
async function chooseFile(parent) {
  const r = await dialog.showOpenDialog(parent, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Word documents', extensions: ['docx'] }] });
  if (!r.canceled) r.filePaths.forEach(openFile);
}

function maybeQuit() {
  if (process.platform === 'darwin') return;
  if (windows.size === 0 && [...syncs].every((s) => !s.active)) app.quit();
}

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body }).show();
}

// ---- sign-in through the person's browser ------------------------------------------------
function startSignIn() {
  signInState = crypto.randomBytes(16).toString('hex');
  shell.openExternal(`${BASE}/desktop/link?state=${signInState}`);
}
function handleLink(link) {
  let u;
  try { u = new URL(link); } catch { return; }
  if (u.protocol !== `${PROTOCOL}:` || u.hostname !== 'signed-in') return;
  const state = u.searchParams.get('state');
  const pass = u.searchParams.get('pass') || '';
  if (!signInState || state !== signInState) return;           // not a sign-in this app started
  signInState = null;
  const recs = waitingForSignIn.filter((r) => !r.win.isDestroyed());
  waitingForSignIn = [];
  if (!recs.length) recs.push(newWindow(null));
  // The first window trades the pass for a sign-in; the rest follow once it has.
  const [first, ...rest] = recs;
  first.win.webContents.once('did-finish-load', () => {
    for (const r of rest) r.win.loadURL(r.filePath ? `${BASE}/desktop` : `${BASE}/`);
  });
  first.win.loadURL(`${BASE}/auth/desktop?pass=${encodeURIComponent(pass)}`);
  first.win.show(); first.win.focus();
}

// ---- messages from the pages -------------------------------------------------------------
const recFor = (e) => {
  const rec = windows.get(e.sender.id);
  return rec && sameSite(e.senderFrame.url) ? rec : null;
};
ipcMain.handle('next-file', (e) => {
  const rec = recFor(e);
  if (!rec || !rec.filePath || rec.docId) return null;
  return { name: path.basename(rec.filePath), data: fs.readFileSync(rec.filePath) };
});
ipcMain.handle('opened', (e, docId, version) => {
  const rec = recFor(e);
  if (!rec || !rec.filePath || rec.docId || !/^[a-f0-9]{24}$/.test(String(docId))) return false;
  rec.docId = docId;
  const name = path.basename(rec.filePath);
  rec.sync = startSync({
    api, docId, filePath: rec.filePath, version: Number(version) || 1,
    hooks: {
      failed: (_f, m) => notify(`Couldn't save ${name}`, `${m}. Wordless will keep trying.`),
      finished: () => { syncs.delete(rec.sync); maybeQuit(); },
    },
  });
  syncs.add(rec.sync);
  return true;
});
ipcMain.on('sign-in', (e) => { if (windows.has(e.sender.id)) startSignIn(); });
ipcMain.on('retry', (e) => { const rec = windows.get(e.sender.id); if (rec) show(rec); });

// ---- starting up -------------------------------------------------------------------------
const docxIn = (argv) => argv.filter((a) => /\.docx$/i.test(a) && fs.existsSync(a));
const linkIn = (argv) => argv.find((a) => a.startsWith(`${PROTOCOL}://`));
const early = [];

app.on('open-file', (e, p) => { e.preventDefault(); app.isReady() ? openFile(p) : early.push(p); });   // macOS
app.on('open-url', (e, url) => { e.preventDefault(); handleLink(url); });                            // macOS
app.on('second-instance', (_e, argv) => {
  const link = linkIn(argv);
  if (link) return handleLink(link);
  const files = docxIn(argv.slice(1));
  if (files.length) files.forEach(openFile); else openHome();
});
app.on('window-all-closed', () => maybeQuit());
app.on('activate', () => { if (windows.size === 0) openHome(); });

app.whenReady().then(() => {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [
      { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: (_m, w) => chooseFile(w) },
      { label: 'All documents', click: () => openHome() },
      { type: 'separator' },
      { label: 'Sign out', click: async () => {
        await require('electron').session.defaultSession.clearStorageData({ storages: ['cookies'] });
        for (const r of windows.values()) show(r);
      } },
      { type: 'separator' },
      process.platform === 'darwin' ? { role: 'close' } : { role: 'quit' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
      { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ]));
  const files = [...early, ...docxIn(process.argv.slice(1))];
  if (files.length) files.forEach(openFile); else openHome();
});
