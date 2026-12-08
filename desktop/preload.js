// The few things Wordless pages can ask the desktop app for. The app checks each request comes
// from Wordless itself before handing over a file.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wordlessDesktop', {
  nextFile: () => ipcRenderer.invoke('next-file'),
  opened: (docId, version) => ipcRenderer.invoke('opened', docId, version),
  signIn: () => ipcRenderer.send('sign-in'),
  retry: () => ipcRenderer.send('retry'),
});
