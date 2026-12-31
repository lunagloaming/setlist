/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

/** Controls logged by name. Any other could show the name of a playlist or a song: only its class is logged. */
const KNOWN = /^(Previous|Next|Play|Pause|Back 20 percent|Forward 20 percent|Seek|Undo|Delete|Playlists|Settings|Done)\b/;
const KEYS = new Set([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Backspace']);

/** What a control is called in the log. */
export function controlName(el: Element): string {
  if (el.classList.contains('fav')) return 'favourite';
  const known = KNOWN.exec(el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '')?.[1];
  return known ?? `other (${el.classList[0] ?? el.tagName.toLowerCase()})`;
}

/**
 * For the diagnostic log: each press of a button, as the browser reports it. A touch gives a "down" and a
 * "click"; one that gives two clicks, or none ("cancel"), shows here. Also the keys that control playback.
 */
export function watchPresses(doc: Document, log: (data: Record<string, unknown>) => void): void {
  const button = (e: Event) => (e.target instanceof Element ? e.target.closest('button, input[type=range]') : null);
  for (const [type, what] of [['pointerdown', 'down'], ['pointercancel', 'cancel'], ['click', 'click']] as const) {
    doc.addEventListener(type, e => {
      const el = button(e);
      // `at`: when it happened by the browser's own clock, which tells a late event from a second press.
      if (el) log({ what, control: controlName(el), at: Math.round(e.timeStamp), count: (e as UIEvent).detail });
    }, { capture: true, passive: true });
  }
  doc.addEventListener('keydown', e => {
    if (!KEYS.has(e.key) || (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]'))) return;
    log({ what: 'key', control: e.key === ' ' ? 'Space' : e.key, at: Math.round(e.timeStamp), repeat: e.repeat });
  }, { capture: true });
}
