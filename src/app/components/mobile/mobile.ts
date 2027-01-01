/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { MusicLibrary } from '../../services/music-library';
import { NowPlaying } from '../../services/now-playing';
import { PlaybackState } from '../../services/playback-state';
import { SortKey, sortTracks } from '../../util/sort';
import { Sidebar } from '../sidebar';
import { ToastHost } from '../toast-host';
import { MobilePlayer } from './mobile-player';
import { MobileSettings } from './mobile-settings';

type Panel = 'playlists' | 'settings' | null;
const FEATURE_SORTS: readonly SortKey[] = ['bpm', 'key', 'mood'];

function panelInAddress(): Panel {
  const h = location.hash.slice(1);
  return h === 'playlists' || h === 'settings' ? h : null;
}

/**
 * The mobile interface: the player, with the desktop's sidebar sliding in over it from the left, and
 * the settings. What is open is in the address (#playlists, #settings), so a phone's Back closes it.
 */
@Component({
  selector: 'app-mobile',
  imports: [MobilePlayer, MobileSettings, Sidebar, ToastHost],
  template: `
    <app-mobile-player [covered]="panel() !== null" [attr.inert]="panel() ? '' : null"
      (openSidebar)="open('playlists')" (openSettings)="open('settings')" />
    <div class="shade" [class.on]="panel() === 'playlists'" (click)="close()"></div>
    <aside [class.on]="panel() === 'playlists'" [attr.inert]="panel() === 'playlists' ? null : ''" aria-label="Playlists">
      <button class="close" (click)="close()"><span aria-hidden="true">‹</span> Close</button>
      <app-sidebar [touch]="true" (chosen)="play($event)" />
    </aside>
    @if (panel() === 'settings') { <app-mobile-settings (done)="close()" /> }
    @if (panel()) { <app-toast-host /> }
  `,
  styles: `
    :host { display: block; position: relative; height: 100%; overflow: hidden; -webkit-tap-highlight-color: transparent; }
    .shade { position: absolute; inset: 0; z-index: 9; background: rgba(0, 0, 0, .6); opacity: 0; pointer-events: none;
      transition: opacity .2s; }
    .shade.on { opacity: 1; pointer-events: auto; }
    aside { position: absolute; inset: 0 auto 0 0; z-index: 10; width: min(88%, 380px); display: flex; flex-direction: column;
      background: var(--panel); transform: translateX(-100%); visibility: hidden; transition: transform .22s ease-out, visibility .22s; }
    aside.on { transform: none; visibility: visible; box-shadow: 0 0 40px #000; }
    aside app-sidebar { flex: 1; border-radius: 0; }
    .close { flex: none; align-self: flex-start; height: 44px; padding: 0 16px; border: 0; background: none; color: var(--text-2);
      font: inherit; font-size: 15px; cursor: pointer; }
    app-toast-host { top: auto; bottom: 16px; width: 92%; }
    @media (prefers-reduced-motion: reduce) { aside, .shade { transition: none; } }
  `,
  host: {
    '(window:hashchange)': 'panel.set(panelInAddress())',
    '(document:keydown.escape)': 'escape($event)',
  },
})
export class Mobile {
  private readonly state = inject(PlaybackState);
  private readonly library = inject(MusicLibrary);
  private readonly nowPlaying = inject(NowPlaying);
  protected readonly panelInAddress = panelInAddress;
  protected readonly panel = signal<Panel>(panelInAddress());
  /** This page opened the panel, so Back closes it (rather than leaving Setlist). */
  private opened = false;

  constructor() {
    // The desktop's track table does this there: the queue follows the open playlist as it is edited
    // or reloaded, in the sort in effect (see PlaybackState.setDisplayed).
    const sort = computed(() => this.state.sortFor(this.state.selectedId()));
    const shown = computed(() => sortTracks(this.state.shownTracks(), sort(), this.state.sortValues()));
    effect(() => this.state.setDisplayed(this.state.selected()?.id ?? null, shown()));
    // Audio features only when that sort needs them: nothing here shows them.
    effect(() => {
      const ids = this.state.shownTracks().map(t => t.id);
      const by = sort()?.key;
      if (by && ids.length && FEATURE_SORTS.includes(by)) untracked(() => this.library.wantFeatures([], ids));
    });
  }

  protected open(panel: Panel): void {
    this.opened = true;
    location.hash = panel ?? '';
    this.panel.set(panel);
  }

  protected close(): void {
    this.panel.set(null);
    if (this.opened) history.back(); // the step open() added
    else history.replaceState(null, '', location.pathname + location.search);
    this.opened = false;
  }

  /** Esc closes the panel, unless something in it took the key (it clears the search first). */
  protected escape(e: Event): void {
    if (this.panel() && !e.defaultPrevented) this.close();
  }

  /** A playlist tapped in the sidebar plays from its first track, also if it is the one playing: the way to start it over. */
  protected play(id: string): void {
    this.nowPlaying.tapped();
    void this.state.startPlaylist(id, true);
    this.close();
  }
}
