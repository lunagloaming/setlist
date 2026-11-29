/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
/**
 * Plain-DOM "offline" page, shown before Angular bootstraps. Calls `retry` when the
 * browser reports it is back online or the user presses the button.
 */
export function showOfflinePage(retry: () => void): void {
  const root = document.querySelector('app-root') ?? document.body;
  root.innerHTML = `
    <main class="offline" role="alert">
      <div class="offline-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="56" height="56" fill="none" stroke="currentColor" stroke-width="1.6"
          stroke-linecap="round" stroke-linejoin="round">
          <path d="M2 8.8a15 15 0 0 1 4.2-2.6M22 8.8a15 15 0 0 0-9.4-4.7M5 12.9a10 10 0 0 1 3.1-1.9M19 12.9a10 10 0 0 0-4-2.4M8.5 16.4a5 5 0 0 1 2.3-1.2M15.5 16.4a5 5 0 0 0-1.4-.9"/>
          <circle cx="12" cy="20" r=".8" fill="currentColor"/><path d="M3 3l18 18"/>
        </svg>
      </div>
      <h1>You appear to be offline.</h1>
      <p>Setlist needs a connection to reach Spotify. We'll reconnect automatically when you're back online.</p>
      <button type="button">Try again</button>
    </main>`;
  // Retry at most once per showing, whichever trigger fires first.
  const go = () => {
    window.removeEventListener('online', go);
    retry();
  };
  root.querySelector('button')!.addEventListener('click', go, { once: true });
  window.addEventListener('online', go);
}
