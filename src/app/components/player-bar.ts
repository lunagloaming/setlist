import { Component, inject } from '@angular/core';
import { PlaybackState } from '../services/playback-state';
import { MusicLibrary } from '../services/music-library';
import { formatClock } from '../util/format';
import { Cover } from './cover';

@Component({
  selector: 'app-player-bar',
  imports: [Cover],
  template: `
    <div class="now">
      @if (state.current(); as t) {
        <app-cover [color]="t.color" [size]="50" />
        <div class="txt"><div class="t1">{{ t.title }}</div><div class="t2">{{ t.artists }}</div></div>
      }
    </div>
    <div class="center">
      <div class="buttons">
        <button aria-label="Previous" (click)="state.prev()">⏮</button>
        <button class="pp" [attr.aria-label]="state.isPlaying() ? 'Pause' : 'Play'" (click)="state.toggle()">
          {{ state.isPlaying() ? '⏸' : '▶' }}
        </button>
        <button aria-label="Next" (click)="state.next()">⏭</button>
      </div>
      <div class="seek">
        <span>{{ clock(state.position()) }}</span>
        <input type="range" min="0" [max]="state.current()?.durationSec ?? 0" [value]="state.position()"
          [disabled]="!state.current()" (input)="state.seek(+$any($event.target).value)"
          [style.--pct]="pct() + '%'" aria-label="Seek" />
        <span>-{{ clock(state.remaining()) }}</span>
      </div>
    </div>
    <div class="swatches">
      @for (p of library.targets(); track p.id; let i = $index) {
        @if (i < 6) {
          <span class="sw" [class.on]="state.currentTargets()[i]" [style.background]="p.color">{{ i + 1 }}</span>
        }
      }
    </div>
  `,
  styles: `
    :host { display: grid; grid-template-columns: 1fr minmax(320px, 560px) 1fr; align-items: center; gap: 16px;
      padding: 0 16px; height: 88px; }
    .now { display: flex; gap: 14px; align-items: center; min-width: 0; }
    .txt { min-width: 0; } .t1 { font-size: 15px; } .t2 { font-size: 12px; color: var(--text-2); margin-top: 2px; }
    .t1, .t2 { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .center { display: flex; flex-direction: column; align-items: center; gap: 4px; }
    .buttons { display: flex; align-items: center; gap: 20px; }
    button { background: none; border: 0; color: inherit; cursor: pointer; font-size: 14px; }
    .pp { width: 36px; height: 36px; border-radius: 50%; background: #fff; color: #000; font-size: 14px; }
    .seek { display: flex; align-items: center; gap: 10px; width: 100%; font-size: 11px; color: var(--text-2);
      font-variant-numeric: tabular-nums; }
    input[type=range] { flex: 1; -webkit-appearance: none; appearance: none; height: 4px; border-radius: 2px;
      background: linear-gradient(90deg, #fff var(--pct), #4d4d58 var(--pct)); }
    input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 0; height: 0; }
    input[type=range]:hover::-webkit-slider-thumb { width: 10px; height: 10px; border-radius: 50%; background: #fff; }
    .swatches { display: flex; gap: 14px; justify-content: flex-end; }
    .sw { width: 26px; height: 26px; border-radius: 4px; font-size: 9px; color: #fff; opacity: .28;
      display: flex; align-items: flex-end; justify-content: flex-end; padding: 2px 3px; box-sizing: border-box; }
    .sw.on { opacity: 1; outline: 2px solid var(--accent); }
  `,
})
export class PlayerBar {
  protected readonly state = inject(PlaybackState);
  protected readonly library = inject(MusicLibrary);
  protected readonly clock = formatClock;
  protected pct(): number {
    const d = this.state.current()?.durationSec ?? 0;
    return d ? (this.state.position() / d) * 100 : 0;
  }
}
