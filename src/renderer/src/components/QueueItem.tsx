import type { SongEntry, SongStatus, CensorType, ExportFormat } from '../types'

interface QueueItemProps {
  song: SongEntry
  isExpanded: boolean
  globalCensorType: CensorType
  exportFormat: ExportFormat
  onToggleExpand: () => void
  onRemove: () => void
  onRetry: () => void
  onCancel: () => void
  onExport: () => void
}

function getStatusBadge(status: SongStatus, errorMessage: string | null) {
  const badges: Record<SongStatus, { label: string; className: string }> = {
    pending: { label: 'Pending', className: 'bg-muted text-text-secondary' },
    fetching_lyrics: { label: 'Fetching Lyrics', className: 'bg-cyan-600 text-cyan-100' },
    separating: { label: 'Separating', className: 'bg-purple-600 text-purple-100' },
    transcribing: { label: 'Transcribing', className: 'bg-blue-600 text-blue-100' },
    transcribing_vocals: { label: 'Scanning Vocals', className: 'bg-indigo-600 text-indigo-100' },
    ready: { label: 'Ready', className: 'bg-green-600 text-green-100' },
    exporting: { label: 'Exporting', className: 'bg-yellow-600 text-yellow-100' },
    completed: { label: 'Completed', className: 'bg-emerald-600 text-emerald-100' },
    error: { label: 'Error', className: 'bg-red-600 text-red-100' }
  }

  const badge = badges[status]
  return (
    <span
      className={`px-2 py-0.5 rounded text-xs font-medium ${badge.className}`}
      title={status === 'error' ? errorMessage || 'Unknown error' : undefined}
    >
      {badge.label}
    </span>
  )
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  const secs = Math.floor(seconds % 60)
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

export default function QueueItem({
  song,
  isExpanded,
  globalCensorType,
  exportFormat,
  onToggleExpand,
  onRemove,
  onRetry,
  onCancel,
  onExport
}: QueueItemProps): React.JSX.Element {
  const isProcessing = song.status === 'transcribing' || song.status === 'transcribing_vocals' || song.status === 'separating' || song.status === 'exporting' || song.status === 'fetching_lyrics'
  const canExpand = song.status === 'ready' || song.status === 'completed' || song.status === 'error'
  const profanityCount = song.words.filter((w) => w.is_profanity).length
  const hasCustomCensorType = song.defaultCensorType !== globalCensorType

  return (
    <div
      className={`
        border rounded-lg transition-all
        ${isExpanded ? 'border-blue-500 bg-surface' : 'border-border bg-surface/50 hover:border-border-strong'}
        ${song.status === 'error' ? 'border-red-800' : ''}
      `}
    >
      {/* Main row */}
      <div
        className={`flex items-center gap-3 px-4 py-3 ${canExpand ? 'cursor-pointer' : ''}`}
        onClick={canExpand ? onToggleExpand : undefined}
      >
        {/* Expand/collapse indicator */}
        <span className={`text-text-tertiary transition-transform ${isExpanded ? 'rotate-90' : ''}`}>
          {canExpand ? '▶' : '○'}
        </span>

        {/* File info */}
        <div className="flex-1 min-w-0">
          <p className="font-medium truncate">
            {song.metadata?.artist && song.metadata?.title
              ? `${song.metadata.artist} - ${song.metadata.title}`
              : song.fileName}
          </p>
          <div className="flex items-center gap-3 text-xs text-text-tertiary">
            {song.mediaKind === 'video' && (
              <span className="rounded bg-badge-info-bg px-1.5 py-0.5 text-[10px] font-medium text-badge-info-text">
                Video
              </span>
            )}
            {song.metadata?.artist && song.metadata?.title && (
              <span className="truncate max-w-[200px]" title={song.fileName}>{song.fileName}</span>
            )}
            {song.duration > 0 && <span>{formatDuration(song.duration)}</span>}
            {song.language && <span>{song.language.toUpperCase()}</span>}
            {song.words.length > 0 && (
              <span>
                {profanityCount} profan{profanityCount === 1 ? 'e' : 'ities'} / {song.words.length} words
              </span>
            )}
            {song.userReviewed && (
              <span className="text-green-500">Reviewed</span>
            )}
            {hasCustomCensorType && (
              <span
                className="text-blue-400 flex items-center gap-1"
                title={`Custom: ${song.defaultCensorType} (default is ${globalCensorType})`}
              >
                <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M11.49 3.17c-.38-1.56-2.6-1.56-2.98 0a1.532 1.532 0 01-2.286.948c-1.372-.836-2.942.734-2.106 2.106.54.886.061 2.042-.947 2.287-1.561.379-1.561 2.6 0 2.978a1.532 1.532 0 01.947 2.287c-.836 1.372.734 2.942 2.106 2.106a1.532 1.532 0 012.287.947c.379 1.561 2.6 1.561 2.978 0a1.533 1.533 0 012.287-.947c1.372.836 2.942-.734 2.106-2.106a1.533 1.533 0 01.947-2.287c1.561-.379 1.561-2.6 0-2.978a1.532 1.532 0 01-.947-2.287c.836-1.372-.734-2.942-2.106-2.106a1.532 1.532 0 01-2.287-.947zM10 13a3 3 0 100-6 3 3 0 000 6z" clipRule="evenodd" />
                </svg>
                {song.defaultCensorType}
              </span>
            )}
          </div>
        </div>

        {/* Status badge */}
        <div className="flex items-center gap-2">
          {getStatusBadge(song.status, song.errorMessage)}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2">
          {(song.status === 'ready' || song.status === 'completed') && song.words.some((w) => w.is_profanity) && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                onExport()
              }}
              className="px-2 py-1 text-xs bg-blue-600 text-white hover:bg-blue-500 rounded font-medium transition-colors"
            >
              {exportFormat === 'source'
                ? song.mediaKind === 'video'
                  ? 'Export video'
                  : 'Export'
                : `Export · ${exportFormat.toUpperCase()}`}
            </button>
          )}
          {song.status === 'error' && (
            <button
              onClick={(e) => {
                e.stopPropagation()
                onRetry()
              }}
              className="px-2 py-1 text-xs bg-muted hover:bg-muted rounded transition-colors"
            >
              Retry
            </button>
          )}
          {isProcessing ? (
            <button
              onClick={(e) => {
                e.stopPropagation()
                onCancel()
              }}
              className="px-2 py-1 text-xs text-text-tertiary hover:text-red-400 transition-colors"
              title="Cancel processing"
            >
              Cancel
            </button>
          ) : (
            <button
              onClick={(e) => {
                e.stopPropagation()
                onRemove()
              }}
              className="p-1 text-text-tertiary hover:text-red-400 transition-colors"
              title="Remove from queue"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Progress bar for processing states */}
      {song.status === 'separating' && song.separationProgress && (
        <div className="px-4 pb-3">
          <div className="flex items-center justify-between mb-1 text-xs text-text-tertiary">
            <span>{song.separationProgress.message}</span>
            <span>{Math.round(song.separationProgress.progress)}%</span>
          </div>
          <div className="w-full h-1.5 bg-elevated rounded-full overflow-hidden">
            <div
              className="h-full bg-purple-500 rounded-full transition-all duration-300"
              style={{ width: `${song.separationProgress.progress}%` }}
            />
          </div>
        </div>
      )}

      {/* Transcription progress bar */}
      {(song.status === 'transcribing' || song.status === 'transcribing_vocals') && (
        <div className="px-4 pb-3">
          {song.transcriptionProgress ? (
            <>
              <div className="flex items-center justify-between mb-1 text-xs text-text-tertiary">
                <span>{song.transcriptionProgress.message}</span>
                <span>{Math.round(song.transcriptionProgress.progress)}%</span>
              </div>
              <div className="w-full h-1.5 bg-elevated rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-500 rounded-full transition-all duration-300"
                  style={{ width: `${song.transcriptionProgress.progress}%` }}
                />
              </div>
            </>
          ) : (
            <div className="flex items-center gap-2 text-xs text-text-tertiary">
              <div className="w-3 h-3 border-2 border-border-strong border-t-blue-400 rounded-full animate-spin" />
              <span>{song.status === 'transcribing_vocals' ? 'Scanning isolated vocals...' : 'Transcribing audio...'}</span>
            </div>
          )}
        </div>
      )}

      {/* Fetching lyrics indicator */}
      {song.status === 'fetching_lyrics' && (
        <div className="px-4 pb-3">
          <div className="flex items-center gap-2 text-xs text-text-tertiary">
            <div className="w-3 h-3 border-2 border-border-strong border-t-cyan-400 rounded-full animate-spin" />
            <span>Fetching lyrics...</span>
          </div>
        </div>
      )}

      {/* Error message */}
      {song.status === 'error' && song.errorMessage && (
        <div className="px-4 pb-3">
          <p className="text-xs text-red-400">{song.errorMessage}</p>
        </div>
      )}
    </div>
  )
}
