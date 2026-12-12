# Twitch Song Request

A macOS and Windows app. Viewers type `!ssr <song name or link>` in Twitch chat and
the song is queued and played through YouTube (inside the app) or Spotify.

## Run it

    npm install
    npm start

## Set up

**Twitch:** type your channel name and press Connect. No login or key is needed.

**YouTube:** YouTube links work with no setup. To search by song name:

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project.
2. Enable **YouTube Data API v3**.
3. Create an API key and paste it into Settings, then Save.

Google's default free quota allows only about 100 searches a day.

**Spotify** (needs Premium):

1. In the [Spotify developer dashboard](https://developer.spotify.com/dashboard), create an app and select **Web API**.
2. Add the redirect URI `http://127.0.0.1:8898/callback`.
3. Paste the app's Client ID into Settings and press **Connect Spotify**.
4. Keep the Spotify app open while streaming.

Spotify requests take over whatever Spotify is currently playing.
Turn off Autoplay in Spotify to avoid a moment of other music between songs.

## Chat commands

| Command | Who | Does |
|---|---|---|
| `!ssr <name or link>` | As set in Settings | Queues a song |
| `!skip` | Mods and broadcaster | Skips the current song |

The app only reads chat. It does not post replies; results show in its Activity list.

## Build installers

    npm run dist:mac
    npm run dist:win

Output goes to `dist/`. The builds are not notarized or publisher-signed, so macOS and Windows will warn on first open.

Build the Windows installer on Windows. On an Apple Silicon Mac it needs Rosetta; without it,
`npx electron-builder --win zip --x64` makes a zip you can unpack and run.
The Mac build matches the CPU of the Mac that builds it (add `--x64` for Intel Macs).
