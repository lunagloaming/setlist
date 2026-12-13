/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, computed, inject, Injectable, signal } from '@angular/core';
import { Emotionify } from '../services/emotionify';
import { MusicLibrary } from '../services/music-library';
import { EmotionifyDir } from '../util/emotionify';

/** Which playlist's cover menu is open, and where. */
@Injectable({ providedIn: 'root' })
export class CoverMenuState {
  readonly open = signal<{ playlistId: string; x: number; y: number } | null>(null);

  /** Right-click on a playlist cover: open its menu at the pointer instead of the browser's. */
  show(e: MouseEvent, playlistId: string): void {
    e.preventDefault();
    e.stopPropagation();
    this.open.set({ playlistId, x: e.clientX, y: e.clientY });
  }

  close(): void {
    this.open.set(null);
  }
}

/** Approximate menu size, to keep it on screen near the window's edges. */
const MENU_W = 230;
const MENU_H = 240;

/** The playlist cover's right-click menu: its Emotionify setting. */
@Component({
  selector: 'app-cover-menu',
  template: `
    @if (menu.open(); as m) {
      <div class="menu" role="menu" [style.left.px]="pos().x" [style.top.px]="pos().y" (contextmenu)="$event.preventDefault()">
        @if (!emotionify.available()) {
          <p class="note">Emotionify needs mood data (energy and valence), which Spotify doesn't give this app.</p>
        }
        <button role="menuitemcheckbox" [attr.aria-checked]="mode() === 'asc'" [disabled]="busy()" (click)="choose('asc')"
          [title]="mode() === 'asc' ? offTip : 'Sad and calm first, happy and energetic last'">
          <span class="check">{{ mode() === 'asc' ? '✓' : '' }}</span>Emotionify
        </button>
        <button role="menuitemcheckbox" [attr.aria-checked]="mode() === 'desc'" [disabled]="busy()" (click)="choose('desc')"
          [title]="mode() === 'desc' ? offTip : 'Happy and energetic first, sad and calm last'">
          <span class="check">{{ mode() === 'desc' ? '✓' : '' }}</span>Reverse Emotionify
        </button>
        @if (mode(); as dir) {
          <hr />
          <button role="menuitem" [disabled]="busy()" (click)="choose(dir, true)"
            title="Put tracks that have drifted out of place (e.g. added in another app) back in order">
            <span class="check"></span>Re-sort now
          </button>
        }
      </div>
    }
  `,
  styles: `
    .menu { position: fixed; z-index: 100; min-width: 200px; padding: 4px; background: #282830; border-radius: 6px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, .5); }
    button { display: flex; width: 100%; align-items: center; background: none; border: 0; border-radius: 4px;
      padding: 9px 10px; color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
    button:hover:not(:disabled), button:focus-visible { background: var(--selected); outline: none; }
    button:disabled { color: var(--muted); cursor: default; }
    .check { width: 20px; color: var(--accent); }
    hr { border: 0; border-top: 1px solid var(--line); margin: 4px 6px; }
    .note { margin: 0; padding: 8px 10px; max-width: 210px; font-size: 12px; color: var(--muted); }
  `,
  host: {
    '(document:click)': 'closeOnOutside($event)',
    '(document:contextmenu)': 'menu.close()',
    '(document:keydown.escape)': 'menu.close()',
    '(document:wheel)': 'menu.close()',
    '(window:resize)': 'menu.close()',
    '(window:blur)': 'menu.close()',
  },
})
export class CoverMenu {
  protected readonly menu = inject(CoverMenuState);
  protected readonly emotionify = inject(Emotionify);
  private readonly library = inject(MusicLibrary);

  protected readonly mode = computed(() => {
    const id = this.menu.open()?.playlistId;
    return id ? this.emotionify.modes().get(id) : undefined;
  });
  protected readonly busy = computed(() => this.emotionify.sorting() !== null || !this.emotionify.available());
  protected readonly pos = computed(() => {
    const m = this.menu.open();
    if (!m) return { x: 0, y: 0 };
    return { x: Math.min(m.x, innerWidth - MENU_W), y: Math.min(m.y, innerHeight - MENU_H) };
  });

  protected readonly offTip = 'Turn off: new tracks go at the end, and the current order stays as it is';

  /**
   * Choose an order. Choosing the one already on turns it off (tracks stay where they are);
   * `again` re-sorts into the order it already has instead.
   */
  protected choose(dir: EmotionifyDir, again = false): void {
    const id = this.menu.open()?.playlistId;
    this.menu.close();
    if (!id) return;
    if (dir === this.mode() && !again) return this.emotionify.disable(id);
    const name = [...this.library.targets(), ...this.library.sources()].find(p => p.id === id)?.name ?? 'this playlist';
    const order = dir === 'asc' ? 'Emotionify' : 'Reverse Emotionify';
    if (!confirm(`Re-sort “${name}” on Spotify into ${order} order?\n\nIts current order can't be restored afterwards.`)) return;
    void this.emotionify.enable(id, dir);
  }

  protected closeOnOutside(e: MouseEvent): void {
    if (this.menu.open() && !(e.target as Element | null)?.closest('app-cover-menu')) this.menu.close();
  }
}
