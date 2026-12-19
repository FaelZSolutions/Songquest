'use strict';

const { NotFound } = require('./errors');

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

const playable = (v) => !!v && v.status.embeddable && v.snippet.liveBroadcastContent === 'none';

const toTrack = (video) => ({
  provider: 'youtube',
  key: video.id,
  title: decode(video.snippet.title),
  artist: decode(video.snippet.channelTitle),
  durationMs: parseDuration(video.contentDetails.duration),
});

class YouTube {
  constructor(getKey) {
    this.getKey = getKey;
    this.cache = new Map(); // repeat searches would waste daily quota
  }

  get name() { return 'YouTube'; }

  get ready() { return !!this.getKey(); }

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
    const [track] = await this.search(query);
    if (!track) throw new NotFound(`nothing found on YouTube for "${query}"`);
    return track;
  }

  /** Playable videos for a song name, best first. */
  async search(query) {
    if (!this.getKey()) throw new Error('Add a YouTube API key in Settings to search by name (links work without one)');
    const cacheKey = query.toLowerCase();
    if (!this.cache.has(cacheKey)) {
      const body = await this.api('search', {
        part: 'snippet', type: 'video', videoEmbeddable: 'true', maxResults: '5', q: query,
      });
      const ids = (body.items || []).map((i) => i.id.videoId).filter(Boolean);
      if (!ids.length) return [];
      this.cache.set(cacheKey, ids);
    }
    const ids = this.cache.get(cacheKey);
    const videos = await this.videos(ids.join(','));
    return ids.map((id) => videos.find((v) => v.id === id)).filter(playable).map(toTrack);
  }

  async videos(id) {
    return (await this.api('videos', { part: 'snippet,contentDetails,status', id })).items || [];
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
    const [video] = await this.videos(id);
    if (video && video.snippet.liveBroadcastContent !== 'none') throw new Error('live streams cannot be requested');
    if (!playable(video)) throw new Error('that video is unavailable or cannot be embedded');
    return toTrack(video);
  }
}

module.exports = { YouTube, parseDuration };
