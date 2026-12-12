'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (name) => (...args) => ipcRenderer.invoke(name, ...args);

contextBridge.exposeInMainWorld('api', {
  getState: invoke('state'),
  save: invoke('save'),
  twitchConnect: invoke('twitch-connect'),
  twitchLogin: invoke('twitch-login'),
  twitchLogout: invoke('twitch-logout'),
  spotifyConnect: invoke('spotify-connect'),
  spotifyDisconnect: invoke('spotify-disconnect'),
  add: invoke('add'),
  toggle: invoke('toggle'),
  skip: invoke('skip'),
  remove: invoke('remove'),
  clear: invoke('clear'),
  youtubeEvent: invoke('youtube-event'),
  onOpenSettings: (fn) => ipcRenderer.on('open-settings', () => fn()),
  onState: (fn) => ipcRenderer.on('state', (_e, s) => fn(s)),
  onYouTube: (fn) => ipcRenderer.on('youtube', (_e, c) => fn(c)),
});
