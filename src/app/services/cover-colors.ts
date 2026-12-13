/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Injectable, signal } from '@angular/core';

const COVER_COLORS_KEY = 'setlist.coverColors';
/** Remember at most this many covers' colours (each entry is ~120 bytes). */
const MAX_REMEMBERED = 300;
/** The cover is scaled down to this many pixels square before averaging. */
const SAMPLE = 16;

function load(): Map<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(COVER_COLORS_KEY) ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return new Map();
    return new Map(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return new Map();
  }
}

/** Average colour of an image, as rgb(), or undefined if it can't be read. */
async function averageColor(url: string): Promise<string | undefined> {
  const img = new Image();
  img.crossOrigin = 'anonymous'; // Spotify's image servers allow it; without it the pixels can't be read
  img.src = url;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SAMPLE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return undefined;
  ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE);
  const px = ctx.getImageData(0, 0, SAMPLE, SAMPLE).data;
  let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3] / 255;
    r += px[i] * a; g += px[i + 1] * a; b += px[i + 2] * a; n += a;
  }
  if (!n) return undefined;
  return `rgb(${Math.round(r / n)} ${Math.round(g / n)} ${Math.round(b / n)})`;
}

/** Average colours of playlist covers, by image URL; worked out once and remembered in the browser. */
@Injectable({ providedIn: 'root' })
export class CoverColors {
  readonly colors = signal<ReadonlyMap<string, string>>(load());
  private readonly pending = new Set<string>();

  /** The cover's average colour if known; otherwise `fallback`, and it is worked out in the background. */
  of(url: string | undefined, fallback: string): string {
    if (!url) return fallback;
    const known = this.colors().get(url);
    if (known) return known;
    if (!this.pending.has(url)) {
      this.pending.add(url);
      // Not during change detection: the result updates the signal.
      queueMicrotask(() => void averageColor(url).then(c => c && this.remember(url, c), () => {}));
    }
    return fallback;
  }

  private remember(url: string, color: string): void {
    const next = new Map(this.colors());
    next.delete(url);
    next.set(url, color);
    while (next.size > MAX_REMEMBERED) next.delete(next.keys().next().value!);
    this.colors.set(next);
    try {
      localStorage.setItem(COVER_COLORS_KEY, JSON.stringify(Object.fromEntries(next)));
    } catch { /* only for this session */ }
  }
}
