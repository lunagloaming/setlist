/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { SpotifyLibrary } from './services/spotify-library';
import { MusicLibrary } from './services/music-library';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: MusicLibrary, useClass: SpotifyLibrary },
  ],
};
