/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Directive, ElementRef, OnDestroy, inject, output } from '@angular/core';

/** Emits true/false as the host element enters or leaves the visible part of its scroll container. */
@Directive({ selector: '[appInView]' })
export class InView implements OnDestroy {
  readonly inViewChange = output<boolean>();
  private visible = false;
  private readonly observer =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(entries => {
          const now = entries[entries.length - 1].isIntersecting;
          if (now !== this.visible) {
            this.visible = now;
            this.inViewChange.emit(now);
          }
        });

  constructor() {
    this.observer?.observe(inject<ElementRef<HTMLElement>>(ElementRef).nativeElement);
  }

  ngOnDestroy(): void {
    this.observer?.disconnect();
    if (this.visible) this.inViewChange.emit(false);
  }
}
