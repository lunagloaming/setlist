/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, ElementRef, effect, inject, viewChild } from '@angular/core';
import { Backup } from '../services/backup';

/**
 * The question whether to restore a backup (one from the cloud, newer than this browser's choices,
 * or a file just uploaded): a modal dialog in the middle of the window that blocks everything else
 * until it is answered either way, since keeping this browser's choices means the cloud backup is
 * replaced at the next backup. Escape and clicks outside don't close it.
 */
@Component({
  selector: 'app-restore-prompt',
  template: `
    <dialog #dialog aria-labelledby="restore-title" aria-describedby="restore-text" (cancel)="$event.preventDefault()">
      @if (backup.pending(); as p) {
        <h2 id="restore-title">Restore your backup?</h2>
        <div id="restore-text">
          <p>{{ p.from === 'cloud' ? 'The cloud has a backup' : 'This file is a backup' }} made
            <strong>{{ when(p.doc.savedAt) }}</strong>{{ p.from === 'cloud' ? ', newer than the choices in this browser (perhaps from another computer or browser)' : '' }}:</p>
          <ul>
            <li>{{ p.favourites }} favourites</li>
            <li>audio features for {{ p.doc.features.length.toLocaleString('en') }} tracks</li>
          </ul>
          <p><strong>Restore</strong> replaces this browser's favourites, hidden tracks and other choices with the backup's,
            then reloads Setlist.</p>
          @if (p.from === 'cloud') {
            <p><strong>Keep this browser's</strong> leaves them as they are; the cloud backup is then replaced by this
              browser's choices at the next backup (the backup service keeps its last 10 copies).</p>
          } @else {
            <p><strong>Keep this browser's</strong> leaves everything as it is.</p>
          }
        </div>
        <div class="buttons">
          <button class="keep" (click)="backup.decline()">Keep this browser's</button>
          <button class="restore" (click)="backup.accept()">Restore</button>
        </div>
      }
    </dialog>
  `,
  styles: `
    dialog { max-width: min(520px, 92vw); padding: 24px 28px; border: 1px solid var(--line-2); border-radius: 14px;
      background: #1e1e26; color: var(--text); box-shadow: 0 18px 60px rgba(0, 0, 0, .7); }
    dialog::backdrop { background: rgba(0, 0, 0, .65); backdrop-filter: blur(2px); }
    h2 { margin: 0 0 12px; font-size: 20px; }
    p, li { font-size: 14px; line-height: 1.5; color: var(--text-2); }
    p { margin: 0 0 10px; }
    strong { color: var(--text); }
    ul { margin: 0 0 12px; padding-left: 20px; }
    .buttons { display: flex; justify-content: flex-end; gap: 12px; margin-top: 18px; }
    button { border-radius: 999px; padding: 9px 20px; font: inherit; font-size: 14px; font-weight: 700; cursor: pointer; }
    .keep { background: none; border: 1px solid var(--line-2); color: var(--text); }
    .keep:hover { border-color: var(--text-2); }
    .restore { background: var(--accent); border: 1px solid var(--accent); color: #fff; }
  `,
})
export class RestorePrompt {
  protected readonly backup = inject(Backup);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  constructor() {
    effect(() => {
      const d = this.dialog().nativeElement;
      if (this.backup.pending() && !d.open) d.showModal?.();
      else if (!this.backup.pending() && d.open) d.close();
    });
  }

  protected when(iso: string): string {
    return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }
}
