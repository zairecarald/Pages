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
  const user = () => session && session.user ? { id: session.user.id, email: session.user.email } : null;
  async function signIn(email, password) {
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data;
  }
  async function signUp(email, password) {
    const { data, error } = await sb.auth.signUp({ email, password });
    if (error) throw error;
    return { needsConfirm: !(data && data.session) };
  }
  async function signOut() { try { await sb.auth.signOut(); } catch (e) {} session = null; outbox = null; setStatus('off'); authCbs.forEach(f => f(null)); }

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
            await sb.storage.from(BUCKET).remove([path(store, key)]);
            const r = await sb.from('records').upsert({ user_id: uid(), store, key, data: null, deleted: true, updated_at: new Date(ts).toISOString() }, { onConflict: 'user_id,store,key' });
            if (r.error) throw r.error;
          } else {
            const v = await host.read(store, key);
            if (v === undefined || v === null) { delete outbox[k]; continue; }
            if (isBin(v)) {
              const body = v instanceof Blob ? v : new Blob([v]);
              const u = await sb.storage.from(BUCKET).upload(path(store, key), body, { upsert: true, contentType: body.type || 'application/octet-stream' });
              if (u.error) throw u.error;
              const r = await sb.from('records').upsert({ user_id: uid(), store, key, data: { blob: true, size: body.size }, deleted: false, updated_at: new Date(ts).toISOString() }, { onConflict: 'user_id,store,key' });
              if (r.error) throw r.error;
            } else {
              const r = await sb.from('records').upsert({ user_id: uid(), store, key, data: v, deleted: false, updated_at: new Date(v._ts || ts).toISOString() }, { onConflict: 'user_id,store,key' });
              if (r.error) throw r.error;
            }
          }
          if (outbox[k] && outbox[k][3] === ts) delete outbox[k];   // not changed again while it was being sent
          saveOut(); setStatus(pending() ? 'syncing' : 'idle');
        } catch (e) { failed = true; }
      }
    } finally { flushing = false; }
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

  /* ---------- works: your own catalogue (replaces the Notion Books database) ---------- */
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
  window.GS = { enabled, stamp, raw: { get: rawGet, put: rawPut, del: rawDel }, defaultHost, init, user, signIn, signUp, signOut, push, remove, flush, pull, sync, fetchFile, listWorks, saveWork, saveWorks, deleteWork,
    host: patch => { host = Object.assign({}, defaultHost, host || {}, patch || {}); return host; },
    onAuth: f => authCbs.push(f), onStatus: f => statusCbs.push(f), status: () => status, pending, bind: h => { host = h; } };
})();
