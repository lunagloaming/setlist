/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { inject, Injectable, signal } from '@angular/core';
import { SpotifyAuth } from '../auth/spotify-auth';
import { Track } from '../models/track';
import { API, colorFor, thumbnail } from './spotify-playlists';
import { send } from './spotify-api';
import { Toasts } from './toasts';
import { logEvent } from '../util/remote-log';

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
/** For a player that has loaded before and only has to connect again. */
const RECONNECT_TIMEOUT_MS = 6_000;
/** After asking for a track to play, how long to wait for the player to report it actually playing. */
const START_TIMEOUT_MS = 4_000;
/** When Spotify rate-limits a request, wait and retry if it asks for at most this long. */
const MAX_RATE_LIMIT_WAIT_SEC = 10;
const MAX_RATE_LIMIT_RETRIES = 3;
/** Plays wait their turn, so a request that never answers must not hold up the ones after it. */
const REQUEST_TIMEOUT_MS = 8_000;
/** A track called off while Spotify already had the request may still start this long (ms) afterwards. */
const CALLED_OFF_MS = 10_000;
/**
 * The SDK says a new player is ready a little before Spotify's Web API knows its device, which until
 * then answers 404. How long to wait before each further try on a device that hasn't played yet.
 */
const NEW_DEVICE_WAITS_MS = [500, 1000, 2000, 4000];
/** The same for a player that has connected again. */
const RECONNECTED_WAITS_MS = [500, 1000, 2000];
/** A device this old is known to Spotify: if it says otherwise (404), the device is gone. */
const SETTLED_MS = 15_000;
/** In the background for this long, a phone has probably cut the player off without telling it. */
const AWAY_MS = 10_000;
/** After a refusal (403) that may only be the player not having settled yet. */
const REFUSED_WAIT_MS = 700;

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
  /** Told the device id whenever the current player reports one. */
  private deviceReady: (deviceId: string) => void = () => {};
  /** Whether this browser's player can play: shown in the mobile interface's settings. */
  readonly status = signal<'starting' | 'ready' | 'failed'>('starting');
  /**
   * A phone's page has been in the background since a track last started: the system may have cut
   * its player off from Spotify without the player noticing, and resume() would then do nothing.
   */
  private maybeGone = false;
  private hiddenAt: number | null = null;
  /** When the current device was announced. */
  private readyAt = 0;
  /** reconnect() is under way: its own disconnect isn't news, and nobody else should connect. */
  private reconnecting = false;
  /** The track the device has loaded (whatever its state), or null. */
  private loadedId: string | null = null;
  private last: EngineState | null = null;
  private startWatch: { trackId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  /**
   * The track asked for by the latest play(), until the player reports it (or the request fails,
   * or it doesn't start in time). Meanwhile reports about other tracks are what was playing before.
   */
  private expecting: string | null = null;
  /**
   * A track paused before it had started: Spotify may have the request already, and a request can't be
   * taken back. If it starts before `until`, it is paused at once. Until then, reports about the track
   * that was loaded before it aren't taken for a change made in Spotify.
   */
  private calledOff: { trackId: string; until: number } | null = null;
  private onState: (s: EngineState) => void = () => {};
  private onEnded: () => void = () => {};
  private onStopped: () => void = () => {};

  constructor() {
    this.ready = this.whenReady(() => this.loadSdk());
    this.ready.catch(err => this.fail(err));
    if (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches) {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') {
          this.hiddenAt = Date.now();
          return;
        }
        this.maybeGone = true;
        const away = this.hiddenAt === null ? 0 : Date.now() - this.hiddenAt;
        this.hiddenAt = null;
        const playing = !!this.last && !this.last.paused;
        if (!this.player || playing || this.expecting !== null || this.reconnecting) return;
        // Probably cut off while in the background, even if the player hasn't noticed: connect
        // now, so that it is ready by the next tap.
        if (!this.deviceId || away >= AWAY_MS) {
          this.reconnect().catch(() => {}); // the next play deals with it
          this.onStopped();
        }
      });
    }
  }

  /** A device from the current player, or an error after `ms`; `start` sets things going. */
  private whenReady(start: () => void, ms = READY_TIMEOUT_MS): Promise<string> {
    const ready = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.deviceReady === arrived) this.status.set('failed');
        reject(new Error('The Spotify player did not start'));
      }, ms);
      const arrived = (id: string) => { clearTimeout(timer); resolve(id); };
      this.deviceReady = arrived;
      start();
    });
    ready.catch(() => {}); // whoever waits for it reports it
    return ready;
  }

  /** The device is gone, and what it had loaded with it: resume() would do nothing now. */
  private forgetDevice(): void {
    this.deviceId = null;
    this.loadedId = null;
    this.last = null;
    this.transferred = false;
    this.proven = false;
    this.status.set('starting');
  }

  /**
   * Connect the player we have again. Always tried before replace(): iOS lets a player make sound
   * only after a tap reached it, and this one has had its tap; a new one can't have (it takes
   * seconds to load, and by then the tap that asked for it no longer counts).
   */
  private reconnect(): Promise<string> {
    const player = this.player;
    if (!player) return Promise.reject(new Error('The Spotify player did not start'));
    logEvent('player', { event: 'reconnect', device: !!this.deviceId });
    this.forgetDevice();
    this.reconnecting = true;
    this.ready = this.whenReady(() => {
      // A player cut off in the background believes it is connected, and connect() alone does nothing.
      player.disconnect();
      void player.connect();
    }, RECONNECT_TIMEOUT_MS);
    const done = () => { if (this.player === player) this.reconnecting = false; };
    this.ready.then(done, done);
    return this.ready;
  }

  /** The last resort: a new player. It is then kept, so that the next tap reaches it. */
  private replace(): Promise<string> {
    logEvent('player', { event: 'replace' });
    const old = this.player;
    this.player = null; // from here on the old one's reports are ignored
    this.reconnecting = false;
    this.forgetDevice();
    old?.disconnect();
    return this.ready = this.whenReady(() => { if (window.Spotify) this.createPlayer(); else this.loadSdk(); });
  }

  /** A working device again, whatever that takes. */
  private recover(): Promise<string> {
    return this.reconnect().catch(() => this.replace());
  }

  /**
   * Call inside a tap that will play something later (after a request to Spotify, say): phones only
   * let a page make sound from a tap, and may only connect the player from one.
   */
  activate(): void {
    logEvent('command', { what: 'activate', connect: !this.deviceId && !this.reconnecting });
    void this.player?.activateElement().catch(() => {});
    if (!this.deviceId && !this.reconnecting) void this.player?.connect();
  }

  /**
   * `state`: every change the player reports for a track; `ended`: a track finished on its own;
   * `stopped`: the music stopped (or never started) without the player reporting a paused track.
   */
  listen(state: (s: EngineState) => void, ended: () => void, stopped: () => void = () => {}): void {
    this.onStopped = stopped;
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
   * Rejects only if this is still what the user wants: how an overtaken or paused play ended is no news.
   */
  async play(trackId: string, positionMs: number): Promise<void> {
    this.activate(); // synchronous part of the click
    if (trackId.startsWith('local:')) throw this.fail(new Error("Local files can't be played here"));
    logEvent('play', { trackId, positionMs: Math.round(positionMs), loaded: this.loadedId, status: this.status() });
    this.expecting = trackId;
    this.calledOff = null;
    this.cancelStartWatch(); // it was for the track before
    const seq = ++this.playSeq;
    const previous = this.playChain;
    let finished!: () => void;
    this.playChain = new Promise(resolve => (finished = resolve));
    try {
      await previous;
      if (seq !== this.playSeq) return; // a later play() replaced this one
      const latest = () => seq === this.playSeq;
      let res = await this.playOn(this.deviceId ?? await this.ready.catch(() => this.recover()), trackId, positionMs, latest);
      if (res?.status === 404) { // it has dropped out of Spotify (a phone does that to pages in the background)
        const before = this.player;
        res = await this.playOn(await this.recover(), trackId, positionMs, latest, RECONNECTED_WAITS_MS);
        // Not if recover() already had to make a new one.
        if (res?.status === 404 && this.player === before) res = await this.playOn(await this.replace(), trackId, positionMs, latest);
      }
      if (!res) return; // a later play() replaced this one
      if (!res.ok) throw new Error(await describe(res));
      this.proven = true;
      this.maybeGone = false;
      if (latest()) this.watchStart(trackId);
    } catch (err) {
      if (seq !== this.playSeq) return; // overtaken or paused: not the user's concern any more
      this.expecting = null;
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
  private async playOn(deviceId: string, trackId: string, positionMs: number, latest: () => boolean,
    newWaits = NEW_DEVICE_WAITS_MS): Promise<Response | null> {
    const transfer = () => this.api('PUT', '/me/player', { device_ids: [deviceId], play: false }, latest);
    const play = () => this.api('PUT', `/me/player/play?device_id=${deviceId}`,
      { uris: [`spotify:track:${trackId}`], position_ms: Math.max(0, Math.round(positionMs)) }, latest);
    if (!latest()) return null; // paused or replaced while the player was connecting
    if (!this.transferred) {
      await transfer();
      this.transferred = true;
      if (!latest()) return null;
    }
    let res = await play();
    for (const wait of this.proven || Date.now() - this.readyAt > SETTLED_MS ? [0] : newWaits) {
      if (res.status !== 404) break;
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      if (!latest()) return null;
      await transfer();
      res = await play();
    }
    // "Restriction violated": Spotify won't take the command in the state it thinks the player is
    // in. Making the device the active one again clears that up if anything does; once is enough.
    if (res.status === 403 && !(await premiumRequired(res))) {
      await new Promise(resolve => setTimeout(resolve, REFUSED_WAIT_MS));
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
      this.maybeGone = true; // the next tap asks Spotify to play, rather than this player to resume
      this.onStopped();
      this.toasts.show("Playback didn't start (the browser may be blocking autoplay); press play to continue", 'autoplay');
    }, START_TIMEOUT_MS);
    this.startWatch = { trackId, timer };
  }

  private cancelStartWatch(): void {
    if (this.startWatch) clearTimeout(this.startWatch.timer);
    this.startWatch = null;
  }

  async pause(): Promise<void> {
    this.logCommand('pause');
    this.cancelStartWatch();
    if (this.expecting !== null) { // still starting: call that off
      this.playSeq++;
      this.calledOff = { trackId: this.expecting, until: Date.now() + CALLED_OFF_MS };
      this.expecting = null;
    }
    if (!this.loadedId) return;
    await this.player?.pause().catch(err => this.fail(err));
  }

  async resume(): Promise<void> {
    this.logCommand('resume');
    this.calledOff = null;
    void this.player?.activateElement().catch(() => {});
    if (this.loadedId) this.watchStart(this.loadedId);
    await this.player?.resume().catch(err => this.fail(err));
  }

  async seek(ms: number): Promise<void> {
    this.logCommand('seek', { to: Math.round(ms) });
    await this.player?.seek(Math.max(0, Math.round(ms))).catch(err => this.fail(err));
  }

  /** For the diagnostic log: a command to the player, and what it had last reported then. */
  private logCommand(what: string, more: Record<string, unknown> = {}): void {
    logEvent('command', { what, ...more, loaded: this.loadedId, expecting: this.expecting,
      last: this.last && { paused: this.last.paused, positionMs: Math.round(this.last.positionMs) } });
  }

  private fail(err: unknown): Error {
    const e = err instanceof Error ? err : new Error(String(err));
    this.toasts.show(e.message);
    console.warn('Spotify player:', e.message);
    return e;
  }

  private loadSdk(): void {
    window.onSpotifyWebPlaybackSDKReady = () => { if (!this.player) this.createPlayer(); };
    const script = document.createElement('script');
    script.src = SDK_URL;
    script.async = true;
    script.onerror = () => this.fail(new Error("Couldn't load the Spotify player"));
    document.head.appendChild(script);
  }

  private createPlayer(): void {
    const player = new window.Spotify!.Player({
      name: 'Setlist',
      getOAuthToken: cb => void SpotifyAuth.token().then(cb, () => cb('')),
    });
    this.player = player;
    // A player that has been replaced (see replace) may still report as it goes: ignore it.
    const on = (event: string, cb: (arg: any) => void) =>
      player.addListener(event, arg => {
        if (event !== 'player_state_changed') logEvent('player', { event, message: arg?.message, current: this.player === player });
        if (this.player === player) cb(arg);
      });
    const broken = (message: string) => { this.status.set('failed'); this.fail(new Error(message)); };
    on('ready', ({ device_id }) => {
      this.deviceId = device_id;
      this.readyAt = Date.now();
      this.status.set('ready');
      this.deviceReady(device_id);
    });
    on('not_ready', () => {
      if (this.reconnecting) return;
      const accepted = !!this.startWatch; // the play got through, but nothing will come of it now
      this.forgetDevice();
      this.cancelStartWatch();
      // A play still being asked for deals with the lost device itself; otherwise the music is over.
      if (accepted || this.expecting === null) {
        this.expecting = null;
        this.onStopped();
      }
      // It often comes back by itself; a play meanwhile waits for that.
      this.ready = this.whenReady(() => {}, RECONNECT_TIMEOUT_MS);
    });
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
      logEvent('player', { event: 'lost playback', loaded: this.loadedId });
      this.loadedId = null;
      this.last = null;
      if (this.expecting === null) { // else the start watch tells, should the new track not start
        this.cancelStartWatch();
        this.onStopped();
      }
      return;
    }
    const cur = s.track_window.current_track;
    const trackId = cur.linked_from?.id ?? cur.id;
    if (!trackId || (cur.type && cur.type !== 'track')) return; // an episode or an ad
    if (this.loadedId !== trackId) logEvent('player', { event: 'track', trackId, from: this.loadedId, expecting: this.expecting, paused: s.paused,
      positionMs: Math.round(s.position), durationMs: cur.duration_ms });
    else {
      // Every report, changed or not: a position that jumps shows only so.
      logEvent('player', { event: s.paused ? 'paused' : 'playing', changed: this.last?.paused !== s.paused, trackId, positionMs: Math.round(s.position), hidden: document.visibilityState !== 'visible' });
    }
    const before = this.loadedId;
    this.loadedId = trackId;
    // Over once it has started and been paused again (it may be reported paused before it starts, too).
    const quelled = this.calledOff?.trackId === trackId && s.paused && this.last?.trackId === trackId && !this.last.paused;
    if (this.calledOff && (quelled || Date.now() > this.calledOff.until)) this.calledOff = null;
    const starting = this.expecting !== null; // something else was asked for: this one's end is no reason to go on
    if (this.expecting === trackId) this.expecting = null;
    const state: EngineState = {
      trackId, positionMs: s.position, paused: s.paused, track: sdkTrack(trackId, cur),
      waiting: this.expecting !== null || (this.calledOff !== null && trackId === before),
    };
    if (this.calledOff?.trackId === trackId && !s.paused) { // it started after all: its "paused" report follows
      this.last = state;
      void this.player?.pause().catch(err => this.fail(err));
      return;
    }
    // A track that finishes on its own reports "paused at 0" with itself among the previous tracks.
    const ended = !state.waiting && !starting && !!this.last && !this.last.paused && s.paused && s.position === 0 &&
      s.track_window.previous_tracks.some(t => (t.linked_from?.id ?? t.id) === trackId);
    this.last = state;
    if (!s.paused) {
      this.toasts.dismiss('autoplay'); // playing now, so the warning is moot
      if (this.startWatch?.trackId === trackId) this.cancelStartWatch();
    }
    if (ended) this.onEnded(); else this.onState(state);
  }

  /** `latest`: whether the answer still matters; once it doesn't, a failed request isn't repeated. */
  private api(method: string, path: string, body: unknown, latest: () => boolean): Promise<Response> {
    // Rate limited (the limit is shared with the background library downloads): wait it out if short.
    // Playing the same track twice does no harm, so these are repeated after server errors as well.
    return send(API + path, { method, body },
      { limits: MAX_RATE_LIMIT_RETRIES, maxWaitSec: MAX_RATE_LIMIT_WAIT_SEC, timeoutMs: REQUEST_TIMEOUT_MS, stop: () => !latest() });
  }
}

async function premiumRequired(res: Response): Promise<boolean> {
  return res.clone().json().then(j => j?.error?.reason === 'PREMIUM_REQUIRED', () => false);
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
    if (res.status === 403) return `Spotify won't play this song; it may not be available in your country (${j?.error?.message ?? 'no reason given'})`;
    if (j?.error?.message) return `Spotify: ${j.error.message}`;
  } catch { /* no body */ }
  return `Spotify API ${res.status}`;
}
