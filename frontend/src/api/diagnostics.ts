const SAFE_CORRELATION_ID = /^[A-Za-z0-9._-]{8,64}$/
const PLACEHOLDER = '<redacted>'

const SECRET_PATTERNS = [
  /\bbearer\s+[A-Za-z0-9._~+/=\-]+/gi,
  /(?:access|refresh|auth)[_-]?token["'=:\s]+[A-Za-z0-9._~+/=\-]+/gi,
  /(?:set-)?cookie["'=:\s]+[^\s;,]+(?:=[^\s;,]*)?/gi,
  /(?:api[_-]?key|client[_-]?secret|webhook[_-]?secret|password|passwd|signature)["'=:\s]+[A-Za-z0-9._~+/=\-]+/gi,
  /oauth:[A-Za-z0-9]+/gi,
]
const OPAQUE_TOKEN = /(^|[^A-Za-z0-9])[a-z0-9]{30,}(?=$|[^A-Za-z0-9])/g

export function safeCorrelationId(value: string | null | undefined): string | undefined {
  const candidate = String(value ?? '').trim()
  return SAFE_CORRELATION_ID.test(candidate) ? candidate : undefined
}

export function safeDiagnosticText(value: unknown, fallback: string): string {
  let text = String(value ?? '').replace(/\s+/g, ' ').trim()
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, PLACEHOLDER)
  text = text.replace(OPAQUE_TOKEN, (_match, prefix: string) => `${prefix}${PLACEHOLDER}`)
  return text || fallback
}

export function withSupportId(message: string, correlationId?: string): string {
  const safe = safeDiagnosticText(message, 'Request failed.')
  return correlationId ? `${safe} Support ID: ${correlationId}.` : safe
}
