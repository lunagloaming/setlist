/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Component, inject } from '@angular/core';
import { Toasts } from '../services/toasts';

/** Toasts slide in from the top of the screen; click one to dismiss it early. */
@Component({
  selector: 'app-toast-host',
  template: `
    @for (t of toasts.items(); track t.id) {
      <div class="toast" [class.info]="t.tone === 'info'" [attr.role]="t.tone === 'info' ? 'status' : 'alert'" (click)="toasts.dismiss(t.key)">{{ t.text }}
        @if (t.action; as a) {
          <button class="action" (click)="$event.stopPropagation(); toasts.dismiss(t.key); a.run()">{{ a.label }}</button>
        }
      </div>
    }
  `,
  styles: `
    :host { position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: 100; display: flex;
      flex-direction: column; gap: 8px; align-items: center; pointer-events: none; }
    .toast { pointer-events: auto; cursor: pointer; max-width: min(560px, 90vw); padding: 10px 18px;
      border-radius: 10px; background: #2a1618; color: #ffd9d6; border: 1px solid #7a2e2a; font-size: 13px;
      box-shadow: 0 6px 24px rgba(0,0,0,.5); animation: drop .22s ease-out; }
    .toast.info { background: #1c1f2b; color: #dde3ff; border-color: #3d4766; }
    .toast.info .action { border-color: #dde3ff; color: #dde3ff; }
    .toast.info .action:hover { background: #dde3ff; color: #1c1f2b; }
    .action { margin-left: 12px; padding: 3px 12px; border-radius: 999px; border: 1px solid #ffd9d6; background: none;
      color: #ffd9d6; font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
    .action:hover { background: #ffd9d6; color: #2a1618; }
    @keyframes drop { from { transform: translateY(-24px); opacity: 0; } to { transform: none; opacity: 1; } }
  `,
})
export class ToastHost {
  protected readonly toasts = inject(Toasts);
}
