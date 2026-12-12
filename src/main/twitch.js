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
    id: tags.id || '',
    login,
    name: tags['display-name'] || login,
    text: params[1] || '',
    broadcaster,
    mod: broadcaster || tags.mod === '1',
    vip: badges.includes('vip'),
    sub: badges.includes('subscriber') || badges.includes('founder'),
  };
}

/**
 * Twitch chat connection. Anonymous and read-only by default; if getCredentials()
 * returns { login, token } it logs in as that user and can send messages.
 */
class TwitchChat extends EventEmitter {
  constructor(getCredentials = async () => null) {
    super();
    this.getCredentials = getCredentials;
    this.sent = [];
  }

  /** Sends a chat message, staying under Twitch's limit of 20 per 30 seconds. */
  say(text, replyTo) {
    if (!this.canSend || this.ws?.readyState !== 1) return false;
    const now = Date.now();
    this.sent = this.sent.filter((t) => now - t < 30000);
    if (this.sent.length >= 18) return false;
    this.sent.push(now);
    // A newline would let a song title inject a second IRC command.
    const clean = String(text).replace(/[\r\n\0]+/g, ' ').slice(0, 450);
    const tag = /^[\w-]+$/.test(replyTo || '') ? `@reply-parent-msg-id=${replyTo} ` : '';
    this.ws.send(`${tag}PRIVMSG #${this.channel} :${clean}`);
    return true;
  }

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
    this.canSend = false;
    ws.onopen = async () => {
      let user = null;
      try {
        user = await this.getCredentials();
      } catch (err) {
        this.emit('problem', `${err.message}. Reading chat without replies.`);
      }
      if (ws !== this.ws || ws.readyState !== 1) return;
      this.user = user;
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      if (user) ws.send(`PASS oauth:${user.token}`);
      ws.send(`NICK ${user ? user.login : `justinfan${10000 + Math.floor(Math.random() * 80000)}`}`);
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
      this.canSend = !!this.user;
      this.emit('status', `Connected to #${this.channel}${this.user ? ` as ${this.user.login}` : ''}`);
    } else if (msg.command === 'NOTICE' && (/^msg_/.test(msg.tags['msg-id'] || '') || /authentication failed/i.test(msg.params[1]))) {
      this.emit('problem', `Twitch: ${msg.params[1]}`);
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
    this.canSend = false;
    if (ws) ws.close();
  }
}

module.exports = { TwitchChat, parseLine, toMessage };
