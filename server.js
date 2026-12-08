// Wordless: a small web app that opens, edits and co-edits .docx files
// using ONLYOFFICE Docs as the editing engine.
const express = require('express');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 3000);
// Address of this app as the browser sees it.
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
// Address of this app as the ONLYOFFICE server sees it (often a Docker service name).
const INTERNAL_URL = (process.env.INTERNAL_URL || PUBLIC_URL).replace(/\/$/, '');
// Address of ONLYOFFICE Docs as the browser sees it.
const DOCSERVER_URL = (process.env.DOCSERVER_URL || 'http://localhost').replace(/\/$/, '');
const JWT_SECRET = process.env.JWT_SECRET;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const BLANK = path.join(__dirname, 'blank.docx');
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const ALLOWED_DOMAIN = (process.env.ALLOWED_DOMAIN || '').toLowerCase();
const ALLOWED_EMAILS = (process.env.ALLOWED_EMAILS || '').split(',');
// Separate from JWT_SECRET so ONLYOFFICE's secret can't mint logins.
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!JWT_SECRET) {
  console.error('JWT_SECRET must be set (the same secret ONLYOFFICE Docs uses).');
  process.exit(1);
}
if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !SESSION_SECRET || !(ALLOWED_DOMAIN || ALLOWED_EMAILS.some(Boolean))) {
  console.error('Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, SESSION_SECRET and ALLOWED_DOMAIN (or ALLOWED_EMAILS).');
  process.exit(1);
}

const FILES_DIR = path.join(DATA_DIR, 'files');
const META = path.join(DATA_DIR, 'meta.json');
fs.mkdirSync(FILES_DIR, { recursive: true });

// ---- tiny JSON store -------------------------------------------------------
function loadMeta() {
  try { return JSON.parse(fs.readFileSync(META, 'utf8')); } catch { return {}; }
}
function saveMeta(meta) {
  const tmp = META + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2));
  fs.renameSync(tmp, META);
}
const filePath = (id) => path.join(FILES_DIR, `${id}.docx`);
const validId = (id) => /^[a-f0-9]{16}$/.test(id);

function addDoc(name, buffer) {
  const id = crypto.randomBytes(8).toString('hex');
  fs.writeFileSync(filePath(id), buffer);
  const meta = loadMeta();
  const now = new Date().toISOString();
  meta[id] = { name, version: 1, created: now, modified: now };
  saveMeta(meta);
  return id;
}

function cleanName(name) {
  let n = String(name || 'Untitled').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim() || 'Untitled';
  if (!/\.docx$/i.test(n)) n += '.docx';
  return n.slice(0, 200);
}

// ---- app -------------------------------------------------------------------
const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } });
app.use(express.json({ limit: '2mb' }));
require('./auth')(app, {
  publicUrl: PUBLIC_URL, clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET,
  sessionSecret: SESSION_SECRET, allowedDomain: ALLOWED_DOMAIN, allowedEmails: ALLOWED_EMAILS,
});
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/docs', (req, res) => {
  const meta = loadMeta();
  const docs = Object.entries(meta)
    .map(([id, d]) => ({ id, ...d }))
    .sort((a, b) => b.modified.localeCompare(a.modified));
  res.json(docs);
});

app.post('/api/docs/new', (req, res) => {
  const id = addDoc(cleanName(req.body && req.body.name), fs.readFileSync(BLANK));
  res.json({ id });
});

app.post('/api/docs/upload', upload.array('files'), (req, res) => {
  const ids = [];
  for (const f of req.files || []) {
    if (!/\.docx$/i.test(f.originalname)) continue;
    ids.push(addDoc(cleanName(f.originalname), f.buffer));
  }
  if (!ids.length) return res.status(400).json({ error: 'Please choose .docx files.' });
  res.json({ ids });
});

app.post('/api/docs/:id/rename', (req, res) => {
  const meta = loadMeta();
  if (!validId(req.params.id) || !meta[req.params.id]) return res.sendStatus(404);
  meta[req.params.id].name = cleanName(req.body && req.body.name);
  saveMeta(meta);
  res.json({ ok: true });
});

app.delete('/api/docs/:id', (req, res) => {
  const { id } = req.params;
  const meta = loadMeta();
  if (!validId(id) || !meta[id]) return res.sendStatus(404);
  delete meta[id];
  saveMeta(meta);
  fs.rmSync(filePath(id), { force: true });
  res.json({ ok: true });
});

// Download for people (browser).
app.get('/api/docs/:id/download', (req, res) => {
  const { id } = req.params;
  const d = loadMeta()[id];
  if (!validId(id) || !d) return res.sendStatus(404);
  res.download(filePath(id), d.name);
});

// Editor config, signed so ONLYOFFICE trusts it.
app.get('/api/docs/:id/config', (req, res) => {
  const { id } = req.params;
  const d = loadMeta()[id];
  if (!validId(id) || !d) return res.sendStatus(404);
  const userName = String(req.user.name).slice(0, 60);
  const userId = String(req.user.email).toLowerCase();
  const fileToken = jwt.sign({ id }, JWT_SECRET, { expiresIn: '1d' });
  const config = {
    document: {
      fileType: 'docx',
      // The key identifies one editing session; everyone with the same key co-edits.
      key: `${id}-${d.version}`,
      title: d.name,
      url: `${INTERNAL_URL}/internal/file/${id}?t=${fileToken}`,
      permissions: { edit: true, download: true, print: true, review: true, comment: true },
    },
    documentType: 'word',
    editorConfig: {
      mode: 'edit',
      lang: 'en',
      callbackUrl: `${INTERNAL_URL}/internal/callback/${id}`,
      user: { id: userId, name: userName },
      customization: {
        autosave: true,
        forcesave: true,
        compactHeader: false,
        goback: { url: PUBLIC_URL + '/', text: 'All documents' },
      },
      coEditing: { mode: 'fast', change: true },
    },
  };
  config.token = jwt.sign(config, JWT_SECRET);
  res.json({ config, docServer: DOCSERVER_URL });
});

// ONLYOFFICE fetches the file from here.
app.get('/internal/file/:id', (req, res) => {
  try {
    const { id } = jwt.verify(String(req.query.t || ''), JWT_SECRET);
    if (id !== req.params.id || !validId(id) || !fs.existsSync(filePath(id))) return res.sendStatus(404);
    res.sendFile(filePath(id));
  } catch {
    res.sendStatus(403);
  }
});

// ONLYOFFICE tells us about edits and sends the saved file here.
app.post('/internal/callback/:id', async (req, res) => {
  const { id } = req.params;
  if (!validId(id)) return res.status(404).json({ error: 1 });
  let body;
  try {
    const token = (req.body && req.body.token) ||
      String(req.headers.authorization || '').replace(/^Bearer /, '');
    const decoded = jwt.verify(token, JWT_SECRET);
    body = decoded.payload || decoded;
  } catch {
    return res.status(403).json({ error: 1 });
  }
  try {
    // 2 = all editors closed, ready to save; 6 = force-save while editing.
    if ((body.status === 2 || body.status === 6) && body.url) {
      const r = await fetch(body.url);
      if (!r.ok) throw new Error(`download failed ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      const meta = loadMeta();
      if (!meta[id]) return res.json({ error: 0 });
      fs.writeFileSync(filePath(id), buf);
      meta[id].modified = new Date().toISOString();
      // A new key after the session closes so the next open loads the saved file.
      if (body.status === 2) meta[id].version += 1;
      saveMeta(meta);
    }
    res.json({ error: 0 });
  } catch (e) {
    console.error('callback error', e);
    res.json({ error: 1 });
  }
});

app.get('/edit/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'editor.html')));

app.listen(PORT, () => console.log(`Wordless on ${PUBLIC_URL} (port ${PORT})`));
