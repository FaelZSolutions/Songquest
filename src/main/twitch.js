'use strict';
const { EventEmitter } = require('node:events');

/** Parses one IRC line with Twitch tags. */
function parseLine(line) {
  let rest = line;
  const tags = {};
  if (rest.startsWith('@')) {
    const i = rest.indexOf(' ');
    for (const pair of rest.slice(1, i).split(';')) {
      const eq = pair.indexOf('=');
      tags[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
    rest = rest.slice(i + 1);
  }
  let prefix = '';
  if (rest.startsWith(':')) {
    const i = rest.indexOf(' ');
    prefix = rest.slice(1, i);
    rest = rest.slice(i + 1);
  }
  const t = rest.indexOf(' :');
  const head = t === -1 ? rest : rest.slice(0, t);
  const [command, ...params] = head.split(' ');
  if (t !== -1) params.push(rest.slice(t + 2));
  return { tags, prefix, command, params };
}

function toMessage({ tags, prefix, params }) {
  const badges = (tags.badges || '').split(',').map((b) => b.split('/')[0]);
  const login = prefix.split('!')[0];
  const broadcaster = badges.includes('broadcaster');
  return {
    login,
    name: tags['display-name'] || login,
    text: params[1] || '',
    broadcaster,
    mod: broadcaster || tags.mod === '1',
    vip: badges.includes('vip'),
    sub: badges.includes('subscriber') || badges.includes('founder'),
  };
}

/** Read-only, anonymous Twitch chat connection (no login needed). */
class TwitchChat extends EventEmitter {
  connect(channel) {
    this.disconnect();
    this.channel = String(channel).trim().replace(/^.*twitch\.tv\//i, '').replace(/^[#@]/, '').toLowerCase();
    if (!/^\w{2,25}$/.test(this.channel)) {
      this.emit('status', 'Enter a valid channel name');
      return;
    }
    this.retry = 1000;
    this.open();
  }

  open() {
    this.emit('status', `Connecting to #${this.channel}…`);
    const ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
    this.ws = ws;
    this.lastData = Date.now();
    ws.onopen = () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send(`NICK justinfan${10000 + Math.floor(Math.random() * 80000)}`);
      ws.send(`JOIN #${this.channel}`);
    };
    ws.onmessage = (ev) => {
      this.lastData = Date.now();
      for (const line of String(ev.data).split('\r\n')) if (line) this.handle(line);
    };
    ws.onclose = () => this.reconnect(ws);
    ws.onerror = () => {}; // onclose follows
    clearInterval(this.watchdog);
    this.watchdog = setInterval(() => {
      const quiet = Date.now() - this.lastData;
      if (quiet > 360000) this.reconnect(ws);
      else if (quiet > 240000 && ws.readyState === 1) ws.send('PING :keepalive');
    }, 30000);
  }

  handle(line) {
    const msg = parseLine(line);
    if (msg.command === 'PING') this.ws.send(`PONG :${msg.params[0]}`);
    else if (msg.command === 'RECONNECT') this.reconnect(this.ws);
    else if (msg.command === 'ROOMSTATE') {
      this.retry = 1000;
      this.emit('status', `Connected to #${this.channel}`);
    } else if (msg.command === 'PRIVMSG') this.emit('message', toMessage(msg));
  }

  reconnect(ws) {
    if (ws !== this.ws) return; // stale socket
    this.disconnect();
    this.emit('status', 'Disconnected, retrying…');
    this.timer = setTimeout(() => this.open(), this.retry);
    this.retry = Math.min(this.retry * 2, 30000);
  }

  disconnect() {
    clearTimeout(this.timer);
    clearInterval(this.watchdog);
    const ws = this.ws;
    this.ws = null;
    if (ws) ws.close();
  }
}

module.exports = { TwitchChat, parseLine, toMessage };
