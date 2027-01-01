import { isLegacyFallbackEnabled, resolveSourceOrigin } from './sourceOrigin'

const browserOrigin = typeof window === 'undefined' ? '' : window.location.origin

function resolveHttp(value: string | undefined, fallback: string) {
  if (value === 'auto') return browserOrigin
  return value || fallback
}

export function normalizeBrowserOriginUrl(value: string | undefined, pathPrefixes: string[]) {
  if (!value || typeof window === 'undefined') return value || ''
  try {
    const url = new URL(value, window.location.origin)
    if (!pathPrefixes.some(prefix => url.pathname.startsWith(prefix))) {
      return url.toString()
    }
    if (url.origin === window.location.origin) {
      return url.toString()
    }
    url.protocol = window.location.protocol
    url.host = window.location.host
    return url.toString()
  } catch {
    return value
  }
}

const legacyStreamcloneOrigin = import.meta.env.VITE_STREAMCLONE_ORIGIN as string | undefined
const sourceOrigin = resolveSourceOrigin({
  streamPulseOrigin: import.meta.env.VITE_STREAMPULSE_API_ORIGIN as string | undefined,
  legacyStreamcloneOrigin,
  legacyFallbackEnabled: isLegacyFallbackEnabled(
    import.meta.env.VITE_ENABLE_STREAMCLONE_ORIGIN_FALLBACK as string | undefined,
  ),
})

/** Empty when this copy isn't connected to StreamPulse; its screens are hidden then. */
export const STREAMPULSE_API_ORIGIN = resolveHttp(sourceOrigin.apiOrigin, '')
export const SOURCE_ORIGIN_DIAGNOSTIC = sourceOrigin

export const STREAMPULSE_PORTAL_ORIGIN = resolveHttp(
  import.meta.env.VITE_STREAMPULSE_PORTAL_ORIGIN as string | undefined,
  '',
)

export const CLIPPER = resolveHttp(
  import.meta.env.VITE_CLIPPER_URL as string,
  browserOrigin || 'http://localhost:8095',
)

export const CLIPPER_BASE = `${CLIPPER.replace(/\/$/, '')}/v1`
