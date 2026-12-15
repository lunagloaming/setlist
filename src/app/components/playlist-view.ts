/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, computed, effect, inject, signal } from '@angular/core';
import { PlaybackState } from '../services/playback-state';
import { formatTotal, plural } from '../util/format';
import { Emotionify } from '../services/emotionify';
import { Cover } from './cover';
import { CoverMenuState } from './cover-menu';
import { TrackTable } from './track-table';
import { ProgressBar } from './progress-bar';

@Component({
  selector: 'app-playlist-view',
  imports: [Cover, TrackTable, ProgressBar],
  template: `
    <app-progress-bar [value]="state.loadProgress()" label="Loading tracks" />
    @if (state.selected(); as p) {
      <header [style.--tint]="p.color">
        @let mode = emotionify.modes().get(p.id);
        <app-cover [color]="p.color" [src]="p.largeImageUrl ?? p.imageUrl" [size]="144"
          [mark]="mode ? 'e' : undefined" [markInverted]="mode === 'desc'"
          (contextmenu)="coverMenu.show($event, p.id)" />
        <div class="meta">
          <h1>{{ p.name }}</h1>
          <p>{{ summary() }}</p>
          @if (p.owner) { <p class="owner">Owner: {{ p.owner }}</p> }
        </div>
      </header>
      <div class="buttons">
        <button class="play" aria-label="Play" (click)="playAll()">▶</button>
        @if (p.hiddenIds?.length) {
          <div class="hidden-menu">
            <button class="pill" aria-haspopup="menu" [attr.aria-expanded]="menuOpen()" (click)="menuOpen.set(!menuOpen())"
              title="{{ hiddenNote() }}">Some tracks are hidden ▾</button>
            @if (menuOpen()) {
              <div class="menu" role="menu">
                <button role="menuitemcheckbox" [attr.aria-checked]="state.showHidden()" (click)="toggleShow()">
                  <span class="check">{{ state.showHidden() ? '✓' : '' }}</span>Show hidden tracks
                </button>
                <button role="menuitem" (click)="reset()"><span class="check"></span>Reset hidden tracks</button>
              </div>
            }
          </div>
        }
      </div>
      @if (state.loadError(); as err) {
        <p class="error" role="alert">Couldn't load this playlist: {{ err }}
          <button class="pill" (click)="retry(p.id)">Retry</button></p>
      } @else if (state.loading() && !p.tracks.length) {
        <p class="loading" role="status">Loading tracks…</p>
      }
      <app-track-table [tracks]="state.shownTracks()" />
    }
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; border-radius: 12px; overflow: hidden; position: relative;
      background: linear-gradient(180deg, color-mix(in srgb, var(--accent) 28%, #101018) 0, var(--panel) 340px); }
    header { display: flex; gap: 20px; align-items: flex-end; padding: 22px 20px 0; }
    h1 { margin: 0; font-size: 44px; line-height: 1.1; font-weight: 800; }
    p { margin: 8px 0 0; font-size: 13px; color: var(--text-2); }
    .owner { margin-top: 4px; font-size: 11px; color: var(--muted); }
    .loading { padding: 0 20px 8px; }
    .error { padding: 0 20px 8px; color: var(--text); display: flex; gap: 12px; align-items: center; }
    .meta { padding-bottom: 6px; min-width: 0; }
    .buttons { display: flex; gap: 14px; align-items: center; padding: 28px 20px 18px; }
    .play { width: 48px; height: 48px; border-radius: 50%; border: 0; background: var(--accent);
      color: #fff; font-size: 18px; cursor: pointer; }
    .hidden-menu { position: relative; margin-left: auto; }
    .pill { background: none; border: 1px solid var(--line-2); border-radius: 999px; padding: 6px 14px;
      color: var(--text-2); font: inherit; font-size: 13px; cursor: pointer; }
    .pill:hover, .pill[aria-expanded="true"] { color: var(--text); border-color: var(--text-2); }
    .menu { position: absolute; top: calc(100% + 6px); right: 0; z-index: 10; min-width: 220px; padding: 4px;
      background: #282830; border-radius: 6px; box-shadow: 0 8px 24px rgba(0, 0, 0, .5); }
    .menu button { display: flex; width: 100%; align-items: center; background: none; border: 0; border-radius: 4px;
      padding: 9px 10px; color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
    .menu button:hover, .menu button:focus-visible { background: var(--selected); outline: none; }
    .check { width: 20px; color: var(--accent); }
  `,
  host: {
    '(document:click)': 'closeOnOutside($event)',
    '(document:keydown.escape)': 'menuOpen.set(false)',
  },
})
export class PlaylistView {
  protected readonly state = inject(PlaybackState);
  protected readonly emotionify = inject(Emotionify);
  protected readonly coverMenu = inject(CoverMenuState);
  protected readonly summary = computed(() => {
    const p = this.state.selected();
    if (!p) return '';
    // Until every track is in, the running time isn't known.
    return `${plural(p.tracks.length, 'track')}, ${p.unloaded ? `${p.unloaded.toLocaleString()} still to load` : formatTotal(p.durationSec)}`;
  });

  protected readonly menuOpen = signal(false);

  constructor() {
    // A different playlist starts with the menu closed.
    effect(() => {
      this.state.selectedId();
      this.menuOpen.set(false);
    });
  }

  protected readonly hiddenNote = computed(() => {
    const n = this.state.selected()?.hiddenIds?.length ?? 0;
    return `${plural(n, 'track')} you moved out can't be removed from this playlist, so Setlist hides ${n === 1 ? 'it' : 'them'}`;
  });

  protected retry(id: string): void {
    void this.state.select(id);
  }

  protected playAll(): void {
    this.state.playFirst();
  }

  protected toggleShow(): void {
    this.state.showHidden.update(v => !v);
    this.menuOpen.set(false);
  }

  protected reset(): void {
    this.menuOpen.set(false);
    void this.state.resetHidden();
  }

  protected closeOnOutside(e: MouseEvent): void {
    if (this.menuOpen() && !(e.target as Element | null)?.closest('.hidden-menu')) this.menuOpen.set(false);
  }
}
