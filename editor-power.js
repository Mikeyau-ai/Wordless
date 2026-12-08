// Starts the ONLYOFFICE container when someone needs it, and stops it after a quiet spell.
// Talks to Docker through a socket proxy that only allows start/stop/inspect (see docker-compose.yml).
// Without DOCKER_URL set, the editor is assumed to be always on.
module.exports = function editorPower({ dockerUrl, container, healthUrl, idleMinutes, isBusy, prewarm = true, log = console.log }) {
  let lastActivity = Date.now();
  let starting = null;

  async function healthy() {
    try {
      const r = await fetch(healthUrl, { signal: AbortSignal.timeout(3000) });
      return r.ok && (await r.text()).trim() === 'true';
    } catch { return false; }
  }

  async function docker(method, p) {
    const r = await fetch(`${dockerUrl}${p}`, { method, signal: AbortSignal.timeout(60000) });
    // 304 = already started / already stopped.
    if (!r.ok && r.status !== 304) throw new Error(`docker ${method} ${p}: ${r.status} ${await r.text()}`);
    return r;
  }

  // Ask for the editor. Resolves true when it's up; starts it in the background if not.
  async function ensure() {
    lastActivity = Date.now();
    if (await healthy()) return true;
    if (!dockerUrl) return false;
    if (!starting) {
      log('editor: starting');
      starting = docker('POST', `/containers/${container}/start`)
        .then(async () => {
          for (let i = 0; i < 90; i++) {        // up to 3 minutes
            if (await healthy()) { log('editor: ready'); return; }
            await new Promise((r) => setTimeout(r, 2000));
          }
          log('editor: still not healthy after 3 minutes');
        })
        .catch((e) => log('editor: start failed', e.message))
        .finally(() => { starting = null; });
    }
    return false;
  }

  const touch = () => { lastActivity = Date.now(); };

  async function check() {
    if (!dockerUrl || starting) return;
    if (isBusy()) { touch(); return; }
    if (Date.now() - lastActivity < idleMinutes * 60_000) return;
    try {
      const info = await (await docker('GET', `/containers/${container}/json`)).json();
      if (info.State && info.State.Running) {
        log('editor: idle, stopping');
        await docker('POST', `/containers/${container}/stop?t=10`);
      }
    } catch (e) { log('editor: stop check failed', e.message); }
  }

  const timer = setInterval(check, 60_000);
  timer.unref();

  // After Docker (re)starts, the editor's first start is slow (~35 s) and later ones are quick (~3 s).
  // So do the slow one now, with nobody waiting, then let it sleep 2 minutes later if no one has come.
  if (dockerUrl && prewarm) {
    setTimeout(async () => {
      log('editor: warming up');
      await ensure();
      if (starting) await starting.catch(() => {});
      lastActivity = Date.now() - Math.max(0, idleMinutes - 2) * 60_000;
    }, 5000).unref();
  }
  return { ensure, touch, healthy, check, get starting() { return !!starting; } };
};
