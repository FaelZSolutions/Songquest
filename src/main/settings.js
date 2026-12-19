'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { MODELS } = require('./claude');
const { cleanCommand, separateCommands } = require('./command');

const DEFAULTS = {
  channel: '',
  provider: 'spotify',
  requestCommand: 'ssr',
  skipCommand: 'skip',
  whoCanRequest: 'everyone',
  maxPerUser: 2,
  maxQueue: 50,
  maxMinutes: 8,
  cooldownSec: 30,
  allowExplicit: true,
  spotifyClientId: '',
  youtubeApiKey: '',
  spotifyRefreshToken: '',
  twitchClientId: '',
  twitchRefreshToken: '',
  chatReplies: true,
  useClaude: false,
  claudeModel: MODELS[0],
  anthropicApiKey: '',
};
const SECRETS = ['youtubeApiKey', 'spotifyRefreshToken', 'anthropicApiKey', 'twitchRefreshToken'];
const NUMBERS = { maxPerUser: [1, 50], maxQueue: [1, 500], maxMinutes: [1, 600], cooldownSec: [0, 3600] };

/** Settings stored in the app's user-data folder; secrets are encrypted by the OS keychain. */
class Settings {
  constructor() {
    this.file = path.join(app.getPath('userData'), 'settings.json');
    this.values = { ...DEFAULTS };
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first run */ }
    for (const key of Object.keys(DEFAULTS)) {
      if (!(key in saved)) continue;
      if (!SECRETS.includes(key)) this.values[key] = saved[key];
      else if (saved[key] && safeStorage.isEncryptionAvailable()) {
        try { this.values[key] = safeStorage.decryptString(Buffer.from(saved[key], 'base64')); } catch { /* re-enter */ }
      }
    }
    // A model saved by an older version may no longer be offered.
    if (!MODELS.includes(this.values.claudeModel)) this.values.claudeModel = DEFAULTS.claudeModel;
  }

  update(patch) {
    for (const [key, value] of Object.entries(patch)) {
      if (!(key in DEFAULTS)) continue;
      if (key in NUMBERS) {
        const [min, max] = NUMBERS[key];
        const n = Math.round(Number(value));
        this.values[key] = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : DEFAULTS[key];
      } else if (key.endsWith('Command')) {
        this.values[key] = cleanCommand(value, DEFAULTS[key]);
      } else if (typeof DEFAULTS[key] === 'boolean') this.values[key] = !!value;
      else this.values[key] = String(value).trim();
    }
    separateCommands(this.values, DEFAULTS);
    const out = { ...this.values };
    for (const key of SECRETS) {
      out[key] = out[key] && safeStorage.isEncryptionAvailable()
        ? safeStorage.encryptString(out[key]).toString('base64')
        : '';
    }
    fs.writeFileSync(this.file, JSON.stringify(out, null, 2), { mode: 0o600 });
  }
}

module.exports = { Settings };
