/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { computed, inject, Injectable, signal } from '@angular/core';
import { MusicLibrary } from './music-library';

/** Track table columns the user can show or hide (#, Title and Duration are always shown). */
export type OptionalColumn = 'album' | 'bpm' | 'key' | 'mood' | 'added';

export interface ColumnInfo {
  id: OptionalColumn;
  label: string;
  /** Grid track size. */
  width: string;
  /** Needs audio features, so unavailable when the source withholds them. */
  needsFeatures: boolean;
}

/** In display order. */
export const OPTIONAL_COLUMNS: readonly ColumnInfo[] = [
  { id: 'album', label: 'Album', width: 'minmax(120px, 2.5fr)', needsFeatures: false },
  { id: 'added', label: 'Date Added', width: '110px', needsFeatures: false },
  { id: 'bpm', label: 'BPM', width: '48px', needsFeatures: true },
  { id: 'key', label: 'Key', width: '56px', needsFeatures: true },
  { id: 'mood', label: 'Energy / valence', width: '100px', needsFeatures: true },
];

const COLUMNS_KEY = 'setlist.columns';

function load(): Partial<Record<OptionalColumn, boolean>> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const ids = new Set<string>(OPTIONAL_COLUMNS.map(c => c.id));
    return Object.fromEntries(Object.entries(v).filter(([k, on]) => ids.has(k) && typeof on === 'boolean'));
  } catch {
    return {};
  }
}

/**
 * Which optional columns the track table shows. Until the user chooses, everything is shown except
 * Date Added, which stands in for the feature columns when the source withholds features.
 */
@Injectable({ providedIn: 'root' })
export class TableColumns {
  private readonly library = inject(MusicLibrary);
  /** Explicit choices; a column not in here follows its default. */
  private readonly chosen = signal(load());

  /** Whether the user would see this column if it were available (ticked in the menu). */
  readonly ticked = computed(() => {
    const c = this.chosen();
    const features = this.library.featuresAvailable();
    return Object.fromEntries(OPTIONAL_COLUMNS.map(col =>
      [col.id, c[col.id] ?? (col.id === 'added' ? !features : true)])) as Record<OptionalColumn, boolean>;
  });

  readonly available = computed(() => {
    const features = this.library.featuresAvailable();
    return Object.fromEntries(OPTIONAL_COLUMNS.map(col => [col.id, features || !col.needsFeatures])) as Record<OptionalColumn, boolean>;
  });

  /** Shown: ticked and available. */
  readonly shown = computed(() => {
    const t = this.ticked(), a = this.available();
    return Object.fromEntries(OPTIONAL_COLUMNS.map(col => [col.id, t[col.id] && a[col.id]])) as Record<OptionalColumn, boolean>;
  });

  /** CSS grid-template-columns for the table rows, ending with the column-menu button's column. */
  readonly gridTemplate = computed(() => {
    const s = this.shown();
    return ['32px', 'minmax(180px, 3fr)', ...OPTIONAL_COLUMNS.filter(c => s[c.id]).map(c => c.width), '72px', '24px'].join(' ');
  });

  toggle(id: OptionalColumn): void {
    this.chosen.update(c => ({ ...c, [id]: !this.ticked()[id] }));
    try {
      localStorage.setItem(COLUMNS_KEY, JSON.stringify(this.chosen()));
    } catch { /* only for this session */ }
  }
}
