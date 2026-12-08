// A tiny gatekeeper between Wordless and Docker. It can do exactly three things to ONE container
// (inspect, start, stop) and nothing else, so the Wordless app never holds full Docker access.
const http = require('http');
const CONTAINER = process.env.CONTAINER || 'wordless-onlyoffice';
const SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
const PORT = Number(process.env.PORT || 2375);
const allowed = {
  [`GET /containers/${CONTAINER}/json`]: true,
  [`POST /containers/${CONTAINER}/start`]: true,
  [`POST /containers/${CONTAINER}/stop`]: true,
};
http.createServer((req, res) => {
  const [p, q] = req.url.split('?');
  if (!allowed[`${req.method} ${p}`]) { res.writeHead(403); return res.end('not allowed'); }
  const t = new URLSearchParams(q || '').get('t');
  const path = p + (p.endsWith('/stop') && /^\d{1,3}$/.test(t || '') ? `?t=${t}` : '');
  const up = http.request({ socketPath: SOCKET, method: req.method, path }, (r) => {
    res.writeHead(r.statusCode, { 'Content-Type': r.headers['content-type'] || 'text/plain' });
    r.pipe(res);
  });
  up.on('error', (e) => { res.writeHead(502); res.end(e.message); });
  up.end();
}).listen(PORT, () => console.log(`editor-switch for ${CONTAINER} on ${PORT}`));
