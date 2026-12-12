'use strict';

const ID = 'https://id.twitch.tv/oauth2';
const SCOPES = 'chat:read chat:edit';

/**
 * Twitch login using the device code flow: no client secret, the user approves in a browser.
 * store: { getClientId(), getRefreshToken(), setRefreshToken(t) }
 */
class TwitchAuth {
  constructor(store, { fetchFn = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    Object.assign(this, { store, fetchFn, sleep });
    this.access = null;
    this.login = '';
    this.attempt = 0;
  }

  get loggedIn() {
    return !!this.store.getRefreshToken();
  }

  async post(path, form) {
    const res = await this.fetchFn(`${ID}/${path}`, {
      method: 'POST', body: new URLSearchParams(form), signal: AbortSignal.timeout(10000),
    });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
  }

  /** Returns the code to show, and a promise that resolves once the user approves it. */
  async startLogin() {
    const clientId = this.store.getClientId();
    if (!clientId) throw new Error('Enter your Twitch Client ID first');
    const attempt = ++this.attempt;
    const { ok, body } = await this.post('device', { client_id: clientId, scopes: SCOPES });
    if (!ok) throw new Error(`Twitch login failed: ${body.message || 'check the Client ID'}`);
    return { userCode: body.user_code, url: body.verification_uri, done: this.poll(clientId, body, attempt) };
  }

  async poll(clientId, device, attempt) {
    const until = Date.now() + device.expires_in * 1000;
    while (Date.now() < until) {
      await this.sleep((device.interval || 5) * 1000);
      if (attempt !== this.attempt) return false; // cancelled or restarted
      const { ok, body } = await this.post('token', {
        client_id: clientId,
        scopes: SCOPES,
        device_code: device.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      if (attempt !== this.attempt) return false;
      if (ok) {
        this.keep(body);
        return true;
      }
      if (body.message !== 'authorization_pending') throw new Error(`Twitch login failed: ${body.message}`);
    }
    throw new Error('Twitch login code expired, try again');
  }

  keep(body) {
    this.access = body.access_token;
    this.store.setRefreshToken(body.refresh_token); // one use only, so save immediately
  }

  logout() {
    this.attempt++;
    this.access = null;
    this.login = '';
    this.store.setRefreshToken('');
  }

  /** { login, token } for chat, or null when not logged in. Callers share one refresh. */
  credentials() {
    this.pending ||= this.check().finally(() => { this.pending = null; });
    return this.pending;
  }

  async check() {
    if (!this.loggedIn) return null;
    if (this.access) {
      const res = await this.fetchFn(`${ID}/validate`, {
        headers: { Authorization: `OAuth ${this.access}` }, signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        this.login = (await res.json()).login;
        return { login: this.login, token: this.access };
      }
      if (res.status !== 401) throw new Error(`Twitch is unavailable (${res.status})`);
      this.access = null;
    }
    const { ok, status, body } = await this.post('token', {
      grant_type: 'refresh_token',
      refresh_token: this.store.getRefreshToken(),
      client_id: this.store.getClientId(),
    });
    if (!ok) {
      if (status !== 400 && status !== 401) throw new Error(`Twitch is unavailable (${status})`);
      this.logout();
      throw new Error('Twitch login expired, log in again in Settings');
    }
    this.keep(body);
    return this.check();
  }
}

module.exports = { TwitchAuth };
