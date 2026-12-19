'use strict';
const crypto = require('node:crypto');
const { NotFound } = require('./errors');

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const SCOPES = 'user-read-playback-state user-modify-playback-state';

/** Decides what the player state means for the song we started. */
function judgePlayback(state, key, seen) {
  const item = state?.item;
  const ours = !!item && (item.id === key || item.linked_from?.id === key);
  if (!ours) return { seen, finished: seen };
  if (state.is_playing) {
    const left = item.duration_ms - state.progress_ms;
    return { seen: true, finished: false, endsInMs: left };
  }
  // Paused part-way means the streamer paused it; back at zero means it ended.
  return { seen, finished: seen && state.progress_ms === 0 };
}

const toTrack = (track) => ({
  provider: 'spotify',
  key: track.id,
  title: track.name,
  artist: track.artists.map((a) => a.name).join(', '),
  durationMs: track.duration_ms,
  explicit: track.explicit,
});

class Spotify {
  /** store: { getClientId(), getRefreshToken(), setRefreshToken(t) } */
  constructor(store, redirectUri) {
    this.store = store;
    this.redirectUri = redirectUri;
    this.access = null;
  }

  get name() { return 'Spotify'; }

  get ready() { return this.connected; }

  get connected() {
    return !!this.store.getRefreshToken();
  }

  authUrl() {
    const clientId = this.store.getClientId();
    if (!clientId) throw new Error('Enter your Spotify Client ID first');
    this.verifier = crypto.randomBytes(64).toString('base64url');
    this.oauthState = crypto.randomBytes(16).toString('hex');
    return `${ACCOUNTS}/authorize?${new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: this.redirectUri,
      scope: SCOPES,
      state: this.oauthState,
      code_challenge_method: 'S256',
      code_challenge: crypto.createHash('sha256').update(this.verifier).digest('base64url'),
    })}`;
  }

  async finishAuth(params) {
    if (!this.oauthState || params.get('state') !== this.oauthState) throw new Error('Login expired, try Connect again');
    this.oauthState = null;
    const code = params.get('code');
    if (!code) throw new Error(`Spotify refused: ${params.get('error')}`);
    await this.token({
      grant_type: 'authorization_code', code, redirect_uri: this.redirectUri, code_verifier: this.verifier,
    });
  }

  async token(form) {
    const res = await fetch(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      body: new URLSearchParams({ ...form, client_id: this.store.getClientId() }),
      signal: AbortSignal.timeout(10000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (body.error === 'invalid_grant') this.disconnect();
      throw new Error(`Spotify login failed: ${body.error_description || res.status}. Connect again in Settings.`);
    }
    this.access = { value: body.access_token, expires: Date.now() + (body.expires_in - 60) * 1000 };
    if (body.refresh_token) this.store.setRefreshToken(body.refresh_token);
  }

  disconnect() {
    this.access = null;
    this.store.setRefreshToken('');
  }

  async request(method, path, body, retried = false) {
    if (!this.connected) throw new Error('Connect Spotify in Settings first');
    if (!this.access || Date.now() > this.access.expires) {
      await this.token({ grant_type: 'refresh_token', refresh_token: this.store.getRefreshToken() });
    }
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.access.value}`,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 401 && !retried) {
      this.access = null;
      return this.request(method, path, body, true);
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* some player calls return plain text */ }
    if (!res.ok) {
      const err = new Error(
        res.status === 429 ? 'Spotify rate limit hit, try again shortly'
          : `Spotify: ${data?.error?.message || res.status}`,
      );
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async resolve({ id, query }) {
    if (id) return toTrack(await this.request('GET', `/tracks/${id}`));
    const [track] = await this.search(query);
    if (!track) throw new NotFound(`nothing found on Spotify for "${query}"`);
    return track;
  }

  async search(query) {
    const params = new URLSearchParams({ type: 'track', limit: '5', q: query });
    const body = await this.request('GET', `/search?${params}`);
    return body.tracks.items.filter(Boolean).map(toTrack);
  }

  async play(key) {
    const body = { uris: [`spotify:track:${key}`] };
    try {
      await this.request('PUT', '/me/player/play', body);
    } catch (err) {
      if (err.status !== 404) throw err;
      // No active device: wake the first one Spotify knows about.
      const { devices } = await this.request('GET', '/me/player/devices');
      const device = devices.find((d) => d.type === 'Computer' && !d.is_restricted)
        || devices.find((d) => !d.is_restricted);
      if (!device) throw new Error('Open the Spotify app on this computer, then press Play');
      await this.request('PUT', `/me/player/play?device_id=${encodeURIComponent(device.id)}`, body);
    }
  }

  state() { return this.request('GET', '/me/player'); }
  enqueue(key) { return this.request('POST', `/me/player/queue?${new URLSearchParams({ uri: `spotify:track:${key}` })}`); }
  skip() { return this.request('POST', '/me/player/next'); }
  pause() { return this.request('PUT', '/me/player/pause'); }
  resume() { return this.request('PUT', '/me/player/play'); }
}

module.exports = { Spotify, judgePlayback };
