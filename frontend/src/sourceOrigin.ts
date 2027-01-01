export type SourceOriginMode = 'streampulse_configured' | 'streampulse_off' | 'legacy_streamclone_fallback'

export interface SourceOriginResolution {
  apiOrigin: string
  mode: SourceOriginMode
  legacyConfigured: boolean
  legacyFallbackEnabled: boolean
  legacyConfiguredButDisabled: boolean
}

/**
 * StreamPulse is optional. With no address configured the origin is empty,
 * nothing is sent anywhere, and the screens that need it stay hidden.
 *
 * Fail-closed migration gate. Only the exact string `true` (after trim) enables
 * the Streamclone origin fallback. `TRUE`, `1`, `yes`, empty, and undefined stay off.
 */
export function isLegacyFallbackEnabled(raw: string | undefined | null): boolean {
  return String(raw ?? '').trim() === 'true'
}

export function resolveSourceOrigin(input: {
  streamPulseOrigin?: string
  legacyStreamcloneOrigin?: string
  legacyFallbackEnabled: boolean
}): SourceOriginResolution {
  const streamPulse = input.streamPulseOrigin?.trim()
  const legacy = input.legacyStreamcloneOrigin?.trim()
  if (streamPulse) {
    return {
      apiOrigin: streamPulse,
      mode: 'streampulse_configured',
      legacyConfigured: Boolean(legacy),
      legacyFallbackEnabled: input.legacyFallbackEnabled,
      legacyConfiguredButDisabled: false,
    }
  }
  if (legacy && input.legacyFallbackEnabled) {
    return {
      apiOrigin: legacy,
      mode: 'legacy_streamclone_fallback',
      legacyConfigured: true,
      legacyFallbackEnabled: true,
      legacyConfiguredButDisabled: false,
    }
  }
  return {
    apiOrigin: '',
    mode: 'streampulse_off',
    legacyConfigured: Boolean(legacy),
    legacyFallbackEnabled: input.legacyFallbackEnabled,
    legacyConfiguredButDisabled: Boolean(legacy) && !input.legacyFallbackEnabled,
  }
}
