'use strict';
/* global YT */
const $ = (id) => document.getElementById(id);
const form = $('settings');
let spotifyConnected = false;
let current = null; // latest state from the app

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
  showAi();
}

// The AI fields only matter once AI search is ticked.
function showAi() {
  $('ai').hidden = !form.elements.useClaude.checked;
}

function render(state) {
  // Logging in can fill in the channel while Settings is open.
  if (current && current.settings.channel !== state.settings.channel) form.elements.channel.value = state.settings.channel;
  current = state;
  $('client-id').hidden = state.builtInTwitch;
  $('twitch-login').textContent = state.twitchLoggedIn ? 'Log out of Twitch' : 'Log in with Twitch';
  $('account').textContent = state.loginCode
    ? `Approve the login in your browser. Code: ${state.loginCode} (twitch.tv/activate)`
    : state.twitchLoggedIn ? `Logged in${state.twitchLogin ? ` as ${state.twitchLogin}` : ''}` : 'Log in to watch your chat and reply in it.';
  spotifyConnected = state.spotifyConnected;
  if (state.loginCode) $('twitch-login').textContent = 'Cancel login';
  $('spotify').textContent = spotifyConnected ? 'Disconnect Spotify' : 'Connect Spotify';
  $('redirect').textContent = state.redirectUri;
  $('status').textContent = state.twitchStatus;
  $('now').textContent = state.current ? `${state.paused ? '⏸ ' : ''}${describe(state.current)}`
    : state.waiting ? `Next request plays after "${state.waiting}"` : 'Nothing yet';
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

$('add').onsubmit = (e) => { e.preventDefault(); window.api.add($('song').value); $('song').value = ''; };
// Opening refills the form, so Cancel or Escape really discards edits.
const openSettings = () => {
  if ($('dialog').open || !current) return;
  fillForm(current.settings);
  $('dialog').showModal();
};
$('open-settings').onclick = openSettings;
window.api.onOpenSettings(openSettings);
$('cancel').onclick = () => $('dialog').close();
form.onsubmit = async (e) => { e.preventDefault(); await save(); $('dialog').close(); };
$('twitch-login').onclick = async () => {
  if (current.twitchLoggedIn || current.loginCode) return window.api.twitchLogout();
  await save();
  window.api.twitchLogin();
};
form.elements.useClaude.onchange = showAi;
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
