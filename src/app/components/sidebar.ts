/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList, moveItemInArray } from '@angular/cdk/drag-drop';
import { Component, computed, inject, signal } from '@angular/core';
import { PlaybackState } from '../services/playback-state';
import { MusicLibrary } from '../services/music-library';
import { matchesFilter } from '../util/format';
import { Playlist } from '../models/playlist';
import { InView } from './in-view';
import { PlaylistRow } from './playlist-row';

@Component({
  selector: 'app-sidebar',
  imports: [PlaylistRow, InView, CdkDropList, CdkDrag, CdkDragHandle],
  template: `
    <div class="progress" [class.on]="library.progress() !== null" role="progressbar" aria-label="Checking playlists"
      aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="progressPct()" [attr.aria-hidden]="library.progress() === null"
      title="Checking your playlists for changes">
      <i [style.width.%]="progressPct()"></i>
    </div>
    <section class="targets" aria-label="Favourites">
      <header class="fav-head">
        <span>FAVOURITES</span>
        <button class="edit" (click)="editing() ? done() : edit()">{{ editing() ? 'done' : 'edit' }}</button>
      </header>
      <div cdkDropList (cdkDropListDropped)="reorder($event)">
        @for (p of favourites(); track p.id; let i = $index) {
          <div class="fav" cdkDrag [cdkDragDisabled]="!editing()" cdkDragLockAxis="y">
            @if (editing()) {
              <span class="grip" cdkDragHandle aria-label="Drag to reorder" title="Drag to reorder">⠿</span>
            }
            <app-playlist-row [playlist]="p" [number]="i + 1" [durationSec]="library.durations().get(p.id) ?? 0"
              [action]="editing() ? 'remove' : null" (actionClick)="unfavourite(p.id)"
              [class.selected]="state.selectedId() === p.id" (click)="state.select(p.id)"
              appInView (inViewChange)="seen(p.id, $event)" />
          </div>
        }
      </div>
    </section>
    <section class="sources" aria-label="Library">
      <header class="lib-head">
        <span>LIBRARY</span>
        @if (library.busy()) { <span class="spinner" role="status" aria-label="Loading playlists"></span> }
      </header>
      <input type="search" placeholder="Search playlists" aria-label="Search playlists" [value]="filter()"
        (input)="filter.set($any($event.target).value)" />
      <div class="list">
        @for (p of filtered(); track p.id) {
          <app-playlist-row [playlist]="p" [durationSec]="library.durations().get(p.id) ?? 0"
            [action]="editing() && !isFavourite(p.id) ? 'add' : null" (actionClick)="favourite(p.id)"
            [class.selected]="state.selectedId() === p.id" (click)="state.select(p.id)"
              appInView (inViewChange)="seen(p.id, $event)" />
        } @empty {
          <p class="none">No playlists match.</p>
        }
      </div>
    </section>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; background: var(--panel); border-radius: 12px;
      padding: 8px; gap: 8px; position: relative; overflow: hidden; }
    /* Library check progress: a thin bar along the top edge, above Favourites. */
    .progress { position: absolute; top: 0; left: 0; right: 0; height: 5px; opacity: 0; transition: opacity .4s;
      pointer-events: none; }
    .progress.on { opacity: 1; background: var(--line); }
    .progress i { display: block; height: 100%; background: var(--accent); transition: width .3s ease-out; }
    .targets { flex: 0 1 auto; max-height: 60%; overflow-y: auto; padding: 8px 0 0; }
    .targets header { padding-top: 4px; }
    .fav { display: flex; align-items: center; background: var(--panel); }
    .fav app-playlist-row { flex: 1; min-width: 0; }
    .grip { flex: none; width: 20px; text-align: center; color: var(--muted); cursor: grab; font-size: 16px;
      touch-action: none; user-select: none; }
    .grip:active { cursor: grabbing; }
    .cdk-drag-preview { box-shadow: 0 6px 18px rgba(0,0,0,.5); border-radius: 8px; background: var(--field);
      display: flex; align-items: center; }
    .cdk-drag-placeholder { opacity: .3; }
    .cdk-drag-animating, .fav.cdk-drop-list-dragging { transition: transform 150ms ease; }
    .cdk-drop-list-dragging .fav:not(.cdk-drag-placeholder) { transition: transform 150ms ease; }
    .fav-head { display: flex; justify-content: space-between; align-items: center; }
    .edit { background: none; border: 0; padding: 0; cursor: pointer; font: inherit; font-size: 12px;
      font-weight: 400; letter-spacing: 0; color: var(--text-2); }
    .edit:hover { color: var(--accent); }
    .sources { flex: 1; min-height: 0; display: flex; flex-direction: column; border-top: 1px solid var(--line);
      padding-top: 12px; }
    header { font-size: 11px; letter-spacing: .1em; font-weight: 700; padding: 0 8px 10px; }
    input { background: var(--field); border: 1px solid var(--line); border-radius: 999px; color: inherit;
      padding: 10px 14px; margin: 0 4px 10px; font: inherit; font-size: 13px; outline: none; }
    input:focus { border-color: var(--accent); }
    .lib-head { display: flex; align-items: center; gap: 8px; }
    .spinner { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--line-2);
      border-top-color: var(--accent); animation: spin .8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .list { overflow-y: auto; flex: 1; }
    .none { color: var(--muted); font-size: 13px; padding: 8px; }
  `,
})
export class Sidebar {
  protected readonly library = inject(MusicLibrary);
  protected readonly state = inject(PlaybackState);
  protected readonly filter = signal('');
  protected readonly progressPct = computed(() => Math.round((this.library.progress() ?? 1) * 100));
  protected readonly editing = signal(false);
  /** Uncommitted favourite ids while editing; null otherwise. */
  private readonly draft = signal<string[] | null>(null);
  private readonly everything = computed(() => [...this.library.targets(), ...this.library.sources()]);

  protected readonly favourites = computed<Playlist[]>(() => {
    const d = this.draft();
    if (!d) return this.library.targets();
    const byId = new Map(this.everything().map(p => [p.id, p]));
    return d.flatMap(id => byId.get(id) ?? []);
  });
  private readonly librarySources = computed<Playlist[]>(() => {
    const d = this.draft();
    // Favourites live in their own list, and only show here when searching.
    const list = this.filter().trim()
      ? this.everything()
      : d
        ? this.everything().filter(p => !new Set(d).has(p.id))
        : this.library.sources();
    // Latest modified first where known; otherwise keep the order received (sort is stable).
    return [...list].sort((a, b) => (b.modified ?? '').localeCompare(a.modified ?? ''));
  });
  protected readonly filtered = computed(() =>
    this.librarySources().filter(p => matchesFilter(p.name, this.filter())));

  private readonly favouriteIds = computed(() => new Set(this.favourites().map(p => p.id)));
  protected isFavourite(id: string): boolean { return this.favouriteIds().has(id); }

  protected edit(): void {
    this.draft.set(this.library.targets().map(p => p.id));
    this.editing.set(true);
  }
  protected done(): void {
    this.draft.set(null);
    this.editing.set(false);
  }

  /** Every change is saved as it is made, so a refresh in the middle of editing loses nothing. */
  private change(update: (ids: string[]) => string[]): void {
    const d = this.draft();
    if (!d) return;
    const next = update(d);
    this.draft.set(next);
    this.library.setFavourites(next);
  }

  protected reorder(e: CdkDragDrop<unknown>): void {
    this.change(d => {
      const next = [...d];
      moveItemInArray(next, e.previousIndex, e.currentIndex);
      return next;
    });
  }
  private readonly onScreen = new Set<string>();
  private reportTimer: ReturnType<typeof setTimeout> | undefined;
  /** Row scrolled into/out of view; tell the library once scrolling settles. */
  protected seen(id: string, visible: boolean): void {
    if (visible) this.onScreen.add(id); else this.onScreen.delete(id);
    clearTimeout(this.reportTimer);
    this.reportTimer = setTimeout(() => {
      const ordered = [...this.favourites(), ...this.filtered()].map(p => p.id).filter(i => this.onScreen.has(i));
      this.library.setVisible(ordered);
    }, 120);
  }

  protected unfavourite(id: string): void { this.change(d => d.filter(x => x !== id)); }
  protected favourite(id: string): void { this.change(d => (d.includes(id) ? d : [...d, id])); }
}
