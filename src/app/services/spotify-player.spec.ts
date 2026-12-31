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
  /** Whether connecting works, and how often it was asked. */
  static connects = true;
  connected = 0;
  taps = 0;
  resumed = 0;
  addListener(event: string, cb: (arg: unknown) => void): void { this.on.set(event, cb); }
  async connect(): Promise<boolean> { 
    this.connected++;
    // Like the real one: a player that believes it is connected does nothing.
    if (FakePlayer.connects && !this.online) { this.online = true; this.on.get('ready')!({ device_id: this.id }); }
    return true;
  }
  online = false;
  paused = 0;
  disconnect(): void { this.disconnected = true; this.online = false; }
  drop(): void { this.online = false; this.on.get('not_ready')!({}); }
  async pause(): Promise<void> { this.paused++; }
  async activateElement(): Promise<void> { this.taps++; }
  async resume(): Promise<void> { this.resumed++; }
  report(trackId: string, paused = false): void {
    this.on.get('player_state_changed')!({ paused, position: 0, track_window: { current_track: { id: trackId, uri: '' }, previous_tracks: [] } });
  }
}

describe('SpotifyPlayer', () => {
  const realFetch = globalThis.fetch;
  /** Devices Spotify knows; playing on any other is a 404. */
  let known: string[];
  let playedOn: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    FakePlayer.made = [];
    FakePlayer.connects = true;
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

  it('connects the same player again when Spotify has forgotten it: iOS lets only that one sound', async () => {
    known = ['device1'];
    const player = start();
    await player.play('x', 0);
    known = [];
    playedOn = [];
    const played = player.play('y', 0);
    setTimeout(() => (known = ['device1']), 300);
    await vi.advanceTimersByTimeAsync(5000);
    await played;
    expect(FakePlayer.made.length).toBe(1);
    expect(FakePlayer.made[0].connected).toBe(2);
    expect(player.status()).toBe('ready');
  });

  it('makes a new player only when connecting again does not help', async () => {
    known = ['device1'];
    const player = start();
    await player.play('x', 0);
    known = ['device2'];
    const played = player.play('y', 0);
    await vi.advanceTimersByTimeAsync(10_000);
    await played;
    expect(playedOn.at(-1)).toBe('device2');
    expect(FakePlayer.made[0].disconnected).toBe(true);

    // What the old one still reports is ignored: it doesn't take the new device away.
    FakePlayer.made[0].on.get('not_ready')!({});
    expect(player.status()).toBe('ready');
  });

  it('after a drop, asks Spotify to play instead of resuming a dead player', async () => {
    known = ['device1'];
    const player = start();
    await player.play('x', 0);
    FakePlayer.made[0].report('x');
    expect(player.isLoaded('x')).toBe(true);
    FakePlayer.made[0].drop();
    expect(player.isLoaded('x')).toBe(false);
    playedOn = [];
    await player.play('x', 0); // the tap connects it again
    expect(playedOn).toEqual(['device1']);
    expect(FakePlayer.made.length).toBe(1);
  });

  it('keeps a player that failed to connect for the next tap', async () => {
    known = ['device1', 'device2'];
    const player = start();
    await player.play('x', 0);
    FakePlayer.connects = false;
    FakePlayer.made[0].drop();
    const failed = expect(player.play('x', 0)).rejects.toThrow('did not start');
    await vi.advanceTimersByTimeAsync(60_000);
    await failed;
    expect(FakePlayer.made.length).toBe(2);
    FakePlayer.connects = true;
    await player.play('x', 0);
    expect(FakePlayer.made.length).toBe(2);
    expect(FakePlayer.made[1].taps).toBe(1);
    expect(playedOn.at(-1)).toBe('device2');
  });

  it('says when the music stopped without a report', async () => {
    known = ['device1'];
    const player = start();
    let stopped = 0;
    player.listen(() => {}, () => {}, () => stopped++);
    await player.play('x', 0);
    await vi.advanceTimersByTimeAsync(4000); // never reported playing
    expect(stopped).toBe(1);
    expect(player.isLoaded('x')).toBe(false);
    await player.play('x', 0);
    FakePlayer.made[0].report('x');
    FakePlayer.made[0].on.get('player_state_changed')!(null);
    expect(stopped).toBe(2);
  });

  it('tries once more after "Restriction violated", with the same player', async () => {
    known = ['device1'];
    const inner = globalThis.fetch;
    let refusals = 1;
    globalThis.fetch = (async (url: string) => (url.includes('device_id=') && refusals-- > 0
      ? new Response('{"error":{"status":403,"message":"Player command failed: Restriction violated","reason":"UNKNOWN"}}', { status: 403 })
      : inner(url))) as typeof fetch;
    const player = start();
    const played = player.play('x', 0);
    await vi.advanceTimersByTimeAsync(1000);
    await played;
    refusals = 5;
    const refused = expect(player.play('y', 0)).rejects.toThrow("won't play this song");
    await vi.advanceTimersByTimeAsync(1000);
    await refused;
    expect(FakePlayer.made.length).toBe(1);
  });

  it('does not keep retrying an old device Spotify has forgotten, even one that never played', async () => {
    known = [];
    const player = start();
    await vi.advanceTimersByTimeAsync(120_000);
    const played = player.play('x', 0);
    setTimeout(() => (known = ['device1']), 300);
    await vi.advanceTimersByTimeAsync(1000);
    await played;
    expect(FakePlayer.made.length).toBe(1);
    expect(FakePlayer.made[0].disconnected).toBe(true); // or connecting again would do nothing
  });

  it('calls off a play that is still starting when paused', async () => {
    known = [];
    const player = start();
    const played = player.play('x', 0);
    await vi.advanceTimersByTimeAsync(100);
    await player.pause();
    known = ['device1'];
    const before = playedOn.length;
    await vi.advanceTimersByTimeAsync(20_000);
    await played;
    expect(playedOn.length).toBe(before);
    expect(FakePlayer.made[0].paused).toBe(0); // nothing loaded: Spotify would report an error
  });

  it('on a phone, connects again on coming back from the background, unless playing', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    let visible = 'visible';
    const spy = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible as DocumentVisibilityState);
    const show = (v: string) => { visible = v; document.dispatchEvent(new Event('visibilitychange')); };
    try {
      known = ['device1'];
      const player = start();
      show('hidden');
      await vi.advanceTimersByTimeAsync(120_000);
      show('visible');
      await vi.advanceTimersByTimeAsync(0);
      expect(FakePlayer.made[0].connected).toBe(2);
      expect(player.status()).toBe('ready');
      await player.play('x', 0);
      FakePlayer.made[0].report('x');
      show('hidden');
      await vi.advanceTimersByTimeAsync(120_000);
      show('visible');
      expect(FakePlayer.made[0].connected).toBe(2);
    } finally {
      spy.mockRestore();
      vi.unstubAllGlobals();
    }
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
