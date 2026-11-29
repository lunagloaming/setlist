/*
 * Copyright © 2026 Luna Gloaming
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
import { Playlist } from '../models/playlist';
import { Track } from '../models/track';

/** Small deterministic PRNG so the dummy data is stable between reloads. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TITLES = ['Midnight Signal', 'Glass Hours', 'Neon Garden', 'Slow Orbit', 'Paper Moons', 'Static Bloom',
  'Heat Haze', 'Afterimage', 'Low Tide', 'Velvet Engine', 'Northern Lights', 'Wire & Honey', 'Cold Open',
  'Dust Devils', 'Hollow Crown', 'Sugar Rush', 'Parallel Lines', 'Blue Hour', 'Echo Chamber', 'Ghost Light'];
const ARTISTS = ['Aurelia Vane', 'The Quiet Engines', 'Kite & Kestrel', 'Mara Solis', 'DJ Lantern', 'Hollow Pines',
  'Nova Reyes', 'Coastline Static', 'Orla Finch', 'Pale Harbour', 'Tempo Club', 'Juno Park'];
const ALBUMS = ['Afterglow', 'Small Hours', 'Signals', 'Heliotrope', 'Open Water', 'Night Shift', 'Prism',
  'Long Way Round', 'Warehouse Sessions', 'Soft Machines'];
const SUFFIX = ['', '', '', ' (Remix)', ' (Extended Mix)', ' (Live)', ' II'];

export const TRACK_POOL: Track[] = (() => {
  const rnd = mulberry32(42);
  const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
  return Array.from({ length: 120 }, (_, i): Track => {
    const artist = pick(ARTISTS);
    const featured = rnd() < 0.3 ? `, ${pick(ARTISTS)}` : '';
    return {
      id: `t${i}`,
      title: pick(TITLES) + pick(SUFFIX),
      artists: artist + (featured.includes(artist) ? '' : featured),
      album: pick(ALBUMS),
      bpm: 80 + Math.floor(rnd() * 90),
      key: `${1 + Math.floor(rnd() * 12)}${rnd() < 0.5 ? 'A' : 'B'}`,
      energy: 0.2 + rnd() * 0.75,
      valence: 0.1 + rnd() * 0.85,
      durationSec: 120 + Math.floor(rnd() * 200),
      color: `hsl(${Math.floor(rnd() * 360)} 45% 38%)`,
    };
  });
})();

const OWNERS = ['Mara Solis', 'Spotify', 'DJ Lantern', 'Orla Finch', 'Juno Park', 'Tempo Club', 'Nova Reyes'];

function make(id: string, name: string, color: string, count: number, seed: number, owner = OWNERS[seed % OWNERS.length]): Playlist {
  const rnd = mulberry32(seed);
  const ids = TRACK_POOL.map(t => t.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const daysAgo = Math.floor(rnd() * 150);
  const modified = new Date(Date.UTC(2026, 10, 29, 12) - daysAgo * 86_400_000 - Math.floor(rnd() * 86_400_000));
  return { id, name, owner, modified: modified.toISOString(), color, trackIds: ids.slice(0, count) };
}

/** Favourites. Order defines the 1..N shortcut number. */
export const TARGETS: Playlist[] = [
  make('tg1', 'Warehouse 21', '#e5322d', 39, 1),
  make('tg2', 'Casbah', '#5b3bff', 29, 2),
  make('tg3', 'End of Time', '#35b6ff', 0, 3),
  make('tg4', 'Lesbian Tea Dance', '#ff9ccf', 4, 4),
  make('tg5', 'Gothic', '#16161a', 12, 5),
  make('tg6', 'More Goodies', '#e0577a', 9, 6),
  make('tg7', 'The Roof', '#ffa200', 22, 7),
];

export const SOURCES: Playlist[] = [
  make('s1', 'Pansentient New Synthpop', '#8a7a55', 36, 11),
  make('s2', 'New Dance Pop', '#3c3340', 100, 12),
  make('s3', 'Discover Weekly', '#2e6f4f', 30, 13),
  make('s4', 'Release Radar', '#2f4f9e', 48, 14),
  make('s5', 'Liked Songs', '#7a3fb0', 118, 15),
  make('s6', 'Club Rotation', '#a3472b', 64, 16),
  make('s7', 'Deep House Digest', '#1f7a7a', 55, 17),
  make('s8', 'Indie Electronic', '#b08a2e', 41, 18),
  make('s9', 'Road Trip', '#4a6b2a', 80, 19),
  make('s10', 'Late Night Drive', '#2b2b63', 27, 20),
];
