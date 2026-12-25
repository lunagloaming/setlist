/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, computed, inject, input, output } from '@angular/core';
import { Playlist } from '../models/playlist';
import { formatTotal, plural } from '../util/format';
import { Emotionify } from '../services/emotionify';
import { Cover } from './cover';
import { CoverMenuState } from './cover-menu';

@Component({
  selector: 'app-playlist-row',
  imports: [Cover],
  template: `
    @let mode = emotionify.modes().get(playlist().id);
    <app-cover [color]="playlist().color" [src]="playlist().imageUrl" [size]="40"
      [mark]="mode ? 'e' : undefined" [markInverted]="mode === 'desc'"
      (contextmenu)="coverMenu.show($event, playlist().id)" />
    <div class="text">
      <div class="name">
        @if (number(); as n) { <span class="badge">{{ n }}</span> }
        <span class="title">{{ playlist().name }}</span>
      </div>
      <div class="sub">
        <span>{{ plural(playlist().trackCount ?? playlist().trackIds.length, 'track') }}</span>
        @if (durationSec() > 0) { <span>{{ total() }}</span> }
      </div>
    </div>
    @if (action(); as a) {
      <button class="act" [class]="'act ' + a" [attr.aria-label]="a === 'add' ? 'Add to favourites' : 'Remove from favourites'"
        (click)="$event.stopPropagation(); actionClick.emit()">{{ a === 'add' ? '+' : '−' }}</button>
    }
  `,
  styles: `
    .act { flex: none; width: 24px; height: 24px; border-radius: 50%; border: 0; color: #fff; font-size: 16px;
      line-height: 1; cursor: pointer; padding: 0; }
    .act.remove { background: #d32f2f; }
    .act.add { background: #2e9e48; }
    :host-context(.touch) .act { width: 36px; height: 36px; font-size: 22px; }
    .act:hover { filter: brightness(1.2); }
    :host { display: flex; gap: 12px; align-items: center; padding: 5px 8px; border-radius: 8px; cursor: pointer; }
    :host(:hover) { background: var(--hover); }
    :host(.selected) { background: var(--selected); }
    .text { flex: 1; min-width: 0; }
    .name { display: flex; gap: 6px; align-items: center; font-size: 13px; }
    .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .badge { flex: none; background: var(--accent-soft); color: var(--accent-ink); border-radius: 4px;
      font-size: 10px; font-weight: 700; padding: 1px 5px; }
    .sub { display: flex; justify-content: space-between; font-size: 11px; color: var(--muted); margin-top: 2px; }
  `,
})
export class PlaylistRow {
  protected readonly emotionify = inject(Emotionify);
  protected readonly coverMenu = inject(CoverMenuState);
  readonly playlist = input.required<Playlist>();
  readonly number = input<number | null>(null);
  /** Edit-mode button: add to / remove from favourites. */
  readonly action = input<'add' | 'remove' | null>(null);
  readonly actionClick = output<void>();
  readonly plural = plural;
  readonly total = computed(() => formatTotal(this.durationSec()));
  // Duration is derived from track ids via the pool-free estimate supplied by the parent.
  readonly durationSec = input(0);
}
