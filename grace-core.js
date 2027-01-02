/* Grace core: account, cloud works catalogue and sync. Shared by grace.html and habit.html (same origin = same login). */
(function () {
  const cfg = window.GRACE_CONFIG || {};
  const enabled = !!(cfg.url && cfg.key && !/YOUR_/.test(cfg.url + cfg.key));
  const SB_LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js';
  const BUCKET = 'files';
  let sb = null, session = null, host = null, flushT = null, flushing = false, pulling = false;
  const authCbs = [], statusCbs = [];
  const known = new Set();   // keys the cloud already has
  let status = 'off';   // off | idle | syncing | offline | error

  const ls = {
    get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch (e) { return d; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} }
  };
  const uid = () => session && session.user && session.user.id;
  const setStatus = s => { status = s; statusCbs.forEach(f => { try { f(s, pending()); } catch (e) {} }); };

  /* ---------- outbox: what still has to be sent (survives closing the app) ---------- */
  const outKey = () => 'grace-outbox:' + uid();
  let outbox = null;
  const loadOut = () => { try { outbox = JSON.parse(ls.get(outKey(), '{}')) || {}; } catch (e) { outbox = {}; } };
  const saveOut = () => ls.set(outKey(), JSON.stringify(outbox));
  const pending = () => outbox ? Object.keys(outbox).length : 0;
  const okey = (store, key) => store + '|' + key;

  function hash(s) { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(16); }
  const path = (store, key) => uid() + '/' + store + '/' + String(key).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60) + '-' + hash(store + '|' + key);
  const isBin = v => v instanceof Blob || v instanceof ArrayBuffer || ArrayBuffer.isView(v);

  async function loadLib() {
    if (window.supabase && window.supabase.createClient) return;
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = SB_LIB; s.onload = res; s.onerror = () => rej(new Error('supabase lib')); document.head.append(s); });
  }

  /* ---------- account ---------- */
  async function init(h) {
    host = Object.assign({}, defaultHost, h || host || {});
    if (!enabled) { setStatus('off'); return null; }
    try {
      await loadLib();
      sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true } });
      const { data } = await sb.auth.getSession();
      session = data && data.session;
      sb.auth.onAuthStateChange((ev, s) => {
        const was = uid(); session = s;
        if (uid() !== was) { loadOut(); authCbs.forEach(f => { try { f(user()); } catch (e) {} }); if (uid()) start(); }
      });
      if (session) { loadOut(); start(); }
      setStatus(session ? 'idle' : 'off');
    } catch (e) { setStatus('offline'); }
    return user();
  }
  const user = () => {
    if (!(session && session.user)) return null;
    const u = session.user, m = u.user_metadata || {};
    return { id: u.id, email: u.email, name: m.full_name || m.name || '', avatar: m.avatar_url || m.picture || '' };
  };
  async function signIn(email, password) {
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data;
  }
  async function signInGoogle() {
    try {
      const r = await fetch(cfg.url + '/auth/v1/settings', { headers: { apikey: cfg.key } }), j = await r.json();
      if (j && j.external && j.external.google === false) throw new Error('Google sign in is not turned on in Supabase yet (Authentication, Sign In / Providers, Google).');
    } catch (e) { if (/not turned on/.test(e.message)) throw e; }
    if (desk()) {
      const { data, error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: 'http://127.0.0.1:53682/cb', skipBrowserRedirect: true } });
      if (error) throw error;
      const t = await desk().supabaseAuth(data.url);
      const r = await sb.auth.setSession({ access_token: t.access_token, refresh_token: t.refresh_token });
      if (r.error) throw r.error;
      return;
    }
    const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } });
    if (error) throw error;
  }
  async function signUp(email, password) {
    const { data, error } = await sb.auth.signUp({ email, password });
    if (error) throw error;
    return { needsConfirm: !(data && data.session) };
  }
  async function signOut() { try { await sb.auth.signOut(); } catch (e) {} session = null; outbox = null; setStatus('off'); authCbs.forEach(f => f(null)); }


  /* ---------- Google Drive: where the big files (PDF / EPUB) live; the rest stays in the account ---------- */
  const DRIVE_CLIENT = cfg.driveClientId || '';
  const DRV = 'https://www.googleapis.com/drive/v3', DUP = 'https://www.googleapis.com/upload/drive/v3';
  let gtok = null, gexp = 0, driveAuthFail = false;
  const desk = () => window.graceDesktop || null;   // the Windows app brings its own sign in (the browser only opens for the sign in moment)
  const driveEnabled = () => desk() ? !!desk().hasDrive : !!DRIVE_CLIENT;
  const driveOn = () => driveEnabled() && !!uid() && ls.get('grace-drive:' + uid()) === '1';
  const driveName = (store, key) => path(store, key).replace(/\//g, '_');
  const toDrive = (store, v) => driveOn() && store === 'files' && isBin(v);
  async function loadGis() {
    if (window.google && google.accounts && google.accounts.oauth2) return;
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.onload = res; s.onerror = () => rej(new Error('google lib')); document.head.append(s); });
  }
  async function driveToken(interactive) {
    if (gtok && Date.now() < gexp - 60000) return gtok;
    if (desk()) {
      let r;
      try { r = await desk().driveToken(!!interactive); } catch (e) { throw new Error('drive auth: ' + ((e && e.message) || 'failed')); }
      gtok = r.access_token; gexp = Date.now() + (r.expires_in || 3600) * 1000; driveAuthFail = false; return gtok;
    }
    await loadGis();
    return new Promise((res, rej) => {
      const u = session && session.user;
      const c = google.accounts.oauth2.initTokenClient({
        client_id: DRIVE_CLIENT, scope: 'https://www.googleapis.com/auth/drive.file', login_hint: (u && u.email) || undefined,
        callback: r => { if (r.error) return rej(new Error('drive auth: ' + r.error)); gtok = r.access_token; gexp = Date.now() + (r.expires_in || 3600) * 1000; driveAuthFail = false; res(gtok); },
        error_callback: e => rej(new Error('drive auth: ' + ((e && e.type) || 'failed')))
      });
      c.requestAccessToken({ prompt: interactive ? '' : 'none' });
    });
  }
  async function dfetch(url, opt, interactive) {
    const t = await driveToken(interactive);
    const r = await fetch(url, Object.assign({}, opt, { headers: Object.assign({ Authorization: 'Bearer ' + t }, (opt && opt.headers) || {}) }));
    if (r.status === 401) { gtok = null; throw new Error('drive auth'); }
    return r;
  }
  async function driveFolder() {
    const k = 'grace-drive-folder:' + uid(), c = ls.get(k, '');
    if (c) return c;
    const q = encodeURIComponent("name='Grace' and mimeType='application/vnd.google-apps.folder' and trashed=false");
    let r = await dfetch(DRV + '/files?q=' + q + '&fields=files(id)&spaces=drive');
    if (!r.ok) throw new Error('drive list');
    const d = await r.json();
    let id = d.files && d.files[0] && d.files[0].id;
    if (!id) {
      r = await dfetch(DRV + '/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Grace', mimeType: 'application/vnd.google-apps.folder' }) });
      if (!r.ok) throw new Error('drive folder');
      id = (await r.json()).id;
    }
    ls.set(k, id); return id;
  }
  async function driveFind(name) {
    const f = await driveFolder();
    const q = encodeURIComponent("name='" + name.replace(/'/g, "\\'") + "' and '" + f + "' in parents and trashed=false");
    const r = await dfetch(DRV + '/files?q=' + q + '&fields=files(id,size)');
    if (!r.ok) throw new Error('drive find');
    const d = await r.json();
    return (d.files && d.files[0]) || null;
  }
  async function driveUpload(name, blob) {
    const ex = await driveFind(name), f = await driveFolder();
    const meta = ex ? {} : { name, parents: [f] };
    const url = ex ? DUP + '/files/' + ex.id + '?uploadType=resumable' : DUP + '/files?uploadType=resumable';
    const init = await dfetch(url, { method: ex ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'application/octet-stream' }, body: JSON.stringify(meta) });
    if (!init.ok) throw new Error('drive upload start');
    const loc = init.headers.get('Location');
    if (!loc) throw new Error('drive upload url');
    const up = await fetch(loc, { method: 'PUT', body: blob });
    if (!up.ok) throw new Error('drive upload');
  }
  async function driveGet(name) {
    const f = await driveFind(name);
    if (!f) return null;
    const r = await dfetch(DRV + '/files/' + f.id + '?alt=media');
    return r.ok ? await r.blob() : null;
  }
  async function driveDelete(name) {
    const f = await driveFind(name);
    if (f) await dfetch(DRV + '/files/' + f.id, { method: 'DELETE' });
  }
  // button in Settings: asks Google for permission (needs a click)
  async function driveConnect() {
    await driveToken(true);
    ls.set('grace-drive:' + uid(), '1'); driveAuthFail = false;
    await driveFolder();
    setStatus(pending() ? 'syncing' : 'idle'); later(200);
  }
  function driveDisconnect() { ls.set('grace-drive:' + uid(), ''); gtok = null; }
  // files that are still in the account's own storage (before Drive), moved one by one; can be stopped and continued
  async function driveRemaining() {
    if (!sb || !uid()) return 0;
    const { count } = await sb.from('records').select('key', { count: 'exact', head: true }).eq('store', 'files').eq('deleted', false).eq('data->>blob', 'true').is('data->drive', null);
    return count || 0;
  }
  async function driveMigrate(onProg) {
    const { data, error } = await sb.from('records').select('key,data').eq('store', 'files').eq('deleted', false).eq('data->>blob', 'true').is('data->drive', null);
    if (error) throw error;
    let n = 0; const tot = data.length;
    for (const row of data) {
      onProg && onProg(n, tot);
      let blob = null;
      try { const v = await host.read('files', row.key); if (isBin(v)) blob = v instanceof Blob ? v : new Blob([v]); } catch (e) {}
      let fromCloud = false;
      if (!blob) { const d = await sb.storage.from(BUCKET).download(path('files', row.key)); if (d.error || !d.data) continue; blob = d.data; fromCloud = true; }
      await driveUpload(driveName('files', row.key), blob);
      const r = await sb.from('records').update({ data: { blob: true, size: blob.size, drive: true }, updated_at: new Date().toISOString() }).eq('store', 'files').eq('key', row.key);
      if (r.error) throw r.error;
      try { await sb.storage.from(BUCKET).remove([path('files', row.key)]); } catch (e) {}
      n++;
    }
    onProg && onProg(n, tot);
    return n;
  }

  /* ---------- sending ---------- */
  function push(store, key, value) {
    if (!uid()) return;
    outbox[okey(store, key)] = ['put', store, key, Date.now()];
    saveOut(); setStatus('syncing'); later();
  }
  const stamp = v => { if (v && typeof v === 'object' && !isBin(v) && !Array.isArray(v)) v._ts = Date.now(); return v; };   // when this device last changed it (decides who wins)
  function remove(store, key) {
    if (!uid()) return;
    outbox[okey(store, key)] = ['del', store, key, Date.now()];
    saveOut(); setStatus('syncing'); later();
  }
  function later(ms) { clearTimeout(flushT); flushT = setTimeout(flush, ms == null ? 2500 : ms); }
  async function flush() {
    if (!uid() || flushing || !sb) return;
    if (!navigator.onLine) { setStatus('offline'); return; }
    flushing = true;
    let failed = false;
    try {
      for (const k of Object.keys(outbox)) {
        const [op, store, key, ts] = outbox[k];
        try {
          if (op === 'del') {
            if (store === 'files' && driveOn()) { try { await driveDelete(driveName(store, key)); } catch (e) { if (/^drive auth/.test(e.message)) { driveAuthFail = true; throw e; } } }
            await sb.storage.from(BUCKET).remove([path(store, key)]);
            const r = await sb.from('records').upsert({ user_id: uid(), store, key, data: null, deleted: true, updated_at: new Date(ts).toISOString() }, { onConflict: 'user_id,store,key' });
            if (r.error) throw r.error;
          } else {
            const v = await host.read(store, key);
            if (v === undefined || v === null) { delete outbox[k]; continue; }
            if (isBin(v)) {
              const body = v instanceof Blob ? v : new Blob([v]);
              const dr = toDrive(store, v);
              if (dr && driveAuthFail) continue;   // waiting for the person to reconnect Drive
              if (dr) await driveUpload(driveName(store, key), body);
              else { const u = await sb.storage.from(BUCKET).upload(path(store, key), body, { upsert: true, contentType: body.type || 'application/octet-stream' }); if (u.error) throw u.error; }
              const r = await sb.from('records').upsert({ user_id: uid(), store, key, data: dr ? { blob: true, size: body.size, drive: true } : { blob: true, size: body.size }, deleted: false, updated_at: new Date(ts).toISOString() }, { onConflict: 'user_id,store,key' });
              if (r.error) throw r.error;
            } else {
              const r = await sb.from('records').upsert({ user_id: uid(), store, key, data: v, deleted: false, updated_at: new Date(v._ts || ts).toISOString() }, { onConflict: 'user_id,store,key' });
              if (r.error) throw r.error;
            }
          }
          if (outbox[k] && outbox[k][3] === ts) delete outbox[k];   // not changed again while it was being sent
          saveOut(); setStatus(pending() ? 'syncing' : 'idle');
        } catch (e) { failed = true; if (/^drive auth/.test((e && e.message) || '')) driveAuthFail = true; }
      }
    } finally { flushing = false; }
    if (driveAuthFail && driveOn()) { setStatus('drive'); return; }
    if (failed) { setStatus(navigator.onLine ? 'error' : 'offline'); later(30000); }
    else setStatus(pending() ? 'syncing' : 'idle');
  }

  /* ---------- receiving ---------- */
  async function pull() {
    if (!uid() || pulling || !sb || !navigator.onLine) return 0;
    pulling = true;
    let changed = 0;
    try {
      const ck = 'grace-cursor:' + uid();
      let cursor = ls.get(ck, '1970-01-01T00:00:00Z');
      for (;;) {
        const { data, error } = await sb.from('records').select('*').gt('synced_at', cursor).order('synced_at', { ascending: true }).limit(500);
        if (error) throw error;
        if (!data || !data.length) break;
        for (const row of data) {
          known.add(okey(row.store, row.key));
          const mine = outbox[okey(row.store, row.key)];
          if (mine) continue;   // something newer of mine is waiting to be sent
          if (await host.apply(row)) changed++;
        }
        cursor = data[data.length - 1].synced_at;
        ls.set(ck, cursor);
        if (data.length < 500) break;
      }
      setStatus(pending() ? 'syncing' : 'idle');
    } catch (e) { setStatus(navigator.onLine ? 'error' : 'offline'); }
    pulling = false;
    if (changed && host.changed) host.changed(changed);
    return changed;
  }
  // a file that is in the cloud but not on this device yet (opened for the first time here)
  async function fetchFile(store, key) {
    if (!uid() || !sb || !navigator.onLine) return null;
    try {
      if (store === 'files' && driveOn()) {
        try { const b = await driveGet(driveName(store, key)); if (b) return b; } catch (e) { if (/^drive auth/.test(e.message)) { driveAuthFail = true; setStatus('drive'); } }
      }
      const { data, error } = await sb.storage.from(BUCKET).download(path(store, key));
      if (error || !data) return null;
      return data;   // Blob
    } catch (e) { return null; }
  }
  async function start() {
    if (!host) return;
    await pull();
    if (!ls.get('grace-seeded:' + uid()) && status !== 'error' && status !== 'offline') {   // first time on this account: send what this device already has (what the cloud has wins)
      try { await host.seed(push, known); ls.set('grace-seeded:' + uid(), '1'); } catch (e) {}
    }
    flush();
  }
  function sync() { return pull().then(flush); }
  window.addEventListener('online', () => { if (uid()) sync(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && uid()) sync(); });
  setInterval(() => { if (uid() && !document.hidden) sync(); }, 60000);

  /* ---------- works: your own catalogue ---------- */
  const toWork = r => ({ id: r.id, title: r.title, authors: r.authors || [], format: r.format || '', genre: r.genre || '', status: r.status || '', date: r.date || '', url: r.url || '', cover: r.cover || '', authorPhoto: r.author_photo || '' });
  const fromWork = w => ({ user_id: uid(), id: String(w.id), title: w.title, authors: w.authors || [], format: w.format || '', genre: w.genre || '', status: w.status || '', date: w.date || '', url: w.url || '', cover: w.cover || '', author_photo: w.authorPhoto || '', updated_at: new Date().toISOString() });
  const WK = 'grace-works:';
  const cachedWorks = () => { try { return JSON.parse(ls.get(WK + uid(), 'null')); } catch (e) { return null; } };
  async function listWorks() {
    if (!uid()) return null;
    if (sb && navigator.onLine) {
      try {
        const { data, error } = await sb.from('works').select('*').order('title');
        if (error) throw error;
        const w = data.map(toWork);
        ls.set(WK + uid(), JSON.stringify(w));
        return w;
      } catch (e) {}
    }
    return cachedWorks();   // offline: the last copy
  }
  async function saveWork(w) {
    if (!w.id) w.id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/-/g, '');
    const { error } = await sb.from('works').upsert(fromWork(w), { onConflict: 'user_id,id' });
    if (error) throw error;
    const c = cachedWorks() || [];
    const i = c.findIndex(x => x.id === w.id);
    if (i >= 0) c[i] = w; else c.push(w);
    ls.set(WK + uid(), JSON.stringify(c));
    return w;
  }
  async function saveWorks(list) {   // many at once (import from reads.json)
    for (let i = 0; i < list.length; i += 100) {
      const { error } = await sb.from('works').upsert(list.slice(i, i + 100).map(fromWork), { onConflict: 'user_id,id' });
      if (error) throw error;
    }
  }
  async function deleteWork(id) {
    const { error } = await sb.from('works').delete().eq('id', id);
    if (error) throw error;
    ls.set(WK + uid(), JSON.stringify((cachedWorks() || []).filter(x => x.id !== id)));
  }

  /* ---------- default host: reads and writes the reader's IndexedDB directly (no sync hooks) ---------- */
  const rawDb = () => new Promise((res, rej) => {
    const r = indexedDB.open('lector-pdf', 1);
    r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('books')) d.createObjectStore('books', { keyPath: 'id' }); if (!d.objectStoreNames.contains('files')) d.createObjectStore('files'); if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  async function rawTx(store, mode, fn) {
    const d = await rawDb();
    return new Promise((res, rej) => { const t = d.transaction(store, mode); const q = fn(t.objectStore(store)); t.oncomplete = () => { d.close(); res(q && 'result' in q ? q.result : undefined); }; t.onerror = t.onabort = () => { d.close(); rej(t.error); }; });
  }
  const rawGet = (s, k) => rawTx(s, 'readonly', o => o.get(k));
  const rawPut = (s, v, k) => rawTx(s, 'readwrite', o => s === 'books' ? o.put(v) : o.put(v, k));
  const rawDel = (s, k) => rawTx(s, 'readwrite', o => o.delete(k));
  const rawKeys = s => rawTx(s, 'readonly', o => o.getAllKeys());
  const defaultHost = {
    read: rawGet,
    async apply(row) {
      const { store, key } = row;
      if (!['books', 'meta', 'files'].includes(store)) return false;
      if (row.deleted) { const had = await rawGet(store, key); if (had === undefined) return false; await rawDel(store, key); return true; }
      if (store === 'meta' && row.data && row.data.blob && (/^bimg:/.test(key) || key === 'bgimage')) {   // the pictures on the board and the page background come down with the account
        if ((await rawGet(store, key)) !== undefined) return false;
        const b = await fetchFile(store, key);
        if (!b) return false;
        await rawPut(store, b, key);
        return true;
      }
      if (!row.data || row.data.blob) return false;   // files come when they are opened
      const local = await rawGet(store, key), rts = Date.parse(row.updated_at) || 0;
      if (store === 'meta' && key === 'stats' && local && local.days) {   // reading time adds up across devices
        const days = Object.assign({}, local.days);
        for (const [d, v] of Object.entries(row.data.days || {})) { const m = days[d] || (days[d] = { sec: 0, pages: 0 }); m.sec = Math.max(m.sec, v.sec || 0); m.pages = Math.max(m.pages, v.pages || 0); }
        await rawPut(store, Object.assign({}, local, { days, _ts: Math.max(rts, local._ts || 0) }), key);
        return true;
      }
      if (local && (local._ts || 0) >= rts) return false;
      await rawPut(store, row.data, key);
      return true;
    },
    async seed(push, known) {
      for (const st of ['books', 'meta', 'files']) {
        for (const k of await rawKeys(st)) {
          if (known.has(st + '|' + k)) continue;
          push(st, k);
        }
      }
    }
  };
  window.GS = { enabled, stamp, raw: { get: rawGet, put: rawPut, del: rawDel }, defaultHost, init, user, signIn, signInGoogle, signUp, signOut, drive: { enabled: driveEnabled, on: driveOn, connect: driveConnect, disconnect: driveDisconnect, remaining: driveRemaining, migrate: driveMigrate }, push, remove, flush, pull, sync, fetchFile, listWorks, saveWork, saveWorks, deleteWork,
    host: patch => { host = Object.assign({}, defaultHost, host || {}, patch || {}); return host; },
    onAuth: f => authCbs.push(f), onStatus: f => statusCbs.push(f), status: () => status, pending, bind: h => { host = h; } };
})();
