// Sign in with Google, limited to one Google Workspace domain
// (plus an optional list of extra email addresses).
const crypto = require('crypto');
const jwt = require('jsonwebtoken');

module.exports = function setupAuth(app, opts) {
  const {
    publicUrl, clientId, clientSecret, sessionSecret,
    allowedDomain, allowedEmails = [],
  } = opts;
  const COOKIE = 'wl_session';
  const STATE = 'wl_state';
  const secure = publicUrl.startsWith('https://');
  const redirectUri = `${publicUrl}/auth/callback`;
  const extra = allowedEmails.map((e) => e.trim().toLowerCase()).filter(Boolean);

  function cookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }
  function setCookie(res, name, value, maxAgeSec) {
    const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`];
    if (secure) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  }

  function currentUser(req) {
    try { return jwt.verify(cookies(req)[COOKIE] || '', sessionSecret); } catch { return null; }
  }

  function allowed(email, hd) {
    email = String(email || '').toLowerCase();
    if (extra.includes(email)) return true;
    return !!allowedDomain && hd === allowedDomain && email.endsWith('@' + allowedDomain);
  }

  app.get('/auth/login', (req, res) => {
    const state = crypto.randomBytes(16).toString('hex');
    const next = typeof req.query.next === 'string' && req.query.next.startsWith('/') && !req.query.next.startsWith('//')
      ? req.query.next : '/';
    setCookie(res, STATE, JSON.stringify({ state, next }), 600);
    const q = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    if (allowedDomain) q.set('hd', allowedDomain);
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
  });

  app.get('/auth/callback', async (req, res) => {
    let saved;
    try { saved = JSON.parse(cookies(req)[STATE] || ''); } catch { saved = null; }
    setCookie(res, STATE, '', 0);
    if (!saved || !req.query.state || req.query.state !== saved.state || !req.query.code) {
      return res.redirect('/login.html?error=expired');
    }
    try {
      const r = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: String(req.query.code), client_id: clientId, client_secret: clientSecret,
          redirect_uri: redirectUri, grant_type: 'authorization_code',
        }),
      });
      const tok = await r.json();
      if (!r.ok || !tok.id_token) throw new Error('token exchange failed');
      // The ID token came straight from Google over HTTPS, so decoding is enough,
      // but we still check who it was issued for.
      const claims = jwt.decode(tok.id_token);
      if (!claims || claims.aud !== clientId ||
          !['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss) ||
          !claims.email_verified) throw new Error('bad id token');
      if (!allowed(claims.email, claims.hd)) return res.redirect('/login.html?error=domain');
      const session = jwt.sign(
        { email: claims.email, name: claims.name || claims.email, sub: claims.sub, picture: claims.picture },
        sessionSecret, { expiresIn: '30d' });
      setCookie(res, COOKIE, session, 30 * 24 * 3600);
      res.redirect(saved.next || '/');
    } catch (e) {
      console.error('login error', e.message);
      res.redirect('/login.html?error=failed');
    }
  });

  app.get('/auth/logout', (req, res) => {
    setCookie(res, COOKIE, '', 0);
    res.redirect('/login.html');
  });

  // Everything except sign-in, the login page and ONLYOFFICE's own calls needs a session.
  const open = (p) => p.startsWith('/auth/') || p.startsWith('/internal/') ||
    p === '/login.html' || p === '/style.css';
  app.use((req, res, next) => {
    if (open(req.path)) return next();
    const user = currentUser(req);
    if (user) { req.user = user; return next(); }
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Please sign in.' });
    res.redirect(`/auth/login?next=${encodeURIComponent(req.originalUrl)}`);
  });

  app.get('/api/me', (req, res) => res.json({ email: req.user.email, name: req.user.name }));
};
