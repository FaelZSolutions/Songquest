'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, shell, dialog, Menu } = require('electron');
const { parseRequest, route } = require('./command');
const { TwitchChat } = require('./twitch');
const { SongQueue } = require('./queue');
const { YouTube } = require('./youtube');
const { Spotify } = require('./spotify');
const { Settings } = require('./settings');
const { Player } = require('./player');
const { Claude } = require('./claude');
const { findTrack } = require('./find');
const { TwitchAuth } = require('./twitch-auth');
const { addedMessage, inOrder } = require('./reply');
const { TWITCH_CLIENT_ID } = require('./config');

// Fixed port: it is part of the Spotify redirect URI each user registers.
const PORT = 8898;
// The window must use "localhost": YouTube refuses most music videos on a bare IP.
const ORIGIN = `http://localhost:${PORT}`;
// Spotify is the opposite: it only accepts the IP in redirect URIs.
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const RENDERER = path.join(__dirname, '..', 'renderer');
const PAGES = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

let win;
let settings;
let spotify;
let queue;
let player;
let youtube;
let claude;
let twitch;
let loginCode = '';
const chat = new TwitchChat(() => twitch.credentials());
const nextInLine = inOrder();
const logs = [];
const NOT_CONNECTED = 'Not connected. Log in with Twitch in Settings.';
let twitchStatus = NOT_CONNECTED;

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

function publicState() {
  const { spotifyRefreshToken, twitchRefreshToken, ...visible } = settings.values;
  return {
    settings: visible,
    spotifyConnected: spotify.connected,
    twitchLoggedIn: twitch.loggedIn,
    twitchLogin: twitch.login,
    loginCode,
    builtInTwitch: !!TWITCH_CLIENT_ID,
    redirectUri: REDIRECT_URI,
    twitchStatus,
    current: queue.current,
    queue: queue.items,
    paused: player.paused,
    waiting: player.waiting,
    logs,
  };
}

const changed = () => send('state', publicState());

function log(text) {
  logs.unshift({ time: new Date().toLocaleTimeString(), text });
  logs.length = Math.min(logs.length, 100);
  changed();
}

async function handleRequest(arg, user) {
  if (!arg) return;
  const denied = queue.checkUser(user);
  if (denied) return log(`${user.name}: ${denied}`);
  queue.touch(user);
  try {
    // Lookups run at the same time, but songs join the queue in the order they were asked for.
    const track = await nextInLine(() => lookUp(arg, user));
    if (track.explicit && !settings.values.allowExplicit && !user.broadcaster) {
      return log(`${user.name}: explicit songs are turned off`);
    }
    const { item, error } = queue.add(track, user);
    if (error) return log(`${user.name}: ${error}`);
    log(`${user.name} added "${item.title}"`);
    await player.kick();
    announce(item, user);
  } catch (err) {
    log(`${user.name}: ${err.message}`);
  }
}

function announce(item, user) {
  if (!settings.values.chatReplies || !user.login) return; // no login: added inside the app
  const position = queue.current === item ? 0 : queue.items.indexOf(item) + 1;
  chat.say(addedMessage(item, position), user.id);
}

async function lookUp(arg, user) {
  const request = parseRequest(arg);
  const { provider, useClaude, allowExplicit, maxMinutes } = settings.values;
  const byName = { spotify, youtube };
  // A link names the exact song on its own service.
  if (request.id) return byName[request.provider].resolve(request);
  // Try the chosen service first, then the other one if it is set up. If neither is,
  // use the chosen one so its error says what is missing.
  const both = provider === 'spotify' ? [spotify, youtube] : [youtube, spotify];
  const ready = both.filter((s) => s.ready);
  return findTrack({
    sources: ready.length ? ready : [both[0]],
    query: request.query,
    claude: useClaude ? claude : null,
    allowed: (t) => user.broadcaster || (t.durationMs <= maxMinutes * 60000 && (allowExplicit || !t.explicit)),
    note: log,
  });
}

async function twitchLogin() {
  try {
    const { userCode, url, done } = await twitch.startLogin();
    loginCode = userCode;
    changed();
    if (url.startsWith('https://www.twitch.tv/')) shell.openExternal(url);
    if (!(await done)) return;
    const { login } = await twitch.credentials();
    loginCode = '';
    log(`Logged in to Twitch as ${login}`);
    connectChat();
  } catch (err) {
    loginCode = '';
    log(err.message);
  }
}

function twitchLogout() {
  twitch.logout();
  loginCode = '';
  connectChat();
}

/** Watches the chosen channel, or the logged-in user's own when none is set. */
function connectChat() {
  const channel = settings.values.channel || twitch.login;
  if (channel) {
    if (!settings.values.channel) settings.update({ channel });
    chat.connect(channel);
  } else {
    chat.disconnect();
    twitchStatus = NOT_CONNECTED;
  }
  changed();
}

function createMenu() {
  const openSettings = {
    label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('open-settings'),
  };
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{
      label: app.name,
      submenu: [{ role: 'about' }, { type: 'separator' }, openSettings, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { type: 'separator' }, { role: 'quit' }],
    }] : [{ label: 'File', submenu: [openSettings, { role: 'quit' }] }]),
    { role: 'editMenu' }, // needed for copy and paste
    { role: 'windowMenu' },
  ]));
}

chat.on('problem', log);
chat.on('status', (status) => { twitchStatus = status; changed(); });
chat.on('message', (msg) => {
  const { requestCommand, skipCommand } = settings.values;
  const command = route(msg, { request: requestCommand, skip: skipCommand });
  if (command?.type === 'request') handleRequest(command.arg, msg);
  else if (command?.type === 'skip' && queue.current) {
    log(`${msg.name} skipped "${queue.current.title}"`);
    player.next();
  }
});

async function serve(req, res) {
  // Reject other hostnames (DNS rebinding).
  if (!HOSTS.includes(req.headers.host)) return res.writeHead(403).end();
  const url = new URL(req.url, ORIGIN);
  if (url.pathname === '/callback') {
    let message = 'Spotify connected. You can close this tab.';
    try {
      await spotify.finishAuth(url.searchParams);
      log('Spotify connected');
    } catch (err) {
      message = 'Spotify connection failed. Check the app for details.';
      log(err.message);
    }
    return res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(message);
  }
  const page = PAGES[url.pathname];
  if (!page) return res.writeHead(404).end();
  res.writeHead(200, {
    'Content-Type': `${page[1]}; charset=utf-8`,
    // YouTube refuses to play (error 153) without a referrer.
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  }).end(fs.readFileSync(path.join(RENDERER, page[0])));
}

/** "localhost" can mean IPv4 or IPv6, so hold the port on both. */
function startServer() {
  const listen = (host) => new Promise((resolve, reject) => {
    const server = http.createServer(serve);
    server.once('error', (err) => (err.code === 'EADDRNOTAVAIL' ? resolve() : reject(err)));
    server.listen(PORT, host, resolve);
  });
  return Promise.all([listen('127.0.0.1'), listen('::1')]);
}

function registerIpc() {
  const handle = (name, fn) => ipcMain.handle(name, (event, ...args) => {
    if (!event.senderFrame?.url.startsWith(`${ORIGIN}/`)) return null;
    return fn(...args);
  });
  handle('state', publicState);
  handle('save', (patch) => {
    const { spotifyRefreshToken, twitchRefreshToken, ...allowed } = patch;
    const oldClient = settings.values.spotifyClientId;
    const oldTwitch = settings.values.twitchClientId;
    const oldChannel = settings.values.channel;
    settings.update(allowed);
    if (settings.values.spotifyClientId !== oldClient) spotify.disconnect();
    if (settings.values.twitchClientId !== oldTwitch) twitchLogout(); // tokens belong to the old app
    else if (settings.values.channel !== oldChannel) connectChat();
    changed();
  });
  handle('twitch-login', twitchLogin);
  handle('twitch-logout', twitchLogout);
  handle('spotify-connect', () => {
    try { shell.openExternal(spotify.authUrl()); } catch (err) { log(err.message); }
  });
  handle('spotify-disconnect', () => { spotify.disconnect(); changed(); });
  handle('add', (text) => handleRequest(String(text).trim(), {
    login: '', name: 'You', broadcaster: true, mod: true, sub: true, vip: true,
  }));
  handle('toggle', () => player.toggle());
  handle('skip', () => player.next());
  handle('remove', (id) => {
    if (player.pending?.id === id) return log('That song is already queued in Spotify');
    queue.remove(id);
    changed();
  });
  handle('clear', () => { queue.clear(player.pending); changed(); });
  handle('youtube-event', (event) => player.youtubeEvent(event, settings.values.maxMinutes * 60000));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 800,
    minHeight: 560,
    title: 'Songquest',
    backgroundColor: '#111114',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: false, // keep playing while minimised
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadURL(`${ORIGIN}/`);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { win?.restore(); win?.focus(); });
  app.whenReady().then(async () => {
    settings = new Settings();
    spotify = new Spotify({
      getClientId: () => settings.values.spotifyClientId,
      getRefreshToken: () => settings.values.spotifyRefreshToken,
      setRefreshToken: (t) => settings.update({ spotifyRefreshToken: t }),
    }, REDIRECT_URI);
    twitch = new TwitchAuth({
      getClientId: () => TWITCH_CLIENT_ID || settings.values.twitchClientId,
      getRefreshToken: () => settings.values.twitchRefreshToken,
      setRefreshToken: (t) => settings.update({ twitchRefreshToken: t }),
    });
    youtube = new YouTube(() => settings.values.youtubeApiKey);
    queue = new SongQueue(() => settings.values);
    claude = new Claude(() => settings.values);
    player = new Player({ queue, spotify, log, changed, sendYouTube: (cmd) => send('youtube', cmd) });
    try {
      await startServer();
    } catch (err) {
      dialog.showErrorBox('Cannot start', `Port ${PORT} is in use by another program.\n${err.message}`);
      return app.quit();
    }
    registerIpc();
    createMenu();
    createWindow();
    connectChat();
    // Twitch asks apps to check their token every hour.
    setInterval(() => twitch.credentials().catch((err) => log(err.message)), 3600000);
  });
  app.on('window-all-closed', () => { chat.disconnect(); app.quit(); });
}
