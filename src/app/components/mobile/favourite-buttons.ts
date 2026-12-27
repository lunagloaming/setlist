/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, computed, inject, signal } from '@angular/core';
import { CoverColors } from '../../services/cover-colors';
import { MobilePrefs } from '../../services/mobile-prefs';
import { MusicLibrary } from '../../services/music-library';
import { NowPlaying } from '../../services/now-playing';
import { PlaybackState } from '../../services/playback-state';
import { TrackActions } from '../../services/track-actions';
import { Playlist } from '../../models/playlist';
import { formatTotal, plural } from '../../util/format';
import { DRAG_PX, favouritePages, shortTotal, swipeStep, textColorOn, trackCount } from '../../util/mobile';
import { Press } from './press';

/** Two taps on the hint closer together than this (ms) are a double tap. */
const DOUBLE_TAP_MS = 400;

/**
 * The favourites as buttons in their covers' colours, six to a page: tap to move the playing track
 * there, hold to copy it. Swipe sideways, or tap the dots, for the next six. Double-tapping the hint
 * below them swaps what a tap and a hold do.
 */
@Component({
  selector: 'app-favourite-buttons',
  imports: [Press],
  template: `
    <div class="window" [class.tap-copies]="prefs.tapCopies()"
      (pointerdown)="down($event)" (pointermove)="move($event)" (pointerup)="up()" (pointercancel)="up()">
      <div class="pages" [class.following]="dragged() !== 0"
        [style.transform]="'translateX(calc(' + -page() + ' * (100% + 12px) + ' + dragged() + 'px))'">
        @for (favourites of pages(); track $index; let i = $index) {
          <div class="page" [attr.inert]="i === page() ? null : ''">
            @for (f of favourites; track f.p.id) {
              @let color = coverColors.of(f.p.imageUrl, f.p.color);
              <button class="fav" (appPress)="send(f.n, f.p, $event !== prefs.tapCopies())" [class.pending]="pending() === f.p.id"
                [class.here]="state.playingFrom === f.p.id" [style.background]="color" [style.color]="textOn(color)"
                [attr.aria-label]="label(f.p)">
                <span class="top"><b>{{ f.n }}</b><span class="name">{{ f.p.name }}</span></span>
                <span class="foot"><span>{{ count(f.p) }}</span><span>{{ time(library.durations().get(f.p.id)) }}</span></span>
              </button>
            } @empty {
              <p class="none">{{ library.busy() ? 'Loading your playlists…' : 'No favourites yet: open the sidebar (☰) and tap edit to choose some.' }}</p>
            }
          </div>
        }
      </div>
    </div>
    <div class="under">
      <span class="hint" (click)="hintTapped($event)">
        @if (prefs.tapCopies()) {
          Tap to <em>copy</em>, hold to <em>move</em>
        } @else {
          Tap to move, hold to copy
        }
      </span>
      @if (pages().length > 1) {
        <span class="dots">
          @for (p of pages(); track $index; let i = $index) {
            <button [attr.aria-label]="'Favourites, page ' + (i + 1) + ' of ' + pages().length"
              [attr.aria-current]="i === page()" (click)="turned.set(i)"><i></i></button>
          }
        </span>
      }
    </div>
  `,
  styles: `
    :host { display: block; }
    button { font: inherit; border: 0; cursor: pointer; touch-action: pan-y; }
    .window { overflow: hidden; touch-action: pan-y; padding: 4px; margin: -4px; }
    .pages { display: flex; gap: 12px; transition: transform .26s cubic-bezier(.2, .8, .2, 1); }
    .pages.following { transition: none; }
    .page { flex: 0 0 100%; min-width: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px;
      grid-auto-rows: var(--fav-height, 76px); align-content: start; }
    .fav { min-width: 0; padding: 7px 8px 6px; border-radius: 10px; display: flex; flex-direction: column;
      justify-content: space-between; text-align: left; box-shadow: inset 0 0 0 1px var(--line-2);
      user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; transition: transform .12s; }
    .top { display: flex; gap: 6px; align-items: flex-start; min-width: 0; }
    .top b { font-size: 22px; line-height: 1; font-weight: 800; }
    .name { min-width: 0; font-size: 13px; line-height: 1.15; font-weight: 600; overflow: hidden; overflow-wrap: anywhere;
      display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    .foot { display: flex; justify-content: space-between; gap: 4px; font-size: 12px; line-height: 1; font-weight: 600;
      white-space: nowrap; font-variant-numeric: tabular-nums; }
    .fav.held { outline: 3px solid var(--text); outline-offset: 1px; transform: scale(.97); }
    .fav.held b::before { content: '+'; }
    .tap-copies .fav.held b::before { content: '→'; }
    .fav.here { opacity: .4; }
    .fav.pending { outline: 3px solid var(--text); outline-offset: -3px; animation: pending .6s ease-in-out infinite alternate; }
    @media (max-width: 350px) { .name { font-size: 11px; } .top { gap: 4px; } }
    @keyframes pending { to { outline-color: transparent; } }
    @media (prefers-reduced-motion: reduce) { .fav.pending { animation: none; } .pages { transition: none; } }
    .none { grid-column: 1 / -1; margin: 0; display: flex; align-items: center; justify-content: center; text-align: center;
      border: 1px dashed var(--line-2); border-radius: 10px; padding: 0 16px; font-size: 14px; color: var(--muted); }
    .under { display: flex; align-items: center; justify-content: space-between; min-height: 32px; font-size: 12px;
      color: var(--muted); }
    .hint { line-height: 32px; cursor: default; touch-action: manipulation; user-select: none; -webkit-user-select: none;
      -webkit-tap-highlight-color: transparent; }
    .hint em { font-style: normal; color: var(--text); }
    .dots { display: flex; }
    .dots button { width: 32px; height: 32px; padding: 0; background: none; display: flex; align-items: center; justify-content: center; }
    .dots i { width: 8px; height: 8px; border-radius: 4px; background: var(--line-2); }
    .dots [aria-current=true] i { width: 18px; background: var(--text); }
  `,
})
export class FavouriteButtons {
  protected readonly library = inject(MusicLibrary);
  protected readonly state = inject(PlaybackState);
  protected readonly coverColors = inject(CoverColors);
  private readonly actions = inject(TrackActions);
  protected readonly prefs = inject(MobilePrefs);
  private readonly nowPlaying = inject(NowPlaying);

  protected readonly pages = computed(() => favouritePages(this.library.targets()));
  /** The page turned to; the one shown never lies past the last (favourites can be removed). */
  protected readonly turned = signal(0);
  protected readonly page = computed(() => Math.min(this.turned(), this.pages().length - 1));
  /** How far a finger has pulled the pages sideways (px). */
  protected readonly dragged = signal(0);
  /** The favourite last pressed, until its move or copy is done. */
  protected readonly pending = signal<string | null>(null);
  private lastHintTap = -Infinity;
  private from: { x: number; y: number } | null = null;

  protected readonly count = trackCount;
  protected readonly time = shortTotal;
  protected readonly textOn = textColorOn;

  protected label(p: Playlist): string {
    const sec = this.library.durations().get(p.id);
    const does = this.prefs.tapCopies() ? `Copy to ${p.name} (hold to move)` : `Move to ${p.name} (hold to copy)`;
    return `${does}; ${plural(trackCount(p), 'track')}${sec ? `, ${formatTotal(sec)}` : ''}`;
  }

  /** Counts the taps itself: not every phone's browser sends dblclick. */
  protected hintTapped(e: MouseEvent): void {
    const double = e.timeStamp - this.lastHintTap < DOUBLE_TAP_MS;
    this.lastHintTap = double ? -Infinity : e.timeStamp;
    if (double) this.prefs.tapCopies.update(v => !v);
  }

  protected async send(n: number, p: Playlist, copy: boolean): Promise<void> {
    this.nowPlaying.tapped();
    const page = this.page();
    this.pending.set(p.id);
    await this.actions.send(n, copy);
    if (this.pending() === p.id) this.pending.set(null);
    // Unless the user has turned the page meanwhile.
    if (!copy && this.prefs.backToFirst() && this.page() === page) this.turned.set(0);
  }

  protected down(e: PointerEvent): void {
    this.from = { x: e.clientX, y: e.clientY };
  }

  protected move(e: PointerEvent): void {
    if (!this.from || this.pages().length < 2) return;
    const dx = e.clientX - this.from.x;
    if (this.dragged() || (Math.abs(dx) > DRAG_PX && Math.abs(dx) > Math.abs(e.clientY - this.from.y))) this.dragged.set(dx);
  }

  protected up(): void {
    this.from = null;
    this.turned.set(Math.max(0, Math.min(this.pages().length - 1, this.page() + swipeStep(this.dragged()))));
    this.dragged.set(0);
  }
}
