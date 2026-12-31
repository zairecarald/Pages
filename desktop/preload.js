const { contextBridge, ipcRenderer } = require('electron');
const cfg = ipcRenderer.sendSync('cfg');
contextBridge.exposeInMainWorld('graceDesktop', {
  isDesktop: true,
  hasDrive: !!cfg.hasDrive,
  platform: process.platform,
  driveToken: interactive => ipcRenderer.invoke('drive:token', !!interactive),
  driveForget: () => ipcRenderer.invoke('drive:forget'),
  supabaseAuth: url => ipcRenderer.invoke('auth:supabase', url)
});
