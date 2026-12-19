'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { SongQueue } = require('../src/main/queue');
const { Player } = require('../src/main/player');

const settings = { whoCanRequest: 'everyone', maxQueue: 5, maxPerUser: 5, cooldownSec: 0, maxMinutes: 8 };
const streamer = { login: 's', name: 's', broadcaster: true };

// A /me/player state: `key` is the song, `left` the milliseconds before it ends.
const playing = (key, left) => ({ is_playing: true, progress_ms: 200000 - left, item: { id: key, name: key, duration_ms: 200000 } });

/** A Player on the real SongQueue with a recording fake Spotify. Set spotify.now to script /me/player. */
function setup(t) {
  const calls = [];
  const spotify = {
    connected: true,
    now: null,
    fail: false,
    async state() {
      if (this.fail) throw new Error('Spotify unreachable');
      return this.now;
    },
  };
  for (const name of ['enqueue', 'skip', 'pause', 'resume', 'play']) {
    spotify[name] = async (key) => void calls.push(key ? [name, key] : [name]);
  }
  const queue = new SongQueue(() => settings);
  const sent = [];
  const logs = [];
  const player = new Player({ queue, spotify, sendYouTube: (m) => sent.push(m), log: (m) => logs.push(m), changed() {}, pollMs: 10, settleMs: 0 });
  t.after(() => clearTimeout(player.timer));
  const names = () => calls.map((c) => c[0]);
  const request = async (provider, key) => {
    const { item } = queue.add({ provider, key, title: key, durationMs: 1000 }, streamer);
    await player.kick();
    clearTimeout(player.timer); // drive the player with step() only
    return item;
  };
  return { calls, names, spotify, queue, sent, logs, player, request };
}

test('a Spotify request waits for the playlist song, joins Spotify\'s queue near its end, then hands back (reqs 1, 3)', async (t) => {
  const { calls, names, spotify, queue, player, request } = setup(t);
  spotify.now = playing('playlist1', 180000);
  await request('spotify', 'REQ');
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(queue.current, null);
  assert.strictEqual(player.waiting, 'playlist1');

  spotify.now = playing('playlist1', 8000);
  await player.step();
  await player.step(); // already queued: no second enqueue
  assert.deepStrictEqual(calls, [['enqueue', 'REQ']]);

  spotify.now = playing('REQ', 150000);
  await player.step();
  assert.strictEqual(queue.current.key, 'REQ');

  spotify.now = playing('playlist2', 150000);
  await player.step();
  assert.strictEqual(queue.current, null);
  assert.deepStrictEqual(names(), ['enqueue']); // no pause, skip or play: Spotify carries on by itself
});

test('a YouTube request pauses Spotify at the end of the song and Spotify resumes after it (req 2)', async (t) => {
  const { names, spotify, queue, sent, player, request } = setup(t);
  spotify.now = playing('playlist1', 180000);
  const item = await request('youtube', 'YT');
  spotify.now = playing('playlist1', 5000);
  await player.step();
  assert.deepStrictEqual(names(), []);
  assert.deepStrictEqual(sent, []);

  spotify.now = playing('playlist1', 800);
  await player.step();
  assert.deepStrictEqual(names(), ['pause']);
  assert.strictEqual(queue.current, item);
  assert.deepStrictEqual(sent.map((m) => m.action), ['load']);

  player.youtubeEvent({ id: item.id, type: 'ended' });
  await new Promise(setImmediate);
  assert.deepStrictEqual(names(), ['pause', 'resume']);
  assert.strictEqual(queue.current, null);
});

test('with nothing playing in Spotify requests start at once', async (t) => {
  const first = setup(t);
  await first.request('spotify', 'REQ');
  assert.deepStrictEqual(first.calls, [['play', 'REQ']]);
  assert.strictEqual(first.queue.current.key, 'REQ');

  const second = setup(t);
  await second.request('youtube', 'YT');
  assert.deepStrictEqual(second.calls, []);
  assert.deepStrictEqual(second.sent.map((m) => m.action), ['load']);
  assert.strictEqual(second.queue.current.key, 'YT');
});

test('back-to-back Spotify requests are queued in order, one at a time', async (t) => {
  const { calls, spotify, queue, player, request } = setup(t);
  spotify.now = playing('playlist1', 5000);
  await request('spotify', 'A');
  await request('spotify', 'B');
  await player.step();
  await player.step(); // B must not be queued while A is still waiting to start
  assert.deepStrictEqual(calls, [['enqueue', 'A']]);

  spotify.now = playing('A', 100000);
  await player.step();
  assert.strictEqual(queue.current.key, 'A');
  assert.deepStrictEqual(calls, [['enqueue', 'A']]);

  spotify.now = playing('A', 5000);
  await player.step();
  assert.deepStrictEqual(calls, [['enqueue', 'A'], ['enqueue', 'B']]);
});

test('skipping a Spotify request goes on with the next request or back to the playlist', async (t) => {
  const alone = setup(t);
  alone.spotify.now = playing('playlist1', 5000);
  await alone.request('spotify', 'REQ');
  await alone.player.step();
  alone.spotify.now = playing('REQ', 100000);
  await alone.player.step();
  await alone.player.next();
  assert.deepStrictEqual(alone.names(), ['enqueue', 'skip']);
  assert.strictEqual(alone.queue.current, null);

  const withYouTube = setup(t);
  withYouTube.spotify.now = playing('playlist1', 5000);
  await withYouTube.request('spotify', 'REQ');
  await withYouTube.player.step();
  withYouTube.spotify.now = playing('REQ', 100000);
  await withYouTube.player.step();
  await withYouTube.request('youtube', 'YT');
  await withYouTube.player.next();
  assert.deepStrictEqual(withYouTube.names(), ['enqueue', 'skip', 'pause']);
  assert.deepStrictEqual(withYouTube.sent.map((m) => m.action), ['load']);
  assert.strictEqual(withYouTube.queue.current.key, 'YT');
});

test('a failed Spotify read never skips the current Spotify request', async (t) => {
  const { names, spotify, queue, logs, player, request } = setup(t);
  const item = await request('spotify', 'REQ'); // nothing playing: starts at once
  assert.strictEqual(queue.current, item);
  spotify.now = playing('REQ', 100000);
  player.startedAt = Date.now() - 60000; // long past the start timeout
  spotify.fail = true;
  for (let i = 0; i < 4; i++) await player.step();
  assert.strictEqual(queue.current, item);
  assert.ok(!names().includes('skip'));
  assert.ok(!logs.some((m) => m.includes('did not start')));
});

test('a failed Spotify read never makes a request replace the playlist', async (t) => {
  const { names, spotify, player, request } = setup(t);
  spotify.now = playing('playlist1', 180000);
  await request('youtube', 'YT');
  await request('spotify', 'REQ');
  spotify.now = playing('playlist1', 800);
  await player.step(); // Spotify paused, YouTube started
  spotify.fail = true; // Spotify hiccups just as YouTube ends
  player.youtubeEvent({ id: player.queue.current.id, type: 'ended' }, 1e9);
  await player.chain;
  assert.deepStrictEqual(names(), ['pause', 'enqueue', 'skip', 'resume']); // through the queue, never 'play'
});

test('retrying a failed start does not queue the song twice', async (t) => {
  const { calls, spotify, queue, player, request } = setup(t);
  spotify.now = playing('playlist1', 180000);
  await request('spotify', 'REQ');
  const skip = spotify.skip;
  spotify.skip = async () => { throw new Error('no device'); };
  await player.next();
  assert.strictEqual(queue.current.key, 'REQ');
  spotify.skip = skip;
  await player.toggle();
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'enqueue'), [['enqueue', 'REQ']]);
});

test('skipping a request that never started does not skip the playlist song', async (t) => {
  const { names, spotify, player, request } = setup(t);
  spotify.now = null;
  spotify.play = async () => { throw new Error('open Spotify'); };
  await request('spotify', 'REQ');
  await player.next();
  assert.deepStrictEqual(names(), []);
});

test('clearing the queue keeps a song already in Spotify\'s queue', async (t) => {
  const { queue, spotify, player, request } = setup(t);
  spotify.now = playing('playlist1', 8000);
  const item = await request('spotify', 'REQ');
  await player.step();
  queue.clear(player.pending);
  assert.deepStrictEqual(queue.items, [item]);
});

test('after YouTube, a queued Spotify request is enqueued, given a moment to settle, then skipped to', async (t) => {
  const { calls, spotify, queue, player, request } = setup(t);
  player.settleMs = 50;
  const at = {};
  for (const name of ['enqueue', 'skip']) {
    const record = spotify[name];
    spotify[name] = async (key) => { at[name] = Date.now(); return record(key); };
  }
  spotify.now = playing('playlist1', 180000);
  await request('youtube', 'YT');
  await request('spotify', 'REQ');
  spotify.now = playing('playlist1', 800);
  await player.step(); // Spotify paused, YouTube started
  spotify.now = { ...spotify.now, is_playing: false };
  player.youtubeEvent({ id: queue.current.id, type: 'ended' }, 1e9);
  await player.chain;
  assert.deepStrictEqual(calls.map((c) => c[0]), ['pause', 'enqueue', 'skip', 'resume']);
  assert.ok(at.skip - at.enqueue >= 45, 'skip waited for Spotify to apply the queue change');
  assert.strictEqual(queue.current.key, 'REQ');
});
