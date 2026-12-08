let me;
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, text) => { const e = document.createElement(tag); Object.assign(e, attrs); if (text != null) e.textContent = text; return e; };
const when = (s) => s ? new Date(s * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';

async function api(path, opts = {}) {
  const r = await fetch(path, opts);
  if (r.status === 401) { location.href = me ? me.siteUrl + '/api/launch/wordless' : '/'; throw new Error('signed out'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (j.reconnect) await load();
    throw new Error(j.error || 'Something went wrong.');
  }
  return j;
}
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const say = (text) => { $('notice').textContent = text; $('notice').hidden = !text; };
const open = (id) => { location.href = `/edit/${id}`; };

function storageRow(s, manage) {
  const row = el('div', { className: 'store' });
  row.append(el('strong', {}, s.name));
  if (s.connected) {
    row.append(el('span', { className: 'muted' }, s.account ? `Connected as ${s.account}` : 'Connected'));
    if (manage) {
      const b = el('button', {}, 'Disconnect');
      b.onclick = async () => { await post(`/api/disconnect/${s.id}`); load(); };
      row.append(b);
    }
  } else {
    row.append(el('a', { className: 'button primary', href: `/connect/${s.id}` }, `Connect ${s.name}`));
  }
  return row;
}

async function load() {
  me = await api('/api/me');
  $('me').textContent = me.user.name;
  const linked = me.storage.filter((s) => s.connected);
  $('connectBox').hidden = linked.length > 0;
  $('work').hidden = linked.length === 0;
  $('storageList').replaceChildren(...me.storage.map((s) => storageRow(s)));
  $('manageList').replaceChildren(...me.storage.map((s) => storageRow(s, true)));
  if (!me.storage.length) $('storageList').append(el('p', { className: 'muted' }, 'No storage is set up on this server yet.'));
  const btns = linked.map((s) => {
    const b = el('button', {}, `Open from ${s.name}`);
    b.onclick = () => (s.id === 'google' ? pickGoogle() : browse(s));
    return b;
  });
  $('openButtons').replaceChildren(...btns);
  if (linked.length) refresh();
}

async function refresh() {
  const docs = await api('/api/recent');
  const names = Object.fromEntries(me.storage.map((s) => [s.id, s.name]));
  $('empty').hidden = docs.length > 0;
  $('list').replaceChildren(...docs.map((d) => {
    const tr = el('tr');
    const name = el('td'); name.append(el('a', { href: `/edit/${d.id}`, className: 'doc' }, d.name));
    const actions = el('td', { className: 'row-actions' });
    const share = el('button', {}, 'Copy share link');
    share.onclick = async () => {
      await navigator.clipboard.writeText(`${location.origin}/edit/${d.id}`);
      share.textContent = 'Copied'; setTimeout(() => (share.textContent = 'Copy share link'), 1500);
    };
    const forget = el('button', {}, 'Remove');
    forget.title = 'Remove from this list (the file stays in your cloud)';
    forget.onclick = async () => { await post(`/api/recent/${d.id}/forget`); refresh(); };
    actions.append(share, forget);
    tr.append(name, el('td', {}, names[d.provider] || d.provider), el('td', {}, when(d.opened_at)), actions);
    return tr;
  }));
}

// Choose which connected storage a new or uploaded file goes to (skipped when there's only one).
function chooseStorage(title) {
  const linked = me.storage.filter((s) => s.connected);
  if (linked.length === 1) return Promise.resolve(linked[0].id);
  return new Promise((resolve) => {
    $('whereTitle').textContent = title;
    $('whereList').replaceChildren(...linked.map((s) => el('button', { value: s.id }, s.name)));
    $('where').onclose = () => resolve($('where').returnValue || null);
    $('where').showModal();
  });
}

$('newBtn').onclick = async () => {
  const name = prompt('Name for the new document', 'Untitled');
  if (name === null) return;
  const provider = await chooseStorage('Save the new document to');
  if (!provider) return;
  try { open((await post('/api/new', { provider, name })).id); } catch (e) { say(e.message); }
};

async function uploadFile(file) {
  if (!file) return;
  const provider = await chooseStorage(`Save "${file.name}" to`);
  if (!provider) return;
  say(`Saving ${file.name} to your cloud…`);
  const fd = new FormData(); fd.append('provider', provider); fd.append('file', file);
  try { open((await api('/api/upload', { method: 'POST', body: fd })).id); } catch (e) { say(e.message); }
}
$('fileInput').onchange = (e) => uploadFile(e.target.files[0]);
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', () => $('drop').classList.remove('over'));
addEventListener('drop', (e) => { e.preventDefault(); $('drop').classList.remove('over'); uploadFile(e.dataTransfer.files[0]); });

// OneDrive (and the test folder): a simple folder browser.
async function browse(s, folder = '', trail = []) {
  $('browserTitle').textContent = s.name;
  $('crumbs').replaceChildren(...[{ id: '', name: s.name }, ...trail].map((c, i, all) => {
    const a = el('a', { href: '#' }, c.name);
    a.onclick = (e) => { e.preventDefault(); browse(s, c.id, all.slice(1, i + 1)); };
    return a;
  }));
  $('browserList').replaceChildren(el('li', { className: 'muted' }, 'Loading…'));
  if (!$('browser').open) $('browser').showModal();
  try {
    const items = await api(`/api/browse/${s.id}?folder=${encodeURIComponent(folder)}`);
    $('browserList').replaceChildren(...(items.length ? items.map((i) => {
      const li = el('li'); const a = el('a', { href: '#' }, (i.folder ? '📁 ' : '📄 ') + i.name);
      a.onclick = async (e) => {
        e.preventDefault();
        if (i.folder) return browse(s, i.id, [...trail, { id: i.id, name: i.name }]);
        try { open((await post('/api/open', { provider: s.id, fileId: i.id })).id); } catch (err) { say(err.message); $('browser').close(); }
      };
      li.append(a); return li;
    }) : [el('li', { className: 'muted' }, 'No Word documents or folders here.')]));
  } catch (e) { $('browserList').replaceChildren(el('li', {}, e.message)); }
}
$('browserClose').onclick = () => $('browser').close();

// Google Drive: Google's own file picker, which also grants Wordless access to the picked file.
function loadScript(src) {
  return new Promise((res, rej) => { const s = el('script', { src }); s.onload = res; s.onerror = rej; document.head.append(s); });
}
async function pickGoogle() {
  try {
    if (!window.google || !google.picker) {
      await loadScript('https://apis.google.com/js/api.js');
      await new Promise((r) => gapi.load('picker', r));
    }
    const { token } = await api('/api/google/token');
    const view = new google.picker.DocsView(google.picker.ViewId.DOCS)
      .setMimeTypes('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
      .setIncludeFolders(true).setSelectFolderEnabled(false);
    const picker = new google.picker.PickerBuilder()
      .addView(view).setOAuthToken(token).setDeveloperKey(me.google.apiKey).setAppId(me.google.appId)
      .setTitle('Open a Word document')
      .setCallback(async (data) => {
        if (data.action !== google.picker.Action.PICKED) return;
        try { open((await post('/api/open', { provider: 'google', fileId: data.docs[0].id })).id); } catch (e) { say(e.message); }
      }).build();
    picker.setVisible(true);
  } catch (e) { say(e.message || 'Google Drive picker could not load.'); }
}

const q = new URLSearchParams(location.search);
const msgs = { cancelled: 'Connecting was cancelled.', expired: 'That took too long. Please try connecting again.', failed: "Connecting didn't work. Please try again." };
if (q.get('connect')) say(msgs[q.get('connect')] || '');
if (q.toString()) history.replaceState(null, '', '/');
load();
