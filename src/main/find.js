'use strict';
const { NotFound } = require('./errors');

/** Finds a track on one source. With `claude`, picks the best of several results. */
async function findIn(source, { query, wanted, claude, allowed, note }) {
  if (!claude) return source.resolve({ query });

  let found = await source.search(wanted);
  if (!found.length && wanted !== query) found = await source.search(query);
  if (!found.length) throw new NotFound(`nothing found on ${source.name} for "${query}"`);

  // Offer only songs the queue would accept; if none would, let the queue say why.
  const usable = found.filter(allowed);
  const pool = usable.length ? usable : found;
  let best;
  try {
    best = await claude.pick(query, pool);
  } catch (err) {
    note(`Claude unavailable, taking the top result: ${err.message}`);
    return pool[0];
  }
  if (best === -1) throw new NotFound(`no good match on ${source.name} for "${query}"`);
  return pool[best];
}

/**
 * Finds the track for a song-name request, trying each source in turn: the next one is
 * used when a source has nothing, or (with `claude`) nothing that matches. Other errors, such as
 * a quota or network failure, are reported as they are.
 * Claude failing never blocks a request: it falls back to plain search.
 */
async function findTrack({ sources, query, claude, allowed, note }) {
  let wanted = query;
  if (claude) {
    try {
      wanted = await claude.interpret(query);
      if (wanted.toLowerCase() !== query.toLowerCase()) note(`Claude read "${query}" as "${wanted}"`);
    } catch (err) {
      note(`Claude unavailable, using plain search: ${err.message}`);
      claude = null;
    }
  }

  let firstError;
  for (const [i, source] of sources.entries()) {
    try {
      return await findIn(source, { query, wanted, claude, allowed, note });
    } catch (err) {
      if (!(err instanceof NotFound)) throw err; // a broken service is not a reason to switch
      firstError ||= err;
      if (sources[i + 1]) note(`${err.message}. Trying ${sources[i + 1].name}`);
    }
  }
  throw firstError;
}

module.exports = { findTrack };
