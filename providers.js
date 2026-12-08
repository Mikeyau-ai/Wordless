// The clouds people keep their files in. Each provider can: link an account (OAuth), read a file's
// details, download it, save it back, create a new file, and (OneDrive) list a folder.
// Google uses the drive.file scope: Wordless only sees files the person picks or opens with it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

async function form(url, params) {
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error_description || j.error || `token error ${r.status}`), { status: r.status, oauth: j.error });
  return j;
}

async function call(url, token, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    throw Object.assign(new Error(`${opts.method || 'GET'} ${url.split('?')[0]} failed ${r.status}: ${text.slice(0, 200)}`), { status: r.status });
  }
  return r;
}

// Access tokens last about an hour; keep them in memory, keyed by refresh token hash.
const cache = new Map();
function cached(provider, refreshToken, fetcher) {
  const k = provider + ':' + crypto.createHash('sha256').update(refreshToken).digest('hex');
  const hit = cache.get(k);
  if (hit && hit.exp > Date.now() + 60_000) return Promise.resolve(hit.token);
  return fetcher().then((j) => {
    cache.set(k, { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 });
    return j;
  }).then((j) => j.access_token);
}

function google(cfg) {
  const enabled = !!(cfg.GOOGLE_CLIENT_ID && cfg.GOOGLE_CLIENT_SECRET);
  return {
    id: 'google', name: 'Google Drive', enabled,
    authUrl(state, redirectUri) {
      return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: cfg.GOOGLE_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code',
        scope: 'openid email https://www.googleapis.com/auth/drive.file',
        access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state,
      });
    },
    async exchange(code, redirectUri) {
      const j = await form('https://oauth2.googleapis.com/token', {
        code, client_id: cfg.GOOGLE_CLIENT_ID, client_secret: cfg.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri, grant_type: 'authorization_code',
      });
      if (!j.refresh_token) throw new Error('Google sent no refresh token');
      const claims = j.id_token ? JSON.parse(Buffer.from(j.id_token.split('.')[1], 'base64url')) : {};
      return { refreshToken: j.refresh_token, email: claims.email || '' };
    },
    accessToken(refreshToken) {
      return cached('google', refreshToken, () => form('https://oauth2.googleapis.com/token', {
        refresh_token: refreshToken, client_id: cfg.GOOGLE_CLIENT_ID, client_secret: cfg.GOOGLE_CLIENT_SECRET,
        grant_type: 'refresh_token',
      }));
    },
    async meta(token, fileId) {
      const j = await (await call(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,version,modifiedTime&supportsAllDrives=true`, token)).json();
      return { id: j.id, name: j.name, version: String(j.version || j.modifiedTime), docx: j.mimeType === DOCX_MIME || /\.docx$/i.test(j.name) };
    },
    async download(token, fileId) {
      return Buffer.from(await (await call(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, token)).arrayBuffer());
    },
    async update(token, fileId, buf) {
      await call(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&supportsAllDrives=true`, token,
        { method: 'PATCH', headers: { 'Content-Type': DOCX_MIME }, body: buf });
    },
    async create(token, name, buf) {
      const boundary = 'wordless' + crypto.randomBytes(8).toString('hex');
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, mimeType: DOCX_MIME })}\r\n--${boundary}\r\nContent-Type: ${DOCX_MIME}\r\n\r\n`),
        buf, Buffer.from(`\r\n--${boundary}--`),
      ]);
      const j = await (await call('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name', token,
        { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body })).json();
      return { id: j.id, name: j.name };
    },
  };
}

function microsoft(cfg) {
  const enabled = !!(cfg.MS_CLIENT_ID && cfg.MS_CLIENT_SECRET);
  const scope = 'openid email offline_access User.Read Files.ReadWrite';
  const graph = 'https://graph.microsoft.com/v1.0';
  const tokenUrl = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
  return {
    id: 'microsoft', name: 'OneDrive', enabled,
    authUrl(state, redirectUri) {
      return 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize?' + new URLSearchParams({
        client_id: cfg.MS_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', response_mode: 'query',
        scope, state, prompt: 'select_account',
      });
    },
    async exchange(code, redirectUri) {
      const j = await form(tokenUrl, {
        code, client_id: cfg.MS_CLIENT_ID, client_secret: cfg.MS_CLIENT_SECRET,
        redirect_uri: redirectUri, grant_type: 'authorization_code', scope,
      });
      if (!j.refresh_token) throw new Error('Microsoft sent no refresh token');
      const claims = j.id_token ? JSON.parse(Buffer.from(j.id_token.split('.')[1], 'base64url')) : {};
      return { refreshToken: j.refresh_token, email: claims.email || claims.preferred_username || '' };
    },
    accessToken(refreshToken) {
      // Microsoft may hand back a new refresh token; the old one keeps working for its lifetime.
      return cached('microsoft', refreshToken, () => form(tokenUrl, {
        refresh_token: refreshToken, client_id: cfg.MS_CLIENT_ID, client_secret: cfg.MS_CLIENT_SECRET,
        grant_type: 'refresh_token', scope,
      }));
    },
    async meta(token, fileId) {
      const j = await (await call(`${graph}/me/drive/items/${encodeURIComponent(fileId)}?$select=id,name,eTag,file`, token)).json();
      return { id: j.id, name: j.name, version: j.eTag, docx: /\.docx$/i.test(j.name) };
    },
    async download(token, fileId) {
      return Buffer.from(await (await call(`${graph}/me/drive/items/${encodeURIComponent(fileId)}/content`, token)).arrayBuffer());
    },
    async update(token, fileId, buf) {
      await call(`${graph}/me/drive/items/${encodeURIComponent(fileId)}/content`, token,
        { method: 'PUT', headers: { 'Content-Type': DOCX_MIME }, body: buf });
    },
    async create(token, name, buf) {
      const j = await (await call(`${graph}/me/drive/root:/Wordless/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=rename`, token,
        { method: 'PUT', headers: { 'Content-Type': DOCX_MIME }, body: buf })).json();
      return { id: j.id, name: j.name };
    },
    async list(token, folderId) {
      const where = folderId ? `items/${encodeURIComponent(folderId)}` : 'root';
      const j = await (await call(`${graph}/me/drive/${where}/children?$select=id,name,folder,file,lastModifiedDateTime&$top=200&$orderby=name`, token)).json();
      return (j.value || [])
        .filter((i) => i.folder || /\.docx$/i.test(i.name))
        .map((i) => ({ id: i.id, name: i.name, folder: !!i.folder, modified: i.lastModifiedDateTime }));
    },
  };
}

// For development and tests only: a pretend cloud in a local folder, connected with one click.
function local(cfg) {
  const root = path.join(cfg.DATA_DIR, 'local-cloud');
  const safe = (id) => { if (!/^[a-f0-9]{16}$/.test(id)) throw Object.assign(new Error('not found'), { status: 404 }); return id; };
  const p = (token, id) => path.join(root, token, safe(id));
  return {
    id: 'local', name: 'Test folder', enabled: cfg.DEV_LOCAL_STORAGE === '1',
    authUrl(state, redirectUri) { return `${redirectUri}?code=dev&state=${state}`; },
    async exchange() { return { refreshToken: crypto.randomBytes(8).toString('hex'), email: 'test folder' }; },
    async accessToken(rt) { fs.mkdirSync(path.join(root, rt), { recursive: true }); return rt; },
    async meta(token, id) {
      const st = fs.statSync(p(token, id));
      const name = fs.readFileSync(p(token, id) + '.name', 'utf8');
      return { id, name, version: String(st.mtimeMs), docx: true };
    },
    async download(token, id) { return fs.readFileSync(p(token, id)); },
    async update(token, id, buf) { fs.writeFileSync(p(token, id), buf); },
    async create(token, name, buf) {
      const id = crypto.randomBytes(8).toString('hex');
      fs.writeFileSync(p(token, id), buf); fs.writeFileSync(p(token, id) + '.name', name);
      return { id, name };
    },
    async list(token) {
      return fs.readdirSync(path.join(root, token)).filter((f) => !f.endsWith('.name'))
        .map((id) => ({ id, name: fs.readFileSync(p(token, id) + '.name', 'utf8'), folder: false }));
    },
  };
}

module.exports = function providers(cfg) {
  const all = [google(cfg), microsoft(cfg), local(cfg)];
  return Object.fromEntries(all.filter((x) => x.enabled).map((x) => [x.id, x]));
};
module.exports.DOCX_MIME = DOCX_MIME;
