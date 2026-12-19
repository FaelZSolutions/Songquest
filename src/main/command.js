'use strict';

/** Parses "!cmd rest of line". Returns { name, arg } or null. */
function parseCommand(text) {
  // Some chat clients append an invisible tag character to repeated messages.
  const clean = String(text).replace(/[\u{E0000}-\u{E007F}]/gu, '').trim();
  const m = /^!(\S+)(?:\s+(.*))?$/s.exec(clean);
  return m ? { name: m[1].toLowerCase(), arg: (m[2] || '').trim() } : null;
}

/** Works out whether a request is a YouTube link, a Spotify link or a search. */
function parseRequest(arg) {
  const spotify = /(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/|spotify:track:)([A-Za-z0-9]{22})/i.exec(arg);
  if (spotify) return { provider: 'spotify', id: spotify[1] };
  const youtube = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:\S*&)?v=|shorts\/|live\/))([\w-]{11})/i.exec(arg);
  if (youtube) return { provider: 'youtube', id: youtube[1] };
  return { provider: null, query: arg.slice(0, 150) };
}

const WORD = /^[\p{L}\p{N}_]{1,25}$/u;

/** "!Play " becomes "play"; anything that is not a single word becomes the fallback. */
function cleanCommand(value, fallback) {
  const word = String(value).trim().replace(/^!+/, '').toLowerCase();
  return WORD.test(word) ? word : fallback;
}

/** The two commands must differ, or a mod's skip would be read as a song request. */
function separateCommands(values, defaults) {
  if (values.skipCommand !== values.requestCommand) return;
  values.skipCommand = defaults.skipCommand;
  if (values.skipCommand === values.requestCommand) values.requestCommand = defaults.requestCommand;
}

/**
 * Decides what a chat message asks for: { type: 'request', arg }, { type: 'skip' } or null.
 * Only mods (and the broadcaster) can skip.
 */
function route(msg, names) {
  const command = parseCommand(msg.text);
  if (!command) return null;
  if (command.name === names.request) return { type: 'request', arg: command.arg };
  if (command.name === names.skip && msg.mod) return { type: 'skip' };
  return null;
}

module.exports = { parseCommand, parseRequest, route, cleanCommand, separateCommands };
