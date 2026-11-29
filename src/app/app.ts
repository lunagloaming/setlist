import { Component, inject } from '@angular/core';
import { PlaybackState } from './services/playback-state';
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

  /** Left/right arrows rewind/advance by 20% of the current track (10 seconds with shift); up/down arrows go to the previous/next track; space toggles play/pause. */
  protected onKey(e: KeyboardEvent): void {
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
