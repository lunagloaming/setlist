/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { DestroyRef, inject, Injectable, signal } from '@angular/core';
import { forcedLayout, Layout } from '../util/layout';

/**
 * Which interface to show: the one `?mobile` or `?desktop` in the address forces, else the mobile
 * one while the window is taller than it is wide, and the desktop one otherwise. It follows the
 * window: turning a phone switches over, and playback carries on (it lives in the services).
 */
@Injectable({ providedIn: 'root' })
export class LayoutMode {
  private readonly forced = forcedLayout(location.search);
  private readonly portrait = typeof matchMedia === 'undefined' ? null : matchMedia('(orientation: portrait)');
  readonly layout = signal<Layout>(this.wanted());

  constructor() {
    if (this.forced || !this.portrait) return;
    const follow = () => {
      // In some browsers an on-screen keyboard shrinks the window until it counts as landscape:
      // don't pull the search box out from under it. Looked at again once the box loses the focus.
      if (!document.activeElement?.matches('input:not([type=range], [type=checkbox], [type=radio]), textarea')) {
        this.layout.set(this.wanted());
      }
    };
    const later = () => setTimeout(follow, 300); // the keyboard takes a moment to go
    this.portrait.addEventListener('change', follow);
    document.addEventListener('focusout', later);
    inject(DestroyRef).onDestroy(() => {
      this.portrait?.removeEventListener('change', follow);
      document.removeEventListener('focusout', later);
    });
  }

  private wanted(): Layout {
    return this.forced ?? (this.portrait?.matches ? 'mobile' : 'desktop');
  }
}
