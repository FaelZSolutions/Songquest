'use strict';

const ROLE_CHECK = {
  everyone: () => true,
  subs: (u) => u.sub || u.vip || u.mod,
  vips: (u) => u.vip || u.mod,
  mods: (u) => u.mod,
};

/** Holds the request queue and enforces the streamer's limits. */
class SongQueue {
  constructor(getSettings, now = Date.now) {
    this.getSettings = getSettings;
    this.now = now;
    this.items = [];
    this.current = null;
    this.lastRequest = new Map();
    this.nextId = 1;
  }

  /** Checks that can be made before looking the song up. Returns a reason or null. */
  checkUser(user) {
    const s = this.getSettings();
    if (!(ROLE_CHECK[s.whoCanRequest] || ROLE_CHECK.everyone)(user)) return `requests are limited to ${s.whoCanRequest}`;
    if (this.items.length >= s.maxQueue) return 'the queue is full';
    if (user.broadcaster) return null;
    const mine = this.items.filter((i) => i.login === user.login).length;
    if (mine >= s.maxPerUser) return `you already have ${mine} song(s) queued`;
    const wait = (this.lastRequest.get(user.login) || 0) + s.cooldownSec * 1000 - this.now();
    if (wait > 0) return `wait ${Math.ceil(wait / 1000)}s before requesting again`;
    return null;
  }

  /** Reserves the cooldown so a burst of messages cannot slip past it. */
  touch(user) {
    this.lastRequest.set(user.login, this.now());
  }

  add(track, user) {
    const reason = this.checkSong(track, user);
    if (reason) return { error: reason };
    const item = { ...track, id: this.nextId++, login: user.login, requester: user.name };
    this.items.push(item);
    return { item };
  }

  checkSong(track, user) {
    const s = this.getSettings();
    const max = s.maxMinutes * 60000;
    if (!user.broadcaster && track.durationMs > max) return `songs must be under ${s.maxMinutes} minutes`;
    const same = (i) => i && i.provider === track.provider && i.key === track.key;
    if (same(this.current) || this.items.some(same)) return 'that song is already queued';
    // Lookups run concurrently, so the queue may have filled since checkUser.
    if (this.items.length >= s.maxQueue) return 'the queue is full';
    if (!user.broadcaster && this.items.filter((i) => i.login === user.login).length >= s.maxPerUser) {
      return 'you have reached your queue limit';
    }
    return null;
  }

  /** Makes a queued request (the first by default) the current one. */
  advance(item = this.items[0] || null) {
    this.items = this.items.filter((i) => i !== item);
    this.current = item;
    return item;
  }

  remove(id) {
    this.items = this.items.filter((i) => i.id !== id);
  }

  /** Empties the queue, except for a request that can no longer be taken back. */
  clear(keep) {
    this.items = this.items.filter((i) => i === keep);
  }
}

module.exports = { SongQueue };
