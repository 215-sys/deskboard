'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const SEND_CHANNELS = ['drag:out'];
const ON_CHANNELS = [
  'clip:changed',
  'settings:changed',
  'theme:changed',
  'win:shown',
  'shot:image',
  'shot:add',
  'text:result',
  'ready:ping',
  'ui:hint',
];

contextBridge.exposeInMainWorld('api', {
  init: () => ipcRenderer.invoke('store:init'),
  save: (payload) => ipcRenderer.invoke('store:save', payload),

  addImageDataUrl: (dataUrl) => ipcRenderer.invoke('img:fromDataUrl', dataUrl),
  addImagePath: (p) => ipcRenderer.invoke('img:fromPath', p),
  probe: (p) => ipcRenderer.invoke('fs:probe', p),

  openPath: (p) => ipcRenderer.invoke('shell:open', p),
  revealPath: (p) => ipcRenderer.invoke('shell:reveal', p),

  getClipboardText: () => ipcRenderer.invoke('clip:read'),
  getImageDataUrl: (name) => ipcRenderer.invoke('img:dataUrl', name),
  clipboardHasImage: () => ipcRenderer.invoke('clip:hasImage'),
  writeClipboard: (t) => ipcRenderer.invoke('clip:write', t),
  pasteToFront: (t) => ipcRenderer.invoke('clip:pasteFront', t),

  hideWindow: () => ipcRenderer.invoke('win:hide'),
  resizeStart: (edge) => ipcRenderer.invoke('win:resizeStart', edge),
  resizeStep: (dx, dy) => ipcRenderer.invoke('win:resizeStep', dx, dy),
  resizeEnd: () => ipcRenderer.invoke('win:resizeEnd'),
  startShot: () => ipcRenderer.invoke('shot:start'),
  cancelShot: () => ipcRenderer.invoke('shot:cancel'),
  selectShot: (payload) => ipcRenderer.invoke('shot:select', payload),

  ocrImage: (name) => ipcRenderer.invoke('ocr:image', name),
  ocrTranslateImage: (name) => ipcRenderer.invoke('ocr:translateImage', name),
  translateText: (text, to) => ipcRenderer.invoke('translate:text', text, to),
  translateTest: () => ipcRenderer.invoke('translate:test'),
  setTranslateConfig: (cfg) => ipcRenderer.invoke('translate:config', cfg),


  setAlwaysOnTop: (v) => ipcRenderer.invoke('win:setTop', v),
  setDock: (mode) => ipcRenderer.invoke('win:setDock', mode),
  pickPinIcon: () => ipcRenderer.invoke('pin:pick'),
  resetPinIcon: () => ipcRenderer.invoke('pin:reset'),

  pickFolder: () => ipcRenderer.invoke('dialog:folder'),
  pickFiles: () => ipcRenderer.invoke('dialog:files'),

  setAutostart: (v) => ipcRenderer.invoke('settings:autostart', v),
  setClipboardWatch: (v) => ipcRenderer.invoke('settings:toggleWatch', v),
  setShortcut: (main, shot) => ipcRenderer.invoke('shortcut:set', { main, shot }),
  getShortcut: () => ipcRenderer.invoke('shortcut:get'),

  openDataDir: () => ipcRenderer.invoke('app:dataDir'),
  backupNow: () => ipcRenderer.invoke('app:backup'),
  exportData: () => ipcRenderer.invoke('app:export'),
  importData: () => ipcRenderer.invoke('app:import'),
  quit: () => ipcRenderer.invoke('app:quit'),

  startDragOut: (filePath) => ipcRenderer.send('drag:out', filePath),

  getFilePath: (file) => {
    try {
      if (webUtils && typeof webUtils.getPathForFile === 'function') return webUtils.getPathForFile(file);
      return file && file.path ? file.path : null;
    } catch (e) {
      return null;
    }
  },

  on: (channel, handler) => {
    if (!ON_CHANNELS.includes(channel)) return () => {};
    const wrapped = (_e, ...args) => handler(...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },

  platform: process.platform,
  versions: process.versions,
});
