# Songquest

A macOS and Windows app. Viewers type `!ssr <song name or link>` in Twitch chat and
the song is queued and played through YouTube (inside the app) or Spotify.

## Download

**[Download the latest release](https://github.com/FaelZSolutions/Songquest/releases/latest)**

| Your computer | Get this file |
|---|---|
| Mac with Apple Silicon (M1 or newer) | `Songquest-…-arm64.dmg` |
| Windows, 64-bit | `Songquest-…-win.zip` |

**Mac:** open the `.dmg` and drag Songquest to Applications. The app is not notarized by Apple, so the first
time macOS will refuse to open it: go to System Settings → Privacy & Security, scroll down and press
**Open Anyway**. If that does not help, run `xattr -dr com.apple.quarantine /Applications/Songquest.app` in Terminal.

**Windows:** unzip the file anywhere and run `Songquest.exe`. If Windows says it protected your PC,
press **More info**, then **Run anyway**. The Windows build has not been tested on a Windows PC yet.

Intel Macs are not covered by the download; build it yourself with the steps below.

## Run it

    npm install
    npm start

## Set up

**Twitch:** open **Settings** and press **Log in with Twitch**. The app then watches your channel.
To only read chat, or to watch another channel (for a bot account), enter it under **Channel to watch**.

All other options are under **Settings** (the gear button, or Cmd/Ctrl + `,`).

**Chat replies** (optional): the app can answer a request with the song it queued.

Press **Log in with Twitch** in Settings, then **Authorize** in the browser window that opens.

**For whoever builds the app (once):** register an application in the
[Twitch developer console](https://dev.twitch.tv/console/apps) with **Client Type: Public** and OAuth
Redirect URL `http://localhost`, and put its Client ID in `src/main/config.js`. If that is left empty,
Settings asks each user for their own Client ID instead.

Replies are sent from the account you log in with. Log in with a separate bot account if
you don't want them under your own name. Twitch ends the login after 30 days without use.

**Spotify** (the default for song names; needs Premium). The same steps are in Settings under
**How to get a Spotify Client ID**:

1. In the [Spotify developer dashboard](https://developer.spotify.com/dashboard), create an app and select **Web API**.
2. Add the redirect URI `http://127.0.0.1:8898/callback`.
3. Paste the app's Client ID into Settings and press **Connect Spotify**.
4. Keep the Spotify app open while streaming.

Spotify requests take over whatever Spotify is currently playing.
Turn off Autoplay in Spotify to avoid a moment of other music between songs.

**YouTube:** YouTube links work with no setup. To search by song name:

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project.
2. Enable **YouTube Data API v3**.
3. Create an API key and paste it into Settings, then Save.

Google's default free quota allows only about 100 searches a day.

**Claude** (optional, billed to your Anthropic account):

Claude turns loose requests ("that song from Shrek", misspellings, lyrics) into a proper search,
then picks the best of up to five results, avoiding covers and hour-long loops.

1. Sign in with `ant auth login`, or create an API key in the [Claude Console](https://platform.claude.com/) and paste it into Settings.
2. In Settings, tick **Enable AI search (Claude)**, choose a model, and Save. It is off by default.
   Haiku 5.5 is the default and recommended; Sonnet 5.5 is more capable and costs more.

Each song-name request makes two Claude calls; links skip Claude. If Claude is unreachable,
the app uses plain search. Only the request text and result titles are sent, not viewer names.

## Chat commands

| Command | Who | Does |
|---|---|---|
| `!ssr <name or link>` | As set in Settings | Queues a song |
| `!skip` | Mods and broadcaster | Skips the current song |

Both words can be renamed in Settings (type them without the `!`).

If a song name isn't found on the service you chose (or, with AI search on, nothing there matches well),
Songquest tries the other one, provided it is set up. Links always use their own service.

When logged in, the app replies `@viewer added "Song" to the queue (#2)`. Refused requests
are not announced; they show in the Activity list.

Requests never cut off a song you are playing in Spotify. A request waits for the current Spotify song to end.
A Spotify request is added to Spotify's own queue, so Spotify returns to your playlist afterwards. A YouTube
request pauses Spotify as the song ends, and Spotify resumes when the request finishes.
If Spotify isn't playing, the request starts straight away. **Skip** plays the next request immediately.

Requests made at the same time all queue, in the order they were sent, and play one at a time.
Each viewer is limited by **Songs per viewer** (2) and **Cooldown** (30 seconds).

## Build installers

    npm run dist:mac
    npm run dist:win

Output goes to `dist/`. The builds are not notarized or publisher-signed, so macOS and Windows will warn on first open.

Build the Windows installer on Windows. On an Apple Silicon Mac it needs Rosetta; without it,
`npx electron-builder --win zip --x64` makes a zip you can unpack and run.
The Mac build matches the CPU of the Mac that builds it (add `--x64` for Intel Macs).
