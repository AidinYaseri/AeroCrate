/** Where a value came from. Shown as a small badge next to every editable field. */
export type Provenance = 'imported' | 'user' | 'estimated' | 'missing';

export type TagCategory = 'groove' | 'vocals' | 'percussion' | 'bassline' | 'mood';
export const TAG_CATEGORIES: TagCategory[] = ['groove', 'vocals', 'percussion', 'bassline', 'mood'];

export type VibeTags = Record<TagCategory, string[]>;

export type TrackSource = 'demo' | 'csv' | 'rekordbox' | 'manual' | 'spotify' | 'file' | 'serato';

/** Fields that carry provenance. */
export type ProvField = 'artist' | 'title' | 'version' | 'bpm' | 'key' | 'genre' | 'energy' | 'duration' | 'tags';

export interface Track {
  id: string;
  artist: string;
  title: string;
  /** e.g. "Original Mix", "Extended Mix", "Kito Remix" */
  version: string;
  /** true when the version is a remix / edit / rework / bootleg of someone else's original */
  isRemix: boolean;
  bpm: number | null;
  /** Key exactly as imported or typed (e.g. "Am", "8A", "1m") */
  keyRaw: string;
  /** Normalized Camelot key, e.g. "8A"; null when unknown */
  camelot: string | null;
  genre: string;
  subgenre: string;
  tags: VibeTags;
  /** DJ energy rating 1-10 */
  energy: number | null;
  /** Full track length in seconds */
  durationSec: number | null;
  artworkUrl: string;
  /** Link to the track on its source service (e.g. open.spotify.com), when known */
  externalUrl?: string;
  /** Where the audio file is on this PC (tracks imported from audio files in the desktop app) */
  filePath?: string;
  source: TrackSource;
  prov: Partial<Record<ProvField, Provenance>>;
  played: boolean;
  crates: string[];
  createdAt: string;
}

export interface WishlistItem {
  id: string;
  artist: string;
  title: string;
  version: string;
  genre: string;
  durationSec: number | null;
  artworkUrl: string;
  /** Provider name, e.g. "Apple iTunes Search" */
  source: string;
  url: string;
  note: string;
  addedAt: string;
}

/** Search result from an external provider. Only fields the provider actually supplies are set. */
export interface ExternalResult {
  externalId: string;
  source: string;
  artist: string;
  title: string;
  version: string;
  album?: string;
  genre?: string;
  durationSec?: number;
  artworkUrl?: string;
  url: string;
  previewUrl?: string;
  releaseYear?: number;
}

export type EnergyDirection = 'hold' | 'build' | 'cool';

export type KeyStrictness = 'strict' | 'normal' | 'loose';

export interface MixPrefs {
  /** How hard key compatibility is weighted */
  keyStrictness: KeyStrictness;
  /** Pitch change (%) above which a tempo change is flagged as large */
  tempoTolerancePct: number;
  /** Allow +2 / diagonal "energy boost" key moves to score as acceptable */
  allowEnergyBoostKeys: boolean;
}

export const DEFAULT_MIX_PREFS: MixPrefs = {
  keyStrictness: 'normal',
  tempoTolerancePct: 4,
  allowEnergyBoostKeys: false,
};

export type CurvePreset = 'warmup' | 'steady' | 'peak' | 'custom';

export interface SetConfig {
  name: string;
  targetMinutes: number;
  tempoMin: number;
  tempoMax: number;
  startBpm: number | null;
  curve: CurvePreset;
  /** Five control points (t = 0, .25, .5, .75, 1) used when curve === 'custom' */
  customPoints: number[];
  /** Default seconds of each track that are played before the next one is fully in */
  defaultPlaySec: number;
  /** Default overlap (mix) length in seconds */
  defaultOverlapSec: number;
  /** Track ids in the pool; empty = whole library */
  poolIds: string[];
  crate: string;
}

export interface SetSlot {
  trackId: string;
  locked: boolean;
  /** Role label for locked slots */
  role?: 'opener' | 'peak' | 'closer' | 'pinned';
  /** Seconds played (overrides config default). */
  playSec?: number;
  /** Overlap into the NEXT track in seconds (overrides config default). */
  overlapSec?: number;
}

export interface SavedSet {
  id: string;
  name: string;
  config: SetConfig;
  slots: SetSlot[];
  updatedAt: string;
}

export interface Settings {
  providerEnabled: boolean;
  mixPrefs: MixPrefs;
}

export const emptyTags = (): VibeTags => ({ groove: [], vocals: [], percussion: [], bassline: [], mood: [] });
