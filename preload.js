/**
 * Preload script for the WhatsApp Electron wrapper.
 * Runs in an isolated, sandboxed context (contextIsolation: true, sandbox: true).
 */

const { contextBridge, ipcRenderer } = require('electron');

// Only expose local UI bridges to our own file:// pages (toolbar.html and offline.html).
// WhatsApp web pages do not receive any extra globals.
if (window.location.protocol === 'file:') {
  const pathname = window.location.pathname || '';

  if (pathname.endsWith('/offline.html') || pathname.endsWith('\\offline.html')) {
    contextBridge.exposeInMainWorld('whatsappApp', {
      retryConnection: () => ipcRenderer.send('retry-connection'),
    });
  }

  if (pathname.endsWith('/toolbar.html') || pathname.endsWith('\\toolbar.html')) {
    contextBridge.exposeInMainWorld('whatsappToolbar', {
      goBack: () => ipcRenderer.send('nav-back'),
      goForward: () => ipcRenderer.send('nav-forward'),
      requestNavState: () => ipcRenderer.send('request-nav-state'),
      onNavState: (callback) => {
        if (typeof callback !== 'function') return;
        ipcRenderer.on('nav-state', (_event, state) => callback(state));
      },
    });
  }
}
