// Sign-in helpers for the desktop app: the browser opens only for the sign-in moment,
// Google/Supabase send the person back to a tiny local page (127.0.0.1) and the app takes the result.
const http = require('http'), crypto = require('crypto');

const b64url = b => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const PAGE = '<!doctype html><meta charset="utf-8"><title>Grace</title><style>html{background:#191919;color:#e8e8e8;font:15px Inter,system-ui,sans-serif;display:grid;place-items:center;height:100%;margin:0}</style><body><div id="m">Finishing sign in...</div><script>' +
  '(function(){var p={};new URLSearchParams(location.search).forEach(function(v,k){p[k]=v});new URLSearchParams(location.hash.slice(1)).forEach(function(v,k){p[k]=v});' +
  'fetch("/done",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(p)}).then(function(){document.getElementById("m").textContent="Done. You can close this tab and go back to Grace."}).catch(function(){document.getElementById("m").textContent="Could not reach Grace. Try again."});})();' +
  '</script></body>';

// waits for one redirect on http://127.0.0.1:<port><path>; resolves with every query and fragment parameter
function captureRedirect({ port = 0, path = '/cb', timeoutMs = 300000 } = {}) {
  let done, fail, timer;
  const promise = new Promise((res, rej) => { done = res; fail = rej; });
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === path) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(PAGE); return; }
    if (req.method === 'POST' && u.pathname === '/done') {
      let body = '';
      req.on('data', d => { body += d; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); try { done(JSON.parse(body || '{}')); } catch (e) { fail(e); } });
      return;
    }
    res.writeHead(404); res.end();
  });
  const ready = new Promise((res, rej) => { srv.once('error', rej); srv.listen(port, '127.0.0.1', () => res(srv.address().port)); });
  timer = setTimeout(() => fail(new Error('sign in timed out')), timeoutMs);
  const close = () => { clearTimeout(timer); try { srv.close(); } catch (e) {} };
  promise.then(close, close);
  ready.catch(fail);
  return { ready, promise, close };
}

async function postForm(url, data) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data).toString() });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error_description || j.error || ('http ' + r.status));
  return j;
}

// Google, authorization code + PKCE, for an "installed app" client. Gives a refresh token, so no browser every hour.
async function googleAuthorize({ clientId, clientSecret, scope, openExternal, loginHint, authUrl = 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl = 'https://oauth2.googleapis.com/token' }) {
  const verifier = b64url(crypto.randomBytes(32)), challenge = b64url(crypto.createHash('sha256').update(verifier).digest()), state = b64url(crypto.randomBytes(16));
  const cap = captureRedirect({ port: 0, path: '/cb' });
  const port = await cap.ready, redirect = 'http://127.0.0.1:' + port + '/cb';
  const q = { client_id: clientId, redirect_uri: redirect, response_type: 'code', scope, code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent' };
  if (loginHint) q.login_hint = loginHint;
  await openExternal(authUrl + '?' + new URLSearchParams(q).toString());
  const p = await cap.promise;
  if (p.error) throw new Error(p.error);
  if (p.state !== state) throw new Error('state mismatch');
  if (!p.code) throw new Error('no code');
  return postForm(tokenUrl, { code: p.code, client_id: clientId, client_secret: clientSecret, code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code' });
}
function googleRefresh({ clientId, clientSecret, refreshToken, tokenUrl = 'https://oauth2.googleapis.com/token' }) {
  return postForm(tokenUrl, { client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' });
}
// Supabase (Google sign in): opens the url Supabase gave, the redirect comes back with the session tokens in the fragment
async function supabaseAuthorize({ url, port, openExternal }) {
  const cap = captureRedirect({ port, path: '/cb' });
  await cap.ready;
  await openExternal(url);
  const p = await cap.promise;
  if (p.error) throw new Error(p.error_description || p.error);
  if (!p.access_token || !p.refresh_token) throw new Error('no session');
  return { access_token: p.access_token, refresh_token: p.refresh_token };
}
module.exports = { captureRedirect, googleAuthorize, googleRefresh, supabaseAuthorize };
