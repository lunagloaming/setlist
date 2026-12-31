/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { inject, Injectable } from '@angular/core';
import { Playlist } from '../models/playlist';
import { Track } from '../models/track';
import { Emotionify } from './emotionify';
import { MusicLibrary } from './music-library';
import { PlaybackState } from './playback-state';
import { Toasts } from './toasts';
import { logEvent } from '../util/remote-log';
import { LargePlaylists } from './large-playlists';

/** One copy, move or delete, with what is needed to reverse it exactly. */
interface Action {
  kind: 'copy' | 'move' | 'delete';
  track: Track;
  /** Moves and deletes: where the track was removed from, and at what index. */
  sourceId?: string;
  sourcePos?: number;
  /** Moves and deletes: the source couldn't be edited, so the track was hidden there instead of removed. */
  hidden?: boolean;
  /** Copies and moves: the favourite it went to. */
  targetId?: string;
  /** Index it was added at, or undefined if the target already had it (so nothing was added). */
  targetPos?: number;
}

const UNDO_KEY = 'setlist.undo';
/** How many copies/moves can be undone, including after a page reload. */
export const UNDO_DEPTH = 7;

/** Undo history saved by an earlier page load; anything malformed is ignored. */
function loadUndo(): Action[] {
  try {
    const v = JSON.parse(localStorage.getItem(UNDO_KEY) ?? '[]');
    if (!Array.isArray(v)) return [];
    return v
      .filter(a => a && a.track?.id && (a.kind === 'delete'
        ? typeof a.sourceId === 'string'
        : (a.kind === 'copy' || a.kind === 'move') && typeof a.targetId === 'string'))
      .slice(-UNDO_DEPTH);
  } catch {
    return [];
  }
}

/**
 * Copy/move the playing track into a favourite playlist (number keys), delete it from the playlist
 * it plays from (Delete), and undo those (Ctrl+Z).
 * The last UNDO_DEPTH actions are kept in localStorage so they can still be undone after a reload.
 * Added at the end of the target, or at its place in the order of an emotionified target; always
 * add before remove so a failure can never lose a track.
 * Operations run one at a time, in the order requested; send, delete and undo resolve when theirs is done.
 */
@Injectable({ providedIn: 'root' })
export class TrackActions {
  private readonly library = inject(MusicLibrary);
  private readonly state = inject(PlaybackState);
  private readonly toasts = inject(Toasts);
  private readonly emotionify = inject(Emotionify);
  private readonly large = inject(LargePlaylists);
  private readonly undoStack: Action[] = loadUndo();
  private chain: Promise<void> = Promise.resolve();

  /**
   * Favourite number `n` (1-based, as on its badge): copy (shift) or move the playing track there.
   * A track that didn't come from a playlist (e.g. picked in Spotify) is added: there's nothing to move it out of.
   */
  send(n: number, copy: boolean): Promise<void> {
    // What the key means is fixed when it is pressed: the favourite numbered n and the track playing
    // now, even if earlier actions are still running or playback moves on before this one's turn.
    const target = this.library.targets()[n - 1];
    if (!target) {
      this.toasts.show(`There is no favourite ${n}`, 'edit');
      return Promise.resolve();
    }
    const track = this.state.current();
    const sourceId = this.state.playingFrom;
    return this.enqueue(() => this.doSend(target, track, sourceId, copy));
  }

  /** Delete key: take the playing track out of the playlist it is playing from. */
  delete(): Promise<void> {
    const track = this.state.current();
    const sourceId = this.state.playingFrom;
    return this.enqueue(() => this.doDelete(track, sourceId));
  }

  undo(): Promise<void> {
    return this.enqueue(() => this.doUndo());
  }

  /** Record a finished action (dropping the oldest beyond the depth limit) and persist the history. */
  private pushUndo(a: Action): void {
    this.undoStack.push(a);
    if (this.undoStack.length > UNDO_DEPTH) this.undoStack.splice(0, this.undoStack.length - UNDO_DEPTH);
    this.saveUndo();
  }

  private saveUndo(): void {
    try {
      localStorage.setItem(UNDO_KEY, JSON.stringify(this.undoStack));
    } catch { /* storage full or disabled: undo just won't survive a reload */ }
  }

  /** Run a job after the ones before it; resolves once it is done, also if it failed (which is reported). */
  private enqueue(job: () => Promise<void>): Promise<void> {
    return (this.chain = this.chain.then(job).catch(err => this.fail(err)));
  }

  private fail(err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('Playlist edit failed:', msg);
    this.toasts.show(`Couldn't update the playlist: ${msg}`, 'edit-error', 8000);
  }

  private name(id: string): string {
    return [...this.library.targets(), ...this.library.sources()].find(p => p.id === id)?.name ?? 'playlist';
  }

  private async refresh(...ids: (string | undefined)[]): Promise<void> {
    for (const id of new Set(ids)) if (id) await this.state.reload(id);
  }

  private async doSend(target: Playlist, track: Track | null, sourceId: string | undefined, copy: boolean): Promise<void> {
    if (!track) return void this.toasts.show('Nothing is playing', 'edit');
    const targetName = `“${target.name}”`;

    if (!sourceId) copy = true;
    if (sourceId === target.id) return void this.toasts.show(`Already in ${targetName}`, 'edit');

    // A large favourite is checked for the track only if it is loaded whole already (no network);
    // otherwise the track goes in, at the end, and the check follows in the background if the user
    // insisted (see followUpLarge).
    const large = this.large.isLarge(target.id);
    const whole = large ? await this.library.loadedTracks(target.id) : null;
    const unchecked = large && !whole;
    const alreadyThere = large
      ? !!whole?.some(t => t.id === track.id)
      : (await this.library.trackPosition(target.id, track.id)) >= 0;
    if (copy) {
      if (alreadyThere) return void this.toasts.show(`Already in ${targetName}`, 'edit');
      const targetPos = await this.add(target.id, track);
      const action: Action = { kind: 'copy', track, targetId: target.id, targetPos };
      this.pushUndo(action);
      await this.refresh(target.id);
      const done = `${sourceId ? 'Copied' : 'Added'} to ${targetName}`;
      this.toasts.show(done, 'edit');
      if (unchecked) this.followUpLarge(target, action, done);
      return;
    }

    const source = sourceId!;
    const sourcePos = await this.library.trackPosition(source, track.id);
    if (sourcePos < 0) return void this.toasts.show(`This track is no longer in “${this.name(source)}”`, 'edit');
    // Add first: if the removal then fails, the track is in both places rather than in neither.
    const targetPos = alreadyThere ? undefined : await this.add(target.id, track);
    // Already in the target but hidden there by an earlier move out of it: show it again.
    if (alreadyThere) this.library.unhideTrack(target.id, track.id);
    let removed: 'removed' | 'hidden';
    try {
      removed = await this.library.removeTrack(source, track, sourcePos);
    } catch (err) {
      if (targetPos !== undefined) await this.library.removeTrack(target.id, track, targetPos).catch(() => {});
      await this.refresh(source, target.id);
      throw err;
    }
    const hidden = removed === 'hidden';
    const action: Action = { kind: 'move', track, sourceId: source, sourcePos, hidden, targetId: target.id, targetPos };
    this.pushUndo(action);
    this.state.movedAway(track, source);
    await this.refresh(source, target.id);
    const done = hidden ? `Copied to ${targetName}; hidden in “${this.name(source)}”` : `Moved to ${targetName}`;
    this.toasts.show(done, 'edit');
    if (unchecked && targetPos !== undefined) this.followUpLarge(target, action, done);
  }

  /**
   * A track just went in at the end of a large favourite that isn't loaded whole, unchecked. If
   * the user has insisted on whole-playlist work for it: load it (in a worker) in the background,
   * then take the new copy out again if the track was there already, or else move it to its place
   * if the favourite is emotionified (one move). If not, say what was skipped, offering to insist.
   */
  private followUpLarge(target: Playlist, action: Action, done: string): void {
    if (!this.large.allowed(target.id)) {
      const skipped = this.emotionify.mode(target.id) ? 'for duplicates or put in mood order' : 'for duplicates';
      this.toasts.show(`${done}, at the end: it's too large to check ${skipped} quickly`, 'edit', 12_000, {
        label: 'I insist',
        run: () => { this.large.insist(target.id); this.followUpLarge(target, action, done); },
      });
      return;
    }
    const name = `“${target.name}”`;
    void this.library.trackList(target.id).then(
      // The edit itself runs in turn with the others, on the list as it is by then.
      () => this.enqueue(async () => {
        const tracks = await this.library.trackList(target.id);
        const copies = tracks.flatMap((t, i) => (t.id === action.track.id ? [i] : []));
        if (copies.length > 1) {
          // The newest copy is ours (it went in at the end).
          await this.library.removeTrack(target.id, action.track, copies[copies.length - 1]);
          action.targetPos = undefined; // nothing of ours left to undo there
          this.saveUndo();
          this.toasts.show(`It was already in ${name}, so the extra copy is gone again`, 'edit');
        } else if (copies.length === 1) {
          await this.emotionify.placeInOrder(target.id, tracks, copies[0]);
        }
        await this.refresh(target.id);
      }),
      err => {
        console.warn('Could not check the large favourite', err);
        this.toasts.show(`Couldn't load all of ${name} to check it: ${err instanceof Error ? err.message : String(err)}`, 'edit', 8000);
      },
    );
  }

  /**
   * Add to a favourite: at the end, or where it belongs if the favourite is emotionified. If that
   * place can't be worked out (mood data refused or not loading), at the end after all: the track
   * matters more than its position. Resolves to the index.
   */
  private async add(playlistId: string, track: Track): Promise<number> {
    const at = await this.emotionify.insertPosition(playlistId, track).catch(err => {
      console.warn('Emotionify position unavailable; adding at the end', err);
      this.toasts.show("Couldn't work out the track's place by mood, so it went at the end", 'emotionify', 6000);
      return undefined;
    });
    if (at === undefined) return this.library.appendTrack(playlistId, track);
    await this.library.insertTrack(playlistId, track, at);
    return at;
  }

  private async doDelete(track: Track | null, source: string | undefined): Promise<void> {
    if (!track) return void this.toasts.show('Nothing is playing', 'edit');
    if (!source) return void this.toasts.show("Can't delete: the playing track didn't come from a playlist", 'edit');
    const sourcePos = await this.library.trackPosition(source, track.id);
    if (sourcePos < 0) return void this.toasts.show(`This track is no longer in “${this.name(source)}”`, 'edit');
    const hidden = (await this.library.removeTrack(source, track, sourcePos)) === 'hidden';
    this.pushUndo({ kind: 'delete', track, sourceId: source, sourcePos, hidden });
    this.state.movedAway(track, source);
    await this.refresh(source);
    this.toasts.show(`${hidden ? 'Hidden in' : 'Removed from'} “${this.name(source)}”`, 'edit');
  }

  private async doUndo(): Promise<void> {
    const a = this.undoStack.pop();
    this.saveUndo();
    if (!a) return void this.toasts.show('Nothing to undo', 'edit');
    const what = a.kind === 'copy' && a.sourceId ? 'move' : a.kind; // a half-undone move is stored as a copy
    try {
      // Put it back first, then take it out of the target.
      if (a.kind === 'move' || a.kind === 'delete') {
        if (a.hidden) this.library.unhideTrack(a.sourceId!, a.track.id);
        else await this.library.insertTrack(a.sourceId!, a.track, a.sourcePos!, true);
        a.kind = 'copy'; // the source is whole again; a retry only has the target left to clean up
      }
      if (a.targetId !== undefined && a.targetPos !== undefined) await this.library.removeTrack(a.targetId, a.track, a.targetPos);
    } catch (err) {
      this.pushUndo(a);
      await this.refresh(a.sourceId, a.targetId).catch(() => {});
      throw err;
    }
    await this.refresh(a.sourceId, a.targetId);
    logEvent('undo', { what, trackId: a.track.id, sourcePos: a.sourcePos, hidden: a.hidden, ...this.state.whereabouts(a.track.id, a.sourceId) });
    this.toasts.show(`Undid ${what}`, 'edit');
  }
}
