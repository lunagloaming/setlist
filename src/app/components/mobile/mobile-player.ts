/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { Emotionify } from '../../services/emotionify';
import { MobilePrefs } from '../../services/mobile-prefs';
import { MusicLibrary } from '../../services/music-library';
import { NowPlaying } from '../../services/now-playing';
import { PlaybackState } from '../../services/playback-state';
import { Toasts } from '../../services/toasts';
import { TrackActions } from '../../services/track-actions';
import { formatClock, formatTotal, plural } from '../../util/format';
import { swipeStep, trackCount } from '../../util/mobile';
import { Cover } from '../cover';
import { ToastHost } from '../toast-host';
import { FavouriteButtons } from './favourite-buttons';
import { Press } from './press';

/** The mobile interface's home: the current playlist, the playing track, and the buttons to sort it with. */
@Component({
  selector: 'app-mobile-player',
  imports: [Cover, FavouriteButtons, Press, ToastHost],
  template: `
    <header>
      <button class="icon" aria-label="Playlists" [attr.aria-expanded]="covered()" (click)="openSidebar.emit()">
        <svg viewBox="0 0 24 24"><path d="M4 6.5h16M4 12h16M4 17.5h16" /></svg>
      </button>
      @if (playlist(); as p) {
        @let mode = emotionify.modes().get(p.id);
        <app-cover [color]="p.color" [src]="p.imageUrl" [size]="48" [mark]="mode ? 'e' : undefined" [markInverted]="mode === 'desc'" />
        <div class="list">
          <h1>{{ p.name }}</h1>
          <p>{{ summary() }}</p>
          @if (p.owner) { <p class="owner">{{ p.owner }}</p> }
        </div>
      } @else {
        <div class="list"><h1>Setlist</h1><p>{{ library.busy() ? 'Loading your playlists…' : 'Choose a playlist' }}</p></div>
      }
      <button class="icon" aria-label="Settings" (click)="openSettings.emit()">
        <svg viewBox="0 0 24 24"><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="2.6" /><circle cx="8" cy="17" r="2.6" /></svg>
      </button>
    </header>

    <div class="art" (pointerdown)="down($event)" (pointerup)="up($event)" (pointercancel)="from = null">
      @if (state.current(); as t) {
        <div class="frame" [class.outside]="outside()" [style.background]="t.color">
          @if (t.largeImageUrl ?? t.imageUrl; as src) { <img [src]="src" alt="" draggable="false" /> }
          @if (outside()) { <span class="tag">picked in Spotify</span> }
        </div>
      } @else {
        <div class="frame idle">♪</div>
      }
      @if (!covered()) { <app-toast-host /> }
    </div>

    <div class="track">
      <p class="place">{{ place() }}</p>
      <h2>{{ state.current()?.title ?? 'Nothing playing' }}</h2>
      <p class="artist">{{ state.current()?.artists }}</p>
    </div>

    <div class="progress">
      <div class="rail"><i [style.width.%]="percent()"></i></div>
      <div class="times"><span>{{ clock(state.position()) }}</span><span>{{ rightTime() }}</span></div>
    </div>

    <div class="transport">
      <button aria-label="Previous track (hold to restart the playlist)" [holdMs]="800" (appPress)="previous($event)">
        <svg viewBox="0 0 24 24" class="solid"><path d="M4 5h2.4v14H4zM19 5.2v13.6L8 12z" /></svg>
      </button>
      <button class="skip" aria-label="Back 20 percent" (click)="seek(-0.2)">
        <svg viewBox="0 0 24 24" class="solid"><path d="M12 6v12L3 12zM21 6v12l-9-6z" /></svg><span>20%</span>
      </button>
      <button class="play" [attr.aria-label]="state.isPlaying() ? 'Pause' : 'Play'" (click)="toggle()">
        <svg viewBox="0 0 24 24" class="solid"><path [attr.d]="state.isPlaying() ? 'M6 4.5h4v15H6zM14 4.5h4v15h-4z' : 'M7.5 4v16L20 12z'" /></svg>
      </button>
      <button class="skip" aria-label="Forward 20 percent" (click)="seek(0.2)">
        <svg viewBox="0 0 24 24" class="solid"><path d="M12 6v12l9-6zM3 6v12l9-6z" /></svg><span>20%</span>
      </button>
      <button aria-label="Next track" (click)="step(1)">
        <svg viewBox="0 0 24 24" class="solid"><path d="M17.6 5H20v14h-2.4zM5 5.2v13.6L16 12z" /></svg>
      </button>
    </div>

    <div class="edits">
      <button [class.pending]="pending() === 'undo'" (click)="edit('undo')">Undo</button>
      <button class="delete" [class.pending]="pending() === 'delete'" (click)="edit('delete')">Delete</button>
    </div>

    <app-favourite-buttons />
  `,
  styles: `
    :host { display: flex; flex-direction: column; gap: 10px; height: 100%; max-width: 620px; margin: 0 auto;
      padding: 10px 16px calc(6px + env(safe-area-inset-bottom)); }
    button { font: inherit; color: inherit; border: 0; background: none; padding: 0; cursor: pointer; touch-action: manipulation; }
    h1, h2, p { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    svg { width: 24px; height: 24px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; display: block; }
    svg.solid { fill: currentColor; stroke-width: 1; stroke-linejoin: round; }
    header { display: flex; align-items: center; gap: 10px; }
    .icon { flex: none; width: 44px; height: 48px; border-radius: 10px; background: var(--panel); display: flex;
      align-items: center; justify-content: center; }
    .list { flex: 1; min-width: 0; }
    h1 { font-size: 16px; line-height: 1.25; font-weight: 700; }
    .list p { font-size: 13px; line-height: 1.3; color: var(--text-2); }
    .list .owner { font-size: 11px; line-height: 1.4; color: var(--muted); }
    .art { position: relative; flex: 1 1 0; min-height: 90px; display: flex; justify-content: center; touch-action: pan-y;
      user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
    .frame { position: relative; height: 100%; max-width: 100%; aspect-ratio: 1; border-radius: 10px; }
    .frame img { display: block; width: 100%; height: 100%; object-fit: cover; border-radius: inherit; }
    .frame.outside { box-shadow: 0 0 0 4px #555; }
    .idle { background: var(--panel); color: var(--line-2); display: flex; align-items: center; justify-content: center; font-size: 72px; }
    .tag { position: absolute; left: 50%; bottom: -4px; transform: translateX(-50%); padding: 4px 6px; border-radius: 4px;
      background: #555; color: #eee; font-size: 12px; font-weight: 700; line-height: 1; white-space: nowrap; }
    /* Messages: over the foot of the cover, clear of the playlist above and the buttons below. */
    app-toast-host { position: absolute; top: auto; bottom: 10px; left: 0; right: 0; transform: none; z-index: 5; }
    .place { font-size: 13px; line-height: 1.35; min-height: 1.35em; font-weight: 700; color: var(--accent); }
    h2 { font-size: 21px; line-height: 1.25; font-weight: 700; }
    .artist { font-size: 15px; line-height: 1.3; min-height: 1.3em; color: var(--text-2); }
    .rail { height: 4px; border-radius: 2px; background: var(--line); overflow: hidden; }
    .rail i { display: block; height: 100%; background: var(--accent); }
    .times { display: flex; justify-content: space-between; margin-top: 5px; font-size: 12px; line-height: 1.2;
      color: var(--text-2); font-variant-numeric: tabular-nums; }
    .transport { display: flex; align-items: center; justify-content: space-between; }
    .transport button { width: 54px; height: 54px; border-radius: 12px; display: flex; flex-direction: column; align-items: center;
      justify-content: center; -webkit-touch-callout: none; user-select: none; -webkit-user-select: none; }
    .transport .held { outline: 3px solid var(--accent); }
    .skip span { font-size: 11px; line-height: 1.1; font-weight: 600; color: var(--muted); }
    .transport .play { width: 68px; height: 68px; border-radius: 50%; background: var(--accent); color: #fff; }
    .play svg { width: 32px; height: 32px; }
    .edits { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .edits button { height: 44px; border-radius: 10px; background: var(--panel); font-size: 15px; font-weight: 600; }
    .edits .delete { background: none; border: 1px solid #ff6b5e; color: #ff8a7f; }
    .edits .pending { outline: 3px solid var(--text); outline-offset: -3px; }
    /* Short screens: the cover needs the room more than the buttons do. */
    @media (max-height: 700px) {
      :host { gap: 7px; --fav-height: 64px; }
      .transport .play { width: 56px; height: 56px; }
      .transport button { height: 48px; }
      .edits button { height: 38px; }
    }
  `,
})
export class MobilePlayer {
  /** The sidebar is over the player: messages show there instead. */
  readonly covered = input(false);
  readonly openSidebar = output<void>();
  readonly openSettings = output<void>();

  protected readonly state = inject(PlaybackState);
  protected readonly library = inject(MusicLibrary);
  protected readonly emotionify = inject(Emotionify);
  private readonly actions = inject(TrackActions);
  private readonly nowPlaying = inject(NowPlaying);
  private readonly prefs = inject(MobilePrefs);
  private readonly toasts = inject(Toasts);
  protected readonly clock = formatClock;

  /** The playlist playing, else the open one (which ▶ would play). */
  protected readonly playlist = computed(() => {
    const id = this.state.playingFrom ?? this.state.playingFromId() ?? this.state.selectedId();
    return [...this.library.targets(), ...this.library.sources()].find(p => p.id === id);
  });
  protected readonly summary = computed(() => {
    const p = this.playlist();
    if (!p) return '';
    const sec = this.library.durations().get(p.id);
    return `${plural(trackCount(p), 'track')}${sec ? `, ${formatTotal(sec)}` : ''}`;
  });
  /** The track was picked in a Spotify app: it isn't from the playlist shown. */
  protected readonly outside = computed(() => !!this.state.current() && !this.state.playingFrom);
  protected readonly place = computed(() => {
    const i = this.state.queueIndex();
    const n = this.state.queue().length;
    // One track only: most likely the queue is still being restored after a reload.
    return !this.outside() && i >= 0 && (n > 1 || this.playlistSize() === 1) ? `Track ${i + 1} of ${n}` : '';
  });
  private readonly playlistSize = computed(() => { const p = this.playlist(); return p ? trackCount(p) : 0; });
  protected readonly percent = computed(() => {
    const sec = this.state.current()?.durationSec;
    return sec ? Math.min(100, (this.state.position() / sec) * 100) : 0;
  });
  protected readonly rightTime = computed(() =>
    this.prefs.timeLeft() ? `-${formatClock(this.state.remaining())}` : formatClock(this.state.current()?.durationSec ?? 0));

  /** The edit button last pressed, until it is done. */
  protected readonly pending = signal<'undo' | 'delete' | null>(null);
  protected from: { x: number; y: number } | null = null;

  protected toggle(): void {
    this.nowPlaying.tapped();
    const open = this.state.selectedId();
    if (this.state.current()) this.state.toggle();
    else if (open) void this.state.startPlaylist(open);
  }

  protected step(by: 1 | -1): void {
    this.nowPlaying.tapped();
    if (this.state.current() && !(by > 0 ? this.state.next() : this.state.prev())) {
      this.toasts.show(by > 0 ? 'That was the last track' : 'This is the first track', 'edit', 2500, undefined, 'info');
    }
  }

  /** Previous track; held, the playlist again from its first track. */
  protected previous(held: boolean): void {
    const list = this.state.playingFrom;
    if (!held || !list) return this.step(-1);
    this.nowPlaying.tapped();
    void this.state.startPlaylist(list, true);
  }

  protected seek(fraction: number): void {
    this.nowPlaying.tapped();
    this.state.seekBy(fraction);
  }

  protected async edit(what: 'undo' | 'delete'): Promise<void> {
    this.nowPlaying.tapped();
    this.pending.set(what);
    await this.actions[what]();
    if (this.pending() === what) this.pending.set(null);
  }

  protected down(e: PointerEvent): void {
    this.from = (e.target as Element).closest('app-toast-host') ? null : { x: e.clientX, y: e.clientY };
    // Follow a mouse that leaves the cover too (a finger is followed anyway).
    if (this.from) (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  }

  /** Swipe the cover left for the next track, right for the previous one. */
  protected up(e: PointerEvent): void {
    const by = this.from ? swipeStep(e.clientX - this.from.x, e.clientY - this.from.y) : 0;
    this.from = null;
    if (by) this.step(by);
  }
}
