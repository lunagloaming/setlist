/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { TestBed } from '@angular/core/testing';
import { SpotifyPlayer } from './spotify-player';
import { Toasts } from './toasts';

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

  /** A report from the player, with its position and the tracks before. */
  const report = (id: string, paused: boolean, position = 0, prev: string[] = []) =>
    FakePlayer.made[0].on.get('player_state_changed')!({ paused, position, track_window: { current_track: { id, uri: '' }, previous_tracks: prev.map(p => ({ id: p, uri: '' })) } });
  /** Holds play requests for `id` until released. */
  function hold(id: string) {
    const inner = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (url.includes('device_id=') && String(init.body).includes(`track:${id}"`)) {
        await Promise.race([gate, new Promise((_, no) => init.signal?.addEventListener('abort', () => no(init.signal!.reason)))]);
      }
      return inner(url, init);
    }) as typeof fetch;
    return release;
  }

  it('pausing a track that has started pauses it, no warning', async () => {
    known = ['device1'];
    const player = start();
    const show = vi.spyOn(TestBed.inject(Toasts), 'show');
    const release = hold('x');
    const played = player.play('x', 0);
    release(); await played;
    report('x', false);
    await player.pause();
    await vi.advanceTimersByTimeAsync(5000);
    expect(FakePlayer.made[0].paused).toBe(1);
    expect(show).not.toHaveBeenCalled();
  });
  it('a held request that is released lets the next play through, quietly', async () => {
    known = ['device1'];
    const player = start();
    let ended = 0, stopped = 0;
    player.listen(() => {}, () => ended++, () => stopped++);
    const release = hold('x');
    const a = player.play('x', 0);
    await vi.advanceTimersByTimeAsync(10);
    const b = player.play('y', 0);
    release(); await Promise.all([a, b]);
    report('y', false, 1000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(playedOn.length).toBe(2);
    expect([ended, stopped]).toEqual([0, 0]);
    report('y', true, 0, ['y']);
    expect(ended).toBe(1);
  });
  it('pause while the play request is with Spotify: the music does not start', async () => {
    known = ['device1'];
    const player = start();
    const states: boolean[] = [];
    player.listen(s => states.push(s.paused), () => {});
    const release = hold('x');
    const played = player.play('x', 0);
    await vi.advanceTimersByTimeAsync(50);
    await player.pause();
    release();
    await vi.advanceTimersByTimeAsync(50);
    await played;
    report('x', false); // Spotify starts it
    await vi.advanceTimersByTimeAsync(50);
    expect(FakePlayer.made[0].paused).toBe(1);
  });

  it('pause while the request is out: no false "did not start" warning', async () => {
    known = ['device1'];
    const player = start();
    const show = vi.spyOn(TestBed.inject(Toasts), 'show');
    const release = hold('x');
    const played = player.play('x', 0);
    await vi.advanceTimersByTimeAsync(50);
    await player.pause();
    release();
    await played;
    await vi.advanceTimersByTimeAsync(5000);
    expect(show.mock.calls.map(c => c[0])).toEqual([]);
  });

  it('an overtaken play does not raise the start alarm for the newer one', async () => {
    known = ['device1'];
    const player = start();
    let stopped = 0;
    player.listen(() => {}, () => {}, () => stopped++);
    const rx = hold('x'), ry = hold('y');
    const a = player.play('x', 0);
    await vi.advanceTimersByTimeAsync(10);
    const b = player.play('y', 0);
    rx();
    await vi.advanceTimersByTimeAsync(4500); // y still with Spotify (slow, or waiting out a rate limit)
    expect(stopped).toBe(0);
    ry(); await Promise.all([a, b]);
  });

  it('the old track ending while the next one starts is not an end', async () => {
    known = ['device1'];
    const player = start();
    let ended = 0;
    player.listen(() => {}, () => ended++);
    await player.play('x', 0);
    report('x', false, 1000);
    const release = hold('y');
    const p = player.play('y', 0); // user pressed next in the last moments of x
    report('x', true, 0, ['x']);
    release(); await p;
    expect(ended).toBe(0);
  });

  it('a request that never answers does not block later plays for good', async () => {
    known = ['device1'];
    const player = start();
    hold('x'); // never released
    void player.play('x', 0);
    await vi.advanceTimersByTimeAsync(10);
    void player.play('y', 0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(playedOn.length).toBe(1);
  });

  it('losing the device while playing tells the app the music stopped', async () => {
    known = ['device1'];
    const player = start();
    let stopped = 0;
    player.listen(() => {}, () => {}, () => stopped++);
    await player.play('x', 0);
    report('x', false, 1000);
    FakePlayer.made[0].drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stopped).toBeGreaterThan(0);
  });

  it('an overtaken play that fails does not reject into the newer one', async () => {
    known = ['device1'];
    const player = start();
    const inner = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (String(init.body).includes('track:x"')) { await new Promise(r => setTimeout(r, 100)); return new Response('{"error":{"message":"nope"}}', { status: 400 }); }
      return inner(url, init);
    }) as typeof fetch;
    let failed = 0;
    void player.play('x', 0).catch(() => failed++);
    await vi.advanceTimersByTimeAsync(10);
    void player.play('y', 0);
    await vi.advanceTimersByTimeAsync(500);
    expect(failed).toBe(0);
  });

  it('paused in the middle of a skip, does not report the track before as one picked in Spotify', async () => {
    known = ['device1'];
    const player = start();
    const waiting: boolean[] = [];
    player.listen(s => waiting.push(s.waiting), () => {});
    await player.play('x', 0);
    report('x', false, 1000);
    const release = hold('y');
    const p = player.play('y', 0);
    await vi.advanceTimersByTimeAsync(10);
    await player.pause();
    report('x', true, 1200);
    release(); await p;
    report('z', false); // but this one was picked in Spotify
    expect(waiting).toEqual([false, true, false]);
  });

  it('a track called off stays off, even if it is reported loaded before it starts', async () => {
    known = ['device1'];
    const player = start();
    const paused: boolean[] = [];
    let ended = 0;
    player.listen(s => paused.push(s.paused), () => ended++);
    const release = hold('x');
    const p = player.play('x', 0);
    await vi.advanceTimersByTimeAsync(10);
    await player.pause();
    release(); await p;
    report('x', true);
    report('x', false);
    expect(FakePlayer.made[0].paused).toBe(1);
    report('x', true, 200);
    report('x', false, 200); // now it is the user, in a Spotify app
    expect(FakePlayer.made[0].paused).toBe(1);
    expect(paused).toEqual([true, true, false]);
    expect(ended).toBe(0);
  });

  it('a track called off can be played again, and is not paused then', async () => {
    known = ['device1'];
    const player = start();
    const release = hold('x');
    const p = player.play('x', 0);
    await vi.advanceTimersByTimeAsync(10);
    await player.pause();
    const again = player.play('x', 0);
    release(); await Promise.all([p, again]);
    report('x', false);
    expect(FakePlayer.made[0].paused).toBe(0);
  });

  it('losing the device after a play was accepted, but before it started, counts as stopped', async () => {
    known = ['device1'];
    const player = start();
    let stopped = 0;
    player.listen(() => {}, () => {}, () => stopped++);
    await player.play('x', 0);
    FakePlayer.made[0].drop();
    expect(stopped).toBe(1);
  });
});
