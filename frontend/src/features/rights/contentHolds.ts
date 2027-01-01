/**
 * Creator-safe presentation for owner content holds.
 * Surfaces reason/remediation only — never actor/operator/legal raw logs.
 * Does not revoke provider/public URLs (residual by design).
 */

export type ContentHoldKind = 'content_hold' | 'takedown' | 'quarantine'
export type ContentHoldSubjectKind = 'workspace' | 'job' | 'artifact' | 'publication'

/** Wire item from GET /v1/workspaces/current/content-holds (may include extra keys). */
export interface ContentHoldWireItem {
  id?: string
  hold_kind?: string
  subject_kind?: string
  job_id?: string | null
  artifact_sha256?: string | null
  publication_intent_id?: string | null
  creator_safe_reason?: string
  remediation?: string
  appealed?: boolean
  occurred_at?: number
  // Operator / legal fields that must never reach the Studio surface:
  actor_id?: string | null
  actor_type?: string
  reason_code?: string
  event_type?: string
  related_event_id?: string | null
  workspace_id?: string
}

export interface ContentHoldOwnerView {
  holdId: string
  holdKind: ContentHoldKind
  holdKindLabel: string
  subjectKind: ContentHoldSubjectKind
  subjectLabel: string
  creatorSafeReason: string
  remediation: string
  appealed: boolean
  statusLabel: string
  occurredAtLabel: string
}

/** Stable appeal reason codes accepted by POST …/content-holds/{id}/appeal. */
export const OWNER_APPEAL_REASON_CODES = [
  { value: 'owner_dispute', label: 'I believe this hold was filed in error' },
  { value: 'mistaken_hold', label: 'This content should not be held' },
  { value: 'additional_context', label: 'I have additional context for review' },
] as const

export type OwnerAppealReasonCode = (typeof OWNER_APPEAL_REASON_CODES)[number]['value']

const HOLD_KIND_LABELS: Record<ContentHoldKind, string> = {
  content_hold: 'Content hold',
  takedown: 'Rights takedown',
  quarantine: 'Artifact quarantine',
}

const SUBJECT_KIND_LABELS: Record<ContentHoldSubjectKind, string> = {
  workspace: 'Workspace',
  job: 'Clip job',
  artifact: 'Artifact',
  publication: 'Publication',
}

const FALLBACK_REASON = 'This content is on hold pending rights review.'
const FALLBACK_REMEDIATION =
  'Contact support with your workspace ID. An authorized operator must release the hold after review.'

const FORBIDDEN_VIEW_KEYS = [
  'actor_id',
  'actor_type',
  'reason_code',
  'event_type',
  'related_event_id',
  'workspace_id',
] as const

function isHoldKind(value: string): value is ContentHoldKind {
  return value === 'content_hold' || value === 'takedown' || value === 'quarantine'
}

function isSubjectKind(value: string): value is ContentHoldSubjectKind {
  return value === 'workspace' || value === 'job' || value === 'artifact' || value === 'publication'
}

function shortId(value: string, keep = 10): string {
  const trimmed = value.trim()
  if (trimmed.length <= keep + 4) return trimmed
  return `${trimmed.slice(0, keep)}…`
}

export function occurredAtLabel(epochMs: number): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return 'Unknown time'
  return new Date(epochMs).toLocaleString()
}

export function subjectLabelFor(item: ContentHoldWireItem): string {
  const kind = String(item.subject_kind || '').trim()
  const base = isSubjectKind(kind) ? SUBJECT_KIND_LABELS[kind] : 'Subject'
  if (kind === 'job' && item.job_id) return `${base} · ${shortId(String(item.job_id))}`
  if (kind === 'artifact' && item.artifact_sha256) {
    return `${base} · sha256 ${shortId(String(item.artifact_sha256), 12)}`
  }
  if (kind === 'publication' && item.publication_intent_id) {
    return `${base} · ${shortId(String(item.publication_intent_id))}`
  }
  return base
}

/**
 * Map a wire hold item to the creator-safe Studio view.
 * Drops actor/operator/legal fields even if present on the wire object.
 */
export function presentContentHold(item: ContentHoldWireItem): ContentHoldOwnerView | null {
  const holdId = String(item.id || '').trim()
  const holdKindRaw = String(item.hold_kind || '').trim()
  const subjectKindRaw = String(item.subject_kind || '').trim()
  if (!holdId || !isHoldKind(holdKindRaw) || !isSubjectKind(subjectKindRaw)) return null

  const appealed = Boolean(item.appealed)
  const reason = String(item.creator_safe_reason || '').trim() || FALLBACK_REASON
  const remediation = String(item.remediation || '').trim() || FALLBACK_REMEDIATION

  return {
    holdId,
    holdKind: holdKindRaw,
    holdKindLabel: HOLD_KIND_LABELS[holdKindRaw],
    subjectKind: subjectKindRaw,
    subjectLabel: subjectLabelFor(item),
    creatorSafeReason: reason,
    remediation,
    appealed,
    statusLabel: appealed ? 'Appealed — awaiting operator release' : 'Active — appeal available',
    occurredAtLabel: occurredAtLabel(Number(item.occurred_at) || 0),
  }
}

export function presentContentHolds(items: readonly ContentHoldWireItem[]): ContentHoldOwnerView[] {
  const views: ContentHoldOwnerView[] = []
  for (const item of items) {
    const view = presentContentHold(item)
    if (view) views.push(view)
  }
  return views
}

/** Honesty copy: appeal does not clear the gate; no provider URL revoke. */
export const CONTENT_HOLDS_STUB_NOTES = {
  appealDoesNotClear:
    'Submitting an appeal records your dispute. The hold stays active until an authorized operator releases it.',
  noProviderRevoke:
    'Already-issued external provider or public URLs are not revoked from this panel.',
  creatorSafeOnly:
    'Only creator-safe reason and remediation are shown. Operator and legal logs stay off this surface.',
} as const

/** Guard used by tests: view objects must not carry forbidden operator fields. */
export function viewHasForbiddenOperatorFields(view: ContentHoldOwnerView): boolean {
  const record = view as unknown as Record<string, unknown>
  return FORBIDDEN_VIEW_KEYS.some(key => key in record && record[key] != null)
}

export function isOwnerAppealReasonCode(value: string): value is OwnerAppealReasonCode {
  return OWNER_APPEAL_REASON_CODES.some(item => item.value === value)
}
