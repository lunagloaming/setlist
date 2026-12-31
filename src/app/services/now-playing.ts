/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { effect, inject, Injectable, untracked } from '@angular/core';
import { MobilePrefs } from './mobile-prefs';
import { PlaybackState } from './playback-state';
import { SpotifyPlayer } from './spotify-player';
import { logEvent } from '../util/remote-log';

/** iPhones and iPads (which claim to be Macs, but have a touch screen). */
export const IS_IOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

/**
 * How long the music must stay stopped before the near-silent sound stops too. Between two tracks
 * the player is paused for a moment; stopping then would lose the lock screen until the next tap.
 */
const STOP_DELAY_MS = 4000;

/**
 * What's playing, for the phone itself: the lock screen, Control Center and the car. The mobile
 * interface starts it; it then runs until the page closes, also while the phone is held sideways.
 *
 * iOS shows what is playing from the frame the sound plays in, which is Spotify's ("Spotify Embedded
 * Player"), and ignores what this page reports. So on iOS, unless switched off, this page plays a
 * sound of its own alongside the music, too quiet to hear (pink noise at about -80 dB): iOS then
 * takes this page as what's playing. Not decoration: don't remove it as pointless.
 */
@Injectable({ providedIn: 'root' })
export class NowPlaying {
  private readonly state = inject(PlaybackState);
  private readonly engine = inject(SpotifyPlayer);
  private readonly prefs = inject(MobilePrefs);
  private readonly session = 'mediaSession' in navigator ? navigator.mediaSession : null;
  private readonly quiet = IS_IOS ? new Audio('audio/near-silence.mp3') : null;
  private stopTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    if (this.quiet) {
      this.quiet.loop = true;
      // Once it plays, say again what's playing: this page is now the one iOS asks.
      this.quiet.addEventListener('playing', () => this.report());
      for (const event of ['playing', 'pause']) this.quiet.addEventListener(event, () => logEvent('quiet sound', { event }));
    }
    effect(() => {
      this.state.current();
      this.state.isPlaying();
      untracked(() => this.report());
    });
    effect(() => {
      const t = this.state.current();
      const position = this.state.position();
      if (!t?.durationSec) return;
      try {
        this.session?.setPositionState({ duration: t.durationSec, position: Math.min(position, t.durationSec) });
      } catch { /* not supported here */ }
    });
    effect(() => this.keepQuietSound(this.state.isPlaying(), this.prefs.lockScreen()));
  }

  /**
   * Call first thing in the handler of any tap that may play something. Phones only let a page
   * start sound from inside a tap, and a move or delete plays the next track only after Spotify
   * has answered.
   */
  tapped(): void {
    this.engine.activate();
    if (!this.quiet?.paused || !this.prefs.lockScreen()) return;
    void this.quiet.play().then(() => this.keepQuietSound(this.state.isPlaying(), this.prefs.lockScreen()), () => {});
  }

  private report(): void {
    const t = this.state.current();
    if (!this.session || !t) return;
    try {
      this.session.metadata = new MediaMetadata({
        title: t.title, artist: t.artists, album: t.album,
        artwork: [t.largeImageUrl ?? t.imageUrl].flatMap(src => (src ? [{ src }] : [])),
      });
      this.session.playbackState = this.state.isPlaying() ? 'playing' : 'paused';
    } catch { /* an old browser without MediaMetadata */ }
    // Again each time, in case Spotify's player claimed them. Moves and deletes are left out on
    // purpose: a stray press while driving shouldn't edit a playlist.
    const handlers: [MediaSessionAction, (() => void) | null][] = [
      ['play', () => { if (!this.state.isPlaying()) this.state.toggle(); }],
      ['pause', () => { if (this.state.isPlaying()) this.state.toggle(); }],
      ['previoustrack', () => void this.state.prev()],
      ['nexttrack', () => void this.state.next()],
      ['seekbackward', null], // iOS would show these instead of previous and next
      ['seekforward', null],
    ];
    for (const [action, handler] of handlers) {
      try {
        this.session.setActionHandler(action, handler && (() => {
          logEvent('press', { what: 'lock screen', control: action, playing: this.state.isPlaying() });
          handler();
        }));
      } catch { /* not supported here */ }
    }
  }

  /** Play the near-silent sound while the music plays, and stop it once that has stayed stopped. */
  private keepQuietSound(playing: boolean, wanted: boolean): void {
    if (!this.quiet) return;
    clearTimeout(this.stopTimer);
    if (!wanted) return this.quiet.pause();
    if (playing) void this.quiet.play().catch(() => {}); // refused without a tap so far: the next tap starts it
    else this.stopTimer = setTimeout(() => this.quiet?.pause(), STOP_DELAY_MS);
  }
}
