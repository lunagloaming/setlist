/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Injectable, signal } from '@angular/core';
import { logEvent } from '../util/remote-log';

/** A button on a toast: pressing it runs `run` and dismisses the toast. */
export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  key: string;
  text: string;
  action?: ToastAction;
  /** 'info': a notice, styled calmly; otherwise a problem (the default). */
  tone?: 'info';
}

/** Short messages that dismiss themselves. */
@Injectable({ providedIn: 'root' })
export class Toasts {
  readonly items = signal<Toast[]>([]);
  private nextId = 1;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Show a message. A message with the same `key` replaces the earlier one instead of stacking. */
  show(text: string, key = text, ms = 5000, action?: ToastAction, tone?: 'info'): void {
    if (tone !== 'info') logEvent('message', { key: key === text ? undefined : key, text: text.replace(/“[^”]*”/g, '“…”') });
    this.dismiss(key);
    this.items.update(l => [...l, { id: this.nextId++, key, text, ...(action && { action }), ...(tone && { tone }) }]);
    this.timers.set(key, setTimeout(() => this.dismiss(key), ms));
  }

  dismiss(key: string): void {
    clearTimeout(this.timers.get(key));
    this.timers.delete(key);
    this.items.update(l => (l.some(t => t.key === key) ? l.filter(t => t.key !== key) : l));
  }
}
