const { contextBridge, ipcRenderer } = require('electron');
const inv = (c, ...a) => ipcRenderer.invoke(c, ...a);
contextBridge.exposeInMainWorld('dc', {
  getState: () => inv('get-state'), pickFolder: () => inv('pick-folder'), generateKey: () => inv('generate-key'),
  setup: o => inv('setup', o), addServer: u => inv('add-server', u), removeServer: u => inv('remove-server', u),
  setWan: on => inv('set-wan', on), syncNow: () => inv('sync-now'), openFolder: () => inv('open-folder'), copy: t => inv('copy', t),
  listTrash: () => inv('list-trash'), restore: id => inv('restore', id), setKeepAwake: on => inv('set-keepawake', on), setLogin: on => inv('set-login', on), reset: () => inv('reset'),
  onStatus: f => ipcRenderer.on('status', (_e, s) => f(s)), onLog: f => ipcRenderer.on('log', (_e, l) => f(l)),
});
