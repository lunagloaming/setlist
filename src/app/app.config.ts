import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { DummyLibrary } from './services/dummy-library';
import { MusicLibrary } from './services/music-library';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Swap for a Spotify-backed implementation later.
    { provide: MusicLibrary, useClass: DummyLibrary },
  ],
};
