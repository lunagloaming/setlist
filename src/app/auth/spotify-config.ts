/** Public by design in the PKCE flow (no client secret). Shared with ../broadcast-daemons. */
export const SPOTIFY_CLIENT_ID = 'c9fa59eaec3b4303a24e33c5e5c1d8d3';

/** Must exactly match a Redirect URI registered for the client id in Spotify's dashboard. */
export const SPOTIFY_REDIRECT_URI = 'http://127.0.0.1:4200/';

/** `streaming` (with the two user-read scopes) is for the Web Playback SDK; the modify scope lets us start tracks on it. */
export const SPOTIFY_SCOPES = [
  'playlist-read-private',
  'playlist-read-collaborative',
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-modify-playback-state',
].join(' ');
