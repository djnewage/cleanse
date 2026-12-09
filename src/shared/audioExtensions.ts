// The one list of formats Cleanse accepts. Shared by the main process (file
// dialogs, music-folder listing) and the renderer (drop zone), so a format
// added here is accepted everywhere at once — there used to be three
// hand-copied lists that could drift apart.

export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'wma'] as const

// Videos are cleaned through their audio track and exported with the picture
// untouched. Keep in step with VIDEO_EXTS in backend/media_video.py.
export const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov'] as const

export const MEDIA_EXTENSIONS = [...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS] as const

/** Human-readable version for the drop zone hint ("MP3, WAV, ..."). */
export const AUDIO_EXTENSIONS_LABEL = AUDIO_EXTENSIONS.map((e) => e.toUpperCase()).join(', ')
export const VIDEO_EXTENSIONS_LABEL = VIDEO_EXTENSIONS.map((e) => e.toUpperCase()).join(', ')

/** "Song.MP3" -> "mp3". Empty string for a name with no extension. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return ''
  return name.slice(dot + 1).toLowerCase()
}

/** "Song.MP3" -> true. Case-insensitive; a file with no extension is not audio. */
export function isAudioFileName(name: string): boolean {
  return (AUDIO_EXTENSIONS as readonly string[]).includes(extensionOf(name))
}

/** "Clip.MP4" -> true. */
export function isVideoFileName(name: string): boolean {
  return (VIDEO_EXTENSIONS as readonly string[]).includes(extensionOf(name))
}

/** Anything Cleanse can import: a song or a video. */
export function isMediaFileName(name: string): boolean {
  return isAudioFileName(name) || isVideoFileName(name)
}
