export function cookieValue(cookieHeader: string, name: string): string {
  for (const part of cookieHeader.split(';')) {
    const [rawName, ...rawValue] = part.trim().split('=')
    if (rawName !== name) continue
    const value = rawValue.join('=')
    try {
      return decodeURIComponent(value)
    } catch {
      return ''
    }
  }
  return ''
}

export function csrfHeader(cookieHeader: string): Record<string, string> {
  const token = cookieValue(cookieHeader, 'rf_csrf')
  return token ? { 'X-RF-CSRF': token } : {}
}
