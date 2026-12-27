/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TestBed } from '@angular/core/testing';
import { SpotifyPlayer } from './spotify-player';

/** A stand-in for Spotify's SDK: every player made, with a way to send it events. */
class FakePlayer {
  static made: FakePlayer[] = [];
  readonly on = new Map<string, (arg: unknown) => void>();
  readonly id = `device${FakePlayer.made.push(this)}`;
  disconnected = false;
  addListener(event: string, cb: (arg: unknown) => void): void { this.on.set(event, cb); }
  async connect(): Promise<boolean> { this.on.get('ready')!({ device_id: this.id }); return true; }
  disconnect(): void { this.disconnected = true; }
  async activateElement(): Promise<void> {}
}

describe('SpotifyPlayer', () => {
  const realFetch = globalThis.fetch;
  /** Devices Spotify knows; playing on any other is a 404. */
  let known: string[];
  let playedOn: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    FakePlayer.made = [];
    playedOn = [];
    localStorage.setItem('setlist.spotify.token', JSON.stringify({ accessToken: 't', expiresAt: Date.now() + 3_600_000 }));
    globalThis.fetch = (async (url: string) => {
      const device = /device_id=(\w+)/.exec(url)?.[1];
      if (!device) return new Response(null, { status: 204 });
      playedOn.push(device);
      return known.includes(device) ? new Response(null, { status: 204 }) : new Response('{}', { status: 404 });
    }) as typeof fetch;
    window.Spotify = { Player: FakePlayer as never };
  });
  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = realFetch;
    delete window.Spotify;
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  function start(): SpotifyPlayer {
    const player = TestBed.inject(SpotifyPlayer);
    window.onSpotifyWebPlaybackSDKReady!();
    return player;
  }

  it('plays on its own device, without starting another', async () => {
    known = ['device1'];
    const player = start();
    await player.play('x', 0);
    expect(playedOn).toEqual(['device1']);
    expect(player.status()).toBe('ready');
    expect(FakePlayer.made.length).toBe(1);
  });

  it('starts a new player and plays there when Spotify has forgotten the first', async () => {
    known = ['device1'];
    const player = start();
    await player.play('x', 0);
    known = ['device2'];
    playedOn = [];
    await player.play('y', 0); // no waiting: a device that has played isn't a new one
    expect(playedOn).toEqual(['device1', 'device1', 'device2']);
    expect(FakePlayer.made[0].disconnected).toBe(true);

    // What the old one still reports is ignored: it doesn't take the new device away.
    FakePlayer.made[0].on.get('not_ready')!({});
    expect(player.status()).toBe('ready');
  });

  it('waits for Spotify to learn of a new device, keeping its player', async () => {
    known = [];
    const player = start();
    const played = player.play('x', 0);
    setTimeout(() => (known = ['device1']), 2000);
    await vi.advanceTimersByTimeAsync(3500);
    await played;
    expect(playedOn).toEqual(['device1', 'device1', 'device1', 'device1']);
    expect(FakePlayer.made.length).toBe(1);
  });

  it('drops a play that is replaced while waiting for a new device', async () => {
    known = [];
    const player = start();
    const first = player.play('x', 0);
    await vi.advanceTimersByTimeAsync(100);
    known = ['device1'];
    const second = player.play('y', 0);
    await vi.advanceTimersByTimeAsync(500);
    await Promise.all([first, second]);
    expect(playedOn).toEqual(['device1', 'device1']); // x refused, then y
  });

  it('gives up with an error if the new player is refused too', async () => {
    known = [];
    const refused = expect(start().play('x', 0)).rejects.toThrow('404');
    await vi.advanceTimersByTimeAsync(20_000);
    await refused;
    expect(FakePlayer.made.length).toBe(2);
  });
});
