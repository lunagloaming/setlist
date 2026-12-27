/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { effect, Injectable, signal, WritableSignal } from '@angular/core';

const KEY = 'setlist.mobile';

function load(): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The mobile interface's own settings. They belong to this device: kept in localStorage, but left
 * out of backups (see SETTINGS_KEYS in backup), so a phone and a computer sharing the cloud backup
 * don't change each other's.
 */
@Injectable({ providedIn: 'root' })
export class MobilePrefs {
  private readonly saved = load();
  /** After a move, turn back to the first page of favourites. */
  readonly backToFirst = this.flag('backToFirst', true);
  /** On a favourite, a tap copies and a hold moves, rather than the other way round. */
  readonly tapCopies = this.flag('tapCopies', false);
  /** Right of the progress bar: the time left, rather than the track's length. */
  readonly timeLeft = this.flag('timeLeft', false);
  /** iOS: keep the track on the lock screen (see NowPlaying). */
  readonly lockScreen = this.flag('lockScreen', true);

  constructor() {
    effect(() => {
      const prefs = {
        backToFirst: this.backToFirst(), tapCopies: this.tapCopies(), timeLeft: this.timeLeft(), lockScreen: this.lockScreen(),
      };
      try {
        localStorage.setItem(KEY, JSON.stringify(prefs));
      } catch { /* storage full or disabled: only for this session */ }
    });
  }

  private flag(name: string, otherwise: boolean): WritableSignal<boolean> {
    const v = this.saved[name];
    return signal(typeof v === 'boolean' ? v : otherwise);
  }
}
