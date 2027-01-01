/** Studio-facing `rf.publish.feature_off.registry.v1` helpers (hard-off honesty). */

export const PUBLISH_FEATURE_OFF_SCHEMA = 'rf.publish.feature_off.registry.v1'

export interface PublishFeatureOffManualFallback {
  delivery_mode: string
  remediation_code: string
  message: string
  capability_preserved: boolean
}

export interface PublishFeatureOffDescribe {
  provider_id: string
  platform: string
  active: boolean
  live_publish_enabled: boolean
  contract_version?: string
  contract_blocker?: string
  scaffold?: boolean
  delivery_mode?: string
  [key: string]: unknown
}

export interface PublishFeatureOffPlatformRow {
  describe: PublishFeatureOffDescribe
  manual_fallback: PublishFeatureOffManualFallback
}

export interface PublishFeatureOffRegistry {
  schema: typeof PUBLISH_FEATURE_OFF_SCHEMA | string
  live_publish_enabled: boolean
  platforms: Record<string, PublishFeatureOffPlatformRow>
}

const PLATFORM_LABELS: Record<string, string> = {
  youtube_shorts: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram_reels: 'Instagram Reels',
  x: 'X',
}

export function publishPlatformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform
}

/** True when the registry is the hard-off contract Studio may render honestly. */
export function isHardOffFeatureRegistry(
  registry: PublishFeatureOffRegistry | null | undefined,
): registry is PublishFeatureOffRegistry {
  return Boolean(
    registry
    && registry.schema === PUBLISH_FEATURE_OFF_SCHEMA
    && registry.live_publish_enabled === false
    && registry.platforms
    && typeof registry.platforms === 'object',
  )
}

/**
 * Reject payloads that look like live OAuth / secret material leaked into the
 * browser registry (defense in depth for Studio rendering).
 */
export function featureOffRegistryLooksSecretFree(registry: PublishFeatureOffRegistry): boolean {
  const blob = JSON.stringify(registry).toLowerCase()
  return !(
    blob.includes('access_token')
    || blob.includes('refresh_token')
    || blob.includes('client_secret')
    || blob.includes('bearer ')
  )
}

export function featureOffHeadline(registry: PublishFeatureOffRegistry): string {
  if (!isHardOffFeatureRegistry(registry)) {
    return 'Social publishing status is unavailable'
  }
  return 'Social publishing is hard-off'
}

export function featureOffSummary(registry: PublishFeatureOffRegistry): string {
  if (!isHardOffFeatureRegistry(registry)) {
    return 'Manual URL handoff remains available. Live OAuth publish is not claimed.'
  }
  const count = Object.keys(registry.platforms).length
  return (
    `Live OAuth is off for ${count} destination${count === 1 ? '' : 's'}. `
    + 'Manual URL handoff only.'
  )
}

export function featureOffPlatformLines(registry: PublishFeatureOffRegistry): Array<{
  platform: string
  label: string
  detail: string
}> {
  if (!isHardOffFeatureRegistry(registry)) return []
  return Object.entries(registry.platforms).map(([platform, row]) => {
    const describe = row.describe
    const fallback = row.manual_fallback
    const inactive = describe.active === false && describe.live_publish_enabled === false
    const mode = fallback?.delivery_mode === 'manual_external' ? 'manual handoff' : 'unavailable'
    const scaffold = describe.scaffold ? ' · inactive scaffold' : ''
    return {
      platform,
      label: publishPlatformLabel(platform),
      detail: inactive
        ? `Hard-off · ${mode}${scaffold}`
        : `Unexpected adapter state · ${mode}`,
    }
  })
}

function inactiveRow(
  providerId: string,
  platform: string,
  extras: Partial<PublishFeatureOffDescribe> = {},
): PublishFeatureOffPlatformRow {
  return {
    describe: {
      provider_id: providerId,
      platform,
      active: false,
      live_publish_enabled: false,
      ...extras,
    },
    manual_fallback: {
      delivery_mode: 'manual_external',
      remediation_code: 'publish_adapter_inactive',
      message: 'Attach the published URL manually until this adapter is activated.',
      capability_preserved: true,
    },
  }
}

/**
 * Client-side hard-off default shown immediately in Review & handoff.
 * Replaced by `GET /v1/publish-adapters/feature-off` when the session registry loads.
 * Never enables live OAuth.
 */
export const DEFAULT_BROWSER_FEATURE_OFF_REGISTRY: PublishFeatureOffRegistry = {
  schema: PUBLISH_FEATURE_OFF_SCHEMA,
  live_publish_enabled: false,
  platforms: {
    youtube_shorts: inactiveRow('youtube', 'youtube_shorts', {
      scaffold: true,
      delivery_mode: 'resumable_upload',
      contract_blocker: 'youtube_agreement',
    }),
    tiktok: inactiveRow('tiktok', 'tiktok', {
      scaffold: true,
      delivery_mode: 'draft_inbox',
      contract_blocker: 'tiktok_agreement',
    }),
    instagram_reels: inactiveRow('instagram', 'instagram_reels', {
      contract_blocker: 'stage4_partner_gate',
    }),
    x: inactiveRow('x', 'x', {
      contract_blocker: 'stage4_partner_gate',
    }),
  },
}
