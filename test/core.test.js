'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseCommand, parseRequest } = require('../src/main/command');
const { parseLine, toMessage } = require('../src/main/twitch');
const { SongQueue } = require('../src/main/queue');
const { parseDuration } = require('../src/main/youtube');
const { judgePlayback } = require('../src/main/spotify');
const { Player } = require('../src/main/player');

const settings = { whoCanRequest: 'everyone', maxQueue: 3, maxPerUser: 1, cooldownSec: 30, maxMinutes: 8 };
const user = (login, extra) => ({ login, name: login, ...extra });
const track = (key, extra) => ({ provider: 'youtube', key, title: key, durationMs: 1000, ...extra });

test('parses !ssr commands', () => {
  assert.deepStrictEqual(parseCommand('!SSR  daft punk one more time '), { name: 'ssr', arg: 'daft punk one more time' });
  assert.deepStrictEqual(parseCommand('!ssr song \u{E0000}'), { name: 'ssr', arg: 'song' });
  assert.strictEqual(parseCommand('hello !ssr'), null);
  assert.strictEqual(parseCommand('!ssrx a').name, 'ssrx');
});

test('recognises links and searches', () => {
  assert.deepStrictEqual(parseRequest('https://youtu.be/dQw4w9WgXcQ'), { provider: 'youtube', id: 'dQw4w9WgXcQ' });
  assert.deepStrictEqual(parseRequest('https://www.youtube.com/watch?list=x&v=dQw4w9WgXcQ'), { provider: 'youtube', id: 'dQw4w9WgXcQ' });
  assert.deepStrictEqual(parseRequest('https://open.spotify.com/intl-de/track/4uLU6hMCjMI75M1A2tKUQC?si=1'),
    { provider: 'spotify', id: '4uLU6hMCjMI75M1A2tKUQC' });
  assert.deepStrictEqual(parseRequest('never gonna'), { provider: null, query: 'never gonna' });
});

test('reads Twitch messages and roles', () => {
  const msg = toMessage(parseLine('@badges=subscriber/3;display-name=Bob;mod=0 :bob!bob@bob.tmi.twitch.tv PRIVMSG #chan :!ssr a :b'));
  assert.strictEqual(msg.name, 'Bob');
  assert.strictEqual(msg.text, '!ssr a :b');
  assert.strictEqual(msg.sub, true);
  assert.strictEqual(msg.mod, false);
});

test('enforces queue limits', () => {
  let now = 1e6;
  const q = new SongQueue(() => settings, () => now);
  const bob = user('bob');
  assert.strictEqual(q.checkUser(bob), null);
  q.touch(bob);
  assert.match(q.checkUser(bob), /wait 30s/);
  assert.ok(q.add(track('a'), bob).item);
  now += 60000;
  assert.match(q.checkUser(bob), /already have 1/);
  assert.match(q.add(track('a'), user('amy')).error, /already queued/);
  assert.match(q.add(track('b', { durationMs: 9 * 60000 }), user('amy')).error, /under 8/);
});

test('restricts who can request', () => {
  const q = new SongQueue(() => ({ ...settings, whoCanRequest: 'subs' }));
  assert.match(q.checkUser(user('a')), /limited/);
  assert.strictEqual(q.checkUser(user('b', { sub: true })), null);
});

test('parses YouTube durations', () => {
  assert.strictEqual(parseDuration('PT3M25S'), 205000);
  assert.strictEqual(parseDuration('PT1H'), 3600000);
});

test('detects the end of a Spotify track', () => {
  const state = (is_playing, progress_ms, id = 'x') => ({ is_playing, progress_ms, item: { id, duration_ms: 5000 } });
  assert.deepStrictEqual(judgePlayback(state(true, 4000), 'x', false), { seen: true, finished: false, endsInMs: 1000 });
  assert.strictEqual(judgePlayback(state(false, 2000), 'x', true).finished, false); // paused
  assert.strictEqual(judgePlayback(state(false, 0), 'x', true).finished, true);
  assert.strictEqual(judgePlayback(state(true, 100, 'autoplay'), 'x', true).finished, true);
  assert.strictEqual(judgePlayback(state(true, 100, 'old'), 'x', false).finished, false);
});

test('plays songs in order and ignores stale player events', async () => {
  const q = new SongQueue(() => ({ ...settings, maxPerUser: 9 }));
  const sent = [];
  const player = new Player({ queue: q, spotify: {}, sendYouTube: (c) => sent.push(c), log() {}, changed() {} });
  const first = q.add(track('a'), user('bob')).item;
  q.add(track('b'), user('bob'));
  player.kick();
  player.youtubeEvent({ id: first.id, type: 'ended' }, 1e9);
  player.youtubeEvent({ id: first.id, type: 'ended' }, 1e9);
  assert.strictEqual(q.current.key, 'b');
  assert.deepStrictEqual(sent.filter((c) => c.action === 'load').map((c) => c.key), ['a', 'b']);
});
