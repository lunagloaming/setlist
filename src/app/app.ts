/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, computed, inject, signal } from '@angular/core';
import { PlaybackState } from './services/playback-state';
import { TrackActions } from './services/track-actions';
import { ToastHost } from './components/toast-host';
import { RestorePrompt } from './components/restore-prompt';
import { Backup } from './services/backup';
import { LayoutMode } from './services/layout-mode';
import { CoverMenu } from './components/cover-menu';
import { Mobile } from './components/mobile/mobile';
import { PlayerBar } from './components/player-bar';
import { PlaylistView } from './components/playlist-view';
import { Sidebar } from './components/sidebar';

/** Shift + left/right moves by this many seconds. */
const FINE_SEEK_SEC = 10;

/** Library (sidebar) width: default, limits, keyboard step, and where it is remembered. */
const SIDEBAR_DEFAULT = 300;
const SIDEBAR_MIN = 180;
const SIDEBAR_MAX_FRACTION = 0.6;
const SIDEBAR_KEY_STEP = 20;
const SIDEBAR_KEY = 'setlist.sidebarWidth';

function clampSidebar(px: number): number {
  return Math.round(Math.max(SIDEBAR_MIN, Math.min(px, window.innerWidth * SIDEBAR_MAX_FRACTION)));
}

@Component({
  selector: 'app-root',
  imports: [Mobile, Sidebar, PlaylistView, PlayerBar, ToastHost, CoverMenu, RestorePrompt],
  template: `
    @if (mobile()) {
      <app-mobile />
    } @else {
      <app-sidebar />
      <div class="splitter" role="separator" aria-orientation="vertical" aria-label="Resize library"
           tabindex="0" title="Drag to resize; double-click to reset"
           [attr.aria-valuenow]="sidebarWidth()" [attr.aria-valuemin]="minWidth"
           (pointerdown)="startResize($event)" (keydown)="resizeKey($event)" (dblclick)="setWidth(defaultWidth)"></div>
      <app-playlist-view />
      <app-player-bar class="player" />
      <app-toast-host />
    }
    <app-cover-menu />
    <app-restore-prompt />
  `,
  styleUrl: './app.scss',
  host: {
    '(document:keydown)': 'onKey($event)',
    '(document:click)': 'dropClickFocus($event)',
    // Fitted to the window, not saved: the width is part of the backup, and turning a phone isn't a choice of one.
    '(window:resize)': 'setWidth(sidebarWidth(), false)',
    '[class.mobile]': 'mobile()',
    '[style.--sidebar-width.px]': 'sidebarWidth()',
  },
})
export class App {
  private readonly state = inject(PlaybackState);
  private readonly actions = inject(TrackActions);
  private readonly backup = inject(Backup);
  private readonly layout = inject(LayoutMode).layout;
  protected readonly mobile = computed(() => this.layout() === 'mobile');

  protected readonly minWidth = SIDEBAR_MIN;
  protected readonly defaultWidth = SIDEBAR_DEFAULT;
  protected readonly sidebarWidth = signal(
    clampSidebar(Number(localStorage.getItem(SIDEBAR_KEY)) || SIDEBAR_DEFAULT));

  protected setWidth(px: number, save = true): void {
    this.sidebarWidth.set(clampSidebar(px));
    if (save) localStorage.setItem(SIDEBAR_KEY, String(this.sidebarWidth()));
  }

  /** Drag the splitter: the sidebar's right edge follows the pointer; saved when released. */
  protected startResize(e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const offset = e.clientX - this.sidebarWidth();
    const move = (ev: PointerEvent) => this.setWidth(ev.clientX - offset, false);
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      document.body.classList.remove('resizing');
      this.setWidth(this.sidebarWidth());
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    document.body.classList.add('resizing');
  }

  /**
   * A button clicked with the mouse doesn't keep the focus, so the keyboard shortcuts stay with
   * the player: otherwise Space would press it again (e.g. re-sort by the column just clicked)
   * instead of play/pause. Buttons reached with Tab keep focus and work with Space as usual.
   */
  protected dropClickFocus(e: MouseEvent): void {
    if (e.detail === 0) return; // a keyboard "click" (Enter/Space on a focused button)
    const button = (e.target as Element | null)?.closest('button');
    if (button instanceof HTMLElement && document.activeElement === button) button.blur();
  }

  /** Left/right arrows resize the library while the splitter has focus (and don't seek). */
  protected resizeKey(e: KeyboardEvent): void {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    this.setWidth(this.sidebarWidth() + (e.key === 'ArrowRight' ? 1 : -1) * SIDEBAR_KEY_STEP);
  }

  /**
   * Left/right arrows rewind/advance by 20% of the current track (10 seconds with shift); up/down arrows
   * go to the previous/next track; space toggles play/pause; 1-9 move (shift: copy) the playing track
   * to that favourite; Delete or Backspace removes it from the playlist it is playing from; Ctrl+Z undoes those.
   */
  protected onKey(e: KeyboardEvent): void {
    // The restore question is open: no shortcuts until it is answered.
    if (this.backup.pending()) return;
    const typing = !!(e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]');

    // Ctrl/Cmd+S: back up to the cloud now (instead of the browser saving the page).
    if (e.key.toLowerCase() === 's' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      void this.backup.cloud();
      return;
    }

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

    // Delete: take the playing track out of the playlist it is playing from.
    // Backspace too: it is what the key marked "delete" on Apple keyboards sends.
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (typing || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      if (!e.repeat) this.actions.delete();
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
