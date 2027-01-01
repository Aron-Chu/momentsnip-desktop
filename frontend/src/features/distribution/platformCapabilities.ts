export type CapabilityStatus = 'pass' | 'warning' | 'blocked'

/** Platform check result in creator words. */
export function capabilityStatusLabel(status: CapabilityStatus): string {
  if (status === 'pass') return 'Ready'
  if (status === 'warning') return 'Check'
  return 'Blocked'
}
export type CapabilitySeverity = 'warning' | 'error'

export interface PlatformCapabilityIssue {
  severity: CapabilitySeverity
  code: string
  platform: string
  path: string
  message: string
  remediation: string
}

export interface PlatformCapabilityResult {
  status: CapabilityStatus
  issues: PlatformCapabilityIssue[]
}

export interface PackCapabilityResult {
  registry_version: string
  status: CapabilityStatus
  issues: PlatformCapabilityIssue[]
  platforms: Record<string, PlatformCapabilityResult>
}

export interface PlatformCapabilitiesResponse {
  current_version: string
  versions: Array<{ registry_version: string; status: 'active' | 'retired'; reviewed_at: string }>
  registry: {
    schema_version: 1
    registry_version: string
    status: 'active' | 'retired'
    reviewed_at: string
    evidence: Array<{ url: string; scope: string }>
    platforms: Record<string, {
      display_name: string
      copy_fields: Record<string, {
        supported: boolean
        required: boolean
        hard_max: number | null
        unit: 'codepoints' | 'utf16_units' | 'utf8_bytes' | null
      }>
      [key: string]: unknown
    }>
  }
}
