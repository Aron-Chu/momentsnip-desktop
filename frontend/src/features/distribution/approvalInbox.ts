/** Studio surface helpers — no assignment/SLA/comments claimed. */

export type ApprovalInboxStatus = 'pending' | 'approved' | 'rejected'
export type ApprovalInboxStatusFilter = 'pending' | 'decided' | 'approved' | 'rejected' | 'all'
export type ApprovalRevisionFreshness = 'current' | 'superseded'

export interface ApprovalInboxDecision {
  id: string
  decision: string
  decided_by: string
  created_at: number
  reason?: string | null
}

export interface ApprovalInboxSubmission {
  id: string
  submitted_by: string
  created_at: number
}

export interface ApprovalInboxItem {
  pack_id: string
  job_id: string
  revision: number
  pack_revision_id: string
  pack_sha256: string
  inbox_status: ApprovalInboxStatus
  revision_freshness: ApprovalRevisionFreshness
  head_revision: number
  superseded: boolean
  rights: {
    scan_status: string
    risk_level: string
  }
  last_decision: ApprovalInboxDecision | null
  submission: ApprovalInboxSubmission | null
  prior_approved_revision: number | null
  revision_created_at: number
  age_ms: number
}

export interface ApprovalInboxScaffold {
  explicit_submit: boolean
  reject_reason: boolean
  assignment: boolean
  sla: boolean
  comments: boolean
  diff: boolean
  multi_tenant_agency: boolean
  pending_means: string
}

export interface ApprovalInboxResponse {
  items: ApprovalInboxItem[]
  count: number
  scaffold: ApprovalInboxScaffold
}

/** Deep-link into Studio Ship → Review & handoff for approve/reject. */
export function approvalReviewHref(jobId: string): string {
  const id = String(jobId || '').trim()
  if (!id) return '/studio'
  return `/studio/${encodeURIComponent(id)}?ship=review`
}

/**
 * Where an approver opens a clip to decide: its Reel when it has one, so the
 * decision sits beside the clip; older clips open Fine tune's review.
 */
export function approvalOpenHref(jobId: string, workflowId?: string | null): string {
  const forgeId = String(workflowId || '').trim()
  if (forgeId.startsWith('fgw_')) return `/clips/${encodeURIComponent(forgeId)}`
  return approvalReviewHref(jobId)
}

export function approvalInboxStatusLabel(status: ApprovalInboxStatus): string {
  if (status === 'pending') return 'Waiting for a decision'
  if (status === 'approved') return 'Approved'
  return 'Sent back'
}

export type ShipReviewPackState =
  | 'ready' | 'pending' | 'generating' | 'retryable_failed' | 'terminal_failed' | null

/**
 * Why a `?ship=review` deep link cannot open approval yet, in plain words.
 * Returns null when review can open. A link must never land on a page that
 * silently does nothing.
 */
export function shipReviewBlockedMessage(input: {
  hasPackage: boolean
  state: ShipReviewPackState
  stale: boolean
}): string | null {
  if (input.hasPackage && input.state === 'ready' && !input.stale) return null
  if (input.hasPackage && input.stale) {
    return 'This clip changed after its package was made, so there is nothing current to review. The editor needs to make a new package first.'
  }
  if (input.state === 'pending' || input.state === 'generating') {
    return 'The package for this clip is still being made. Approval and post links open here when it is ready.'
  }
  if (input.state === 'retryable_failed' || input.state === 'terminal_failed') {
    return "The package for this clip couldn't be made. The editor needs to make it again."
  }
  return 'There is no package for this clip yet, so there is nothing to approve. The editor needs to make one first.'
}

export function approvalFreshnessLabel(item: Pick<ApprovalInboxItem, 'superseded' | 'head_revision' | 'revision'>): string | null {
  if (!item.superseded) return null
  return `Replaced by version ${item.head_revision}`
}

/** A recorded decision in the panel's words. */
export function approvalDecisionLabel(decision: string): string {
  if (decision === 'approved') return 'Approved'
  if (decision === 'rejected') return 'Sent back'
  if (decision === 'revoked') return 'Approval withdrawn'
  return 'Decided'
}

export function approvalRejectionReason(
  item: Pick<ApprovalInboxItem, 'inbox_status' | 'last_decision'>,
): string | null {
  if (item.inbox_status !== 'rejected') return null
  const reason = item.last_decision?.reason
  if (typeof reason !== 'string') return null
  const trimmed = reason.trim()
  return trimmed || null
}

export function approvalInboxStatusTone(
  status: ApprovalInboxStatus,
): 'warning' | 'success' | 'danger' {
  if (status === 'pending') return 'warning'
  if (status === 'approved') return 'success'
  return 'danger'
}

export function formatApprovalAge(ageMs: number): string {
  const ms = Math.max(0, Math.floor(Number(ageMs) || 0))
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

export function shortPackId(packId: string): string {
  const id = String(packId || '').trim()
  if (id.length <= 14) return id || 'pack'
  return `${id.slice(0, 10)}…`
}
