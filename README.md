# Setlist

Setlist is a keyboard-driven browser app for sorting tracks into playlists while you listen. Browse your Spotify
library, play a playlist, and use the number keys to copy or move the playing track into one of your favourite
playlists. It also shows tempo, key and mood for each track, so it suits DJs and anyone building sets.

## Using Setlist

### What you need

- A **Spotify Premium** account. Spotify only allows playback in third-party players for Premium users.
- A desktop browser that supports Spotify's Web Playback SDK (a recent Chrome, Edge, Firefox or Safari).
- An internet connection. If you're offline, Setlist shows a notice and reconnects when you're back.

### Signing in

On first visit you're sent to Spotify to approve access. Setlist asks to read your playlists, edit them
(for copy and move), and play audio in the browser. You're then returned to Setlist, which loads your playlists.
Your sign-in is kept in the browser, so you don't need to repeat it.

### Installing as an app

Setlist can be added to a home screen or desktop, where it opens in its own window without browser bars. In
Chrome or Edge, use the install button in the address bar or the menu's **Install** item. In Safari on iOS, use
Share, then **Add to Home Screen**. It still needs a connection and your Spotify sign-in, as in the browser.

### The screen

- **Favourites** (top left) are the playlists you can send tracks to. They're numbered 1, 2, 3 and so on.
- **Library** (below) lists all your playlists. Type in **Search playlists** to filter them.
- **The playlist view** (centre) shows the selected playlist and its tracks.
- **The player bar** (bottom) has previous, play/pause and next, plus a seek bar for the current track.

Click any playlist to view it. Click a track to play it. The **▶** button at the top of a playlist plays it from the
first track. Playback continues through the playlist in the order shown, so sorting a playlist also sets its play
order.

### Favourites

Click **edit** in the Favourites header. In this mode you can:

- click **+** on a library playlist to add it to your favourites;
- click **−** on a favourite to remove it;
- drag a favourite by its **⠿** handle to reorder it.

A favourite's position decides its number key, so the first favourite is `1`, the second is `2`, and so on, up to
nine. Click **done** when finished. Your favourites are saved straight away.

### Sorting and track details

Click a column heading to sort by it. Clicking again reverses the order, and a third click returns to the original
order. The columns are:

| Column | Meaning |
| --- | --- |
| Title, Album | Track and album names |
| BPM | Tempo |
| Key | Musical key in Camelot notation (for example 8A), coloured so compatible keys look alike |
| Energy / valence | Two bars: energy (how intense) and valence (how positive). Sorting by this orders tracks from the lowest to the highest "mood" |
| Duration | Track length |

BPM, key, energy and valence load in the background. Tracks on screen are fetched first, so they may fill in a
moment after you open a playlist.

### Keyboard shortcuts

Shortcuts don't fire while you're typing in a text box such as the playlist search.

| Key | Action |
| --- | --- |
| `Space` | Play or pause |
| `↑` / `↓` | Previous or next track |
| `←` / `→` | Rewind or fast-forward by 20% of the track |
| `Shift` + `←` / `→` | Rewind or fast-forward by 10 seconds |
| `1`–`9` | **Move** the playing track to that favourite |
| `Shift` + `1`–`9` | **Copy** the playing track to that favourite |
| `Delete` | **Delete** the playing track from the playlist it is playing from |
| `Ctrl` + `Z` (`⌘ Z` on Mac) | Undo the last copy, move or delete |

### Copying and moving tracks

While a track plays, press a number key to send it to that favourite playlist:

- **Move** (`1`–`9`) adds the track to the end of the favourite (or at its place, if the favourite is
  [emotionified](#emotionify)), then removes it from the playlist it is playing
  from. The track is always added first, so a failed step can never lose it.
- **Copy** (`Shift` + `1`–`9`) adds it to the favourite and leaves it where it is.
- **Delete** (`Delete`) removes the track from the playlist it is playing from.
- After a move or delete, playback goes on to the next track, or stops at the end of the playlist.
- A short message confirms each action. If the favourite already has the track, nothing is added.
- **Undo** (`Ctrl` + `Z`) reverses the last action. It puts a moved track back at its original position. You can
  undo up to the last 7 actions in a row, and the history survives a page reload.
- You can only **move** or **delete** a track that is playing from a playlist. Copying works from any source.

### Emotionify

Right-click a playlist's cover, in the sidebar or in the playlist header, to choose how Setlist keeps it in order:

- **Emotionify** orders tracks by mood: sad and calm first, happy and energetic last. This is the same order as
  sorting by the Energy / valence column.
- **Reverse Emotionify** is the opposite: happy and energetic first.
- **Original order** stops keeping the playlist in order. Its tracks stay where they are.

Every playlist starts in **Original order**. Choosing either Emotionify order re-sorts the playlist on Spotify,
after you confirm. **The previous order can't be restored.** Tracks are moved one at a time, so each keeps its
"date added". A large playlist can take a while, and a message shows the progress. If Spotify asks Setlist to slow
down, it waits and carries on. Tracks without mood data go at the end.

While a playlist is emotionified, its cover shows a small **e** in the bottom-right corner: dark on light grey for
Emotionify, light grey on black for Reverse Emotionify. Tracks you copy or move into it go to their place in that
order instead of to the end.

You can't re-sort someone else's playlist unless it's collaborative. Spotify refuses, and the setting stays off.
If a re-sort stops part-way, the setting stays off too. Choose it again to finish the job.

### Playlists you can't edit

Spotify doesn't say which playlists you may edit (someone else's playlist may be collaborative), so Setlist always
tries. If Spotify refuses a move or delete, the track is **hidden** in that playlist instead: Setlist remembers it in
the browser and leaves it out from then on, even after Spotify's copy of the playlist changes. A move still adds the
track to the favourite. Undo shows a hidden track again.

A playlist with hidden tracks has a **Some tracks are hidden** button above its track list:

- **Show hidden tracks** shows them in place, dimmed.
- **Reset hidden tracks** forgets what was hidden in that playlist, so it shows as Spotify has it.

The playlist header names the owner in small text below the track count.

Actions run one at a time, in the order you press the keys, so pressing several in a row is safe.

### What is remembered

If you reload the page, Setlist restores the selected playlist, the track you were playing and its position, your
favourites, your sort order, which playlists are emotionified, and your last 7 copies, moves and deletes (for undo) and the tracks hidden in playlists you can't edit. Playlists and track details are cached in the browser, so they appear quickly.

### Messages and problems

Errors appear as toasts at the top of the screen (click one to dismiss it) and are also written to the browser's
developer console.

- **"Spotify Premium is required for playback"**: the account isn't Premium.
- **"Couldn't update the playlist"**: Spotify rejected a copy or move. The message gives the reason. Your track will
  still be in the original playlist.
- **Sign-in loops or permission errors**: if Setlist gains new permissions, you're asked to approve them again.
  If that doesn't resolve it, clear the site's data in your browser and sign in again.
- **Empty BPM and key columns**: Spotify has restricted its audio-features data for newer apps, so some accounts
  may not receive it.

## Building and installing

### Requirements

- [Node.js](https://nodejs.org/) (a current LTS release) and npm 11 or later.
- A Spotify app registered at the [Spotify developer dashboard](https://developer.spotify.com/dashboard).

### Install and run

```bash
npm install
npm start        # serves http://127.0.0.1:4200/
```

Open **http://127.0.0.1:4200/** (not `localhost`). Spotify requires a loopback IP address for HTTP redirect URIs,
and the app is configured to use that address.

### Spotify configuration

Authentication uses the PKCE flow, so there is no client secret. Edit `src/app/auth/spotify-config.ts`:

- `SPOTIFY_CLIENT_ID`: the client ID of your own Spotify app.
- `SPOTIFY_REDIRECT_URI`: must match a Redirect URI registered in the dashboard exactly. The default is
  `http://127.0.0.1:4200/`.

While your Spotify app is in development mode, add each user's Spotify account under **User Management** in the
dashboard. The Web Playback SDK and the playlist edit scopes also need those accounts to be Premium.

If you change `SPOTIFY_SCOPES`, existing users are asked to approve the new permissions at their next visit.

### Tests

```bash
npm test                    # watch mode
npm test -- --watch=false   # single run
```

On Node 25 or later, run them with `NODE_OPTIONS=--no-experimental-webstorage`. Without it, Node's own empty
`localStorage` hides the test browser's, and the tests that use storage fail.

### Production build

```bash
npm run build
```

The output goes to `dist/setlist/`. It is a static site that you can host anywhere. If you host it somewhere other
than `http://127.0.0.1:4200/`, register that address as a Redirect URI in the Spotify dashboard and update
`SPOTIFY_REDIRECT_URI` to match.

### Project layout

- `src/app/components/`: the UI (sidebar, playlist view, track table, player bar, toasts).
- `src/app/services/`: playback state, the Spotify player, library access, copy/move/undo and caching.
- `src/app/workers/`: web workers that load playlists, tracks and audio features in the background.
- `src/app/auth/`: Spotify sign-in and its configuration.
- `src/app/util/`: formatting and sorting helpers.

Built with Angular 21.

## Licence

Copyright © 2026 Luna Gloaming.

Setlist is free software: you can redistribute it and/or modify it under the terms of the GNU Lesser General
Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option)
any later version. It is distributed in the hope that it will be useful, but without any warranty; without even the
implied warranty of merchantability or fitness for a particular purpose. See the GNU Lesser General Public License
for more details.

The full text is in [COPYING.LESSER](COPYING.LESSER), which supplements the GNU General Public License in
[COPYING](COPYING).

Setlist is not affiliated with or endorsed by Spotify. Use of the Spotify Web API and Web Playback SDK is subject to
Spotify's own terms.
