/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
/** Public by design in the PKCE flow (there is no client secret). Register your own Spotify app and use its ID. */
export const SPOTIFY_CLIENT_ID = 'c9fa59eaec3b4303a24e33c5e5c1d8d3';

/**
 * The app's own base URL (from `<base href>`), e.g. `http://127.0.0.1:4200/` in dev or
 * `https://example.org/setlist/` when deployed. Each must be registered as a Redirect URI
 * for the client id in Spotify's dashboard, exactly as written.
 */
export const SPOTIFY_REDIRECT_URI = new URL('.', document.baseURI).href;

/**
 * `streaming` (with the two user-read scopes) is for the Web Playback SDK; the playback-state scope lets
 * us start tracks on it; the playlist-modify scopes are for copying/moving tracks between playlists.
 */
export const SPOTIFY_SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-modify-playback-state',
  'playlist-modify-public',
  'playlist-modify-private',
].join(' ');
