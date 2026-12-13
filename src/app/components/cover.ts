/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, ElementRef, OnDestroy, computed, inject, input, signal } from '@angular/core';

/**
 * Square artwork: the image when given and loadable, otherwise a placeholder colour.
 * The image is only requested once the cover is on (or just about to be on) screen, so
 * off-screen rows never compete with what the user is looking at.
 */
@Component({
  selector: 'app-cover',
  template: `
    @if (src() && near() && !failed()) {
      <img [src]="src()" alt="" decoding="async" (error)="failed.set(true)" />
    }
    @if (mark(); as m) {
      <span class="mark" [class.inverted]="markInverted()" [style.--mark.px]="markSize()">{{ m }}</span>
    }
  `,
  host: { '[style.background]': 'color()', '[style.width.px]': 'size()', '[style.height.px]': 'size()',
    '[style.border-radius.px]': 'size() * 0.1' },
  styles: `
    :host { display: block; flex: none; overflow: hidden; position: relative; }
    /* Small badge in the bottom-right corner (e.g. the Emotionify "e"). */
    .mark { position: absolute; right: 2px; bottom: 2px; width: var(--mark); height: var(--mark); border-radius: 50%;
      display: flex; align-items: center; justify-content: center; font-size: calc(var(--mark) * .7); font-weight: 700;
      line-height: 1; background: #d0d0d6; color: #222; box-shadow: 0 0 0 1px rgba(0,0,0,.35); }
    .mark.inverted { background: #000; color: #d0d0d6; box-shadow: 0 0 0 1px rgba(208,208,214,.35); }
    img { display: block; width: 100%; height: 100%; object-fit: cover; }
  `,
})
export class Cover implements OnDestroy {
  readonly color = input.required<string>();
  readonly src = input<string | undefined>();
  readonly size = input(40);
  /** Badge text for the bottom-right corner; none when undefined. */
  readonly mark = input<string | undefined>();
  /** Badge in inverted colours (light on black). */
  readonly markInverted = input(false);
  protected readonly markSize = computed(() => Math.max(14, Math.round(this.size() * 0.22)));
  protected readonly failed = signal(false);
  protected readonly near = signal(typeof IntersectionObserver === 'undefined');
  private readonly observer =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(entries => {
          if (entries.some(e => e.isIntersecting)) {
            this.near.set(true);
            this.observer?.disconnect();
          }
        }, { rootMargin: '120px' });

  constructor() {
    this.observer?.observe(inject<ElementRef<HTMLElement>>(ElementRef).nativeElement);
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
  }
}
