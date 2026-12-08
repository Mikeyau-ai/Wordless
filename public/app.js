const list = document.getElementById('list');
const empty = document.getElementById('empty');

function when(iso) {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function el(tag, attrs = {}, text) {
  const e = document.createElement(tag);
  Object.assign(e, attrs);
  if (text != null) e.textContent = text;
  return e;
}

async function refresh() {
  const res = await fetch('/api/docs');
  if (res.status === 401) return location.reload();
  const docs = await res.json();
  list.replaceChildren();
  empty.hidden = docs.length > 0;
  for (const d of docs) {
    const tr = el('tr');
    const name = el('td');
    name.append(el('a', { href: `/edit/${d.id}`, className: 'doc' }, d.name));
    const actions = el('td', { className: 'row-actions' });
    const share = el('button', {}, 'Copy share link');
    share.onclick = async () => {
      await navigator.clipboard.writeText(`${location.origin}/edit/${d.id}`);
      share.textContent = 'Copied';
      setTimeout(() => (share.textContent = 'Copy share link'), 1500);
    };
    const dl = el('a', { href: `/api/docs/${d.id}/download`, className: 'button' }, 'Download');
    const ren = el('button', {}, 'Rename');
    ren.onclick = async () => {
      const n = prompt('New name', d.name);
      if (!n) return;
      await fetch(`/api/docs/${d.id}/rename`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n }),
      });
      fetch('/api/me').then(r => r.json()).then(u => { document.getElementById('me').textContent = u.email; });
refresh();
    };
    const del = el('button', { className: 'danger' }, 'Delete');
    del.onclick = async () => {
      if (!confirm(`Delete "${d.name}"?`)) return;
      await fetch(`/api/docs/${d.id}`, { method: 'DELETE' });
      fetch('/api/me').then(r => r.json()).then(u => { document.getElementById('me').textContent = u.email; });
refresh();
    };
    actions.append(share, dl, ren, del);
    tr.append(name, el('td', {}, when(d.modified)), actions);
    list.append(tr);
  }
}

async function uploadFiles(files) {
  const fd = new FormData();
  for (const f of files) fd.append('files', f);
  const r = await fetch('/api/docs/upload', { method: 'POST', body: fd });
  const j = await r.json();
  if (!r.ok) return alert(j.error || 'Upload failed');
  if (j.ids.length === 1) location.href = `/edit/${j.ids[0]}`;
  else fetch('/api/me').then(r => r.json()).then(u => { document.getElementById('me').textContent = u.email; });
refresh();
}

document.getElementById('newBtn').onclick = async () => {
  const name = prompt('Name for the new document', 'Untitled');
  if (name === null) return;
  const r = await fetch('/api/docs/new', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
  });
  location.href = `/edit/${(await r.json()).id}`;
};

document.getElementById('fileInput').onchange = (e) => uploadFiles(e.target.files);

const drop = document.getElementById('drop');
addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
addEventListener('dragleave', () => drop.classList.remove('over'));
addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files);
});

fetch('/api/me').then(r => r.json()).then(u => { document.getElementById('me').textContent = u.email; });
refresh();
