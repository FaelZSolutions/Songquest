'use strict';

const API = 'https://www.googleapis.com/youtube/v3';

/** ISO 8601 duration ("PT3M25S") to milliseconds. */
function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso || '');
  if (!m) return 0;
  const [d, h, min, s] = m.slice(1).map((v) => Number(v || 0));
  return (((d * 24 + h) * 60 + min) * 60 + s) * 1000;
}

const ENTITIES = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>' };
const decode = (s) => s.replace(/&(amp|quot|#39|lt|gt);/g, (e) => ENTITIES[e]);

class YouTube {
  constructor(getKey) {
    this.getKey = getKey;
    this.cache = new Map(); // repeat searches would waste daily quota
  }

  async api(path, params) {
    const res = await fetch(`${API}/${path}?${new URLSearchParams({ ...params, key: this.getKey() })}`, {
      signal: AbortSignal.timeout(10000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reason = body.error?.errors?.[0]?.reason;
      if (reason === 'quotaExceeded') throw new Error('YouTube daily search quota is used up (links still work)');
      throw new Error(`YouTube: ${body.error?.message || res.status}`);
    }
    return body;
  }

  async resolve({ id, query }) {
    if (id) return this.byId(id);
    if (!this.getKey()) throw new Error('Add a YouTube API key in Settings to search by name (links work without one)');
    const cacheKey = query.toLowerCase();
    if (!this.cache.has(cacheKey)) {
      const body = await this.api('search', {
        part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: '1', q: query,
      });
      const found = body.items?.[0]?.id?.videoId;
      if (!found) throw new Error(`nothing found on YouTube for "${query}"`);
      this.cache.set(cacheKey, found);
    }
    return this.byId(this.cache.get(cacheKey));
  }

  async byId(id) {
    const track = { provider: 'youtube', key: id, title: `YouTube video ${id}`, artist: '', durationMs: 0 };
    if (!this.getKey()) {
      // No key: oEmbed gives the title. Length is unknown until the player loads it.
      const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://youtu.be/${id}`)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error('that video is unavailable or cannot be embedded');
      const body = await res.json();
      return { ...track, title: body.title, artist: body.author_name };
    }
    const body = await this.api('videos', { part: 'snippet,contentDetails,status', id });
    const video = body.items?.[0];
    if (!video || !video.status.embeddable) throw new Error('that video is unavailable or cannot be embedded');
    if (video.snippet.liveBroadcastContent !== 'none') throw new Error('live streams cannot be requested');
    return {
      ...track,
      title: decode(video.snippet.title),
      artist: decode(video.snippet.channelTitle),
      durationMs: parseDuration(video.contentDetails.duration),
    };
  }
}

module.exports = { YouTube, parseDuration };
