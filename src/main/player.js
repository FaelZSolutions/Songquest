'use strict';
const { judgePlayback } = require('./spotify');

/**
 * Plays the queue one song at a time. YouTube plays inside the app window
 * (which reports back when it ends); Spotify plays in the Spotify app and is polled.
 */
class Player {
  constructor({ queue, spotify, sendYouTube, log, changed, pollMs = 2000 }) {
    Object.assign(this, { queue, spotify, sendYouTube, log, changed, pollMs });
    this.paused = false;
  }

  /** Starts the next song if nothing is playing. */
  kick() {
    if (!this.queue.current) this.next();
    else this.changed();
  }

  async next() {
    clearTimeout(this.timer);
    const previous = this.queue.current;
    const item = this.queue.advance();
    this.paused = false;
    this.changed();
    if (previous?.provider === 'youtube') this.sendYouTube({ action: 'stop' });
    if (previous?.provider === 'spotify' && item?.provider !== 'spotify') {
      await this.spotify.pause().catch(() => {}); // already stopped is fine
    }
    if (item && item === this.queue.current) await this.start(item);
  }

  async start(item) {
    if (item.provider === 'youtube') {
      this.sendYouTube({ action: 'load', key: item.key, id: item.id });
      return;
    }
    try {
      await this.spotify.play(item.key);
      if (item === this.queue.current) this.watch(item, false, Date.now(), 0);
    } catch (err) {
      if (item !== this.queue.current) return;
      // Keep the song so the streamer can fix Spotify and press Play.
      this.paused = true;
      this.failed = item;
      this.log(err.message);
      this.changed();
    }
  }

  watch(item, seen, startedAt, errors, delay = this.pollMs) {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      let result;
      try {
        result = judgePlayback(await this.spotify.state(), item.key, seen);
        errors = 0;
      } catch (err) {
        if (++errors === 3) this.log(err.message);
        result = { seen, finished: false };
      }
      if (item !== this.queue.current) return;
      if (result.finished) return this.next();
      if (!result.seen && Date.now() - startedAt > 15000) {
        this.log(`Spotify did not start "${item.title}", skipping`);
        return this.next();
      }
      // Check again right as the song ends, before Spotify autoplays something else.
      const soon = result.endsInMs < this.pollMs ? result.endsInMs + 300 : this.pollMs;
      this.watch(item, result.seen, startedAt, errors, soon);
    }, delay);
  }

  async toggle() {
    const item = this.queue.current;
    if (!item) return this.kick();
    if (item.provider === 'youtube') {
      this.paused = !this.paused;
      this.sendYouTube({ action: this.paused ? 'pause' : 'resume' });
    } else if (this.failed === item) {
      this.failed = null;
      this.paused = false;
      this.changed();
      return this.start(item);
    } else {
      try {
        await (this.paused ? this.spotify.resume() : this.spotify.pause());
        this.paused = !this.paused;
      } catch (err) {
        this.log(err.message);
      }
    }
    this.changed();
  }

  /** Events from the embedded YouTube player; id guards against stale ones. */
  youtubeEvent({ id, type, durationMs, code }, maxMs) {
    const item = this.queue.current;
    if (!item || item.provider !== 'youtube' || item.id !== id) return;
    if (type === 'ended') this.next();
    else if (type === 'error') {
      this.log(`YouTube could not play "${item.title}" (error ${code}), skipping`);
      this.next();
    } else if (type === 'duration' && item.login && durationMs > maxMs) {
      this.log(`"${item.title}" is too long, skipping`);
      this.next();
    } else if (type === 'playing' || type === 'paused') {
      this.paused = type === 'paused';
      this.changed();
    }
  }
}

module.exports = { Player };
