/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, inject } from '@angular/core';
import { PlaybackState } from './services/playback-state';
import { TrackActions } from './services/track-actions';
import { ToastHost } from './components/toast-host';
import { PlayerBar } from './components/player-bar';
import { PlaylistView } from './components/playlist-view';
import { Sidebar } from './components/sidebar';

/** Shift + left/right moves by this many seconds. */
const FINE_SEEK_SEC = 10;

@Component({
  selector: 'app-root',
  imports: [Sidebar, PlaylistView, PlayerBar, ToastHost],
  template: `
    <app-sidebar />
    <app-playlist-view />
    <app-player-bar class="player" />
    <app-toast-host />
  `,
  styleUrl: './app.scss',
  host: { '(document:keydown)': 'onKey($event)' },
})
export class App {
  private readonly state = inject(PlaybackState);
  private readonly actions = inject(TrackActions);

  /**
   * Left/right arrows rewind/advance by 20% of the current track (10 seconds with shift); up/down arrows
   * go to the previous/next track; space toggles play/pause; 1-9 move (shift: copy) the playing track
   * to that favourite; Ctrl+Z undoes that.
   */
  protected onKey(e: KeyboardEvent): void {
    const typing = !!(e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]');

    // Ctrl+Z undoes the last copy/move (but leaves undo alone inside text fields).
    if (e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      if (typing || e.defaultPrevented) return;
      e.preventDefault();
      if (!e.repeat) this.actions.undo();
      return;
    }
    // 1-9: move the playing track to that favourite; shift+1-9: copy it there.
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code)?.[1];
    if (digit) {
      if (typing || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      if (!e.repeat) this.actions.send(Number(digit), e.shiftKey);
      return;
    }

    const seekKey = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
    const trackKey = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    if (!seekKey && !trackKey && e.key !== ' ') return;
    // Shift is only meaningful for left/right (fine seeking).
    if (e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || (e.shiftKey && !seekKey)) return;
    // Leave the keys alone while typing (e.g. the playlist search), and let space press a focused button.
    const t = e.target as HTMLElement | null;
    if (t?.closest('input, textarea, select, [contenteditable]')) return;
    if (trackKey) {
      if (e.key === 'ArrowDown' ? this.state.next() : this.state.prev()) e.preventDefault();
      return;
    }
    if (!seekKey) {
      if (t?.closest('button, a[href], [role="button"]')) return;
      e.preventDefault(); // don't scroll the page
      if (!e.repeat) this.state.toggle();
      return;
    }
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    const moved = e.shiftKey ? this.state.seekBySeconds(dir * FINE_SEEK_SEC) : this.state.seekBy(dir * 0.2);
    if (moved) e.preventDefault();
  }
}
