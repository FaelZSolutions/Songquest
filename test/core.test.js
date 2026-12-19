'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseCommand, parseRequest, route, cleanCommand, separateCommands } = require('../src/main/command');
const { NotFound } = require('../src/main/errors');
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

test('Spotify can still read playback after connecting', async () => {
  const { Spotify } = require('../src/main/spotify');
  const sp = new Spotify({ getClientId: () => 'id' }, 'http://127.0.0.1/cb');
  sp.token = async () => {};
  const url = new URL(sp.authUrl());
  assert.strictEqual(typeof sp.state, 'function');
  await sp.finishAuth(new URLSearchParams({ state: url.searchParams.get('state'), code: 'c' }));
  assert.strictEqual(typeof sp.state, 'function');
});

test('plays songs in order and ignores stale player events', async () => {
  const q = new SongQueue(() => ({ ...settings, maxPerUser: 9 }));
  const sent = [];
  const player = new Player({ queue: q, spotify: {}, sendYouTube: (c) => sent.push(c), log() {}, changed() {} });
  const first = q.add(track('a'), user('bob')).item;
  q.add(track('b'), user('bob'));
  await player.kick();
  player.youtubeEvent({ id: first.id, type: 'ended' }, 1e9);
  player.youtubeEvent({ id: first.id, type: 'ended' }, 1e9);
  await player.chain;
  assert.strictEqual(q.current.key, 'b');
  assert.deepStrictEqual(sent.filter((c) => c.action === 'load').map((c) => c.key), ['a', 'b']);
});

const { findTrack } = require('../src/main/find');
const { Claude } = require('../src/main/claude');

const results = [track('loop', { durationMs: 3600000 }), track('cover'), track('official')];
const named = (name, found, resolved) => ({ name, search: async () => found, resolve: async () => resolved || found[0] });
const find = (claude, sources = [named('YouTube', results, track('plain'))]) => findTrack({
  sources, claude, query: 'shrek song', allowed: (t) => t.durationMs < 600000, note() {},
});

test('Claude picks among acceptable results only', async () => {
  let offered;
  const got = await find({ interpret: async () => 'smash mouth all star', pick: async (_q, t) => { offered = t; return 1; } });
  assert.strictEqual(got.key, 'official');
  assert.deepStrictEqual(offered.map((t) => t.key), ['cover', 'official']);
});

test('falls back to plain search when Claude fails', async () => {
  const fail = async () => { throw new Error('offline'); };
  assert.strictEqual((await find(null)).key, 'plain');
  assert.strictEqual((await find({ interpret: fail })).key, 'plain');
  assert.strictEqual((await find({ interpret: async () => 'x', pick: fail })).key, 'cover');
  await assert.rejects(find({ interpret: async () => 'x', pick: async () => -1 }), /no good match/);
});

test('tries the other service when the first has nothing or no good match', async () => {
  const empty = { ...named('Spotify', []), resolve: async () => { throw new NotFound('nothing found'); } };
  const other = named('YouTube', [track('yt')]);
  assert.strictEqual((await find(null, [empty, other])).key, 'yt');
  const claude = { interpret: async () => 'x', pick: async (_q, t) => (t[0].key === 'sp' ? -1 : 0) };
  assert.strictEqual((await find(claude, [named('Spotify', [track('sp')]), other])).key, 'yt');
  assert.strictEqual((await find(claude, [named('Spotify', []), other])).key, 'yt');
  await assert.rejects(find(claude, [named('Spotify', [track('sp')])]), /no good match on Spotify/);
});

test('a broken service is reported, not skipped over', async () => {
  const broken = { ...named('Spotify', []), resolve: async () => { throw new Error('Spotify: 429'); } };
  await assert.rejects(find(null, [broken, named('YouTube', [track('yt')])]), /429/);
});

test('builds valid Claude requests and rejects bad answers', async () => {
  const sent = [];
  let reply = { search: 'all star' };
  const client = { beta: { messages: { create: async (body) => {
    sent.push(body);
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(reply) }] };
  } } } };
  let model = 'claude-sonnet-5-5';
  const claude = new Claude(() => ({ claudeModel: model }), client);
  assert.strictEqual(await claude.interpret('shrek'), 'all star');
  assert.strictEqual(sent[0].fallbacks, 'default');
  model = 'no-longer-offered';
  reply = { best: 7 };
  await assert.rejects(claude.pick('shrek', results), /does not exist/);
  assert.strictEqual(sent[1].model, 'claude-haiku-5-5'); // the default
  assert.strictEqual(sent[1].fallbacks, undefined);
});

const { addedMessage, inOrder } = require('../src/main/reply');
const { TwitchChat } = require('../src/main/twitch');
const { TwitchAuth } = require('../src/main/twitch-auth');

test('keeps request order when lookups finish out of order', async () => {
  const next = inOrder();
  const added = [];
  const lookup = (name, ms, fails) => next(() => new Promise((res, rej) => setTimeout(() => (fails ? rej : res)(name), ms)))
    .then((v) => added.push(v), () => added.push(`${name} failed`));
  await Promise.all([lookup('first', 30), lookup('second', 1, true), lookup('third', 5)]);
  assert.deepStrictEqual(added, ['first', 'second failed', 'third']);
});

test('replies in chat only when logged in, without allowing injection', () => {
  const chat = new TwitchChat();
  const sent = [];
  Object.assign(chat, { channel: 'chan', ws: { readyState: 1, send: (l) => sent.push(l) } });
  assert.strictEqual(chat.say('hi'), false);
  chat.canSend = true;
  chat.say('added "x\r\nPRIVMSG #other :spam"', 'abc-123');
  assert.strictEqual(sent[0], '@reply-parent-msg-id=abc-123 PRIVMSG #chan :added "x PRIVMSG #other :spam"');
  for (let i = 0; i < 30; i++) chat.say('again');
  assert.strictEqual(sent.length, 18);
  assert.strictEqual(addedMessage({ provider: 'youtube', title: 'T', artist: 'A', requester: 'Bob' }, 2), '@Bob added "T" to the queue (#2)');
  assert.match(addedMessage({ provider: 'spotify', title: 'T', artist: 'A', requester: 'Bob' }, 0), /"T by A" and it is playing now/);
});

test('logs in with a device code and refreshes an expired token', async () => {
  let refresh = '';
  let valid = true;
  const replies = [
    [200, { device_code: 'd', user_code: 'ABCD', verification_uri: 'u', expires_in: 60, interval: 1 }],
    [400, { message: 'authorization_pending' }],
    [200, { access_token: 'a1', refresh_token: 'r1' }],
  ];
  const fetchFn = async (url) => {
    const [status, body] = url.endsWith('/validate') ? [valid ? 200 : 401, { login: 'bob' }] : replies.shift();
    valid = true;
    return { ok: status === 200, status, json: async () => body };
  };
  const auth = new TwitchAuth({ getClientId: () => 'id', getRefreshToken: () => refresh, setRefreshToken: (t) => { refresh = t; } },
    { fetchFn, sleep: async () => {} });
  const { userCode, done } = await auth.startLogin();
  assert.strictEqual(userCode, 'ABCD');
  assert.strictEqual(await done, true);
  assert.deepStrictEqual(await auth.credentials(), { login: 'bob', token: 'a1' });
  valid = false;
  replies.push([200, { access_token: 'a2', refresh_token: 'r2' }]);
  assert.deepStrictEqual(await auth.credentials(), { login: 'bob', token: 'a2' });
  assert.strictEqual(refresh, 'r2');
  auth.access = null;
  replies.push([400, { message: 'Invalid refresh token' }]);
  await assert.rejects(auth.credentials(), /log in again/);
  assert.strictEqual(auth.loggedIn, false);
});

test('routes chat commands, letting only mods skip', () => {
  const names = { request: 'play', skip: 'next' };
  assert.deepStrictEqual(route({ text: '!play a b' }, names), { type: 'request', arg: 'a b' });
  assert.strictEqual(route({ text: '!ssr a b' }, names), null); // the default name no longer works once renamed
  assert.deepStrictEqual(route({ text: '!next', mod: true }, names), { type: 'skip' });
  assert.strictEqual(route({ text: '!next', mod: false }, names), null);
  assert.strictEqual(route({ text: 'hello', mod: true }, names), null);
});

test('cleans command words and keeps the two commands different', () => {
  assert.strictEqual(cleanCommand(' !Play ', 'ssr'), 'play');
  assert.strictEqual(cleanCommand('canción', 'ssr'), 'canción');
  assert.strictEqual(cleanCommand('two words', 'ssr'), 'ssr');
  assert.strictEqual(cleanCommand('', 'ssr'), 'ssr');
  const defaults = { requestCommand: 'ssr', skipCommand: 'skip' };
  const same = { requestCommand: 'next', skipCommand: 'next' };
  separateCommands(same, defaults);
  assert.deepStrictEqual(same, { requestCommand: 'next', skipCommand: 'skip' });
  const clash = { requestCommand: 'skip', skipCommand: 'skip' };
  separateCommands(clash, defaults);
  assert.deepStrictEqual(clash, { requestCommand: 'ssr', skipCommand: 'skip' });
});
