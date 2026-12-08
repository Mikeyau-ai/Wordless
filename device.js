// Files from someone's own computer, opened with the Wordless desktop app.
// The desktop app sends Wordless a copy of the file; the editor reads and saves that copy; the
// desktop app fetches each saved version and writes it back over the file on the computer.
// The copy is only kept while the file is open: it is deleted once the desktop app has the last
// save, and anything left behind (a crash, a lost connection) is cleared after a day.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEEP_HOURS = 24;

module.exports = function deviceStore(dataDir) {
  const root = path.join(dataDir, 'device');
  fs.mkdirSync(root, { recursive: true });
  const safe = (id) => {
    if (!/^[a-f0-9]{24}$/.test(String(id))) throw Object.assign(new Error('not found'), { status: 404 });
    return path.join(root, id);
  };
  const readInfo = (id) => {
    try { return JSON.parse(fs.readFileSync(safe(id) + '.json', 'utf8')); }
    catch { throw Object.assign(new Error('not found'), { status: 404 }); }
  };
  const writeInfo = (id, info) => fs.writeFileSync(safe(id) + '.json', JSON.stringify(info));

  return {
    // The same shape as a cloud provider, so the editor routes don't need to know the difference.
    id: 'device', name: 'This computer',
    async meta(_token, id) {
      const info = readInfo(id);
      return { id, name: info.name, version: String(info.version), docx: true };
    },
    async download(_token, id) { readInfo(id); return fs.readFileSync(safe(id)); },
    async update(_token, id, buf) {
      const info = readInfo(id);
      fs.writeFileSync(safe(id) + '.tmp', buf);
      fs.renameSync(safe(id) + '.tmp', safe(id));
      writeInfo(id, { ...info, version: info.version + 1, savedAt: Date.now() });
    },
    async create(_token, name, buf) {
      const id = crypto.randomBytes(12).toString('hex');
      fs.writeFileSync(safe(id), buf);
      writeInfo(id, { name, version: 1, createdAt: Date.now(), savedAt: null });
      return { id, name };
    },
    version(id) { return readInfo(id).version; },
    remove(id) {
      for (const ext of ['', '.json', '.tmp']) fs.rmSync(safe(id) + ext, { force: true });
    },
    // Copies whose files were opened more than a day ago and are no longer being edited.
    stale(isOpen) {
      const cutoff = Date.now() - KEEP_HOURS * 3600_000;
      const out = [];
      for (const f of fs.readdirSync(root)) {
        const m = /^([a-f0-9]{24})\.json$/.exec(f);
        if (!m) continue;
        try {
          const info = readInfo(m[1]);
          if (Math.max(info.createdAt || 0, info.savedAt || 0) < cutoff && !isOpen(m[1])) out.push(m[1]);
        } catch { /* half-written; next pass */ }
      }
      return out;
    },
  };
};
