import { useEffect } from 'react'
import type { CensorType } from '../types'
import { CROSSFADE_RANGE, PADDING_RANGE } from '../../../shared/censorSettings'

interface SettingsModalProps {
  isOpen: boolean
  onClose: () => void
  censorType: CensorType
  onSetCensorType: (type: CensorType) => void
  crossfadeMs: number
  onSetCrossfadeMs: (ms: number) => void
  paddingMs: number
  onSetPaddingMs: (ms: number) => void
  /** Songs are processing: the values are locked, as they are in the queue controls. */
  disabled: boolean
}

const censorOptions: { value: CensorType; label: string }[] = [
  { value: 'mute', label: 'Mute' },
  { value: 'beep', label: 'Beep' },
  { value: 'reverse', label: 'Reverse' },
  { value: 'tape_stop', label: 'Tape Stop' }
]

const sliderClass =
  'flex-1 h-1 accent-blue-600 bg-muted rounded-full appearance-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'

/** The censor defaults in one place, reachable without a song in the queue.
 *  These are the same values as the controls above Export All; both stay in
 *  step, and whatever is set is remembered for the next launch. */
export default function SettingsModal({
  isOpen,
  onClose,
  censorType,
  onSetCensorType,
  crossfadeMs,
  onSetCrossfadeMs,
  paddingMs,
  onSetPaddingMs,
  disabled
}: SettingsModalProps): React.JSX.Element | null {
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, onClose])

  if (!isOpen) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" data-testid="settings-modal">
      <div className="absolute inset-0 bg-overlay backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-surface rounded-xl border border-border p-6 max-w-md w-full mx-4 shadow-2xl">
        <button
          onClick={onClose}
          aria-label="Close settings"
          className="absolute top-4 right-4 text-text-tertiary hover:text-text-primary text-lg"
        >
          ✕
        </button>

        <h2 className="text-lg font-semibold">Settings</h2>
        <p className="mt-1 text-xs text-text-tertiary">
          Your defaults for every song. Cleanse remembers them each time you open it.
        </p>

        <div className="mt-5 space-y-5">
          <div>
            <div className="text-sm font-medium">Default censor</div>
            <p className="text-xs text-text-tertiary">What replaces a word. You can still change it per song.</p>
            <div className="mt-2 inline-flex rounded-md overflow-hidden border border-border-strong">
              {censorOptions.map((opt) => (
                <button
                  key={opt.value}
                  onClick={() => onSetCensorType(opt.value)}
                  disabled={disabled}
                  aria-pressed={censorType === opt.value}
                  className={`px-3 py-1.5 text-xs font-medium transition-colors ${
                    censorType === opt.value
                      ? 'bg-blue-600 text-white'
                      : 'bg-elevated text-text-secondary hover:bg-muted'
                  } ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label htmlFor="settings-padding" className="text-sm font-medium">
              Censor range
            </label>
            <p className="text-xs text-text-tertiary">
              How far the censor reaches around each word. Higher covers more.
            </p>
            <div className="mt-2 flex items-center gap-3">
              <input
                id="settings-padding"
                type="range"
                min={PADDING_RANGE.min}
                max={PADDING_RANGE.max}
                step={PADDING_RANGE.step}
                value={paddingMs}
                onChange={(e) => onSetPaddingMs(Number(e.target.value))}
                disabled={disabled}
                className={sliderClass}
              />
              <span className="w-14 text-right text-sm tabular-nums text-text-secondary">{paddingMs} ms</span>
            </div>
          </div>

          <div>
            <label htmlFor="settings-crossfade" className="text-sm font-medium">
              Crossfade
            </label>
            <p className="text-xs text-text-tertiary">
              How smoothly the sound fades in and out of a censor. Lower is sharper.
            </p>
            <div className="mt-2 flex items-center gap-3">
              <input
                id="settings-crossfade"
                type="range"
                min={CROSSFADE_RANGE.min}
                max={CROSSFADE_RANGE.max}
                step={CROSSFADE_RANGE.step}
                value={crossfadeMs}
                onChange={(e) => onSetCrossfadeMs(Number(e.target.value))}
                disabled={disabled}
                className={sliderClass}
              />
              <span className="w-14 text-right text-sm tabular-nums text-text-secondary">{crossfadeMs} ms</span>
            </div>
          </div>
        </div>

        {disabled && (
          <p className="mt-4 text-xs text-text-tertiary">These are locked while songs are processing.</p>
        )}
      </div>
    </div>
  )
}
