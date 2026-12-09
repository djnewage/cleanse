// The censor controls a DJ sets once and expects to find again next launch:
// the default censor type, the crossfade and the censor range.

export const CENSOR_TYPES = ['mute', 'beep', 'reverse', 'tape_stop'] as const
export type SavedCensorType = (typeof CENSOR_TYPES)[number]

export interface CensorSettings {
  censorType: SavedCensorType
  crossfadeMs: number
  paddingMs: number
}

export const DEFAULT_CENSOR_SETTINGS: CensorSettings = {
  censorType: 'mute',
  crossfadeMs: 30,
  paddingMs: 100
}

// Same bounds and steps as the sliders in BatchControls.
export const CROSSFADE_RANGE = { min: 5, max: 50, step: 5 } as const
export const PADDING_RANGE = { min: 0, max: 200, step: 10 } as const

export const CENSOR_SETTINGS_KEY = 'cleanse.censorSettings'

function fit(value: unknown, range: { min: number; max: number; step: number }, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const stepped = Math.round(value / range.step) * range.step
  return Math.min(range.max, Math.max(range.min, stepped))
}

/** Read saved settings. Anything missing, malformed or out of range falls back
 *  to the default for that one field, so a bad value can never break export. */
export function parseCensorSettings(raw: string | null | undefined): CensorSettings {
  if (!raw) return { ...DEFAULT_CENSOR_SETTINGS }
  let saved: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_CENSOR_SETTINGS }
    saved = parsed as Record<string, unknown>
  } catch {
    return { ...DEFAULT_CENSOR_SETTINGS }
  }
  const type = saved.censorType
  return {
    censorType: (CENSOR_TYPES as readonly unknown[]).includes(type)
      ? (type as SavedCensorType)
      : DEFAULT_CENSOR_SETTINGS.censorType,
    crossfadeMs: fit(saved.crossfadeMs, CROSSFADE_RANGE, DEFAULT_CENSOR_SETTINGS.crossfadeMs),
    paddingMs: fit(saved.paddingMs, PADDING_RANGE, DEFAULT_CENSOR_SETTINGS.paddingMs)
  }
}
