/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';
import { OfflineError, SpotifyAuth } from './app/auth/spotify-auth';
import { SPOTIFY_REDIRECT_URI } from './app/auth/spotify-config';
import { showOfflinePage } from './app/offline-page';
import { installLog } from './app/util/remote-log';

// First, so that it sees every request and error.
installLog();

async function start(): Promise<void> {
  // Spotify accepts loopback redirect URIs only as 127.0.0.1, not localhost; tokens in localStorage
  // are per-origin, so move there before logging in.
  if (location.hostname === 'localhost') {
    location.replace(SPOTIFY_REDIRECT_URI.replace('//localhost', '//127.0.0.1') + location.search);
    return;
  }
  try {
    // No valid token: this redirects to Spotify and we never render the app.
    if (!(await SpotifyAuth.ensure())) return;
  } catch (err) {
    if (err instanceof OfflineError) {
      showOfflinePage(() => void start());
      return;
    }
    throw err;
  }
  await bootstrapApplication(App, appConfig);
}

start().catch((err) => console.error(err));
