// Wordless keeps no documents (beyond a short-lived copy of a desktop file that's open). This small SQLite database holds only:
//   users        people who signed in through sixthdaystudios.com
//   connections  their linked Google Drive / OneDrive (refresh token, encrypted)
//   docs         one row per cloud file opened in Wordless: whose cloud it's in, and the live editing session
//                (files from the desktop app are copied to DATA_DIR/device only while open: see device.js)
//   used_passes  sign-in passes already used (each works once)
const { DatabaseSync } = require('node:sqlite');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

module.exports = function openDb(dataDir, tokenKey) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'wordless.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL, last_seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS connections (
      user_id TEXT NOT NULL, provider TEXT NOT NULL, account_email TEXT NOT NULL DEFAULT '',
      refresh_token TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, provider));
    CREATE TABLE IF NOT EXISTS docs (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, provider TEXT NOT NULL, file_id TEXT NOT NULL,
      name TEXT NOT NULL, session_key TEXT, opened_at INTEGER NOT NULL, saved_at INTEGER,
      UNIQUE (owner_id, provider, file_id));
    CREATE TABLE IF NOT EXISTS used_passes (jti TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
  `);

  // Refresh tokens are encrypted with TOKEN_KEY, so a copied database alone opens nobody's Drive.
  const key = crypto.createHash('sha256').update(String(tokenKey)).digest();
  const seal = (text) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const out = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), out].map((b) => b.toString('base64')).join('.');
  };
  const open = (sealed) => {
    const [iv, tag, out] = sealed.split('.').map((s) => Buffer.from(s, 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(out), d.final()]).toString('utf8');
  };
  const now = () => Math.floor(Date.now() / 1000);

  return {
    raw: db,
    upsertUser(u) {
      db.prepare(`INSERT INTO users (id, email, name, last_seen) VALUES (?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name, last_seen = excluded.last_seen`)
        .run(u.id, u.email, u.name, now());
    },
    usePass(jti, exp) {
      db.prepare('DELETE FROM used_passes WHERE expires_at < ?').run(now());
      try { db.prepare('INSERT INTO used_passes (jti, expires_at) VALUES (?, ?)').run(jti, exp); return true; }
      catch { return false; }
    },
    setConnection(userId, provider, refreshToken, accountEmail) {
      db.prepare(`INSERT INTO connections (user_id, provider, account_email, refresh_token, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, provider) DO UPDATE SET account_email = excluded.account_email, refresh_token = excluded.refresh_token`)
        .run(userId, provider, accountEmail || '', seal(refreshToken), now());
    },
    getConnection(userId, provider) {
      const r = db.prepare('SELECT * FROM connections WHERE user_id = ? AND provider = ?').get(userId, provider);
      if (!r) return null;
      try { return { ...r, refresh_token: open(r.refresh_token) }; } catch { return null; }
    },
    listConnections(userId) {
      return db.prepare('SELECT provider, account_email FROM connections WHERE user_id = ?').all(userId);
    },
    removeConnection(userId, provider) {
      db.prepare('DELETE FROM connections WHERE user_id = ? AND provider = ?').run(userId, provider);
    },
    docFor(ownerId, provider, fileId, name) {
      const found = db.prepare('SELECT * FROM docs WHERE owner_id = ? AND provider = ? AND file_id = ?').get(ownerId, provider, fileId);
      if (found) {
        db.prepare('UPDATE docs SET name = ?, opened_at = ? WHERE id = ?').run(name, now(), found.id);
        return { ...found, name };
      }
      const id = crypto.randomBytes(12).toString('hex');
      db.prepare('INSERT INTO docs (id, owner_id, provider, file_id, name, opened_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, ownerId, provider, fileId, name, now());
      return this.doc(id);
    },
    docByFile(provider, fileId) { return db.prepare('SELECT * FROM docs WHERE provider = ? AND file_id = ?').get(provider, fileId) || null; },
    deleteDoc(id) { db.prepare('DELETE FROM docs WHERE id = ?').run(id); },
    doc(id) { return db.prepare('SELECT * FROM docs WHERE id = ?').get(id) || null; },
    recentDocs(ownerId) {
      // Files from the desktop app aren't listed: they live on that computer, not in a cloud.
      return db.prepare("SELECT id, provider, name, opened_at, saved_at FROM docs WHERE owner_id = ? AND provider != 'device' ORDER BY opened_at DESC LIMIT 50").all(ownerId);
    },
    setSessionKey(id, key) { db.prepare('UPDATE docs SET session_key = ? WHERE id = ?').run(key, id); },
    markSaved(id) { db.prepare('UPDATE docs SET saved_at = ? WHERE id = ?').run(now(), id); },
    forgetDoc(ownerId, id) { db.prepare('DELETE FROM docs WHERE id = ? AND owner_id = ?').run(id, ownerId); },
  };
};
