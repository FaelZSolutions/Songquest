'use strict';
const { judgePlayback } = require('./spotify');

const LEAD_MS = 10000; // add the next Spotify request to Spotify's queue this long before the song ends
const HANDOFF_MS = 1000; // pause Spotify this long before the end to hand over to YouTube
const START_TIMEOUT_MS = 15000;

const isTrack = (item, key) => item.id === key || item.linked_from?.id === key;

/**
 * Plays requests without interrupting the streamer's own Spotify music.
 *
 * - A request waits for the Spotify song that is playing to end.
 * - A Spotify request is added to Spotify's own queue, so Spotify returns to its playlist afterwards.
 * - A YouTube request pauses Spotify just before the song ends, then resumes it.
 * - When Spotify is not playing, the request starts straight away.
 * YouTube plays in the app window, which reports back through youtubeEvent().
 */
class Player {
  constructor({ queue, spotify, sendYouTube, log, changed, pollMs = 2000, settleMs = 800 }) {
    Object.assign(this, { queue, spotify, sendYouTube, log, changed, pollMs, settleMs });
    this.paused = false;
    this.waiting = ''; // the Spotify song being waited out, for display
    this.pending = null; // request already in Spotify's queue
    this.spotifyPaused = false; // we paused Spotify for YouTube and must resume it
    this.failed = null; // request Spotify could not start; the streamer can retry
    this.seen = false;
    this.errors = 0;
    this.chain = Promise.resolve();
  }

  /** A request was added. Resolves once it is playing or waiting its turn. */
  kick() {
    if (this.queue.current) {
      this.changed();
      return Promise.resolve();
    }
    return this.tick();
  }

  /** Runs an action after anything in progress, so two actions never overlap. */
  exclusive(action) {
    this.chain = this.chain.then(action).catch((err) => this.log(err.message));
    return this.chain;
  }

  tick() {
    clearTimeout(this.timer);
    this.chain = this.chain.then(() => this.run());
    return this.chain;
  }

  async run() {
    let delay;
    try {
      delay = await this.step();
      this.lastError = '';
    } catch (err) {
      if (err.message !== this.lastError) this.log(err.message);
      this.lastError = err.message;
      delay = this.pollMs * 2;
    }
    clearTimeout(this.timer);
    if (delay != null) this.timer = setTimeout(() => this.tick(), delay);
  }

  /** Looks at Spotify and moves things along. Returns when to look again, or null to stop. */
  async step() {
    const { queue } = this;
    if (queue.current?.provider === 'youtube' || this.failed) return null;
    if (!queue.current && !queue.items.length) return this.setWaiting('');

    let state = await this.read();
    const unreadable = state === undefined;
    if (unreadable) {
      // Never act on a failed read while a Spotify song is current.
      if (queue.current || this.errors < 3) return this.pollMs;
      state = null;
    }
    const playing = state?.is_playing ? state.item : null;

    if (this.pending && !queue.items.includes(this.pending)) this.pending = null;
    if (this.pending && playing && isTrack(playing, this.pending.key)) {
      this.begin(queue.advance(this.pending)); // Spotify reached the request we queued
      this.pending = null;
      this.seen = true;
    }

    const cur = queue.current;
    if (cur) {
      const verdict = judgePlayback(state, cur.key, this.seen);
      this.seen = verdict.seen;
      const gaveUp = !verdict.seen && Date.now() - this.startedAt > START_TIMEOUT_MS;
      if (!verdict.finished && !gaveUp) {
        const next = queue.items[0];
        if (!next || verdict.endsInMs == null) return this.pollMs;
        return this.prepare(next, verdict.endsInMs);
      }
      if (gaveUp) this.log(`Spotify did not start "${cur.title}", skipping`);
      queue.current = null;
      this.changed();
    }

    const next = queue.items[0];
    if (!next) return this.setWaiting('');
    if (playing) {
      this.setWaiting(playing.name);
      return this.prepare(next, playing.duration_ms - state.progress_ms);
    }
    this.setWaiting('');
    await this.launch(queue.advance(next), unreadable || !!state, false);
    return this.pollMs;
  }

  /** Gets the next request ready while a Spotify song plays out. Returns when to check again. */
  async prepare(next, remaining) {
    if (next.provider === 'spotify') {
      if (!this.pending && remaining <= LEAD_MS) {
        await this.spotify.enqueue(next.key);
        this.pending = next;
      }
    } else if (remaining <= HANDOFF_MS) {
      await this.spotify.pause();
      this.spotifyPaused = true;
      this.setWaiting('');
      this.queue.current = null;
      await this.launch(this.queue.advance(next), true, false);
      return null;
    }
    // Near the end, check often so the hand-over lands on time.
    return remaining > this.pollMs * 2 ? this.pollMs : Math.max(remaining - HANDOFF_MS, 200);
  }

  /** Spotify's player state: null when nothing is active, undefined when it could not be read. */
  async read() {
    if (!this.spotify.connected) return null;
    try {
      const state = await this.spotify.state();
      this.errors = 0;
      return state || null;
    } catch (err) {
      if (++this.errors === 3) this.log(err.message);
      return undefined;
    }
  }

  begin(item) {
    this.paused = false;
    this.waiting = '';
    this.seen = false;
    this.startedAt = Date.now();
    this.changed();
    return item;
  }

  /** Starts a request that is already the current one. */
  async launch(item, active, playing) {
    this.begin(item);
    if (item.provider === 'youtube') {
      this.sendYouTube({ action: 'load', key: item.key, id: item.id });
      return;
    }
    try {
      this.spotifyPaused = false;
      if (!active) {
        await this.spotify.play(item.key); // nothing to interrupt: start it
      } else {
        // Go through Spotify's queue so it returns to the playlist afterwards.
        if (this.pending !== item) {
          await this.spotify.enqueue(item.key);
          this.pending = item; // so a retry does not queue it twice
          // Spotify applies a queue change a moment later; skipping too soon plays the playlist.
          await new Promise((resolve) => setTimeout(resolve, this.settleMs));
        }
        await this.spotify.skip();
        if (!playing) await this.spotify.resume();
      }
      if (this.pending === item) this.pending = null;
    } catch (err) {
      if (item !== this.queue.current) return;
      // Keep the song so the streamer can fix Spotify and press Play.
      this.paused = true;
      this.failed = item;
      this.log(err.message);
      this.changed();
    }
  }

  setWaiting(title) {
    if (title !== this.waiting) {
      this.waiting = title;
      this.changed();
    }
    return null;
  }

  async resumeSpotify() {
    if (!this.spotifyPaused) return;
    try {
      await this.spotify.resume();
      this.spotifyPaused = false;
    } catch (err) {
      this.log(err.message); // the flag stays, so skipping again retries
    }
  }

  /** Skip: move on to the next request, or back to the Spotify playlist. */
  next() {
    clearTimeout(this.timer);
    return this.exclusive(async () => {
      const { queue } = this;
      const previous = queue.current;
      const wasPlaying = previous?.provider === 'spotify' && previous !== this.failed; // a failed start never played
      queue.current = null;
      this.failed = null;
      this.paused = false;
      if (previous?.provider === 'youtube') this.sendYouTube({ action: 'stop' });
      const next = queue.items[0];
      if (!next) {
        if (wasPlaying) await this.spotify.skip().catch((err) => this.log(err.message));
        else if (previous?.provider !== 'spotify') await this.resumeSpotify();
        return this.changed();
      }
      const state = await this.read();
      let playing = !!state?.is_playing;
      if (wasPlaying && next.provider === 'youtube') {
        await this.spotify.skip().catch((err) => this.log(err.message)); // leave the skipped song
        playing = true;
      }
      if (next.provider === 'youtube' && playing) {
        await this.spotify.pause().catch((err) => this.log(err.message));
        this.spotifyPaused = true;
      }
      await this.launch(queue.advance(next), state !== null, playing);
      this.tick();
    });
  }

  toggle() {
    const item = this.queue.current;
    if (!item) return this.kick();
    if (item.provider === 'youtube') {
      this.paused = !this.paused;
      this.sendYouTube({ action: this.paused ? 'pause' : 'resume' });
      return this.changed();
    }
    if (this.failed === item) {
      return this.exclusive(async () => {
        this.failed = null;
        const state = await this.read();
        await this.launch(item, state !== null, !!state?.is_playing);
        this.tick();
      });
    }
    return this.exclusive(async () => {
      try {
        await (this.paused ? this.spotify.resume() : this.spotify.pause());
        this.paused = !this.paused;
      } catch (err) {
        this.log(err.message);
      }
      this.changed();
    });
  }

  /** A YouTube request ended (or could not play): start the next one, or give Spotify back. */
  finishYouTube() {
    const { queue } = this;
    this.sendYouTube({ action: 'stop' });
    queue.current = null; // right away, so a repeated "ended" event is ignored
    this.paused = false;
    return this.exclusive(async () => {
      const next = queue.items[0];
      if (!next) {
        await this.resumeSpotify();
        return this.changed();
      }
      const state = next.provider === 'spotify' ? await this.read() : null;
      await this.launch(queue.advance(next), state !== null, !!state?.is_playing);
      if (next.provider === 'spotify') this.tick();
    });
  }

  /** Events from the embedded YouTube player; id guards against stale ones. */
  youtubeEvent({ id, type, durationMs, code }, maxMs) {
    const item = this.queue.current;
    if (!item || item.provider !== 'youtube' || item.id !== id) return;
    if (type === 'ended') this.finishYouTube();
    else if (type === 'error') {
      this.log(`YouTube could not play "${item.title}" (error ${code}), skipping`);
      this.finishYouTube();
    } else if (type === 'duration' && item.login && durationMs > maxMs) {
      this.log(`"${item.title}" is too long, skipping`);
      this.finishYouTube();
    } else if (type === 'playing' || type === 'paused') {
      this.paused = type === 'paused';
      this.changed();
    }
  }
}

module.exports = { Player };
