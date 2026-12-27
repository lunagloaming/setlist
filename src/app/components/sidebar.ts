/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList, moveItemInArray } from '@angular/cdk/drag-drop';
import { Component, computed, DestroyRef, inject, input, output, signal } from '@angular/core';
import { PlaybackState } from '../services/playback-state';
import { MusicLibrary } from '../services/music-library';
import { matchesFilter } from '../util/format';
import { Playlist } from '../models/playlist';
import { InView } from './in-view';
import { PlaylistRow } from './playlist-row';
import { ProgressBar } from './progress-bar';
import { Backup } from '../services/backup';
import { Toasts } from '../services/toasts';

/** Where a new playlist goes among the favourites (from 0): number 7, just after the first six. */
const NEW_FAVOURITE_AT = 6;

@Component({
  selector: 'app-sidebar',
  imports: [PlaylistRow, InView, CdkDropList, CdkDrag, CdkDragHandle, ProgressBar],
  template: `
    <app-progress-bar [value]="library.progress()" label="Checking your playlists for changes" />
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
              [class.selected]="state.selectedId() === p.id" (click)="choose(p.id)"
              appInView (inViewChange)="seen(p.id, $event)" />
          </div>
        }
      </div>
    </section>
    <section class="sources" aria-label="Library">
      <header class="lib-head">
        <span>LIBRARY</span>
        @if (library.busy()) { <span class="spinner" role="status" aria-label="Loading playlists"></span> }
        <button class="new" aria-label="New playlist" title="Create a playlist, as favourite 7" [disabled]="creating()"
          (click)="create()">new</button>
      </header>
      <div class="search">
        <input #search type="search" placeholder="Search playlists" aria-label="Search playlists" [value]="filter()"
          (input)="filter.set($any($event.target).value)" (keydown.escape)="clearSearch(search, $event)" />
        @if (filter()) {
          <button class="clear" aria-label="Clear the search" title="Clear the search (Esc)"
            (click)="clearSearch(search)">×</button>
        }
      </div>
      <div class="list">
        @for (p of filtered(); track p.id) {
          <app-playlist-row [playlist]="p" [durationSec]="library.durations().get(p.id) ?? 0"
            [action]="editing() && !isFavourite(p.id) ? 'add' : null" (actionClick)="favourite(p.id)"
            [class.selected]="state.selectedId() === p.id" (click)="choose(p.id)"
              appInView (inViewChange)="seen(p.id, $event)" />
        } @empty {
          <p class="none">No playlists match.</p>
        }
      </div>
    </section>
    <section class="backup" aria-label="Backup">
      <header class="lib-head">
        <span>BACKUP</span>
        @if (backup.busy()) { <span class="spinner" role="status" aria-label="Backing up"></span> }
      </header>
      <div class="backup-row">
        @if (backup.cloudSavedAt(); as at) { <span class="last" [title]="at">Last cloud backup {{ lastBackup() }}</span> }
        <div class="combo">
          <button class="main" [disabled]="backup.busy()" (click)="backupMenu.set(false); backup.download()"
            title="Save a backup file of your favourites, hidden tracks, other choices and audio features">Download</button>
          <button class="more" aria-label="More backup choices" aria-haspopup="menu" [attr.aria-expanded]="backupMenu()"
            (click)="backupMenu.set(!backupMenu())">▾</button>
          @if (backupMenu()) {
            <div class="menu" role="menu">
              <button role="menuitem" (click)="backupMenu.set(false); backup.download()">Download</button>
              <button role="menuitem" (click)="backupMenu.set(false); backup.upload()">Upload</button>
              <button role="menuitem" class="sep" (click)="backupMenu.set(false); backup.cloud()"
                title="Back up to the cloud now (Ctrl+S or ⌘S; it also happens on its own, shortly after each change)">Cloud
                <span class="kbd">{{ saveKey }}</span></button>
            </div>
          }
        </div>
      </div>
    </section>
  `,
  styles: `
    :host { display: flex; flex-direction: column; min-height: 0; background: var(--panel); border-radius: 12px;
      padding: 8px; gap: 8px; position: relative; overflow: hidden; }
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
    .edit, .new { background: none; border: 0; padding: 0; cursor: pointer; font: inherit; font-size: 12px;
      font-weight: 400; letter-spacing: 0; color: var(--text-2); }
    .edit:hover, .new:hover:not(:disabled) { color: var(--accent); }
    .new { margin-left: auto; }
    .new:disabled { color: var(--muted); cursor: default; }
    .sources { flex: 1; min-height: 0; display: flex; flex-direction: column; border-top: 1px solid var(--line);
      padding-top: 12px; }
    header { font-size: 11px; letter-spacing: .1em; font-weight: 700; padding: 0 8px 10px; }
    .search { position: relative; display: flex; margin: 0 4px 10px; }
    input { flex: 1; min-width: 0; background: var(--field); border: 1px solid var(--line); border-radius: 999px;
      color: inherit; padding: 10px 34px 10px 14px; margin: 0; font: inherit; font-size: 13px; outline: none; }
    input:focus { border-color: var(--accent); }
    input::-webkit-search-cancel-button { display: none; } /* ours clears and lets go of the keys too */
    .clear { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); width: 24px; height: 24px;
      border: 0; border-radius: 50%; background: none; color: var(--muted); font-size: 18px; line-height: 1;
      padding: 0; cursor: pointer; }
    .clear:hover { color: var(--accent); background: var(--hover); }
    .lib-head { display: flex; align-items: center; gap: 8px; }
    .spinner { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--line-2);
      border-top-color: var(--accent); animation: spin .8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .list { overflow-y: auto; flex: 1; }
    .none { color: var(--muted); font-size: 13px; padding: 8px; }
    .backup { flex: none; border-top: 1px solid var(--line); padding-top: 12px; }
    .backup-row { display: flex; align-items: center; gap: 10px; padding: 0 4px 4px; }
    /* The button sits at the right; the last-backup note takes the space to its left. */
    .combo { position: relative; display: inline-flex; margin-left: auto; flex: none; }
    .combo > button { background: var(--field); border: 1px solid var(--line-2); color: var(--text); font: inherit;
      font-size: 13px; cursor: pointer; padding: 6px 12px; }
    .combo > button:hover:not(:disabled) { border-color: var(--text-2); }
    .combo > button:disabled { color: var(--muted); cursor: default; }
    .combo .main { border-radius: 999px 0 0 999px; }
    .combo .more { border-radius: 0 999px 999px 0; border-left: 0; padding: 6px 10px; }
    .combo .menu { position: absolute; bottom: calc(100% + 6px); right: 0; z-index: 10; min-width: 140px; padding: 4px;
      background: #282830; border-radius: 6px; box-shadow: 0 8px 24px rgba(0, 0, 0, .5); }
    .combo .menu button { display: block; width: 100%; background: none; border: 0; border-radius: 4px; padding: 8px 10px;
      color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
    .combo .menu button:hover, .combo .menu button:focus-visible { background: var(--selected); outline: none; }
    .combo .menu .kbd { float: right; margin-left: 16px; color: var(--muted); font-size: 11px; }
    .combo .menu .sep { border-top: 1px solid var(--line); border-radius: 0 0 4px 4px; margin-top: 4px; }
    /* In the mobile interface: sized for fingers (and 16px text, or iOS zooms in on the search box). */
    :host(.touch) input { font-size: 16px; }
    :host(.touch) .edit, :host(.touch) .new { font-size: 15px; padding: 8px 0 8px 24px; }
    :host(.touch) .grip { width: 36px; line-height: 44px; font-size: 20px; }
    :host(.touch) .clear { width: 36px; height: 36px; }
    :host(.touch) .combo > button { padding: 10px 14px; }
    .last { font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  `,
  host: {
    '[class.touch]': 'touch()',
    '(document:click)': 'closeBackupMenu($event)',
    '(document:keydown.escape)': 'backupMenu.set(false)',
  },
})
export class Sidebar {
  protected readonly library = inject(MusicLibrary);
  protected readonly state = inject(PlaybackState);
  protected readonly filter = signal('');
  /** The mobile interface's slide-in sidebar: choosing a playlist is left to it (see `chosen`). */
  readonly touch = input(false);
  /** With `touch`: a playlist was tapped (not while editing, when a tap that just misses a button means nothing). */
  readonly chosen = output<string>();

  protected choose(id: string): void {
    if (!this.touch()) void this.state.select(id);
    else if (!this.editing()) this.chosen.emit(id);
  }

  /** × or Esc: empty the search and leave the box, so the playback keys work again. */
  protected clearSearch(box: HTMLInputElement, e?: Event): void {
    e?.preventDefault();
    this.filter.set('');
    box.value = '';
    box.blur();
  }
  protected readonly editing = signal(false);
  protected readonly backup = inject(Backup);
  protected readonly backupMenu = signal(false);
  /** The cloud backup shortcut as this computer spells it. */
  protected readonly saveKey = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘S' : 'Ctrl+S';

  protected closeBackupMenu(e: MouseEvent): void {
    if (this.backupMenu() && !(e.target as Element | null)?.closest('.combo')) this.backupMenu.set(false);
  }

  /** The time, every 30 s, so "Last cloud backup …" keeps up while the window sits open. */
  private readonly now = signal(Date.now());
  private readonly clock = setInterval(() => this.now.set(Date.now()), 30_000);
  protected readonly lastBackup = computed(() => {
    const at = this.backup.cloudSavedAt();
    return at ? this.ago(at, this.now()) : '';
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => clearInterval(this.clock));
  }

  /** "just now", "5 min ago", "3 hr ago", "2 days ago", else the date. */
  private ago(iso: string, now: number): string {
    const min = Math.round((now - Date.parse(iso)) / 60_000);
    if (min < 1) return 'just now';
    if (min < 60) return `${min} min ago`;
    if (min < 24 * 60) return `${Math.round(min / 60)} hr ago`;
    if (min < 7 * 24 * 60) { const d = Math.round(min / (24 * 60)); return d === 1 ? 'a day ago' : `${d} days ago`; }
    return `on ${new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' })}`;
  }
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

  private readonly toasts = inject(Toasts);
  /** A new playlist is on its way to Spotify. */
  protected readonly creating = signal(false);

  /** Ask for a name, create the playlist, and make it favourite 7 (or the last, if there are fewer than six). */
  protected async create(): Promise<void> {
    const name = prompt('Name of the new playlist:')?.trim();
    if (!name) return;
    this.creating.set(true);
    try {
      const { id } = await this.library.createPlaylist(name);
      // As they are now: they may have changed while Spotify was busy.
      const next = this.draft() ?? this.library.targets().map(p => p.id);
      const ids = [...next.slice(0, NEW_FAVOURITE_AT), id, ...next.slice(NEW_FAVOURITE_AT)];
      if (this.draft()) this.draft.set(ids);
      this.library.setFavourites(ids);
    } catch (err) {
      console.warn('Could not create the playlist', err);
      this.toasts.show(`Couldn't create “${name}” on Spotify`);
    } finally {
      this.creating.set(false);
    }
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
