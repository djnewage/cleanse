import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { logPreviewPlayed } from '../lib/analytics'
import WaveformPlayer from './WaveformPlayer'

interface AudioPreviewProps {
  originalPath: string | null
  censoredPath: string | null
  /** For a video: the original file. Its picture is shown above the players
   *  and follows whichever one is playing. Sound always comes from the
   *  players, so what you hear is what gets exported. */
  videoPath?: string | null
  /** Where to draw the picture. The review panel puts it at the top, above the
   *  lyrics, so the words and the picture can be watched together. Without a
   *  slot the picture sits directly above the players. */
  videoSlot?: HTMLElement | null
  onClearFile?: () => void
  audioRef?: (node: HTMLAudioElement | null) => void
  /** A regenerated preview is on its way; the censored player is showing the
   *  previous edit until it lands. */
  isUpdating?: boolean
}

export default function AudioPreview({
  originalPath,
  censoredPath,
  videoPath = null,
  videoSlot = null,
  onClearFile,
  audioRef,
  isUpdating = false
}: AudioPreviewProps): React.JSX.Element {
  const primaryPath = censoredPath ?? originalPath
  const secondaryPath = censoredPath ? originalPath : null

  const loggedRef = useRef(false)
  const primaryNodeRef = useRef<HTMLAudioElement | null>(null)
  const secondaryNodeRef = useRef<HTMLAudioElement | null>(null)
  const primaryPauseRef = useRef<(() => void) | null>(null)
  const secondaryPauseRef = useRef<(() => void) | null>(null)

  // The player the picture follows: the one that last started playing.
  const [activeNode, setActiveNode] = useState<HTMLAudioElement | null>(null)
  // State, not a ref: the element is replaced when the picture moves into its
  // slot, and the sync effect below must re-attach to the new one.
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null)
  const [pictureFailed, setPictureFailed] = useState(false)
  const [picturePlaying, setPicturePlaying] = useState(false)

  useEffect(() => {
    setPictureFailed(false)
    setPicturePlaying(false)
  }, [videoPath])

  // Attach audioRef to whichever element starts playing
  const activateElement = useCallback(
    (node: HTMLAudioElement | null) => {
      audioRef?.(node)
      setActiveNode(node)
    },
    [audioRef]
  )

  // Keep the muted picture locked to the active player. The audio element is
  // the clock; the video is corrected whenever it wanders.
  useEffect(() => {
    const video = videoEl
    const audio = activeNode
    if (!video || !audio || !videoPath || pictureFailed) return

    const snap = (): void => {
      if (Math.abs(video.currentTime - audio.currentTime) > 0.05) {
        video.currentTime = audio.currentTime
      }
    }
    const onPlay = (): void => {
      snap()
      video.playbackRate = audio.playbackRate
      void video.play().catch(() => {})
    }
    const onPause = (): void => {
      video.pause()
      snap()
    }
    const onRate = (): void => {
      video.playbackRate = audio.playbackRate
    }
    const onTime = (): void => {
      // Decoders drift apart over a few minutes; 150 ms is where lips look off.
      if (Math.abs(video.currentTime - audio.currentTime) > 0.15) {
        video.currentTime = audio.currentTime
      }
      if (!audio.paused && video.paused) void video.play().catch(() => {})
    }

    audio.addEventListener('play', onPlay)
    audio.addEventListener('pause', onPause)
    audio.addEventListener('ended', onPause)
    audio.addEventListener('seeking', snap)
    audio.addEventListener('seeked', snap)
    audio.addEventListener('ratechange', onRate)
    audio.addEventListener('timeupdate', onTime)

    // Line up with a player that is already running (switching players).
    snap()
    if (audio.paused) video.pause()
    else onPlay()

    return () => {
      audio.removeEventListener('play', onPlay)
      audio.removeEventListener('pause', onPause)
      audio.removeEventListener('ended', onPause)
      audio.removeEventListener('seeking', snap)
      audio.removeEventListener('seeked', snap)
      audio.removeEventListener('ratechange', onRate)
      audio.removeEventListener('timeupdate', onTime)
      video.pause()
    }
  }, [activeNode, videoEl, videoPath, pictureFailed])

  const primaryRefCallback = useCallback(
    (node: HTMLAudioElement | null) => {
      primaryNodeRef.current = node
      // Default: attach ref to primary on mount
      activateElement(node)
    },
    [activateElement]
  )

  const secondaryRefCallback = useCallback(
    (node: HTMLAudioElement | null) => {
      secondaryNodeRef.current = node
    },
    []
  )

  const handlePrimaryPlay = useCallback(() => {
    // Pause the other player and switch karaoke tracking to this one
    secondaryPauseRef.current?.()
    activateElement(primaryNodeRef.current)
    if (!loggedRef.current) {
      logPreviewPlayed()
      loggedRef.current = true
    }
  }, [activateElement])

  const handleSecondaryPlay = useCallback(() => {
    // Pause the other player and switch karaoke tracking to this one
    primaryPauseRef.current?.()
    activateElement(secondaryNodeRef.current)
    if (!loggedRef.current) {
      logPreviewPlayed()
      loggedRef.current = true
    }
  }, [activateElement])

  // The picture has no controls of its own, and in the review panel it sits
  // away from the players, so clicking it plays or pauses the active one.
  const togglePlayback = (): void => {
    if (!activeNode) return
    if (activeNode.paused) void activeNode.play().catch(() => {})
    else activeNode.pause()
  }

  const picture = videoPath ? (
    pictureFailed ? (
      <p className="rounded-lg border border-border bg-elevated/50 px-3 py-2 text-xs text-text-tertiary">
        Picture preview isn&apos;t available for this file. The exported video is unaffected.
      </p>
    ) : (
      <div className="group relative overflow-hidden rounded-lg bg-black">
        <video
          ref={setVideoEl}
          key={videoPath}
          src={`media://${encodeURIComponent(videoPath)}`}
          muted
          playsInline
          preload="auto"
          onError={() => setPictureFailed(true)}
          onPlay={() => setPicturePlaying(true)}
          onPause={() => setPicturePlaying(false)}
          onClick={togglePlayback}
          className="block w-full max-h-72 object-contain cursor-pointer"
          data-testid="review-video"
        />
        {/* Many videos open on a black frame; without a button nothing says
            this is a playable picture. Always shown while paused, and on hover
            while playing. */}
        <button
          type="button"
          onClick={togglePlayback}
          aria-label={picturePlaying ? 'Pause video' : 'Play video'}
          data-testid="review-video-play"
          className={`absolute inset-0 m-auto flex h-16 w-16 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/40 backdrop-blur-sm transition-opacity hover:bg-black/75 ${
            picturePlaying ? 'opacity-0 group-hover:opacity-100' : 'opacity-100'
          }`}
        >
          {picturePlaying ? (
            <svg viewBox="0 0 24 24" className="h-7 w-7" fill="currentColor" aria-hidden="true">
              <rect x="6" y="5" width="4" height="14" rx="1" />
              <rect x="14" y="5" width="4" height="14" rx="1" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" className="h-7 w-7 translate-x-0.5" fill="currentColor" aria-hidden="true">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>
        {!picturePlaying && (
          <span className="pointer-events-none absolute left-3 top-3 rounded bg-black/60 px-2 py-0.5 text-xs font-medium text-white/90">
            Video preview
          </span>
        )}
      </div>
    )
  ) : null

  return (
    <div className="flex flex-col gap-4">
      {videoSlot ? createPortal(picture, videoSlot) : picture}
      {secondaryPath && (
        <WaveformPlayer
          key={`secondary-${originalPath}`}
          src={`media://${encodeURIComponent(secondaryPath)}`}
          label="Original"
          onPlay={handleSecondaryPlay}
          audioRef={secondaryRefCallback}
          externalPauseRef={secondaryPauseRef}
        />
      )}
      {primaryPath && (
        <WaveformPlayer
          key={`primary-${originalPath}`}
          src={`media://${encodeURIComponent(primaryPath)}`}
          label={censoredPath ? 'Censored Version' : 'Original'}
          labelColor={censoredPath ? 'text-green-400' : 'text-text-secondary'}
          onPlay={handlePrimaryPlay}
          audioRef={primaryRefCallback}
          externalPauseRef={primaryPauseRef}
          // Only the censored player can be out of date. With no preview yet the
          // primary IS the original, which is never "updating".
          isUpdating={Boolean(censoredPath) && isUpdating}
        />
      )}
      {censoredPath && onClearFile && (
        <button
          onClick={onClearFile}
          className="mt-2 w-full py-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold transition-colors"
        >
          Cleanse Another Song
        </button>
      )}
    </div>
  )
}
