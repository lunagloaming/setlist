/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { inject, Injectable, signal } from '@angular/core';
import { SpotifyAuth } from '../auth/spotify-auth';
import { FeatureRecord } from './spotify-playlists';
import { TrackStore } from './track-store';
import { Toasts } from './toasts';

/**
 * The user's own choices, which exist nowhere else (localStorage keys). Caches that are fetched
 * again from Spotify, the sign-in token (never!), and short-lived state are left out.
 */
const SETTINGS_KEYS = [
  'setlist.favourites', 'setlist.hidden', 'setlist.emotionify', 'setlist.insist',
  'setlist.sort', 'setlist.columns', 'setlist.sidebarWidth',
] as const;
/** What this browser knows about its backups (see SyncState). */
const SYNC_KEY = 'setlist.backupSync';
const CLOUD_URL = 'api/backup';
const FORMAT = 1;
/**
 * How often to look for changes worth backing up (ms; a local look, no network unless there is
 * something to send); the first look, which also checks the cloud for a newer backup, is sooner.
 * A change is sent once it has held for one look, so a crash loses at most about a minute of
 * backup, and even that goes at the next start (what was last backed up is kept in localStorage).
 */
const CHECK_EVERY_MS = 30_000;
const FIRST_CHECK_MS = 15_000;
/** Back up again once this many more tracks have audio features than at the last backup. */
const FEATURES_STEP = 200;

/** A backup: the settings as stored, and the audio features ([id, bpm, key, energy, valence], or [id] for none). */
interface BackupDoc {
  format: number;
  app: 'setlist';
  savedAt: string;
  settings: Record<string, string>;
  features: ([string] | [string, number, string, number, number])[];
}

interface SyncState {
  /** Hash of the settings when last looked at, and when they were last seen to change (ISO; '' unknown). */
  hash: string;
  changedAt: string;
  /** The settings hash and feature count of the last backup made or restored here. */
  savedHash?: string;
  savedFeatures?: number;
  /** savedAt of the newest cloud backup this browser has made, restored, or chosen not to restore. */
  cloudSeen?: string;
}

function loadSync(): SyncState {
  try {
    const v = JSON.parse(localStorage.getItem(SYNC_KEY) ?? 'null');
    if (v && typeof v.hash === 'string' && typeof v.changedAt === 'string') return v;
  } catch { /* start afresh */ }
  return { hash: '', changedAt: '' };
}

function readSettings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of SETTINGS_KEYS) {
    const v = localStorage.getItem(k);
    if (v !== null) out[k] = v;
  }
  return out;
}

/** A short, stable fingerprint of the settings (FNV-1a over their JSON). */
function hashOf(settings: Record<string, string>): string {
  const text = JSON.stringify(SETTINGS_KEYS.map(k => settings[k] ?? null));
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

function hasFavourites(settings: Record<string, string>): boolean {
  try {
    const v = JSON.parse(settings['setlist.favourites'] ?? '[]');
    return Array.isArray(v) && v.length > 0;
  } catch {
    return false;
  }
}

async function gzip(text: string): Promise<Blob> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).blob();
}

/** The text of a backup file or reply: gunzipped if it is gzipped (a plain .json works too). */
async function readBackup(blob: Blob): Promise<BackupDoc> {
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  const text = head[0] === 0x1f && head[1] === 0x8b
    ? await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : await blob.text();
  const doc = JSON.parse(text) as BackupDoc;
  if (doc?.app !== 'setlist' || typeof doc.format !== 'number' || typeof doc.settings !== 'object' || !Array.isArray(doc.features)) {
    throw new Error("This isn't a Setlist backup");
  }
  if (doc.format > FORMAT) throw new Error('This backup is from a newer Setlist; reload the page and try again');
  return doc;
}

function toRows(records: FeatureRecord[]): BackupDoc['features'] {
  return records.map(r => (r.f ? [r.id, r.f.bpm, r.f.key, r.f.energy, r.f.valence] : [r.id]));
}

function toRecords(rows: BackupDoc['features']): FeatureRecord[] {
  return rows.filter(r => Array.isArray(r) && typeof r[0] === 'string').map(r =>
    r.length >= 5 ? { id: r[0], f: { bpm: r[1]!, key: r[2]!, energy: r[3]!, valence: r[4]! } } : { id: r[0] });
}

const sizeOf = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024
  ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/**
 * Backups of the user's choices and the audio features: to the cloud (Setlist's backup service,
 * keyed by the Spotify account; see server/src/main.rs) and to or from a file. Compressed
 * (gzip) either way.
 *
 * Cloud: backs up on its own after the choices change here (or many more audio features have
 * loaded), never just because Setlist started, so a newer backup from another computer isn't
 * overwritten. If the cloud's backup is newer than this browser's last change (or this browser has
 * no favourites) and differs, it offers to restore it; audio features this browser lacks are
 * merged in without asking.
 */
@Injectable({ providedIn: 'root' })
export class Backup {
  private readonly toasts = inject(Toasts);
  private readonly store: Promise<TrackStore | null> = TrackStore.open().catch(() => null);
  private sync = loadSync();
  /** When the newest cloud backup was made (ISO), once known. */
  readonly cloudSavedAt = signal<string | null>(null);
  readonly busy = signal(false);
  /** A backup waiting for the user to restore it or keep this browser's choices (see RestorePrompt). */
  readonly pending = signal<{ doc: BackupDoc; from: 'cloud' | 'file'; favourites: number } | null>(null);

  /** The settings hash at the previous look: a change is sent once it has held for one look. */
  private lastLook = '';
  private checkedCloud = false;

  constructor() {
    setTimeout(() => void this.tick(), FIRST_CHECK_MS);
    setInterval(() => void this.tick(), CHECK_EVERY_MS);
  }

  /** The menu's Cloud: back up now (say, when done for the day). */
  async cloud(): Promise<void> {
    await this.run(async () => {
      const r = await this.saveToCloud();
      this.toasts.show(`Backed up to the cloud (${sizeOf(r.bytes)})`, 'backup', 5000, undefined, 'info');
    });
  }

  /** The Download button: save a backup file. */
  async download(): Promise<void> {
    await this.run(async () => {
      const doc = await this.collect();
      const blob = await gzip(JSON.stringify(doc));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `setlist-backup-${doc.savedAt.slice(0, 10)}.json.gz`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      this.toasts.show(`Backup saved as ${a.download} (${sizeOf(blob.size)})`, 'backup', 6000, undefined, 'info');
    });
  }

  /** The Upload button: restore from a backup file (after asking). */
  upload(): void {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.gz,.json,application/gzip,application/json';
    input.onchange = () => {
      const file = input.files?.[0];
      if (file) void this.run(async () => this.offer(await readBackup(file), 'file'));
    };
    input.click();
  }

  private async run(job: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await job();
    } catch (err) {
      console.warn('Backup failed', err);
      this.toasts.show(`Backup: ${err instanceof Error ? err.message : String(err)}`, 'backup', 8000);
    } finally {
      this.busy.set(false);
    }
  }

  private async collect(): Promise<BackupDoc> {
    const features = await (await this.store)?.allFeatures().catch(() => []) ?? [];
    return { format: FORMAT, app: 'setlist', savedAt: new Date().toISOString(), settings: readSettings(), features: toRows(features) };
  }

  private async token(): Promise<string> {
    let token = SpotifyAuth.accessToken();
    if (!token) {
      await SpotifyAuth.refresh();
      token = SpotifyAuth.accessToken();
    }
    if (!token) throw new Error('not signed in to Spotify');
    return token;
  }

  private async cloudFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(path, { ...init, cache: 'no-store', headers: { Authorization: `Bearer ${await this.token()}` } });
    if (!res.ok && res.status !== 404) {
      const msg = await res.json().then(j => j?.error as string | undefined, () => undefined);
      throw new Error(msg ?? `the backup service answered ${res.status}`);
    }
    return res;
  }

  private async saveToCloud(): Promise<{ savedAt: string; bytes: number }> {
    const doc = await this.collect();
    const res = await this.cloudFetch(CLOUD_URL, { method: 'PUT', body: await gzip(JSON.stringify(doc)) });
    if (!res.ok) throw new Error(`the backup service answered ${res.status}`);
    const r = (await res.json()) as { savedAt: string; bytes: number };
    this.cloudSavedAt.set(r.savedAt);
    this.saveSync({ savedHash: hashOf(doc.settings), savedFeatures: doc.features.length, cloudSeen: r.savedAt });
    return r;
  }

  private saveSync(patch: Partial<SyncState>): void {
    this.sync = { ...this.sync, ...patch };
    try {
      localStorage.setItem(SYNC_KEY, JSON.stringify(this.sync));
    } catch { /* storage full: next time */ }
  }

  /**
   * Note any change to the settings; on the first look, see whether the cloud has something newer;
   * then back up if there is something new here.
   */
  private async tick(): Promise<void> {
    // Nothing is backed up while the user is being asked about a backup: it would replace it.
    if (this.busy() || this.pending() || !SpotifyAuth.accessToken()) return;
    const settings = readSettings();
    const hash = hashOf(settings);
    if (hash !== this.sync.hash) this.saveSync({ hash, changedAt: this.sync.hash ? new Date().toISOString() : this.sync.changedAt });
    const held = hash === this.lastLook;
    this.lastLook = hash;
    const first = !this.checkedCloud;
    if (!first) {
      // Locally, without the network: anything to send that has held since the last look?
      const featureCount = await (await this.store)?.featureCount().catch(() => 0) ?? 0;
      const changed = hash !== this.sync.savedHash && hasFavourites(settings);
      const moreFeatures = featureCount - (this.sync.savedFeatures ?? 0) >= FEATURES_STEP;
      if (!((changed && held) || moreFeatures)) return;
    }
    this.busy.set(true);
    try {
      const info = await this.cloudFetch(`${CLOUD_URL}/info`);
      const cloud = info.ok ? ((await info.json()) as { savedAt: string }).savedAt : null;
      this.cloudSavedAt.set(cloud);
      this.checkedCloud = true;
      if (cloud && cloud !== this.sync.cloudSeen && (first || cloud > (this.sync.cloudSeen ?? ''))) {
        // Newer in the cloud than anything this browser made or saw: from another computer or browser.
        const doc = await readBackup(await (await this.cloudFetch(CLOUD_URL)).blob());
        await this.mergeFeatures(doc);
        const differs = hashOf(doc.settings) !== hash;
        if (differs && (!hasFavourites(settings) || doc.savedAt > this.sync.changedAt)) {
          this.offer(doc, 'cloud'); // nothing more until answered
          return;
        }
        this.saveSync({ cloudSeen: cloud, ...(!differs && { savedHash: hash }) });
      }
      const featureCount = await (await this.store)?.featureCount().catch(() => 0) ?? 0;
      const changed = hash !== this.sync.savedHash && hasFavourites(settings);
      const moreFeatures = featureCount - (this.sync.savedFeatures ?? 0) >= FEATURES_STEP;
      if (changed || moreFeatures) await this.saveToCloud();
    } catch (err) {
      console.debug('[setlist] cloud backup check failed', err);
    } finally {
      this.busy.set(false);
    }
  }

  /** Audio features in a backup that this browser lacks: added (they only ever add knowledge). */
  private async mergeFeatures(doc: BackupDoc): Promise<number> {
    const store = await this.store;
    if (!store || !doc.features.length) return 0;
    const records = toRecords(doc.features);
    const have = new Set((await store.getFeatures(records.map(r => r.id))).map(r => r.id));
    const missing = records.filter(r => !have.has(r.id));
    if (missing.length) await store.putFeatures(missing);
    return missing.length;
  }

  /** Ask whether to restore a backup (see RestorePrompt): Setlist waits for the answer. */
  private offer(doc: BackupDoc, from: 'cloud' | 'file'): void {
    const favourites = (() => { try { return (JSON.parse(doc.settings['setlist.favourites'] ?? '[]') as unknown[]).length; } catch { return 0; } })();
    this.pending.set({ doc, from, favourites });
  }

  /** Restore: replace the settings with the backup's, merge its features, reload. */
  accept(): void {
    const p = this.pending();
    if (p) void this.restore(p.doc, p.from === 'cloud');
  }

  /** Keep this browser's choices. A cloud backup is then replaced by them at the next backup. */
  decline(): void {
    const p = this.pending();
    this.pending.set(null);
    if (p?.from === 'cloud') {
      // savedHash cleared: this browser's choices go to the cloud at once (if it has any).
      this.saveSync({ cloudSeen: p.doc.savedAt, changedAt: new Date().toISOString(), savedHash: '' });
      void this.tick();
    }
  }

  private async restore(doc: BackupDoc, fromCloud: boolean): Promise<void> {
    try {
      for (const k of SETTINGS_KEYS) {
        const v = doc.settings[k];
        if (typeof v === 'string') localStorage.setItem(k, v); else localStorage.removeItem(k);
      }
      await this.mergeFeatures(doc);
      const hash = hashOf(readSettings());
      // From a file, the next automatic backup takes it to the cloud too.
      this.saveSync({ hash, changedAt: fromCloud ? doc.savedAt : new Date().toISOString(),
        ...(fromCloud && { savedHash: hash, cloudSeen: doc.savedAt }) });
      location.reload(); // every part of Setlist reads its settings afresh
    } catch (err) {
      this.pending.set(null);
      console.warn('Restore failed', err);
      this.toasts.show(`Couldn't restore the backup: ${err instanceof Error ? err.message : String(err)}`, 'backup', 8000);
    }
  }
}
