/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { inject, Injectable, signal } from '@angular/core';
import { SpotifyAuth } from '../auth/spotify-auth';
import { Track } from '../models/track';
import { API, colorFor, thumbnail } from './spotify-playlists';
import { Toasts } from './toasts';
import { retryDelaySec } from '../util/retry';

/** The parts of the Spotify Web Playback SDK we use. */
interface SdkImage { url: string; width?: number | null; height?: number | null }
interface SdkTrack {
  id: string | null;
  uri: string;
  type?: string;
  name?: string;
  duration_ms?: number;
  artists?: { name: string }[];
  album?: { name?: string; images?: SdkImage[] };
  linked_from?: { id: string | null };
}
interface SdkState {
  paused: boolean;
  /** ms */
  position: number;
  track_window: { current_track: SdkTrack; previous_tracks: SdkTrack[] };
}
interface SdkPlayer {
  connect(): Promise<boolean>;
  disconnect(): void;
  addListener(event: string, cb: (arg: any) => void): void;
  pause(): Promise<void>;
  resume(): Promise<void>;
  seek(ms: number): Promise<void>;
  activateElement(): Promise<void>;
}
declare global {
  interface Window {
    onSpotifyWebPlaybackSDKReady?: () => void;
    Spotify?: { Player: new (opts: { name: string; getOAuthToken: (cb: (t: string) => void) => void; volume?: number }) => SdkPlayer };
  }
}

const SDK_URL = 'https://sdk.scdn.co/spotify-player.js';
const READY_TIMEOUT_MS = 15_000;
/** After asking for a track to play, how long to wait for the player to report it actually playing. */
const START_TIMEOUT_MS = 4_000;
/** When Spotify rate-limits a request, wait and retry if it asks for at most this long. */
const MAX_RATE_LIMIT_WAIT_SEC = 10;
const MAX_RATE_LIMIT_RETRIES = 3;
/**
 * The SDK says a new player is ready a little before Spotify's Web API knows its device, which until
 * then answers 404. How long to wait before each further try on a device that hasn't played yet.
 */
const NEW_DEVICE_WAITS_MS = [500, 1000, 2000, 4000];

/** What the player reports about the track it has loaded. */
export interface EngineState {
  trackId: string;
  positionMs: number;
  paused: boolean;
  /** The track as the player describes it (title, artists, album, artwork, length). */
  track: Track;
  /**
   * Setlist asked for another track and is waiting for it to start: this report is about what
   * was playing before (or a stale one), not a change made in Spotify.
   */
  waiting: boolean;
}

/**
 * Real audio through the Spotify Web Playback SDK (needs Premium and a browser with DRM support).
 * Setlist shows up as a Spotify Connect device named "Setlist"; we start one track at a time on it
 * and manage the queue ourselves.
 */
@Injectable({ providedIn: 'root' })
export class SpotifyPlayer {
  private readonly toasts = inject(Toasts);
  private player: SdkPlayer | null = null;
  private deviceId: string | null = null;
  private transferred = false;
  /** Spotify has accepted a play on this device, so a 404 now means it is gone, not that it is new. */
  private proven = false;
  /** Bumped by every play(); a play that is overtaken while waiting its turn is dropped. */
  private playSeq = 0;
  /** Settles when the play request in flight (if any) has finished. */
  private playChain: Promise<void> = Promise.resolve();
  private ready: Promise<string>;
  /** Whether this browser's player can play: shown in the mobile interface's settings. */
  readonly status = signal<'starting' | 'ready' | 'failed'>('starting');
  /**
   * A phone's page has been in the background since a track last started: the system may have cut
   * its player off from Spotify without the player noticing, and resume() would then do nothing.
   */
  private maybeGone = false;
  /** The track the device has loaded (whatever its state), or null. */
  private loadedId: string | null = null;
  private last: EngineState | null = null;
  private startWatch: { trackId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  /**
   * The track asked for by the latest play(), until the player reports it (or the request fails,
   * or it doesn't start in time). Meanwhile reports about other tracks are what was playing before.
   */
  private expecting: string | null = null;
  private onState: (s: EngineState) => void = () => {};
  private onEnded: () => void = () => {};

  constructor() {
    this.ready = this.whenReady(resolve => this.startSdk(resolve));
    this.ready.catch(err => this.fail(err));
    if (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches) {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.maybeGone = true;
      });
    }
  }

  private whenReady(start: (ready: (deviceId: string) => void) => void): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.status.set('failed');
        reject(new Error('The Spotify player did not start'));
      }, READY_TIMEOUT_MS);
      start(id => { clearTimeout(timer); resolve(id); });
    });
  }

  /** Spotify no longer knows this browser's player: replace it with a new one (a new device). */
  private restart(): Promise<string> {
    const old = this.player;
    this.player = null; // from here on the old one's reports are ignored
    this.deviceId = null;
    this.loadedId = null;
    this.last = null;
    this.transferred = false;
    this.proven = false;
    this.status.set('starting');
    old?.disconnect();
    this.ready = this.whenReady(resolve => {
      if (window.Spotify) this.createPlayer(resolve);
    });
    this.ready.catch(() => {}); // whoever asked for the restart reports it
    return this.ready;
  }

  /**
   * Call inside a tap that will play something later (after a request to Spotify, say): phones only
   * let a page make sound from a tap, and may only connect the player from one.
   */
  activate(): void {
    void this.player?.activateElement().catch(() => {});
    if (!this.deviceId) void this.player?.connect();
  }

  /** `state`: every change the player reports for a track; `ended`: a track finished on its own. */
  listen(state: (s: EngineState) => void, ended: () => void): void {
    this.onState = state;
    this.onEnded = ended;
  }

  /** resume() will carry on with this track. If not, play() it. */
  isLoaded(trackId: string): boolean {
    return this.loadedId === trackId && !this.maybeGone;
  }

  /**
   * Start a track. Call from a user gesture where possible (browsers gate audio on one).
   * One request at a time: plays asked for while one is in flight wait, and only the latest is sent
   * (holding the down arrow would otherwise send a request per key repeat and use up the rate limit).
   */
  async play(trackId: string, positionMs: number): Promise<void> {
    void this.player?.activateElement().catch(() => {}); // synchronous part of the click
    if (trackId.startsWith('local:')) throw this.fail(new Error("Local files can't be played here"));
    this.expecting = trackId;
    const seq = ++this.playSeq;
    const previous = this.playChain;
    let finished!: () => void;
    this.playChain = new Promise(resolve => (finished = resolve));
    try {
      await previous;
      if (seq !== this.playSeq) return; // a later play() replaced this one
      const latest = () => seq === this.playSeq;
      let res = await this.playOn(this.deviceId ?? await this.ready.catch(() => this.restart()), trackId, positionMs, latest);
      if (res?.status === 404) { // it has dropped out of Spotify (a phone does that to pages in the background)
        res = await this.playOn(await this.restart(), trackId, positionMs, latest);
      }
      if (!res) return; // a later play() replaced this one
      if (!res.ok) throw new Error(await describe(res));
      this.proven = true;
      this.maybeGone = false;
      this.watchStart(trackId);
    } catch (err) {
      if (seq === this.playSeq) this.expecting = null;
      throw this.fail(err);
    } finally {
      finished();
    }
  }

  /**
   * Ask Spotify to play on a device. While it doesn't know the device (404), transfer to it and try
   * again: once if it has played before, else for a while, as it may only just have been made.
   * Null if, while waiting, this play was replaced by a later one.
   */
  private async playOn(deviceId: string, trackId: string, positionMs: number, latest: () => boolean): Promise<Response | null> {
    const transfer = () => this.api('PUT', '/me/player', { device_ids: [deviceId], play: false });
    const play = () => this.api('PUT', `/me/player/play?device_id=${deviceId}`,
      { uris: [`spotify:track:${trackId}`], position_ms: Math.max(0, Math.round(positionMs)) });
    if (!this.transferred) {
      await transfer();
      this.transferred = true;
    }
    let res = await play();
    for (const wait of this.proven ? [0] : NEW_DEVICE_WAITS_MS) {
      if (res.status !== 404) break;
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      if (!latest()) return null;
      await transfer();
      res = await play();
    }
    return res;
  }

  /**
   * Browsers can silently refuse to start audio without a user gesture (the SDK does not always
   * say so). If the track isn't reported playing shortly after we asked, tell the user.
   */
  private watchStart(trackId: string): void {
    this.cancelStartWatch();
    const timer = setTimeout(() => {
      this.startWatch = null;
      if (this.expecting === trackId) this.expecting = null;
      this.toasts.show("Playback didn't start (the browser may be blocking autoplay); press play to continue", 'autoplay');
    }, START_TIMEOUT_MS);
    this.startWatch = { trackId, timer };
  }

  private cancelStartWatch(): void {
    if (this.startWatch) clearTimeout(this.startWatch.timer);
    this.startWatch = null;
  }

  async pause(): Promise<void> {
    this.cancelStartWatch();
    await this.player?.pause().catch(err => this.fail(err));
  }

  async resume(): Promise<void> {
    void this.player?.activateElement().catch(() => {});
    if (this.loadedId) this.watchStart(this.loadedId);
    await this.player?.resume().catch(err => this.fail(err));
  }

  async seek(ms: number): Promise<void> {
    await this.player?.seek(Math.max(0, Math.round(ms))).catch(err => this.fail(err));
  }

  private fail(err: unknown): Error {
    const e = err instanceof Error ? err : new Error(String(err));
    this.toasts.show(e.message);
    console.warn('Spotify player:', e.message);
    return e;
  }

  private startSdk(ready: (deviceId: string) => void): void {
    window.onSpotifyWebPlaybackSDKReady = () => this.createPlayer(ready);
    const script = document.createElement('script');
    script.src = SDK_URL;
    script.async = true;
    script.onerror = () => this.fail(new Error("Couldn't load the Spotify player"));
    document.head.appendChild(script);
  }

  private createPlayer(ready: (deviceId: string) => void): void {
    const player = new window.Spotify!.Player({
      name: 'Setlist',
      getOAuthToken: cb => void this.token().then(cb, () => cb('')),
    });
    this.player = player;
    // A player that has been replaced (see restart) may still report as it goes: ignore it.
    const on = (event: string, cb: (arg: any) => void) =>
      player.addListener(event, arg => { if (this.player === player) cb(arg); });
    const broken = (message: string) => { this.status.set('failed'); this.fail(new Error(message)); };
    on('ready', ({ device_id }) => {
      this.deviceId = device_id;
      this.status.set('ready');
      ready(device_id);
    });
    on('not_ready', () => { this.deviceId = null; this.transferred = false; this.proven = false; this.status.set('starting'); });
    on('player_state_changed', (s: SdkState | null) => this.handleState(s));
    on('initialization_error', ({ message }) => broken(`Playback isn't supported in this browser (${message})`));
    on('authentication_error', ({ message }) => broken(`Spotify sign-in problem: ${message}`));
    on('account_error', () => broken('Spotify Premium is required for playback'));
    on('playback_error', ({ message }) => this.fail(new Error(message)));
    on('autoplay_failed', () => this.toasts.show('The browser blocked autoplay; press play to continue', 'autoplay'));
    void player.connect();
  }

  private handleState(s: SdkState | null): void {
    if (!s) { // the device lost its playback (e.g. transferred away)
      this.loadedId = null;
      this.last = null;
      this.cancelStartWatch();
      return;
    }
    const cur = s.track_window.current_track;
    const trackId = cur.linked_from?.id ?? cur.id;
    if (!trackId || (cur.type && cur.type !== 'track')) return; // an episode or an ad
    this.loadedId = trackId;
    if (this.expecting === trackId) this.expecting = null;
    const state: EngineState = {
      trackId, positionMs: s.position, paused: s.paused, track: sdkTrack(trackId, cur), waiting: this.expecting !== null,
    };
    // A track that finishes on its own reports "paused at 0" with itself among the previous tracks.
    const ended = !!this.last && !this.last.paused && s.paused && s.position === 0 &&
      s.track_window.previous_tracks.some(t => (t.linked_from?.id ?? t.id) === trackId);
    this.last = state;
    if (!s.paused) {
      this.toasts.dismiss('autoplay'); // playing now, so the warning is moot
      if (this.startWatch?.trackId === trackId) this.cancelStartWatch();
    }
    if (ended) this.onEnded(); else this.onState(state);
  }

  private async token(): Promise<string> {
    let t = SpotifyAuth.accessToken();
    if (!t) {
      await SpotifyAuth.refresh();
      t = SpotifyAuth.accessToken();
    }
    if (!t) throw new Error('Not signed in to Spotify');
    return t;
  }

  private async api(method: string, path: string, body?: unknown): Promise<Response> {
    for (let attempt = 0, limited = 0; ; attempt++) {
      const res = await fetch(API + path, {
        method,
        headers: { Authorization: `Bearer ${await this.token()}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.status === 401 && attempt === 0) {
        await SpotifyAuth.refresh();
        continue;
      }
      // Rate limited (the limit is shared with the background library downloads): wait it out if short.
      // Without a readable Retry-After, back off 1, 2, 4 seconds.
      if (res.status === 429 && limited < MAX_RATE_LIMIT_RETRIES) {
        const wait = retryDelaySec(res, limited++, 1);
        if (wait <= MAX_RATE_LIMIT_WAIT_SEC) {
          await new Promise(resolve => setTimeout(resolve, wait * 1000));
          continue;
        }
      }
      return res;
    }
  }
}

/** A track as the player reports it, in Setlist's own form. */
function sdkTrack(id: string, t: SdkTrack): Track {
  const images = (t.album?.images ?? [])
    .map(i => ({ url: i.url, width: i.width ?? null, height: i.height ?? null }))
    .sort((a, b) => (b.width ?? 0) - (a.width ?? 0)); // largest first
  return {
    id,
    title: t.name ?? '',
    artists: (t.artists ?? []).map(a => a.name).join(', '),
    album: t.album?.name ?? '',
    durationSec: Math.round((t.duration_ms ?? 0) / 1000),
    color: colorFor(id),
    imageUrl: thumbnail(images),
    largeImageUrl: images[0]?.url,
  };
}

async function describe(res: Response): Promise<string> {
  if (res.status === 429) {
    const wait = Number(res.headers.get('Retry-After'));
    return 'Spotify is limiting how often Setlist can call it; try again '
      + (wait ? `in ${wait < 120 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}` : 'shortly');
  }
  try {
    const j = await res.json();
    if (j?.error?.reason === 'PREMIUM_REQUIRED') return 'Spotify Premium is required for playback';
    if (j?.error?.message) return `Spotify: ${j.error.message}`;
  } catch { /* no body */ }
  return `Spotify API ${res.status}`;
}
