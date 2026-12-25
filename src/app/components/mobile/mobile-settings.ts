/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, computed, inject, output } from '@angular/core';
import { MobilePrefs } from '../../services/mobile-prefs';
import { IS_IOS, NowPlaying } from '../../services/now-playing';
import { SpotifyPlayer } from '../../services/spotify-player';

/** The mobile interface's own settings (see MobilePrefs). */
@Component({
  selector: 'app-mobile-settings',
  template: `
    <header><h1>Settings</h1><button (click)="done.emit()">Done</button></header>
    <label>
      <span>Back to the first page after a move
        <small>Your first six favourites stay one tap away. A copy leaves you where you are.</small></span>
      <input type="checkbox" [checked]="prefs.backToFirst()" (change)="prefs.backToFirst.set($any($event.target).checked)" />
    </label>
    <label>
      <span>Show the time left
        <small>Right of the progress bar, instead of the track's length.</small></span>
      <input type="checkbox" [checked]="prefs.timeLeft()" (change)="prefs.timeLeft.set($any($event.target).checked)" />
    </label>
    @if (ios) {
      <label>
        <span>Show the track on the lock screen
          <small>Also in CarPlay. Plays a sound too quiet to hear alongside the music, so iOS shows the artist and title,
            not “Spotify Embedded Player”. Turn it off if playback misbehaves.</small></span>
        <input type="checkbox" [checked]="prefs.lockScreen()" (change)="lockScreen($any($event.target).checked)" />
      </label>
    }
    <p class="status" [class]="'status ' + player.status()">{{ status() }}</p>
    <p class="note">These settings stay on this device. For the track table, columns and Emotionify, turn the screen sideways
      or open Setlist with <b>?desktop</b> at the end of its address.</p>
  `,
  styles: `
    :host { position: absolute; inset: 0; z-index: 20; overflow-y: auto; background: var(--bg); padding: 14px 16px 24px; }
    header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
    h1 { margin: 0; font-size: 24px; }
    button { height: 44px; padding: 0 18px; border: 0; border-radius: 22px; background: var(--field); color: inherit;
      font: inherit; font-weight: 600; cursor: pointer; }
    label { display: flex; align-items: center; gap: 16px; padding: 14px 0; border-bottom: 1px solid var(--line); font-size: 15px; font-weight: 600; }
    label span { flex: 1; }
    small { display: block; margin-top: 3px; font-size: 13px; line-height: 1.35; font-weight: 400; color: var(--muted); }
    input { flex: none; width: 24px; height: 24px; accent-color: var(--accent); }
    .status { margin: 18px 0 0; font-size: 14px; }
    .status::before { content: ''; display: inline-block; width: 10px; height: 10px; margin-right: 10px; border-radius: 50%; background: var(--line-2); }
    .status.ready::before { background: #2e9e48; }
    .status.failed::before { background: #d32f2f; }
    .note { margin: 14px 0 0; font-size: 13px; line-height: 1.45; color: var(--muted); }
  `,
})
export class MobileSettings {
  readonly done = output<void>();
  protected readonly prefs = inject(MobilePrefs);
  protected readonly player = inject(SpotifyPlayer);
  private readonly nowPlaying = inject(NowPlaying);
  protected readonly ios = IS_IOS;
  protected readonly status = computed(() => ({
    starting: 'Starting this browser’s player…',
    ready: 'Player ready: plays here, as “Setlist”',
    failed: 'This browser’s player isn’t working',
  })[this.player.status()]);

  protected lockScreen(on: boolean): void {
    this.prefs.lockScreen.set(on);
    if (on) this.nowPlaying.tapped(); // this change is a tap: the sound may start now
  }
}
