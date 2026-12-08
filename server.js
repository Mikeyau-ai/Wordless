// Wordless: open, edit and co-edit .docx files that live in people's own Google Drive or OneDrive.
// Sign-in comes from sixthdaystudios.com (a one-minute pass from /api/launch/wordless);
// editing is ONLYOFFICE Docs; Wordless itself keeps no documents.
const express = require('express');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const openDb = require('./db');
const makeProviders = require('./providers');
const editorPower = require('./editor-power');
const deviceStore = require('./device');

const env = process.env;
const PORT = Number(env.PORT || 3000);
const PUBLIC_URL = (env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');   // this app, as browsers see it
const INTERNAL_URL = (env.INTERNAL_URL || PUBLIC_URL).replace(/\/$/, '');              // this app, as ONLYOFFICE sees it
const DOCSERVER_URL = (env.DOCSERVER_URL || 'http://localhost').replace(/\/$/, '');     // ONLYOFFICE, as browsers see it
const DOCSERVER_INTERNAL_URL = (env.DOCSERVER_INTERNAL_URL || DOCSERVER_URL).replace(/\/$/, ''); // ONLYOFFICE, as this app sees it
const SITE_URL = (env.SITE_URL || 'https://sixthdaystudios.com').replace(/\/$/, '');
const DATA_DIR = path.resolve(env.DATA_DIR || path.join(__dirname, 'data'));
const BLANK = fs.readFileSync(path.join(__dirname, 'blank.docx'));
const IDLE_MINUTES = Number(env.EDITOR_IDLE_MINUTES || 15);

for (const k of ['JWT_SECRET', 'LAUNCH_KEY', 'SESSION_SECRET', 'TOKEN_KEY']) {
  if (!env[k]) { console.error(`${k} must be set. See .env.example.`); process.exit(1); }
}
const providers = makeProviders({ ...env, DATA_DIR });
if (!Object.keys(providers).length) console.warn('No storage is set up: add Google and/or Microsoft keys (see .env.example).');
const db = openDb(DATA_DIR, env.TOKEN_KEY);
const device = deviceStore(DATA_DIR);   // files opened from the desktop app

const power = editorPower({
  dockerUrl: env.DOCKER_URL ? env.DOCKER_URL.replace(/\/$/, '') : '',
  container: env.ONLYOFFICE_CONTAINER || 'wordless-onlyoffice',
  healthUrl: `${DOCSERVER_INTERNAL_URL}/healthcheck`,
  idleMinutes: IDLE_MINUTES,
  prewarm: env.EDITOR_PREWARM !== '0',
  isBusy: () => db.raw.prepare('SELECT COUNT(*) AS n FROM docs WHERE session_key IS NOT NULL').get().n > 0,
});

const app = express();
app.set('trust proxy', true);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });
app.use(express.json({ limit: '2mb' }));

// ---- cookies and sessions --------------------------------------------------
const secure = PUBLIC_URL.startsWith('https://');
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function setCookie(res, name, value, maxAgeSec) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
  if (secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
const SESSION = 'wl_session';
function currentUser(req) {
  try { return jwt.verify(cookies(req)[SESSION] || '', env.SESSION_SECRET, { algorithms: ['HS256'] }); } catch { return null; }
}
const launchUrl = () => `${SITE_URL}/api/launch/wordless`;
const RETURN_TO = /^\/(edit\/[a-f0-9]{24}|desktop\/link\?state=[a-f0-9]{32})$/;   // pages to come back to after signing in

// Arriving from sixthdaystudios.com with a pass.
app.get('/auth/sds', (req, res) => {
  let t;
  try {
    t = jwt.verify(String(req.query.token || ''), env.LAUNCH_KEY,
      { algorithms: ['HS256'], issuer: 'sixthdaystudios.com', audience: 'wordless' });
  } catch {
    return res.status(403).send(page('Sign-in link expired', `That sign-in link has expired. <a href="${launchUrl()}">Open Wordless again</a>.`));
  }
  if (!t.jti || !db.usePass(t.jti, t.exp)) {
    return res.status(403).send(page('Sign-in link used', `That sign-in link was already used. <a href="${launchUrl()}">Open Wordless again</a>.`));
  }
  const user = { id: String(t.sub), email: String(t.email || ''), name: String(t.name || t.email || 'Someone') };
  db.upsertUser(user);
  setCookie(res, SESSION, jwt.sign(user, env.SESSION_SECRET, { expiresIn: '7d' }), 7 * 24 * 3600);
  const next = cookies(req).wl_next;
  setCookie(res, 'wl_next', '', 0);
  res.redirect(next && RETURN_TO.test(next) ? next : '/');
});

// The desktop app signs in through the person's own web browser (Google won't sign in inside apps):
// the app opens /desktop/link?state=... there, and once signed in, the browser hands a one-use pass
// back to the app through a wordless:// link. The app checks the state is the one it made, then
// trades the pass for its own session at /auth/desktop.
app.get('/auth/desktop', (req, res) => {
  let t;
  try { t = jwt.verify(String(req.query.pass || ''), env.SESSION_SECRET, { algorithms: ['HS256'], audience: 'wordless-desktop' }); }
  catch { return res.status(403).send(page('Sign-in expired', 'That sign-in has expired. Please sign in again from the Wordless app.')); }
  if (!t.jti || !db.usePass(t.jti, t.exp)) return res.status(403).send(page('Sign-in used', 'That sign-in was already used. Please sign in again from the Wordless app.'));
  const user = { id: String(t.sub), email: String(t.email || ''), name: String(t.name || 'Someone') };
  setCookie(res, SESSION, jwt.sign(user, env.SESSION_SECRET, { expiresIn: '30d' }), 30 * 24 * 3600);
  res.redirect('/desktop');
});

app.get('/auth/logout', (req, res) => {
  setCookie(res, SESSION, '', 0);
  res.send(page('Signed out', `You're signed out of Wordless. <a href="${SITE_URL}">Back to Sixth Day Studios</a>.`));
});

// ONLYOFFICE's calls (/internal/) are checked by their own tokens; everything else needs a session.
app.use((req, res, next) => {
  if (req.path.startsWith('/internal/') || req.path.startsWith('/auth/') || req.path === '/style.css') return next();
  const user = currentUser(req);
  if (user) { req.user = user; return next(); }
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Please sign in again.' });
  // Remember a shared document link so it opens after sign-in.
  if (RETURN_TO.test(req.originalUrl)) setCookie(res, 'wl_next', req.originalUrl, 600);
  res.redirect(launchUrl());
});
app.use(express.static(path.join(__dirname, 'public')));

// ---- linking Google Drive / OneDrive --------------------------------------
const redirectUri = (p) => `${PUBLIC_URL}/connect/${p}/callback`;
app.get('/connect/:provider', (req, res) => {
  const prov = providers[req.params.provider];
  if (!prov) return res.sendStatus(404);
  const state = crypto.randomBytes(16).toString('hex');
  setCookie(res, 'wl_oauth', `${prov.id}.${state}`, 600);
  res.redirect(prov.authUrl(state, redirectUri(prov.id)));
});
app.get('/connect/:provider/callback', async (req, res) => {
  const prov = providers[req.params.provider];
  if (!prov) return res.sendStatus(404);
  const saved = cookies(req).wl_oauth || '';
  setCookie(res, 'wl_oauth', '', 0);
  if (req.query.error) return res.redirect('/?connect=cancelled');
  if (!req.query.code || saved !== `${prov.id}.${req.query.state}`) return res.redirect('/?connect=expired');
  try {
    const { refreshToken, email } = await prov.exchange(String(req.query.code), redirectUri(prov.id));
    db.setConnection(req.user.id, prov.id, refreshToken, email);
    res.redirect('/?connected=' + prov.id);
  } catch (e) {
    console.error('connect failed', prov.id, e.message);
    res.redirect('/?connect=failed');
  }
});

async function tokenFor(userId, providerId) {
  if (providerId === 'device') return { prov: device, token: '' };
  const prov = providers[providerId];
  const conn = prov && db.getConnection(userId, providerId);
  if (!conn) throw Object.assign(new Error('not connected'), { status: 409 });
  try {
    return { prov, token: await prov.accessToken(conn.refresh_token) };
  } catch (e) {
    if (e.oauth === 'invalid_grant') {           // access was revoked: forget the link so they can reconnect
      db.removeConnection(userId, providerId);
      throw Object.assign(new Error('reconnect'), { status: 409 });
    }
    throw e;
  }
}
const fail = (res, e) => {
  if (e.status === 409) return res.status(409).json({ error: 'Please connect that storage again.', reconnect: true });
  if (e.status === 404 || e.status === 403) return res.status(404).json({ error: "That file couldn't be found, or you don't have access to it." });
  console.error(e);
  res.status(502).json({ error: 'The storage service had a problem. Please try again.' });
};

// ---- API for the pages -----------------------------------------------------
app.get('/api/me', (req, res) => {
  const linked = Object.fromEntries(db.listConnections(req.user.id).map((c) => [c.provider, c.account_email]));
  res.json({
    user: { name: req.user.name, email: req.user.email },
    storage: Object.values(providers).map((p) => ({ id: p.id, name: p.name, connected: p.id in linked, account: linked[p.id] || '', canBrowse: !!p.list })),
    google: providers.google ? { apiKey: env.GOOGLE_API_KEY || '', appId: env.GOOGLE_APP_ID || '' } : null,
    siteUrl: SITE_URL,
  });
});

app.post('/api/disconnect/:provider', (req, res) => {
  db.removeConnection(req.user.id, req.params.provider);
  res.json({ ok: true });
});

// A short-lived Google token for the file picker in the browser (drive.file scope only).
app.get('/api/google/token', async (req, res) => {
  try { res.json({ token: (await tokenFor(req.user.id, 'google')).token }); } catch (e) { fail(res, e); }
});

app.get('/api/browse/:provider', async (req, res) => {
  try {
    const { prov, token } = await tokenFor(req.user.id, req.params.provider);
    if (!prov.list) return res.status(400).json({ error: 'Use the picker for this storage.' });
    res.json(await prov.list(token, req.query.folder ? String(req.query.folder) : ''));
  } catch (e) { fail(res, e); }
});

function cleanName(name) {
  let n = String(name || 'Untitled').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim() || 'Untitled';
  if (!/\.docx$/i.test(n)) n += '.docx';
  return n.slice(0, 200);
}

app.post('/api/open', async (req, res) => {
  try {
    const { provider, fileId } = req.body || {};
    const { prov, token } = await tokenFor(req.user.id, String(provider));
    const m = await prov.meta(token, String(fileId));
    if (!m.docx) return res.status(400).json({ error: 'Wordless opens Word (.docx) files.' });
    res.json({ id: db.docFor(req.user.id, prov.id, m.id, m.name).id });
  } catch (e) { fail(res, e); }
});

app.post('/api/new', async (req, res) => {
  try {
    const { prov, token } = await tokenFor(req.user.id, String((req.body || {}).provider));
    const f = await prov.create(token, cleanName(req.body.name), BLANK);
    res.json({ id: db.docFor(req.user.id, prov.id, f.id, f.name).id });
  } catch (e) { fail(res, e); }
});

// A .docx from the person's computer: copied into their cloud, then opened.
app.post('/api/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file || !/\.docx$/i.test(req.file.originalname)) return res.status(400).json({ error: 'Please choose a .docx file.' });
    const { prov, token } = await tokenFor(req.user.id, String(req.body.provider));
    const f = await prov.create(token, cleanName(req.file.originalname), req.file.buffer);
    res.json({ id: db.docFor(req.user.id, prov.id, f.id, f.name).id });
  } catch (e) { fail(res, e); }
});

// ---- the desktop app --------------------------------------------------------
// It sends a file from the computer, opens it in the editor, then fetches each saved version
// (Save in the editor, and once more when everyone has closed it) to write back to the computer.
app.post('/api/device/open', upload.single('file'), async (req, res) => {
  if (!req.file || !/\.docx$/i.test(req.file.originalname)) return res.status(400).json({ error: 'Wordless opens Word (.docx) files.' });
  try {
    const name = cleanName((req.body && req.body.name) || req.file.originalname);
    const f = await device.create('', name, req.file.buffer);
    res.json({ id: db.docFor(req.user.id, 'device', f.id, f.name).id, version: 1 });
  } catch (e) { fail(res, e); }
});
function deviceDoc(req, res) {
  const d = db.doc(req.params.id);
  if (!d || d.provider !== 'device' || d.owner_id !== req.user.id) { res.status(404).json({ error: 'gone' }); return null; }
  return d;
}
app.get('/api/device/:id', (req, res) => {
  const d = deviceDoc(req, res);
  if (!d) return;
  try { res.json({ version: device.version(d.file_id), editing: !!d.session_key }); }
  catch { res.status(404).json({ error: 'gone' }); }
});
app.get('/api/device/:id/file', async (req, res) => {
  const d = deviceDoc(req, res);
  if (!d) return;
  try {
    const version = device.version(d.file_id);
    const buf = await device.download('', d.file_id);
    res.set('X-Wordless-Version', String(version)).type('application/octet-stream').send(buf);
  } catch { res.status(404).json({ error: 'gone' }); }
});
// The desktop app has the last save: forget the copy, unless someone is still editing it.
app.post('/api/device/:id/done', (req, res) => {
  const d = deviceDoc(req, res);
  if (!d) return;
  if (d.session_key) return res.json({ removed: false });
  device.remove(d.file_id);
  db.deleteDoc(d.id);
  res.json({ removed: true });
});
setInterval(() => {
  for (const fileId of device.stale((id) => !!(db.docByFile('device', id) || {}).session_key)) {
    const d = db.docByFile('device', fileId);
    device.remove(fileId);
    if (d) db.deleteDoc(d.id);
  }
}, 3600_000).unref();
app.get('/desktop/link', (req, res) => {
  const state = String(req.query.state || '');
  if (!/^[a-f0-9]{32}$/.test(state)) return res.status(400).send(page('Wordless', 'Please start signing in from the Wordless app.'));
  const pass = jwt.sign({ sub: req.user.id, email: req.user.email, name: req.user.name },
    env.SESSION_SECRET, { audience: 'wordless-desktop', expiresIn: '2m', jwtid: crypto.randomBytes(16).toString('hex') });
  const link = `wordless://signed-in?state=${state}&pass=${encodeURIComponent(pass)}`;
  res.send(page('Back to the Wordless app', `You're signed in as ${escapeHtml(req.user.name)}. <a id="go" href="${link}">Open the Wordless app</a> to carry on, then you can close this tab.
<script>location.href = document.getElementById('go').href;</script>`));
});
app.get('/desktop', (req, res) => res.sendFile(path.join(__dirname, 'public', 'desktop.html')));

app.get('/api/recent', (req, res) => res.json(db.recentDocs(req.user.id)));
app.post('/api/recent/:id/forget', (req, res) => { db.forgetDoc(req.user.id, req.params.id); res.json({ ok: true }); });

// The editor settings for one document. Anyone signed in with the link can join; the file is
// read from and saved to the owner's cloud.
app.get('/api/docs/:id/config', async (req, res) => {
  const d = db.doc(req.params.id);
  if (!d) return res.status(404).json({ error: 'That document link is no longer valid.' });
  if (!(await power.ensure())) return res.status(503).json({ starting: true });
  try {
    let key = d.session_key;
    if (!key) {
      // A new editing session: the key follows the file's version in the cloud, so changes made
      // outside Wordless are picked up. While the session is open everyone shares this key.
      const { prov, token } = await tokenFor(d.owner_id, d.provider);
      const m = await prov.meta(token, d.file_id);
      key = crypto.createHash('sha256').update(`${d.id}:${m.version}`).digest('hex').slice(0, 40);
      db.setSessionKey(d.id, key);
    }
    const fileToken = jwt.sign({ id: d.id }, env.JWT_SECRET, { expiresIn: '1d' });
    const config = {
      document: {
        fileType: 'docx', key, title: d.name,
        url: `${INTERNAL_URL}/internal/file/${d.id}?t=${fileToken}`,
        permissions: { edit: true, download: true, print: true, review: true, comment: true },
      },
      documentType: 'word',
      editorConfig: {
        mode: 'edit', lang: 'en',
        callbackUrl: `${INTERNAL_URL}/internal/callback/${d.id}`,
        user: { id: req.user.id, name: req.user.name },
        customization: { autosave: true, forcesave: true,
          ...(d.provider === 'device' ? {} : { goback: { url: PUBLIC_URL + '/', text: 'All documents' } }) },
        coEditing: { mode: 'fast', change: true },
      },
    };
    config.token = jwt.sign(config, env.JWT_SECRET);
    res.json({ config, docServer: DOCSERVER_URL, owner: d.owner_id === req.user.id });
  } catch (e) {
    if (e.status === 409) return res.status(409).json({ error: "The document owner's storage needs reconnecting before it can open." });
    fail(res, e);
  }
});

// ---- ONLYOFFICE's calls ----------------------------------------------------
app.get('/internal/file/:id', async (req, res) => {
  let id;
  try { ({ id } = jwt.verify(String(req.query.t || ''), env.JWT_SECRET)); } catch { return res.sendStatus(403); }
  const d = id === req.params.id && db.doc(id);
  if (!d) return res.sendStatus(404);
  try {
    const { prov, token } = await tokenFor(d.owner_id, d.provider);
    res.type('application/vnd.openxmlformats-officedocument.wordprocessingml.document').send(await prov.download(token, d.file_id));
  } catch (e) {
    console.error('file fetch failed', e.message);
    res.sendStatus(502);
  }
});

app.post('/internal/callback/:id', async (req, res) => {
  let body;
  try {
    const token = (req.body && req.body.token) || String(req.headers.authorization || '').replace(/^Bearer /, '');
    const decoded = jwt.verify(token, env.JWT_SECRET);
    body = decoded.payload || decoded;
  } catch { return res.status(403).json({ error: 1 }); }
  const d = db.doc(req.params.id);
  if (!d) return res.json({ error: 0 });
  power.touch();
  try {
    // 2 = everyone closed it, ready to save; 6 = a save while still editing; 4 = closed with no changes.
    if ((body.status === 2 || body.status === 6) && body.url) {
      const r = await fetch(body.url);
      if (!r.ok) throw new Error(`download from editor failed ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      const { prov, token } = await tokenFor(d.owner_id, d.provider);
      await prov.update(token, d.file_id, buf);
      db.markSaved(d.id);
    }
    if (body.status === 2 || body.status === 4) db.setSessionKey(d.id, null);
    res.json({ error: 0 });
  } catch (e) {
    console.error('save failed', d.id, e.message);
    res.json({ error: 1 });                       // ONLYOFFICE keeps the changes and tries again
  }
});

app.get('/edit/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'editor.html')));

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
function page(title, html) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} - Wordless</title><link rel="stylesheet" href="/style.css"></head>
<body><div class="login"><h1>Wordless</h1><p>${html}</p></div></body></html>`;
}

app.listen(PORT, () => console.log(`Wordless on ${PUBLIC_URL} (port ${PORT}); storage: ${Object.keys(providers).join(', ') || 'none'}`));
