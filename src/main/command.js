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

module.exports = { parseCommand, parseRequest };
