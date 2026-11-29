import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { SpotifyAuth } from './app/auth/spotify-auth';
import { SPOTIFY_REDIRECT_URI } from './app/auth/spotify-config';

async function start(): Promise<void> {
  // The registered redirect URI is on 127.0.0.1; tokens in localStorage are per-origin, so stay there.
  if (location.origin + '/' !== SPOTIFY_REDIRECT_URI && location.hostname === 'localhost') {
    location.replace(SPOTIFY_REDIRECT_URI + location.search);
    return;
  }
  // No valid token: this redirects to Spotify and we never render the app.
  if (!(await SpotifyAuth.ensure())) return;
  await bootstrapApplication(App, appConfig);
}

start().catch((err) => console.error(err));
