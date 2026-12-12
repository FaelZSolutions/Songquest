'use strict';
/* global YT */
const $ = (id) => document.getElementById(id);
const form = $('settings');
let spotifyConnected = false;
let formLoaded = false;

function el(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text; // chat text is untrusted: never use innerHTML
  return node;
}

const describe = (s) => `${s.title}${s.artist ? ` · ${s.artist}` : ''} (${s.requester}, ${s.provider})`;

function fillForm(settings) {
  for (const field of form.elements) {
    if (!field.name) continue;
    if (field.type === 'checkbox') field.checked = settings[field.name];
    else field.value = settings[field.name];
  }
  $('channel').value = settings.channel;
}

function render(state) {
  if (!formLoaded) { fillForm(state.settings); formLoaded = true; }
  spotifyConnected = state.spotifyConnected;
  $('spotify').textContent = spotifyConnected ? 'Disconnect Spotify' : 'Connect Spotify';
  $('redirect').textContent = state.redirectUri;
  $('status').textContent = state.twitchStatus;
  $('now').textContent = state.current ? `${state.paused ? '⏸ ' : ''}${describe(state.current)}` : 'Nothing yet';
  $('queue').replaceChildren(...state.queue.map((song) => {
    const li = el('li', describe(song));
    const remove = el('button', '✕');
    remove.className = 'small';
    remove.onclick = () => window.api.remove(song.id);
    li.append(remove);
    return li;
  }));
  $('logs').replaceChildren(...state.logs.map((l) => el('li', `${l.time}  ${l.text}`)));
}

const save = () => {
  const patch = {};
  for (const field of form.elements) {
    if (field.name) patch[field.name] = field.type === 'checkbox' ? field.checked : field.value;
  }
  return window.api.save(patch);
};

$('twitch').onsubmit = (e) => { e.preventDefault(); window.api.twitchConnect($('channel').value); };
$('add').onsubmit = (e) => { e.preventDefault(); window.api.add($('song').value); $('song').value = ''; };
form.onsubmit = (e) => { e.preventDefault(); save(); };
$('spotify').onclick = async () => {
  if (spotifyConnected) return window.api.spotifyDisconnect();
  await save();
  window.api.spotifyConnect();
};
$('toggle').onclick = () => window.api.toggle();
$('skip').onclick = () => window.api.skip();
$('clear').onclick = () => window.api.clear();

// --- YouTube player ---
let yt = null;
let ytReady = false;
let song = null; // { id, key }

const report = (type, extra) => song && window.api.youtubeEvent({ id: song.id, type, ...extra });

window.onYouTubeIframeAPIReady = () => {
  yt = new YT.Player('yt', {
    playerVars: { autoplay: 1, rel: 0, origin: location.origin },
    events: {
      onReady: () => { ytReady = true; if (song) yt.loadVideoById(song.key); },
      onStateChange: ({ data }) => {
        // Ignore late events from the previous video.
        if (!song || yt.getVideoData().video_id !== song.key) return;
        if (data === YT.PlayerState.ENDED) report('ended');
        if (data === YT.PlayerState.PAUSED) report('paused');
        if (data === YT.PlayerState.PLAYING) {
          report('playing');
          report('duration', { durationMs: yt.getDuration() * 1000 });
        }
      },
      onError: ({ data }) => report('error', { code: data }),
    },
  });
};

window.api.onYouTube((cmd) => {
  if (cmd.action === 'load') { song = cmd; if (ytReady) yt.loadVideoById(cmd.key); return; }
  if (cmd.action === 'stop') song = null;
  if (!ytReady) return;
  if (cmd.action === 'stop') yt.stopVideo();
  if (cmd.action === 'pause') yt.pauseVideo();
  if (cmd.action === 'resume') yt.playVideo();
});

window.api.onState(render);
window.api.getState().then(render);

const script = document.createElement('script');
script.src = 'https://www.youtube.com/iframe_api';
document.head.append(script);
