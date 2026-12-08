const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startSync, writeSafely } = require('../sync');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeServer() {
  const s = { version: 1, editing: true, data: Buffer.from('v1'), removed: false, doneCalls: 0 };
  s.api = {
    state: async () => (s.removed ? null : { version: s.version, editing: s.editing }),
    file: async () => ({ version: s.version, data: s.data }),
    done: async () => { s.doneCalls++; if (s.editing) return { removed: false }; s.removed = true; return { removed: true }; },
  };
  s.save = (text) => { s.version++; s.data = Buffer.from(text); };
  return s;
}

test('writes each saved version over the file, and finishes after the last save', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-'));
  const file = path.join(dir, 'Report.docx');
  fs.writeFileSync(file, 'v1');
  const srv = fakeServer();
  let finished = false;
  const sync = startSync({ api: srv.api, docId: 'a'.repeat(24), filePath: file, version: 1, everyMs: 10,
    hooks: { finished: () => { finished = true; } } });

  srv.save('v2');                       // someone pressed Save
  await wait(50);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'v2');

  sync.windowClosed();
  await wait(50);
  assert.strictEqual(finished, false, 'keeps going while the editor is still open');

  srv.save('v3'); srv.editing = false;  // the editor's final save after everyone left
  await wait(50);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'v3');
  assert.strictEqual(finished, true);
  assert.strictEqual(srv.removed, true);
  assert.deepStrictEqual(fs.readdirSync(dir), ['Report.docx'], 'no temp files left');
});

test('reports a failed write once, then recovers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wl-'));
  const file = path.join(dir, 'Locked.docx');
  fs.writeFileSync(file, 'v1');
  const srv = fakeServer();
  const failures = [];
  let locked = true;
  const write = (p, b) => { if (locked) throw new Error('file is open in another program'); writeSafely(p, b); };
  const sync = startSync({ api: srv.api, docId: 'b'.repeat(24), filePath: file, version: 1, everyMs: 10, write,
    hooks: { failed: (_f, m) => failures.push(m) } });
  srv.save('v2');
  await wait(60);
  assert.deepStrictEqual(failures, ['file is open in another program']);
  locked = false;
  await wait(40);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'v2');
  assert.strictEqual(sync.version, 2);
  srv.editing = false; sync.windowClosed();
  await wait(40);
  assert.strictEqual(sync.active, false);
});

test('stops if Wordless no longer has the copy', async () => {
  const srv = fakeServer();
  srv.removed = true;
  let finished = false;
  startSync({ api: srv.api, docId: 'c'.repeat(24), filePath: '/nonexistent/x.docx', version: 1, everyMs: 10,
    hooks: { finished: () => { finished = true; } } });
  await wait(40);
  assert.strictEqual(finished, true);
});
