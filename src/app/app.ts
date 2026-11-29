import { Component } from '@angular/core';
import { PlayerBar } from './components/player-bar';
import { PlaylistView } from './components/playlist-view';
import { Sidebar } from './components/sidebar';

@Component({
  selector: 'app-root',
  imports: [Sidebar, PlaylistView, PlayerBar],
  template: `
    <app-sidebar />
    <app-playlist-view />
    <app-player-bar class="player" />
  `,
  styleUrl: './app.scss',
})
export class App {}
