export interface TranscribedWord {
  word: string
  start: number
  end: number
  confidence: number
  is_profanity: boolean
  censor_type?: CensorType
  detection_source?:
    | 'primary'
    | 'vocals'
    | 'adlib'
    | 'adlib_rescan'
    | 'hook_echo'
    | 'acoustic_echo'
    | 'lyrics'
    | 'lyrics_gap'
    | 'lyrics_corrected'
    | 'manual'
    | 'custom'
}

export interface CensorWord {
  word: string
  start: number
  end: number
  censor_type: CensorType
  detection_source?: string
}

export type CensorType = 'mute' | 'beep' | 'reverse' | 'tape_stop'

export type ExportFormat = 'source' | 'mp3' | 'wav' | 'flac'

export interface SeparationProgress {
  step: string
  progress: number
  message: string
}

export interface HistoryEntry {
  id: string
  originalFileName: string
  originalFilePath: string
  censoredFilePath: string
  dateCreated: number
  wordCount: number
  profanityCount: number
  duration: number
  language: string
}

export interface DeviceInfo {
  gpu_available: boolean
  device_type: string
  device_name: string
  turbo_supported: boolean
}

export interface AppSettings {
  musicFolder: string | null
  exportFolder: string | null
}

export interface MusicFile {
  path: string
  name: string
  size: number
  mtime: number
}

export interface MusicFolderListing {
  files: MusicFile[]
  capped: boolean
  depthLimited: boolean
  maxEntries: number
  maxDepth: number
}

/** Where a batch of songs came from — the folder browser, an OS drop, or the file picker. */
export type ImportSource = 'folder' | 'drop' | 'picker'

export interface AudioMetadata {
  artist: string | null
  title: string | null
  album: string | null
  duration: number | null
}

export interface SongLyrics {
  plain: string | null
  synced: string | null
  source?: 'genius' | 'lrclib' | null
  /** The only lyrics found were for a different version/edit of the song
   *  (duration mismatch) — synced timestamps were rejected and processing
   *  used text-only (plain) alignment. */
  durationMismatch?: boolean
}

// Batch Processing Types
export type SongStatus = 'pending' | 'fetching_lyrics' | 'separating' | 'transcribing' | 'transcribing_vocals' | 'ready' | 'exporting' | 'completed' | 'error'

export type MediaKind = 'audio' | 'video'

export interface SongEntry {
  id: string
  /** The file the DJ added. For a video, this is the video itself. */
  filePath: string
  fileName: string
  mediaKind: MediaKind
  /** Video only: a WAV copy of the audio track, which is what gets separated,
   *  transcribed, previewed and played. Null until processing builds it. */
  audioPath: string | null
  status: SongStatus
  words: TranscribedWord[]
  duration: number
  language: string
  vocalsPath: string | null
  accompanimentPath: string | null
  separationProgress: SeparationProgress | null
  transcriptionProgress: SeparationProgress | null
  censoredFilePath: string | null
  previewFilePath: string | null
  /** The shown preview no longer matches the current words/settings; it stays
   *  mounted (so playback survives an edit) until the replacement lands. */
  previewStale: boolean
  isGeneratingPreview: boolean
  defaultCensorType: CensorType
  userReviewed: boolean
  errorMessage: string | null
  metadata: AudioMetadata | null
  lyrics: SongLyrics | null
}

export interface BatchAppState {
  backendReady: boolean
  globalDefaultCensorType: CensorType
  songs: SongEntry[]
  currentlyProcessingId: string | null
  processingQueue: string[]
  expandedSongId: string | null
  history: HistoryEntry[]
  isExportingAll: boolean
  exportProgress: { completed: number; total: number } | null
  turboEnabled: boolean
  dualPassEnabled: boolean
  deviceInfo: DeviceInfo | null
  crossfadeMs: number
  paddingMs: number
  customProfanityWords: string[]
}

export type BatchAppAction =
  | { type: 'SET_BACKEND_STATUS'; ready: boolean; error?: string }
  | { type: 'ADD_SONGS'; songs: Array<{ filePath: string; fileName: string }> }
  | { type: 'REMOVE_SONG'; id: string }
  | { type: 'CLEAR_ALL_SONGS' }
  | { type: 'SET_EXPANDED_SONG'; id: string | null }
  | { type: 'START_PROCESSING'; id: string }
  | { type: 'SET_SONG_METADATA'; id: string; metadata: AudioMetadata }
  | { type: 'SET_SONG_AUDIO_PATH'; id: string; audioPath: string }
  | { type: 'SET_SONG_LYRICS'; id: string; lyrics: SongLyrics | null }
  | { type: 'START_FETCHING_LYRICS'; id: string }
  | { type: 'START_TRANSCRIPTION'; id: string }
  | { type: 'TRANSCRIPTION_PROGRESS'; id: string; progress: SeparationProgress }
  | { type: 'TRANSCRIPTION_COMPLETE'; id: string; words: TranscribedWord[]; duration: number; language: string }
  | { type: 'START_VOCALS_TRANSCRIPTION'; id: string }
  | { type: 'START_SEPARATING'; id: string }
  | { type: 'SEPARATION_PROGRESS'; id: string; progress: SeparationProgress }
  | { type: 'SEPARATION_COMPLETE'; id: string; vocalsPath: string; accompanimentPath: string }
  | { type: 'SET_SONG_READY'; id: string }
  | { type: 'SET_SONG_ERROR'; id: string; message: string }
  | { type: 'ADD_MANUAL_WORD'; songId: string; word: TranscribedWord }
  | { type: 'REMOVE_WORD'; songId: string; wordIndex: number }
  | { type: 'TOGGLE_PROFANITY'; songId: string; wordIndex: number }
  | { type: 'SET_WORD_CENSOR_TYPE'; songId: string; wordIndex: number; censorType: CensorType | undefined }
  | { type: 'RESET_ALL_WORD_CENSOR_TYPES'; songId: string }
  | { type: 'SET_SONG_CENSOR_TYPE'; songId: string; censorType: CensorType }
  | { type: 'SET_GLOBAL_CENSOR_TYPE'; censorType: CensorType }
  | { type: 'MARK_SONG_REVIEWED'; id: string }
  | { type: 'START_EXPORT'; id: string }
  | { type: 'EXPORT_COMPLETE'; id: string; outputPath: string }
  | { type: 'START_EXPORT_ALL'; total: number }
  | { type: 'EXPORT_ALL_PROGRESS'; completed: number }
  | { type: 'EXPORT_ALL_COMPLETE' }
  | { type: 'RETRY_SONG'; id: string }
  | { type: 'CANCEL_SONG'; id: string }
  | { type: 'PROCESSING_COMPLETE'; id: string }
  | { type: 'SET_HISTORY'; history: HistoryEntry[] }
  | { type: 'ADD_HISTORY_ENTRY'; entry: HistoryEntry }
  | { type: 'DELETE_HISTORY_ENTRY'; id: string }
  | { type: 'SET_DEVICE_INFO'; deviceInfo: DeviceInfo }
  | { type: 'SET_TURBO_ENABLED'; enabled: boolean }
  | { type: 'SET_DUAL_PASS_ENABLED'; enabled: boolean }
  | { type: 'SET_CROSSFADE_MS'; ms: number }
  | { type: 'SET_PADDING_MS'; ms: number }
  | { type: 'START_PREVIEW_GENERATION'; id: string }
  | { type: 'PREVIEW_GENERATED'; id: string; previewPath: string }
  | { type: 'PREVIEW_GENERATION_FAILED'; id: string; error: string }
  | { type: 'CLEAR_PREVIEW'; id: string }
  | { type: 'DROP_PREVIEW'; id: string }
  | { type: 'ADD_CUSTOM_WORD'; word: string }
  | { type: 'REMOVE_CUSTOM_WORD'; word: string }
  | { type: 'SET_CUSTOM_WORDS'; words: string[] }

// Legacy single-file types (for backwards compatibility)
export type AppStatus = 'idle' | 'loading-backend' | 'ready' | 'transcribing' | 'separating' | 'censoring' | 'error'

export interface AppState {
  status: AppStatus
  backendReady: boolean
  filePath: string | null
  fileName: string | null
  words: TranscribedWord[]
  duration: number
  language: string
  defaultCensorType: CensorType
  censoredFilePath: string | null
  errorMessage: string | null
  vocalsPath: string | null
  accompanimentPath: string | null
  separationProgress: SeparationProgress | null
  history: HistoryEntry[]
}

export type AppAction =
  | { type: 'SET_BACKEND_STATUS'; ready: boolean; error?: string }
  | { type: 'SET_FILE'; path: string; name: string }
  | { type: 'CLEAR_FILE' }
  | { type: 'START_TRANSCRIPTION' }
  | { type: 'TRANSCRIPTION_COMPLETE'; words: TranscribedWord[]; duration: number; language: string }
  | { type: 'TOGGLE_PROFANITY'; index: number }
  | { type: 'SET_CENSOR_TYPE'; index: number; censorType: CensorType }
  | { type: 'SET_DEFAULT_CENSOR_TYPE'; censorType: CensorType }
  | { type: 'START_SEPARATING' }
  | { type: 'SEPARATION_COMPLETE'; vocalsPath: string; accompanimentPath: string }
  | { type: 'START_CENSORING' }
  | { type: 'CENSORING_COMPLETE'; outputPath: string }
  | { type: 'SET_ERROR'; message: string }
  | { type: 'CLEAR_ERROR' }
  | { type: 'SET_SEPARATION_PROGRESS'; progress: SeparationProgress }
  | { type: 'SET_HISTORY'; history: HistoryEntry[] }
  | { type: 'ADD_HISTORY_ENTRY'; entry: HistoryEntry }
  | { type: 'DELETE_HISTORY_ENTRY'; id: string }

// Auth & Subscription Types
export type SubscriptionStatus = 'none' | 'active' | 'canceled' | 'past_due'

export interface UserSubscription {
  status: SubscriptionStatus
  lifetime: boolean
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
  currentPeriodEnd: number | null
  /** Subscription is cancelled but still paid up until currentPeriodEnd.
   *  Stripe reports these as 'active', so status alone cannot distinguish
   *  them from a renewing plan. */
  cancelAtPeriodEnd: boolean
}

export interface UserData {
  email: string
  createdAt: number
  songsProcessed: number
  subscription: UserSubscription
}

export interface AuthState {
  isAuthenticated: boolean
  isLoading: boolean
  user: {
    uid: string
    email: string | null
  } | null
  userData: UserData | null
  error: string | null
}

export interface UsageInfo {
  canProcess: boolean
  songsProcessed: number
  songsRemaining: number
  isSubscribed: boolean
}

// Typed as number, not narrowed to a literal: this is the fallback default,
// and config/app.freeSongsLimit overrides it at runtime.
export const FREE_SONGS_LIMIT: number = 2

// Shown in-app so the price isn't first revealed on Stripe's checkout page.
// The authoritative price is the Stripe price object (stored as a Firebase
// secret and not visible to the client), so this is a display fallback --
// config/app.proPriceLabel overrides it at runtime, letting the displayed
// price change without shipping a release.
export const PRO_PRICE_LABEL = '$9.99/month'
// Same arrangement for the yearly plan: config/app.proYearlyPriceLabel overrides.
export const PRO_YEARLY_PRICE_LABEL = '$99/year'
export const PRO_YEARLY_SAVING_LABEL = '2 months free'

export type ProPlan = 'monthly' | 'yearly'

// The only way a user can reach us. Surfaced from the paywall, the help modal
// and the feedback form.
export const SUPPORT_EMAIL = 'hello@recrate.app'
