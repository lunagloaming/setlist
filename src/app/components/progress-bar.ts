/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, computed, input } from '@angular/core';

/**
 * A thin bar along the top edge of its container (which must be positioned) showing how far some
 * loading has got; it fades out when `value` is null.
 */
@Component({
  selector: 'app-progress-bar',
  template: `<i [style.width.%]="pct()"></i>`,
  host: {
    role: 'progressbar',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    '[attr.aria-label]': 'label()',
    '[attr.title]': 'label()',
    '[attr.aria-valuenow]': 'pct()',
    '[attr.aria-hidden]': 'value() === null',
    '[class.on]': 'value() !== null',
  },
  styles: `
    :host { position: absolute; top: 0; left: 0; right: 0; height: 5px; opacity: 0; transition: opacity .4s;
      pointer-events: none; z-index: 5; }
    :host(.on) { opacity: 1; background: var(--line); }
    i { display: block; height: 100%; background: var(--accent); transition: width .3s ease-out; }
  `,
})
export class ProgressBar {
  /** 0..1 while loading; null when idle. */
  readonly value = input<number | null>(null);
  readonly label = input('Loading');
  protected readonly pct = computed(() => Math.round((this.value() ?? 1) * 100));
}
