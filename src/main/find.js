'use strict';

/**
 * Finds the track for a song-name request. With `claude`, the request is interpreted
 * first and the best of several results is chosen. Claude failing never blocks a request.
 */
async function findTrack({ source, query, claude, allowed, note }) {
  if (!claude) return source.resolve({ query });

  let wanted;
  try {
    wanted = await claude.interpret(query);
  } catch (err) {
    note(`Claude unavailable, using plain search: ${err.message}`);
    return source.resolve({ query });
  }
  if (wanted.toLowerCase() !== query.toLowerCase()) note(`Claude read "${query}" as "${wanted}"`);

  let found = await source.search(wanted);
  if (!found.length && wanted !== query) found = await source.search(query);
  if (!found.length) throw new Error(`nothing found for "${query}"`);

  // Offer only songs the queue would accept; if none would, let the queue say why.
  const usable = found.filter(allowed);
  const pool = usable.length ? usable : found;
  try {
    const best = await claude.pick(query, pool);
    if (best === -1) {
      const miss = new Error(`no good match for "${query}"`);
      miss.noMatch = true;
      throw miss;
    }
    return pool[best];
  } catch (err) {
    if (err.noMatch) throw err;
    note(`Claude unavailable, taking the top result: ${err.message}`);
    return pool[0];
  }
}

module.exports = { findTrack };
