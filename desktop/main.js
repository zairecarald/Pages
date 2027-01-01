const { app, BrowserWindow, protocol, net, shell, ipcMain, safeStorage, Menu } = require('electron');
const path = require('path'), fs = require('fs'), { pathToFileURL } = require('url');
const oauth = require('./oauth');

const APP_DIR = path.join(__dirname, 'app');
let conf = {};
try { conf = JSON.parse(fs.readFileSync(path.join(__dirname, 'desktop-config.json'), 'utf8')); } catch (e) {}
const hasDrive = !!(conf.googleClientId && conf.googleClientSecret && !/PEGA_AQUI/.test(conf.googleClientId + conf.googleClientSecret));
const SCOPE = 'https://www.googleapis.com/auth/drive.file';

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null;
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 420, minHeight: 500, backgroundColor: '#191919', title: 'Grace', autoHideMenuBar: true,
    icon: path.join(APP_DIR, 'icons', process.platform === 'win32' ? 'icon.ico' : 'icon-512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('app://')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  win.loadURL('app://grace/grace.html');
  win.on('closed', () => { win = null; });
}

/* ---- the refresh token for Drive stays on this computer, encrypted by Windows when possible ---- */
const tokFile = () => path.join(app.getPath('userData'), 'drive-token.bin');
function saveRefresh(t) {
  try { fs.writeFileSync(tokFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t) : Buffer.from(t, 'utf8')); } catch (e) {}
}
function loadRefresh() {
  try { const b = fs.readFileSync(tokFile()); return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString('utf8'); } catch (e) { return ''; }
}
let cache = null;   // { token, exp }

ipcMain.on('cfg', e => { e.returnValue = { hasDrive }; });
ipcMain.handle('drive:forget', () => { cache = null; try { fs.unlinkSync(tokFile()); } catch (e) {} return true; });
ipcMain.handle('drive:token', async (_e, interactive) => {
  if (!hasDrive) throw new Error('drive is not configured in this build');
  if (cache && Date.now() < cache.exp - 60000) return { access_token: cache.token, expires_in: Math.round((cache.exp - Date.now()) / 1000) };
  const rt = loadRefresh();
  if (rt) {
    try {
      const j = await oauth.googleRefresh({ clientId: conf.googleClientId, clientSecret: conf.googleClientSecret, refreshToken: rt });
      cache = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
      return { access_token: j.access_token, expires_in: j.expires_in || 3600 };
    } catch (e) { if (!interactive) throw new Error('needs sign in'); }
  } else if (!interactive) throw new Error('needs sign in');
  const j = await oauth.googleAuthorize({ clientId: conf.googleClientId, clientSecret: conf.googleClientSecret, scope: SCOPE, openExternal: u => shell.openExternal(u) });
  if (j.refresh_token) saveRefresh(j.refresh_token);
  cache = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  if (win) { win.show(); win.focus(); }
  return { access_token: j.access_token, expires_in: j.expires_in || 3600 };
});
ipcMain.handle('auth:supabase', async (_e, url) => {
  const s = await oauth.supabaseAuthorize({ url, port: conf.supabaseRedirectPort || 53682, openExternal: u => shell.openExternal(u) });
  if (win) { win.show(); win.focus(); }
  return s;
});

app.whenReady().then(() => {
  protocol.handle('app', req => {
    const u = new URL(req.url);
    let p = decodeURIComponent(u.pathname);
    if (p === '/' || p === '') p = '/grace.html';
    const f = path.normalize(path.join(APP_DIR, p));
    if (!f.startsWith(APP_DIR)) return new Response('', { status: 403 });
    return net.fetch(pathToFileURL(f).toString());
  });
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
