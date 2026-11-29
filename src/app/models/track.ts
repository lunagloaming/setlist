export interface Track {
  id: string;
  title: string;
  artists: string;
  album: string;
  /** Audio analysis is not available from Spotify any more; absent for Spotify tracks. */
  bpm?: number;
  /** Camelot notation, e.g. "8A" */
  key?: string;
  /** 0..1 */
  energy?: number;
  /** 0..1 */
  valence?: number;
  durationSec: number;
  /** Placeholder artwork colour (real artwork URL later). */
  color: string;
  /** Artwork URL, when the source provides one. */
  imageUrl?: string;
}
