import { shouldLatchAuthGate } from './authSession.js'
import { csrfHeader } from './csrf.js'
import { safeCorrelationId, safeDiagnosticText, withSupportId } from './diagnostics.js'
import { selectedWorkspaceHeader, setSelectedWorkspaceId } from './workspaceRequest.js'

type JsonRecord = Record<string, unknown>
type AuthFailureListener = () => void

export class ApiError extends Error {
  status: number
  code?: string
  retryable?: boolean
  reason?: string
  correlationId?: string
  holdId?: string
  remediation?: string
  supportId?: string

  constructor(
    message: string,
    status: number,
    code?: string,
    retryable?: boolean,
    reason?: string,
    correlationId?: string,
    holdId?: string,
    remediation?: string,
    supportId?: string,
  ) {
    const diagnosticId = correlationId || supportId
    super(withSupportId(message, diagnosticId))
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.retryable = retryable
    this.reason = reason
    this.correlationId = correlationId
    this.holdId = holdId
    this.remediation = remediation
    this.supportId = supportId || correlationId
  }
}

export class UpstreamApiError extends ApiError {
  constructor(
    message: string,
    status: number,
    code?: string,
    retryable?: boolean,
    correlationId?: string,
    supportId?: string,
  ) {
    super(message, status, code, retryable, undefined, correlationId, undefined, undefined, supportId)
    this.name = 'UpstreamApiError'
  }
}

let authBlocked = false
const authFailureListeners = new Set<AuthFailureListener>()

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : null
}

function firstString(records: Array<JsonRecord | null>, keys: string[]): string | undefined {
  for (const record of records) {
    if (!record) continue
    for (const key of keys) {
      const value = record[key]
      if (typeof value === 'string' && value.trim()) return value.trim()
    }
  }
  return undefined
}

function firstBoolean(records: Array<JsonRecord | null>, key: string): boolean | undefined {
  for (const record of records) {
    const value = record?.[key]
    if (typeof value === 'boolean') return value
  }
  return undefined
}

async function readErrorBody(response: Response): Promise<JsonRecord> {
  try {
    return asRecord(await response.json()) ?? {}
  } catch {
    return {}
  }
}

function responseInputText(input: RequestInfo | URL): string {
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url
  return String(input)
}

/** The sign-in card's own reads: they must still work after a 401 latches the gate. */
function isAuthSessionRequest(input: RequestInfo | URL): boolean {
  const path = responseInputText(input).replace(/[?#].*$/, '')
  return ['/auth/session', '/auth/local-demo', '/auth/providers', '/auth/sign-up'].some(end => path.endsWith(end))
}

function requestHeaders(input: RequestInfo | URL, initHeaders?: HeadersInit): Headers {
  const request = typeof Request !== 'undefined' && input instanceof Request ? input : null
  const headers = new Headers(request?.headers)
  new Headers(initHeaders).forEach((value, key) => headers.set(key, value))

  // Authentication boundary headers always come from the active browser session.
  // Callers may add content negotiation headers but cannot override this scope.
  const securityHeaders = clipperHeaders()
  for (const [key, value] of Object.entries(securityHeaders)) headers.set(key, value)
  if (!securityHeaders['X-RF-CSRF']) headers.delete('X-RF-CSRF')
  if (!securityHeaders['X-RF-Workspace']) headers.delete('X-RF-Workspace')
  return headers
}

function upstreamHeaders(input: RequestInfo | URL, initHeaders?: HeadersInit): Headers {
  const request = typeof Request !== 'undefined' && input instanceof Request ? input : null
  const headers = new Headers(request?.headers)
  new Headers(initHeaders).forEach((value, key) => headers.set(key, value))

  // StreamPulse is an upstream source, not part of the ReplayForge browser
  // session boundary. Never forward tenant, CSRF, cookie, or auth material.
  const authHeaderName = ['Author', 'ization'].join('')
  for (const name of [authHeaderName, 'Cookie', 'X-RF-CSRF', 'X-RF-Workspace']) {
    headers.delete(name)
  }
  return headers
}

function notifyAuthFailure(): void {
  if (authBlocked) return
  authBlocked = true
  for (const listener of authFailureListeners) {
    try {
      listener()
    } catch {
      // A UI listener cannot change transport behavior for other subscribers.
    }
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : asRecord(error)?.name === 'AbortError'
}

export function setActiveClipperWorkspace(workspaceId: string): void {
  setSelectedWorkspaceId(workspaceId)
}

export function onClipperAuthFailure(listener: AuthFailureListener): () => void {
  authFailureListeners.add(listener)
  return () => { authFailureListeners.delete(listener) }
}

export function resetClipperAuthFailure(): void {
  authBlocked = false
}

export function clipperHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const cookieHeader = typeof document === 'undefined' ? '' : document.cookie
  return {
    ...extra,
    ...csrfHeader(cookieHeader),
    ...selectedWorkspaceHeader(),
  }
}

export async function apiErrorFromResponse(response: Response): Promise<ApiError> {
  const body = await readErrorBody(response)
  const detail = asRecord(body.detail)
  const records = [body, detail]
  const fallback = response.statusText || `HTTP ${response.status}`
  const rawMessage = firstString(
    [detail, body],
    ['detail', 'message', 'reason', 'error'],
  ) || (typeof body.detail === 'string' ? body.detail : undefined) || fallback
  const code = firstString(records, ['code', 'error'])
  const headerCorrelationId = safeCorrelationId(response.headers.get('x-correlation-id'))
  const bodyCorrelationId = safeCorrelationId(firstString(records, ['correlation_id', 'correlationId']))
  const supportId = safeCorrelationId(firstString(records, ['support_id', 'supportId']))

  const message = response.status === 401
    ? 'Your session ended. Sign in again to continue.'
    : safeDiagnosticText(rawMessage, fallback)

  return new ApiError(
    message,
    response.status,
    code,
    firstBoolean(records, 'retryable'),
    firstString(records, ['reason']),
    headerCorrelationId || bodyCorrelationId || supportId,
    firstString(records, ['hold_id', 'holdId']),
    firstString(records, ['remediation']),
    supportId,
  )
}

export async function clipperRequest(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  if (authBlocked && !isAuthSessionRequest(input)) {
    return new Response(JSON.stringify({ error: 'session_required' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  let response: Response
  try {
    response = await globalThis.fetch(input, {
      ...init,
      credentials: 'include',
      headers: requestHeaders(input, init.headers),
    })
  } catch (error) {
    if (isAbortError(error)) throw error
    throw new ApiError(
      'Make could not be reached. Check your connection and try again.',
      0,
      'network_error',
      true,
    )
  }

  if (response.status === 401) {
    const body = await readErrorBody(response.clone())
    const detail = asRecord(body.detail)
    const code = firstString([body, detail], ['code', 'error']) || ''
    if (shouldLatchAuthGate(response.status, code)) notifyAuthFailure()
  }
  return response
}

/** Browser-safe StreamPulse transport with no ReplayForge session authority. */
export async function streamPulseRequest(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  try {
    return await globalThis.fetch(input, {
      ...init,
      credentials: 'omit',
      headers: upstreamHeaders(input, init.headers),
    })
  } catch (error) {
    if (isAbortError(error)) throw error
    throw new UpstreamApiError(
      'StreamPulse could not be reached. Check your connection and try again.',
      0,
      'upstream_network_error',
      true,
    )
  }
}

export async function readApiJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw await apiErrorFromResponse(response)
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export async function readStreamPulseJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const normalized = await apiErrorFromResponse(response)
    const upstreamMessage = response.status === 401
      ? 'StreamPulse rejected this source request.'
      : normalized.message
    throw new UpstreamApiError(
      upstreamMessage,
      normalized.status,
      normalized.code,
      normalized.retryable,
      normalized.correlationId,
      normalized.supportId,
    )
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

/** Bundled editor assets are same-origin files. Never attach account headers or follow redirects. */
export function loadEditorSample(assetUrl: string): Promise<Response> {
  return globalThis.fetch(assetUrl, { credentials: 'omit', mode: 'same-origin', redirect: 'error' })
}

// Static sample only. No API headers, workspace or credentials.
export function bundledVideo(asset: string, signal: AbortSignal) {
  return fetch(asset, { signal, redirect: 'error', mode: 'same-origin', credentials: 'omit' })
}
