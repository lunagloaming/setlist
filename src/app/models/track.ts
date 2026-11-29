export interface Track {
  id: string;
  title: string;
  artists: string;
  album: string;
  bpm: number;
  /** Camelot notation, e.g. "8A" */
  key: string;
  /** 0..1 */
  energy: number;
  /** 0..1 */
  valence: number;
  durationSec: number;
  /** Placeholder artwork colour (real artwork URL later). */
  color: string;
}
