/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Directive, input, OnDestroy, output, signal } from '@angular/core';
import { DRAG_PX } from '../../util/mobile';

/**
 * A button that tells a tap from a hold: `appPress` hears whether it was held for `holdMs`. While
 * held that long it has the class `held`, so you know letting go counts as a hold.
 *
 * Decided as the finger lifts, not by the timer: phones only let a page start sound at the end of a
 * tap. And not in the click: Android sends none after a long press. A press that moves is a swipe,
 * and does nothing.
 */
@Directive({
  selector: 'button[appPress]',
  host: {
    '[class.held]': 'held()',
    '(pointerdown)': 'down($event)',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'up($event)',
    '(pointercancel)': 'drop()',
    '(pointerleave)': 'drop()',
    '(click)': 'click($event)',
    '(contextmenu)': '$event.preventDefault()', // Android's long-press menu
  },
})
export class Press implements OnDestroy {
  readonly holdMs = input(500);
  readonly appPress = output<boolean>();
  protected readonly held = signal(false);
  private start: { x: number; y: number; at: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastPointer = -Infinity;

  protected down(e: PointerEvent): void {
    if (e.button !== 0) return;
    this.drop();
    this.start = { x: e.clientX, y: e.clientY, at: e.timeStamp };
    this.timer = setTimeout(() => this.held.set(true), this.holdMs());
  }

  protected move(e: PointerEvent): void {
    if (this.start && Math.hypot(e.clientX - this.start.x, e.clientY - this.start.y) > DRAG_PX) this.drop();
  }

  protected up(e: PointerEvent): void {
    this.lastPointer = e.timeStamp;
    const start = this.start;
    this.drop();
    if (start) this.appPress.emit(e.timeStamp - start.at >= this.holdMs());
  }

  /** Only a click without a pointer (a keyboard, a screen reader): the others were dealt with in up(). */
  protected click(e: MouseEvent): void {
    if (e.detail === 0 && e.timeStamp - this.lastPointer > 700) this.appPress.emit(false);
  }

  protected drop(): void {
    this.start = null;
    clearTimeout(this.timer);
    this.held.set(false);
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
  }
}
