/** Studio list helpers — no auto-publish / OAuth / bulk create claimed. */

export type ScheduleRevisionFreshness = 'current' | 'superseded'

export interface PublishingCalendarEligibleItem {
  pack_id: string
  job_id: string
  revision: number
  pack_revision_id: string
  pack_sha256: string
  approval_id: string
  approved_at: number
  approved_by: string
  head_revision: number
  revision_freshness: ScheduleRevisionFreshness
  superseded: boolean
  rights: {
    scan_status: string
    risk_level: string
    policy_decision: string
  }
  age_ms: number
  schedule_eligible: boolean
}

export interface PublishingCalendarIntent {
  intent_id: string
  pack_revision_id: string
  platform: string
  state: string
  scheduled_for: number | null
  created_at: number
  updated_at: number
}

export interface PublishingCalendarScaffold {
  list_eligible_approved_packs: boolean
  calendar_week_month_views: boolean
  bulk_intent_create: boolean
  auto_publish: boolean
  social_oauth: boolean
  drag_reschedule: boolean
  timezone_preferences: boolean
  best_time_claims: boolean
  eligible_means: string
}

export interface PublishingCalendarResponse {
  eligible: PublishingCalendarEligibleItem[]
  count: number
  intents: PublishingCalendarIntent[]
  intent_count: number
  scaffold: PublishingCalendarScaffold
}

export function scheduleStudioHref(jobId: string): string {
  const id = String(jobId || '').trim()
  if (!id) return '/clips'
  // A handoff is recorded in Fine tune's package review; /clips/:id takes workflow ids only.
  return `/studio/${encodeURIComponent(id)}?ship=review`
}

/** One row per pack: its newest approved revision, and none once the pack was handed off. */
export function readyToHandOff(
  eligible: readonly PublishingCalendarEligibleItem[],
  handedOffPackIds: ReadonlySet<string>,
): PublishingCalendarEligibleItem[] {
  const newest = new Map<string, PublishingCalendarEligibleItem>()
  for (const item of eligible) {
    if (handedOffPackIds.has(item.pack_id)) continue
    const kept = newest.get(item.pack_id)
    if (!kept || item.revision > kept.revision) newest.set(item.pack_id, item)
  }
  return [...newest.values()]
}

export function formatScheduleAge(ageMs: number): string {
  const ms = Math.max(0, Math.floor(Number(ageMs) || 0))
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}
