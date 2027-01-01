# Setlist

Setlist is a keyboard-driven browser app for sorting tracks into playlists while you listen. Browse your Spotify
library, play a playlist, and use the number keys to copy or move the playing track into one of your favourite
playlists. Where Spotify provides it, Setlist also shows each track's tempo, key and mood, and can keep a playlist in
mood order, so it suits DJs and anyone building sets.

## Using Setlist

### What you need

- A **Spotify Premium** account. Spotify only allows playback in third-party players for Premium users.
- A desktop browser that supports Spotify's Web Playback SDK (a recent Chrome, Edge, Firefox or Safari).
- An internet connection. If you're offline when Setlist opens, it shows a notice with a **Try again** button, and
  reconnects by itself when the connection is back.

### Signing in

On first visit you're sent to Spotify to approve access. Setlist asks to read your playlists, edit them (for copy,
move, delete and Emotionify), and play audio in the browser. You're then returned to Setlist, which loads your
playlists. Your sign-in is kept in the browser, so you don't need to repeat it.

### Installing as an app

Setlist can be added to a home screen or desktop, where it opens in its own window without browser bars. In
Chrome or Edge, use the install button in the address bar or the menu's **Install** item. In Safari on iOS, use
Share, then **Add to Home Screen**. It still needs a connection and your Spotify sign-in, as in the browser.

### The screen

- **Favourites** (top left) are the playlists you send tracks to. They're numbered 1, 2, 3 and so on.
- **Library** (below) lists your other playlists, most recently changed first. Type in **Search playlists** to
  filter them. While you search, favourites that match are listed too. The **×** at the right of the box, or `Esc`,
  clears the search and leaves the box, so the keyboard shortcuts work again.
- **The playlist view** (centre) shows the selected playlist: its cover, name, track count, total length and owner,
  then its tracks.
- **The player bar** (bottom) shows the playing track, the previous, play/pause and next buttons, and a seek bar with
  the time played and the time left. Hover over the track's artwork to see it larger.
- **Favourite squares** (bottom right) stand for your first six favourites, numbered like their keys, in the same
  order as the Favourites list and coloured like each playlist's cover. Hover over one to see the playlist's name.

Drag the divider between the sidebar and the playlist view to make the sidebar wider or narrower. Double-click
the divider to reset it. You can also focus it with `Tab` and use `←` / `→`. The width is remembered.

Playlists load in the background, so a large library fills in over a few moments. After each page load Setlist
checks your whole library for changes. A thin bar along the top of the sidebar shows how far it has got: first the
list of playlists, then the tracks of any that changed. It fades away when the check is done. Each time you open a playlist,
Setlist checks with Spotify whether it has changed since it was cached, and reloads it if so.

### On a phone

When the window is taller than it is wide, Setlist shows its mobile interface; when it is wider, the desktop one
described in the rest of this guide. Turning a phone switches between them, and the music plays on. To choose one
yourself, add `?mobile` or `?desktop` to the address.

From top to bottom, the mobile interface has:

- **The current playlist**: its cover, name, track count, running time and owner. **☰** beside it slides in the sidebar,
  the same one as on the desktop: tap a playlist to play it from its first track. Tap the one playing to start it
  over. The button at the right opens the settings.
- **The track's artwork**. Swipe it left for the next track, right for the previous one. Messages appear over it. A
  track you picked in a Spotify app has a grey ring.
- **The playback buttons**: previous, back 20%, play or pause, forward 20% and next. Hold previous to start the playlist
  again from its first track.
- **Undo** and **Delete**, the same as `Ctrl` + `Z` and `Delete`.
- **Your favourites**, six at a time, each with its track count (bottom left) and running time (bottom right). **Tap** one
  to move the playing track there, or **hold** it until it shows a **+** to copy. Swipe sideways for the next six. All
  your favourites are here, not just the first nine. Double-tap the hint below them, “Tap to move, hold to copy”, to swap
  the two: a tap then copies, and a hold (shown by a **→**) moves. Double-tap it again to swap back.

In the settings you can choose whether a move turns back to the first six favourites, and whether the time left is shown
instead of the track's length. On an iPhone or iPad you can also turn off showing the track on the lock screen, which
works by playing a sound too quiet to hear alongside the music. These settings stay on the device and aren't backed up.

Favourites are kept in each browser, so a new phone starts without any. If you have a cloud backup, Setlist offers to
restore it shortly after you sign in. The track table, sorting, columns and Emotionify are only in the desktop interface;
choosing a playlist on a phone turns off any sort, so it plays in its own order.

### Playing music

- Songs Spotify doesn't offer in your country are grey, and playback skips them.
- Double-click a track to play it. It starts a fifth of the way in, which skips most intros. So does a track you skip to
  with `↑` / `↓` or the previous and next buttons, the track that plays after a move or delete, and the track
  that follows one that ended on its own.
- The **▶** button above the track list plays the playlist from its first track.
- Playback carries on through the playlist **in the order shown**, so sorting also sets what plays next. If you
  change the sort while a track is playing, next and previous follow the new order, even while another playlist is
  open. If a track appears twice in a playlist, Setlist keeps track of which copy is playing. It stops at the end of the
  playlist and never moves on to another one.
- The playing track is marked with **♪** and highlighted. When a track starts, the list scrolls so that it is the
  fourth track on screen, which leaves the few before it in view.
- Setlist appears as a Spotify Connect device called **Setlist**, so you can also see it in Spotify's own apps.
- If you pick a different track in a Spotify app while it plays on the Setlist device (an alternate version, say),
  the bar at the bottom shows that track, and the number keys act on it. If it isn't in the playlist, nothing is
  highlighted, and `↑` / `↓` go back to the playlist: `↑` to the track you left, `↓` to the one after it. Tracks
  playing on another device aren't followed.

### Favourites

Click **edit** in the Favourites header. In this mode you can:

- click **+** on a library playlist to add it to your favourites;
- click **−** on a favourite to remove it;
- drag a favourite by its **⠿** handle to reorder it.

A favourite's position decides its number key, so the first favourite is `1`, the second is `2`, and so on, up to
nine. Click **done** when finished. Your changes are saved as you make them.

Click **new** in the Library header to create a playlist: type its name, and Setlist creates it on Spotify (private) and
makes it favourite `7`. The favourites from there on move down by one. With fewer than six favourites, it becomes the last.

### Sorting and track details

Click a column heading to sort by it. Clicking again reverses the order, and a third click returns to the
playlist's own order. Tracks with no value for that column always go last. The sort is one setting for all
playlists: it stays when you switch playlists and across reloads. After you sort, the list shows the playing track
(fourth from the top) if it plays from this playlist, and otherwise the top of the newly sorted list.

| Column | Meaning |
| --- | --- |
| Title, Album | Track and artists, and album |
| Date Added | When the track was added to the playlist (hidden unless you turn it on, or BPM, key and mood are unavailable) |
| BPM | Tempo |
| Key | Musical key in Camelot notation (for example 8A), coloured so compatible keys look alike |
| Energy / valence | Two bars: energy (orange, how intense) and valence (blue, how positive). Sorting by this column gives Emotionify order: sad and calm first, happy and energetic last |
| Duration | Track length |

The **columns button** at the right end of the column headings lets you show or hide Album, Date Added, BPM, Key
and Energy / valence. **#**, **Title** and **Duration** are always shown. Your choice is remembered.
Columns can't be reordered: they always appear in the order of the table above, so Date Added comes after Album and
before BPM.
Sorting by a column you then hide returns the list to the playlist's own order.

BPM, key, energy and valence load in the background, tracks on screen first, so they may fill in a moment after you
open a playlist. Once loaded, they're cached in the browser.

**When Spotify doesn't provide them**, Setlist hides the BPM, Key and Energy / valence columns (they're greyed out
in the columns menu) and shows **Date Added** instead, unless you've turned it off. It also turns Emotionify off. A
message says so the first time. See [Spotify's limits on newer apps](#spotifys-limits-on-newer-apps).

### Keyboard shortcuts

Shortcuts don't fire while you're typing in a text box such as the playlist search. A button you click with the
mouse doesn't keep the keyboard focus, so `Space` always plays or pauses rather than pressing that button again.

| Key | Action |
| --- | --- |
| `Space` | Play or pause |
| `↑` / `↓` | Previous or next track |
| `←` / `→` | Rewind or fast-forward by 20% of the track (only within the track). Also starts a paused track |
| `Shift` + `←` / `→` | Rewind or fast-forward by 10 seconds |
| `1`–`9` | **Move** the playing track to that favourite |
| `Shift` + `1`–`9` | **Copy** the playing track to that favourite |
| `Delete` or `Backspace` (`delete` on Mac keyboards) | **Delete** the playing track from the playlist it is playing from |
| `Ctrl` + `Z` (`⌘ Z` on Mac) | Undo the last copy, move or delete |

### Copying, moving and deleting tracks

While a track plays, press a number key to send it to that favourite playlist:

- **Move** (`1`–`9`) adds the track to the favourite, then removes it from the playlist it is playing from. The
  track is always added first, so a failed step can never lose it.
- **Copy** (`Shift` + `1`–`9`) adds it to the favourite and leaves it where it is.
- **Delete** (`Delete`) removes the track from the playlist it is playing from.
- A track you picked in a Spotify app didn't come from a playlist, so there's nothing to move it out of: a number
  key **adds** it to the favourite, the same as a copy, and `Delete` does nothing.
- The key means the favourite and the track **at the moment you press it**, even if earlier actions are still
  running or the next track has started by then.
- If you have Setlist open in more than one tab or window, changing favourites in one changes them in all.
- A track goes to the **end** of the favourite, or, if the favourite is [emotionified](#emotionify), to its place in
  that order.
- If the favourite already has the track, nothing is added, so you never get duplicates.
- After a move or delete, playback goes on to the next track, or stops at the end of the playlist.
- A short message confirms each action.
- **Undo** (`Ctrl` + `Z`) reverses the last action. It puts a moved or deleted track back at its original position.
  You can undo up to the last 7 actions in a row, and the history survives a page reload.
- You can only **move** or **delete** a track that is playing from a playlist. Copying works from any source.
- Actions run one at a time, in the order you press the keys, so pressing several in a row is safe.

### Emotionify

Right-click a playlist's cover, in the sidebar or in the playlist header, to choose how Setlist keeps it in order.
The order in use is ticked; choose it again to turn it off. Turning it off leaves the tracks where they are, and
new tracks go at the end again.

- **Emotionify** orders tracks by mood: sad and calm first, happy and energetic last. It is the same order as
  sorting by the Energy / valence column.
- **Reverse Emotionify** is the opposite: happy and energetic first.
- **Re-sort now** (when the playlist is emotionified) puts tracks that have drifted out of place back in order, for
  example ones added from Spotify's own app.

Every playlist starts with Emotionify off. Choosing either order re-sorts the playlist on Spotify,
after you confirm. **The previous order can't be restored.** Only the tracks that are out of place are moved, one at
a time, so each keeps its "date added". A large playlist can take a while, and a message shows the progress. If
Spotify asks Setlist to slow down, it waits and carries on. Tracks without mood data go at the end.

While a playlist is emotionified, its cover shows a small **e** in the bottom-right corner: dark on light grey for
Emotionify, light grey on black for Reverse Emotionify. Tracks you copy or move into it go to their place in that
order instead of to the end.

You can't re-sort someone else's playlist unless it's collaborative. Spotify refuses, and the setting stays off.
If a re-sort stops part-way, the setting stays off too. Choose it again to finish the job.

Emotionify needs mood data from Spotify. Without it, the menu explains why its choices are unavailable, the **e**
badges disappear, and tracks are added at the end. Your choices are kept for if the data becomes available.

### Playlists you can't edit

Spotify doesn't say which playlists you may edit (someone else's playlist may be collaborative), so Setlist always
tries. If Spotify refuses a move or delete, the track is **hidden** in that playlist instead: Setlist remembers it in
the browser and leaves it out from then on, even after Spotify's copy of the playlist changes. A move still adds the
track to the favourite. Undo shows a hidden track again. The playlist header names the owner, so you can tell
whose playlist it is.

A playlist with hidden tracks has a **Some tracks are hidden** button above its track list:

- **Show hidden tracks** shows them in place, dimmed.
- **Reset hidden tracks** forgets what was hidden in that playlist, so it shows as Spotify has it.

### What is remembered

Kept in the browser across reloads and visits:

- your favourites and their order, the sidebar width, the columns you've chosen, the sort, which playlists are emotionified, the tracks hidden in
  playlists you can't edit, and your last 7 copies, moves and deletes (for undo);
- playlists, track details, and BPM, key and mood data, cached so they appear quickly.

Setlist also comes back to the open playlist, the track you were playing and the position in it, however long you were away. It remembers one such place, not one for each playlist.

- A track that was **playing** carries on by itself if you come back **within 30 minutes**, for example after a reload. After a quick reload it continues from where it would have got to;
  after a longer gap, from where you left it.
- Browsers often block sound until you've clicked or pressed a key on the page. If so, a message asks you to press
  play, and play picks up from the right spot.
- After more than 30 minutes, the track waits where you left it until you press play.

### Messages and problems

Messages appear at the top of the screen and disappear by themselves (click one to dismiss it sooner). Errors are
also written to the browser's developer console.

- **"Spotify Premium is required for playback"**: the account isn't Premium.
- **"Playback didn't start (the browser may be blocking autoplay)"**: press play, or click anywhere on the page
  first.
- **"Couldn't update the playlist"**: Spotify rejected a copy, move or delete. The message gives the reason. Your
  track will still be in the original playlist.
- **"Spotify is limiting how often Setlist can call it"**: too many requests in a short time. Wait a moment and try
  again. Background loading and Emotionify re-sorts slow down and retry by themselves.
- **"Spotify doesn't give this app BPM, key or mood data"**: see
  [Spotify's limits on newer apps](#spotifys-limits-on-newer-apps).
- **Sign-in loops or permission errors**: if Setlist gains new permissions, you're asked to approve them again.
  If that doesn't resolve it, clear the site's data in your browser and sign in again.

### Diagnostic log

Where the site's owner runs the log service (`log-server/`), Setlist sends it what goes wrong in your browser: failed
requests and Spotify's answers to them, sign-in problems, player events including the ids of tracks played, changes to
playlists (the ids of the playlist and track, the position and the number of tracks), messages shown, the browser's name and version, and how many requests were made. It never sends your sign-in, and names of
playlists in quotes are left out of messages. Without the service, nothing is collected.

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

`npm test` runs Node with `--no-experimental-webstorage`: from Node 25, Node's own (empty) `localStorage` would
otherwise hide the test browser's. If you run `ng test` directly, set `NODE_OPTIONS=--no-experimental-webstorage`
yourself.

### Production build

```bash
npm run build
```

The output goes to `dist/setlist/`. It is a static site that you can host anywhere. If you host it somewhere other
than `http://127.0.0.1:4200/`, register that address as a Redirect URI in the Spotify dashboard and update
`SPOTIFY_REDIRECT_URI` to match.

### Project layout

- `src/app/components/`: the UI (sidebar, playlist view, track table, player bar, toasts); `mobile/` is the mobile interface.
- `src/app/services/`: playback state, the Spotify player, library access, copy/move/undo and caching.
- `src/app/workers/`: web workers that load playlists, tracks and audio features in the background.
- `src/app/auth/`: Spotify sign-in and its configuration.
- `src/app/util/`: formatting and sorting helpers.
- `server/`: the cloud backup service. `log-server/`: the diagnostic log service. Both optional.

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

## Spotify's limits on newer apps

Setlist talks to Spotify through a Spotify developer app, and what Spotify lets that app do depends on when it was
registered and what access it has been granted. In November 2024 Spotify withdrew several Web API features from
apps that didn't already have extended access. These include **audio features** (tempo, key, energy and valence)
and audio analysis, recommendations, and the contents of Spotify's own editorial and algorithmic playlists. Apps
that had extended access before that change were grandfathered in and still get this data. Newer apps, and apps
still in development mode, get an error instead. Since 2025 Spotify grants extended access only to established
organisations, so a personal or hobby app can't usually apply for it.

So whether you see BPM, Key and Energy / valence in Setlist depends on the Spotify app it was built with, not on
your own Spotify account or subscription. If Spotify refuses the data, Setlist shows **Date Added** instead and turns
Emotionify off. Everything else works the same: playing, copying, moving, deleting and undo. It asks Spotify again
after a week, in case access has been granted since. Playlists made by Spotify itself (such as editorial and
personalised mixes) may also show no tracks for the same reason. A development-mode app is also limited to a small
number of Spotify accounts, which its owner adds by hand in the developer dashboard (see
[Spotify configuration](#spotify-configuration)).
