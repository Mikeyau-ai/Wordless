// Keeps one file on this computer up to date with its copy being edited in Wordless.
// Every few seconds it asks Wordless for the copy's version; when it goes up (someone pressed Save,
// or everyone closed the document) it downloads that version and writes it over the file.
// After the window is closed it keeps going until the editor has made its last save, then tells
// Wordless it can forget the copy.
const fs = require('fs');
const path = require('path');

const EVERY_MS = 3000;
const GIVE_UP_AFTER_CLOSE_MS = 10 * 60 * 1000;

function writeSafely(filePath, buf) {
  // Write next to the file, then swap it in, so a crash never leaves half a document.
  const tmp = path.join(path.dirname(filePath), `.~${path.basename(filePath)}.wordless-tmp`);
  fs.writeFileSync(tmp, buf);
  try { fs.renameSync(tmp, filePath); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

/**
 * api: { state(id) -> {version, editing} | null when gone, file(id) -> {version, data}, done(id) -> {removed} }
 * hooks: { saved(filePath), failed(filePath, message), finished(filePath) }
 */
function startSync({ api, docId, filePath, version, hooks = {}, everyMs = EVERY_MS, write = writeSafely }) {
  let have = version;
  let closedAt = null;
  let timer = null;
  let stopped = false;
  let lastError = '';

  const finish = () => {
    stopped = true;
    clearTimeout(timer);
    hooks.finished && hooks.finished(filePath);
  };

  async function tick() {
    if (stopped) return;
    try {
      const s = await api.state(docId);
      if (!s) return finish();                         // Wordless no longer has it
      if (s.version > have) {
        const f = await api.file(docId);
        write(filePath, f.data);
        have = f.version;
        lastError = '';
        hooks.saved && hooks.saved(filePath);
      }
      if (closedAt && !s.editing) {
        const d = await api.done(docId);
        if (d.removed) return finish();
      }
    } catch (e) {
      const m = e.message || String(e);
      if (m !== lastError) { lastError = m; hooks.failed && hooks.failed(filePath, m); }
    }
    if (closedAt && Date.now() - closedAt > GIVE_UP_AFTER_CLOSE_MS) return finish();
    timer = setTimeout(tick, everyMs);
  }
  timer = setTimeout(tick, everyMs);

  return {
    get version() { return have; },
    get active() { return !stopped; },
    windowClosed() { if (!closedAt) { closedAt = Date.now(); clearTimeout(timer); timer = setTimeout(tick, 0); } },
  };
}

module.exports = { startSync, writeSafely };
