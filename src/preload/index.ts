import { contextBridge, ipcRenderer, webUtils } from 'electron'

export interface SeparationResult {
  vocals_path: string
  accompaniment_path: string
}

export interface SeparationProgress {
  step: string
  progress: number
  message: string
}

export interface DeviceInfo {
  gpu_available: boolean
  device_type: string
  device_name: string
  turbo_supported: boolean
}

export interface UpdateInfo {
  version: string
  releaseNotes: string | { version: string; note: string }[] | undefined
}

export interface DownloadProgress {
  percent: number
}

export interface AudioMetadata {
  artist: string | null
  title: string | null
  album: string | null
  duration: number | null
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
  /** The entry cap was hit: the list is not the whole folder. */
  capped: boolean
  /** Some sub-folder sat deeper than the depth cap and was skipped. */
  depthLimited: boolean
  maxEntries: number
  maxDepth: number
}

export interface ElectronAPI {
  selectAudioFile: () => Promise<string | null>
  selectAudioFiles: () => Promise<string[]>
  selectOutputPath: (defaultName: string) => Promise<string | null>
  /** remember=true persists the choice as the export folder; the plain picker does not. */
  selectOutputDirectory: (remember?: boolean) => Promise<string | null>
  getAudioMetadata: (path: string) => Promise<AudioMetadata>
  fetchLyrics: (artist: string | null, title: string | null, duration?: number, fileName?: string) => Promise<{ plain_lyrics: string | null; synced_lyrics: string | null; lyrics_source?: string | null; duration_mismatch?: boolean; from_tag_metadata?: boolean }>
  transcribeFile: (path: string, turbo?: boolean, vocalsPath?: string, lyrics?: string, syncedLyrics?: string, dualPass?: boolean, lyricsFromTags?: boolean) => Promise<TranscriptionResult>
  separateAudio: (path: string, turbo?: boolean) => Promise<SeparationResult>
  previewAudio: (args: {
    filePath: string
    censorWords: CensorWord[]
    vocalsPath?: string
    accompanimentPath?: string
    crossfadeMs: number
    paddingBeforeMs?: number
    paddingAfterMs?: number
    outputFormat?: string
  }) => Promise<string>
  censorAudio: (
    path: string,
    words: CensorWord[],
    outputPath?: string,
    vocalsPath?: string,
    accompanimentPath?: string,
    crossfadeMs?: number,
    paddingBeforeMs?: number,
    paddingAfterMs?: number,
    outputFormat?: string,
    videoPath?: string
  ) => Promise<{ output_path: string }>
  prepareMedia: (
    path: string
  ) => Promise<{ audio_path: string; has_video: boolean; audio_kbps: number | null }>
  /** Write pending localStorage changes to disk now rather than seconds later. */
  flushStorage: () => Promise<void>
  getBackendStatus: () => Promise<{ ready: boolean }>
  getDeviceInfo: () => Promise<DeviceInfo>
  warmupModel: () => Promise<{ status: string }>
  onModelDownloadProgress: (callback: (progress: SeparationProgress) => void) => () => void
  onBackendStatus: (callback: (status: BackendStatus) => void) => () => void
  onDeviceInfo: (callback: (info: DeviceInfo) => void) => () => void
  onTranscriptionProgress: (callback: (progress: SeparationProgress) => void) => () => void
  onSeparationProgress: (callback: (progress: SeparationProgress) => void) => () => void
  onUpdateAvailable: (callback: (info: UpdateInfo) => void) => () => void
  onDownloadProgress: (callback: (progress: DownloadProgress) => void) => () => void
  onUpdateDownloaded: (callback: (info: { version: string }) => void) => () => void
  checkForUpdates: () => Promise<{ updateAvailable: boolean }>
  onUpdateNotAvailable: (callback: () => void) => () => void
  onUpdateError: (callback: (message: string) => void) => () => void
  downloadUpdate: () => Promise<{ started: boolean; message?: string }>
  installUpdate: () => Promise<void>
  getPathForFile: (file: File) => string
  getSettings: () => Promise<AppSettings>
  selectMusicFolder: () => Promise<string | null>
  clearMusicFolder: () => Promise<void>
  clearExportFolder: () => Promise<void>
  listMusicFolder: () => Promise<MusicFolderListing>
  /** Pin already-readable paths (songs just queued) so a later folder change can't cut them off. */
  keepFileAccess: (paths: string[]) => Promise<void>
  getHistory: () => Promise<HistoryEntry[]>
  addHistoryEntry: (entry: Omit<HistoryEntry, 'id'>) => Promise<HistoryEntry>
  deleteHistoryEntry: (id: string) => Promise<void>
  openExternal: (url: string) => Promise<void>
  getMachineId: () => Promise<string>
  readAudioFile: (path: string) => Promise<ArrayBuffer>
  setSentryUser: (user: { id: string; email?: string } | null) => void
}

export interface TranscriptionResult {
  words: TranscribedWord[]
  duration: number
  language: string
  /** Whisper's confidence in the detected language (0-1); absent on old backends. */
  language_probability?: number
  language_source?: string
  language_low_confidence?: boolean
}

export interface TranscribedWord {
  word: string
  start: number
  end: number
  confidence: number
  is_profanity: boolean
  detection_source?: 'primary' | 'vocals' | 'adlib' | 'adlib_rescan' | 'lyrics' | 'lyrics_gap' | 'lyrics_corrected' | 'manual' | 'custom'
}

export interface CensorWord {
  word: string
  start: number
  end: number
  censor_type: string
  detection_source?: string
}

export interface BackendStatus {
  ready: boolean
  error?: string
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

const electronAPI: ElectronAPI = {
  selectAudioFile: () => ipcRenderer.invoke('select-audio-file'),

  selectAudioFiles: () => ipcRenderer.invoke('select-audio-files'),

  selectOutputPath: (defaultName: string) =>
    ipcRenderer.invoke('select-output-path', defaultName),

  selectOutputDirectory: (remember?: boolean) => ipcRenderer.invoke('select-output-directory', remember ?? false),

  getAudioMetadata: (path: string) => ipcRenderer.invoke('get-audio-metadata', path),

  fetchLyrics: (artist: string | null, title: string | null, duration?: number, fileName?: string) =>
    ipcRenderer.invoke('fetch-lyrics', artist, title, duration, fileName),

  transcribeFile: (path: string, turbo?: boolean, vocalsPath?: string, lyrics?: string, syncedLyrics?: string, dualPass?: boolean, lyricsFromTags?: boolean) =>
    ipcRenderer.invoke('transcribe-file', path, turbo ?? false, vocalsPath, lyrics, syncedLyrics, dualPass ?? true, lyricsFromTags ?? true),

  separateAudio: (path: string, turbo?: boolean) =>
    ipcRenderer.invoke('separate-audio', path, turbo ?? false),

  previewAudio: (args: {
    filePath: string
    censorWords: CensorWord[]
    vocalsPath?: string
    accompanimentPath?: string
    crossfadeMs: number
    paddingBeforeMs?: number
    paddingAfterMs?: number
    outputFormat?: string
  }) => ipcRenderer.invoke('preview-audio', args),

  censorAudio: (path: string, words: CensorWord[], outputPath?: string, vocalsPath?: string, accompanimentPath?: string, crossfadeMs?: number, paddingBeforeMs?: number, paddingAfterMs?: number, outputFormat?: string, videoPath?: string) =>
    ipcRenderer.invoke('censor-audio', path, words, outputPath, vocalsPath, accompanimentPath, crossfadeMs, paddingBeforeMs, paddingAfterMs, outputFormat, videoPath),

  prepareMedia: (path: string) => ipcRenderer.invoke('prepare-media', path),

  flushStorage: () => ipcRenderer.invoke('flush-storage'),

  getBackendStatus: () => ipcRenderer.invoke('get-backend-status'),

  getDeviceInfo: () => ipcRenderer.invoke('get-device-info'),

  warmupModel: () => ipcRenderer.invoke('warmup-model'),

  onModelDownloadProgress: (callback: (progress: SeparationProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: SeparationProgress): void => {
      callback(progress)
    }
    ipcRenderer.on('model-download-progress', handler)
    return () => {
      ipcRenderer.removeListener('model-download-progress', handler)
    }
  },

  onDeviceInfo: (callback: (info: DeviceInfo) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, info: DeviceInfo): void => {
      callback(info)
    }
    ipcRenderer.on('device-info', handler)
    return () => {
      ipcRenderer.removeListener('device-info', handler)
    }
  },

  getPathForFile: (file: File) => {
    const path = decodeURIComponent(webUtils.getPathForFile(file))
    // A real dropped file is the DJ choosing it: tell main it may be read.
    // (A File the renderer fabricates has no path, so nothing is granted.)
    if (path) ipcRenderer.send('grant-file-access', path)
    return path
  },

  getSettings: () => ipcRenderer.invoke('get-settings'),
  selectMusicFolder: () => ipcRenderer.invoke('select-music-folder'),
  clearMusicFolder: () => ipcRenderer.invoke('clear-music-folder'),
  clearExportFolder: () => ipcRenderer.invoke('clear-export-folder'),
  listMusicFolder: () => ipcRenderer.invoke('list-music-folder'),
  keepFileAccess: (paths: string[]) => ipcRenderer.invoke('keep-file-access', paths),

  onBackendStatus: (callback: (status: BackendStatus) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: BackendStatus): void => {
      callback(status)
    }
    ipcRenderer.on('backend-status', handler)
    return () => {
      ipcRenderer.removeListener('backend-status', handler)
    }
  },

  getHistory: () => ipcRenderer.invoke('get-history'),

  addHistoryEntry: (entry: Omit<HistoryEntry, 'id'>) =>
    ipcRenderer.invoke('add-history-entry', entry),

  deleteHistoryEntry: (id: string) => ipcRenderer.invoke('delete-history-entry', id),

  onTranscriptionProgress: (callback: (progress: SeparationProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: SeparationProgress): void => {
      callback(progress)
    }
    ipcRenderer.on('transcription-progress', handler)
    return () => {
      ipcRenderer.removeListener('transcription-progress', handler)
    }
  },

  onSeparationProgress: (callback: (progress: SeparationProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: SeparationProgress): void => {
      callback(progress)
    }
    ipcRenderer.on('separation-progress', handler)
    return () => {
      ipcRenderer.removeListener('separation-progress', handler)
    }
  },

  onUpdateAvailable: (callback: (info: UpdateInfo) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, info: UpdateInfo): void => {
      callback(info)
    }
    ipcRenderer.on('update-available', handler)
    return () => {
      ipcRenderer.removeListener('update-available', handler)
    }
  },

  onDownloadProgress: (callback: (progress: DownloadProgress) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: DownloadProgress): void => {
      callback(progress)
    }
    ipcRenderer.on('download-progress', handler)
    return () => {
      ipcRenderer.removeListener('download-progress', handler)
    }
  },

  onUpdateDownloaded: (callback: (info: { version: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, info: { version: string }): void => {
      callback(info)
    }
    ipcRenderer.on('update-downloaded', handler)
    return () => {
      ipcRenderer.removeListener('update-downloaded', handler)
    }
  },

  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),

  onUpdateNotAvailable: (callback: () => void) => {
    const handler = (): void => { callback() }
    ipcRenderer.on('update-not-available', handler)
    return () => { ipcRenderer.removeListener('update-not-available', handler) }
  },

  onUpdateError: (callback: (message: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, message: string): void => { callback(message) }
    ipcRenderer.on('update-error', handler)
    return () => { ipcRenderer.removeListener('update-error', handler) }
  },

  downloadUpdate: () => ipcRenderer.invoke('download-update'),

  installUpdate: () => ipcRenderer.invoke('install-update'),

  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),

  getMachineId: () => ipcRenderer.invoke('get-machine-id'),

  readAudioFile: (path: string) => ipcRenderer.invoke('read-audio-file', path),

  setSentryUser: (user) => ipcRenderer.send('set-sentry-user', user)
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electronAPI', electronAPI)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore
  window.electronAPI = electronAPI
}
