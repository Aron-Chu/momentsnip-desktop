export type RecoveryAction = 'retry_job' | 'retry_pack' | 'reauth_twitch' | 'open_source' | 'contact_support' | 'none'
export type RecoveryStatus = 'retryable' | 'requires_action' | 'terminal' | 'healthy' | 'unknown'

export interface RecoveryIncident {
  failure_code: string
  class_id: string
  symptom: string
  safe_user_state: string
  user_action: string
  runbook: string
}

export interface RecoveryBundle {
  schema_version: 1
  support_id: string
  job: { id: string; state: string; failure_code: string | null; updated_at: number; artifact_available: boolean }
  pack: { generation_id: string; state: string; attempts: number; error_code: string | null; updated_at: number } | null
  decision: { domain: string; stage: string; status: string; summary: string; data_preserved: string; action: RecoveryAction; action_label: string | null }
  incident?: RecoveryIncident
}
export interface SupportBundle {
  schema_version: 1
  support_id: string
  failure: {
    failure_code: string
    id: string
    symptom: string
    safe_user_state: string
    user_action: string
    escalation_owner: string
    runbook: string
  }
  resources: Record<string, string>
  timeline: Array<{ state: string; code: string; occurred_at: number }>
}

export const RECOVERY_ACTIONS: ReadonlySet<RecoveryAction> = new Set([
  'retry_job', 'retry_pack', 'reauth_twitch', 'open_source', 'contact_support', 'none',
])

export const UNKNOWN_FAILURE_RUNBOOK = 'RF_UNKNOWN_FAILURE_V1'

/** Public-safe runbook stubs only — never link arbitrary API strings. */
export const INCIDENT_SAFE_RUNBOOKS: ReadonlySet<string> = new Set([
  'RF_AUTH_CONTAINMENT_V1',
  'RF_SOURCE_ACQUISITION_V1',
  'RF_VISION_DEGRADE_V1',
  'RF_LAYOUT_VERIFICATION_V1',
  'RF_RENDER_DEGRADE_V1',
  'RF_PACK_INTEGRITY_V1',
  'RF_RIGHTS_HOLD_V1',
  'RF_PUBLISH_AMBIGUITY_V1',
  'RF_OUTCOME_INTEGRITY_V1',
  'SP_EMOTE_LEXICON_DEGRADE_V1',
  'RF_DATA_LIFECYCLE_V1',
  UNKNOWN_FAILURE_RUNBOOK,
])

const SAFE_FAILURE_CODE = /^[a-z][a-z0-9_]{1,79}$/
/** Written for people making clips. The runbooks themselves are for whoever runs the server. */
const HELP_URL = 'https://tiltup.app/help/#contact'

export function normalizeRecoveryStatus(status: string): RecoveryStatus {
  if (status === 'retryable' || status === 'requires_action' || status === 'terminal' || status === 'healthy') {
    return status
  }
  return 'unknown'
}

export function recoveryStatusLabel(status: string): string {
  switch (normalizeRecoveryStatus(status)) {
    case 'retryable':
      return 'Can retry'
    case 'requires_action':
      return 'Action needed'
    case 'terminal':
      return 'Needs support'
    case 'healthy':
      return 'Healthy'
    default:
      return 'Needs review'
  }
}

export function recoveryStatusGuidance(status: string): string {
  switch (normalizeRecoveryStatus(status)) {
    case 'retryable':
      return 'This step can be retried safely. Your project data stays preserved — use the single retry below, not a new publish or import.'
    case 'requires_action':
      return 'Tiltup is waiting on you. Follow the action below (reauth, source, or support). Do not blind-retry this step.'
    case 'terminal':
      return 'Automatic retry is not available for this failure. Share the redacted support bundle so support can investigate.'
    case 'healthy':
      return 'No recovery action is required right now.'
    default:
      return 'This state is not fully classified. Prefer the redacted support bundle over repeating the same action.'
  }
}

export function isUnknownFailure(bundle: SupportBundle): boolean {
  return bundle.failure.failure_code === 'unknown_failure' || bundle.failure.runbook === UNKNOWN_FAILURE_RUNBOOK
}

export function incidentSafeFailureCode(code: string | null | undefined): string | null {
  if (typeof code !== 'string') return null
  const normalized = code.trim().toLowerCase()
  return SAFE_FAILURE_CODE.test(normalized) ? normalized : null
}

export function incidentSafeRunbookHref(runbook: string | null | undefined): string | null {
  if (typeof runbook !== 'string') return null
  const name = runbook.trim()
  if (!INCIDENT_SAFE_RUNBOOKS.has(name)) return null
  return HELP_URL
}

export function supportBundleSectionLabels(): { symptom: string; preserved: string; action: string; codes: string } {
  return {
    symptom: 'What happened',
    preserved: "What's preserved",
    action: 'What to do next',
    codes: 'Incident-safe codes',
  }
}

export function supportBundleIntro(bundle: SupportBundle): string {
  if (isUnknownFailure(bundle)) {
    return 'This failure is not yet classified. Copy the redacted bundle below so support can verify state safely.'
  }
  return 'Share this redacted bundle with Tiltup support. It contains only opaque IDs and catalog-safe copy.'
}

export function safeRecoveryBundle<T extends RecoveryBundle>(value: T): T {
  if (value.schema_version !== 1 || !RECOVERY_ACTIONS.has(value.decision.action)) {
    throw new Error('Unsupported recovery contract')
  }
  if (value.incident) {
    const incident = value.incident
    if (
      typeof incident.failure_code !== 'string'
      || typeof incident.class_id !== 'string'
      || typeof incident.symptom !== 'string'
      || typeof incident.safe_user_state !== 'string'
      || typeof incident.user_action !== 'string'
      || typeof incident.runbook !== 'string'
      || !incidentSafeFailureCode(incident.failure_code)
      || !INCIDENT_SAFE_RUNBOOKS.has(incident.runbook)
    ) {
      throw new Error('Unsupported recovery incident contract')
    }
  }
  return value
}

export function safeSupportBundle<T extends SupportBundle>(value: T): T {
  if (
    value.schema_version !== 1
    || typeof value.support_id !== 'string'
    || typeof value.failure?.runbook !== 'string'
    || !Array.isArray(value.timeline)
  ) {
    throw new Error('Unsupported support bundle contract')
  }
  return value
}

export function supportBundleJson(bundle: SupportBundle): string {
  return JSON.stringify(bundle, null, 2)
}

export function supportBundleFilename(bundle: SupportBundle): string {
  const supportId = bundle.support_id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64)
  return `tiltup-support-${supportId || 'bundle'}.json`
}

export function preservedDataLabel(value: string): string {
  const labels: Record<string, string> = {
    project_and_completed_artifacts: 'Project edits and completed artifacts are preserved.',
    render_and_prior_pack_revisions: 'The render and all prior package revisions are preserved.',
    project_metadata: 'Project metadata is preserved.',
  }
  return labels[value] ?? 'Existing project data remains unchanged.'
}
