// Ponte entre o jogo e o computador (só o necessário, com segurança)
const { contextBridge, ipcRenderer } = require('electron');

// 1) antes de o jogo ler o save, traz o progresso do arquivo (Documentos\Iron Frontier\save.json)
try {
  const data = ipcRenderer.sendSync('save:load');
  if (data && data.keys && typeof data.keys === 'object') {
    Object.keys(data.keys).forEach((k) => { try { localStorage.setItem(k, data.keys[k]); } catch (_) {} });
  }
} catch (_) {}

function dumpStorage() {
  const keys = {};
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && !k.startsWith('__')) keys[k] = localStorage.getItem(k); }
  return { v: 1, savedAt: new Date().toISOString(), keys };
}
let timer = null;
function scheduleSave() { clearTimeout(timer); timer = setTimeout(() => { ipcRenderer.invoke('save:write', dumpStorage()).catch(() => {}); }, 1200); }
// grava de verdade ao fechar o jogo
window.addEventListener('beforeunload', () => { try { clearTimeout(timer); ipcRenderer.sendSync('save:writeSync', dumpStorage()); } catch (_) {} });

contextBridge.exposeInMainWorld('IFAPP', {
  isApp: true,
  saved: () => scheduleSave(),
  saveNow: () => ipcRenderer.invoke('save:write', dumpStorage()),
  backup: () => ipcRenderer.invoke('save:backup'),
  listBackups: () => ipcRenderer.invoke('save:listBackups'),
  restore: (name) => ipcRenderer.invoke('save:restore', name),
  openFolder: (which) => ipcRenderer.invoke('app:openFolder', which),
  info: () => ipcRenderer.invoke('app:info'),
  musicList: () => ipcRenderer.invoke('music:list'),
  discord: (a) => ipcRenderer.send('discord:set', a),
  notify: (title, body, always) => ipcRenderer.send('notify', { title, body, always }),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  updateState: () => ipcRenderer.invoke('update:state'),
  applyUpdate: () => ipcRenderer.invoke('update:apply'),
  showFile: (info) => ipcRenderer.invoke('file:show', info),
  on: (ch, fn) => { if (['update:ready', 'file:saved'].includes(ch)) ipcRenderer.on(ch, (e, d) => fn(d)); }
});
