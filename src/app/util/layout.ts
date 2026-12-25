/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
/** The two interfaces: the mobile one (portrait windows) and the desktop one (landscape). */
export type Layout = 'mobile' | 'desktop';

/** The layout the address forces with `?mobile` or `?desktop` (the first one named), if any. */
export function forcedLayout(search: string): Layout | null {
  for (const key of new URLSearchParams(search).keys()) {
    if (key === 'mobile' || key === 'desktop') return key;
  }
  return null;
}
