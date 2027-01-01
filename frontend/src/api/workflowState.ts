/**
 * Canonical creator-facing workflow state.
 *
 * Backend job, Forge, and pack payloads use overlapping state vocabularies.
 * This module is the only place that collapses those wire values into the
 * states shown by Moments, Clips, the Reel, and the Studio handoff. Unknown
 * values fail closed: they never become Ready or make an artifact usable.
 */

export type CreatorWorkflowStage =
  | 'importing'
  | 'preparing'
  | 'formatting'
  | 'rendering'
  | 'packaging'
  | 'ready'

export type CreatorWorkflowState =
  | 'queued'
  | 'importing'
  | 'preparing'
  | 'formatting'
  | 'rendering'
  | 'packaging'
  | 'ready'
  | 'needs_review'
  | 'held'
  | 'retryable_failure'
  | 'terminal_failure'
  | 'purged'
  | 'missing'
  | 'unknown'

export type CreatorWorkflowGroup = 'processing' | 'ready' | 'attention'

export type JobPhase =
  | 'active'
  | 'blocked'
  | 'complete'
  | 'failed'
  | 'retryable'
  | 'expired'
  | 'unknown'

export interface CreatorWorkflowStatePresentation {
  /** First normalized wire token used for diagnostics, never for UI styling. */
  rawState: string
  /** Compatibility alias for legacy JobStatePresentation consumers. */
  state: string
  canonicalState: CreatorWorkflowState
  label: string
  phase: JobPhase
  group: CreatorWorkflowGroup
  stage: CreatorWorkflowStage | null
  isTerminal: boolean
  isSuccess: boolean
  isReady: boolean
  artifactAvailable: boolean
  packReady: boolean
  canUseArtifact: boolean
}

export type WorkflowStateBoundary = 'job' | 'forge'

export interface PresentWorkflowStateOptions {
  boundary?: WorkflowStateBoundary
  missing?: boolean
}

type JsonRecord = Record<string, unknown>

interface CanonicalMeta {
  label: string
  phase: JobPhase
  group: CreatorWorkflowGroup
  stage: CreatorWorkflowStage | null
  terminal: boolean
}

const META: Record<CreatorWorkflowState, CanonicalMeta> = {
  queued: { label: 'Queued', phase: 'active', group: 'processing', stage: 'importing', terminal: false },
  importing: { label: 'Importing source', phase: 'active', group: 'processing', stage: 'importing', terminal: false },
  preparing: { label: 'Preparing clip', phase: 'active', group: 'processing', stage: 'preparing', terminal: false },
  formatting: { label: 'Formatting', phase: 'active', group: 'processing', stage: 'formatting', terminal: false },
  rendering: { label: 'Rendering', phase: 'active', group: 'processing', stage: 'rendering', terminal: false },
  packaging: { label: 'Packaging', phase: 'active', group: 'processing', stage: 'packaging', terminal: false },
  ready: { label: 'Ready', phase: 'complete', group: 'ready', stage: 'ready', terminal: true },
  needs_review: { label: 'Needs review', phase: 'blocked', group: 'attention', stage: null, terminal: false },
  held: { label: 'Action needed', phase: 'blocked', group: 'attention', stage: null, terminal: false },
  retryable_failure: { label: 'Try again', phase: 'retryable', group: 'attention', stage: null, terminal: false },
  terminal_failure: { label: 'Could not finish', phase: 'failed', group: 'attention', stage: null, terminal: true },
  purged: { label: 'Unavailable', phase: 'expired', group: 'attention', stage: null, terminal: true },
  missing: { label: 'Clip not found', phase: 'expired', group: 'attention', stage: null, terminal: true },
  unknown: { label: 'Status unavailable', phase: 'unknown', group: 'attention', stage: null, terminal: false },
}

const RAW_LABELS: Record<string, string> = {
  queued: 'Queued',
  validating_source: 'Validating source',
  downloading_source: 'Downloading source',
  downloading: 'Downloading source',
  creating_clip: 'Creating clip',
  waiting_for_clip: 'Waiting for Twitch',
  importing: 'Importing source',
  transcribing: 'Transcribing',
  analyzing: 'Preparing clip',
  ready_for_edit: 'Ready to edit',
  preparing: 'Preparing clip',
  planning: 'Formatting',
  formatting: 'Formatting',
  rendering: 'Rendering',
  rendered: 'Rendered - uploading',
  uploading_artifact: 'Uploading clip',
  packaging: 'Packaging',
  generating: 'Packaging',
  ready: 'Ready',
  complete: 'Complete',
  needs_review: 'Needs review',
  check: 'Needs review',
  held: 'Action needed',
  auth_required: 'Authorization required',
  source_unavailable: 'Source unavailable',
  vod_unavailable: 'VOD unavailable',
  failed: 'Failed',
  error: 'Could not finish',
  canceled: 'Canceled',
  cancelled: 'Canceled',
  retryable_failed: 'Failed - retry available',
  expired: 'Expired',
  purged: 'Purged',
  missing: 'Clip not found',
  not_found: 'Clip not found',
}

const PURGED = new Set(['expired', 'purged', 'deleted', 'gone'])
const MISSING = new Set(['missing', 'not_found'])
const HELD = new Set(['held', 'blocked', 'auth_required', 'source_unavailable', 'vod_unavailable', 'access_required'])
const FAILED = new Set(['failed', 'error', 'canceled', 'cancelled', 'terminal_failure'])
const RETRYABLE = new Set(['retryable_failed', 'retryable_failure', 'retrying'])
const NEEDS_REVIEW = new Set(['needs_review', 'check', 'review_required'])
const READY = new Set(['ready', 'complete'])

const ACTIVE_TO_CANONICAL: Record<string, CreatorWorkflowState> = {
  queued: 'queued',
  pending: 'queued',
  admitted: 'queued',
  active: 'queued',
  starting: 'queued',
  suppressed: 'queued',
  validating_source: 'importing',
  downloading_source: 'importing',
  downloading: 'importing',
  creating_clip: 'importing',
  waiting_for_clip: 'importing',
  importing: 'importing',
  acquiring: 'importing',
  transcribing: 'preparing',
  analyzing: 'preparing',
  analysis: 'preparing',
  ready_for_edit: 'preparing',
  preparing: 'preparing',
  planning: 'formatting',
  formatting: 'formatting',
  rendering: 'rendering',
  rendered: 'rendering',
  uploading_artifact: 'packaging',
  packaging: 'packaging',
  pack_pending: 'packaging',
  generating: 'packaging',
}

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : null
}

function token(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

function truthy(value: unknown): boolean {
  return value === true || value === 1 || value === '1'
}

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && Boolean(value.trim())
}

function firstToken(values: unknown[]): string {
  for (const value of values) {
    const normalized = token(value)
    if (normalized) return normalized
  }
  return ''
}

function anyToken(tokens: string[], values: Set<string>): boolean {
  return tokens.some(value => values.has(value))
}

function canonicalPresentation(
  canonicalState: CreatorWorkflowState,
  rawState: string,
  artifactAvailable: boolean,
  packReady: boolean,
  label?: string,
): CreatorWorkflowStatePresentation {
  const meta = META[canonicalState]
  const isReady = canonicalState === 'ready' && artifactAvailable && packReady
  return {
    rawState,
    state: rawState,
    canonicalState,
    label: label || meta.label,
    phase: meta.phase,
    group: meta.group,
    stage: meta.stage,
    isTerminal: meta.terminal,
    isSuccess: isReady,
    isReady,
    artifactAvailable,
    packReady,
    canUseArtifact: isReady,
  }
}

/**
 * Map a job or Forge wire payload to one creator-safe state.
 *
 * Forge Ready is intentionally strict: a ready/complete wire token must be
 * accompanied by playable artifact evidence and exact pack identity. A source
 * job only requires the artifact because packaging belongs to the Forge
 * workflow boundary.
 */
export function presentCreatorWorkflowState(
  input: unknown,
  options: PresentWorkflowStateOptions = {},
): CreatorWorkflowStatePresentation {
  const root = typeof input === 'string' ? { state: input } : (asRecord(input) ?? {})
  const progress = asRecord(root.progress)
  const draft = asRecord(root.draft)
  const playback = asRecord(root.playback)
  const pack = asRecord(root.pack) || asRecord(root.distribution_pack)
  const recovery = asRecord(root.recovery)
  const boundary = options.boundary ?? (
    root.workflow_id || root.forge_workflow_id || root.progress || root.pack || root.revision_id
      ? 'forge'
      : 'job'
  )

  const stateToken = token(root.state)
  const statusToken = token(root.status)
  const stageToken = firstToken([progress?.stage, root.stage])
  const failureToken = firstToken([root.failure_code, root.failureCode])
  const packToken = token(pack?.state)
  const tokens = [stateToken, statusToken, stageToken, failureToken, packToken].filter(Boolean)
  const rawState = firstToken([statusToken, stateToken, stageToken, failureToken, packToken])

  const artifactAvailable = [
    root.artifact_available,
    root.playback_ready,
    draft?.artifact_available,
    draft?.playback_ready,
    playback?.available,
  ].some(truthy) || [
    root.playback_url,
    root.playbackUrl,
    draft?.playback_url,
    draft?.playbackUrl,
    playback?.url,
  ].some(nonEmpty)

  const packId = firstToken([root.pack_id, root.packId, pack?.pack_id, pack?.packId])
  const revisionId = firstToken([root.revision_id, root.revisionId, pack?.revision_id, pack?.revisionId])
  const packStateAllowsReady = !packToken || READY.has(packToken)
  const packReady = boundary === 'job' || Boolean(packId && revisionId && packStateAllowsReady)

  if (options.missing || truthy(root.missing) || truthy(root.not_found) || anyToken(tokens, MISSING)) {
    return canonicalPresentation('missing', rawState || 'missing', false, false)
  }
  if (anyToken(tokens, PURGED)) {
    return canonicalPresentation('purged', rawState || 'purged', false, false, RAW_LABELS[rawState])
  }

  const explicitlyHeld = HELD.has(statusToken) || HELD.has(stateToken)
  if (explicitlyHeld) {
    return canonicalPresentation('held', rawState || 'held', artifactAvailable, packReady, RAW_LABELS[rawState])
  }

  const hasFailure = anyToken(tokens, FAILED) || anyToken(tokens, RETRYABLE)
  const retryable = anyToken(tokens, RETRYABLE)
    || truthy(root.retryable)
    || Boolean(firstToken([recovery?.action, recovery?.action_label]))
  if (hasFailure && retryable) {
    return canonicalPresentation('retryable_failure', rawState || 'failed', artifactAvailable, packReady, RAW_LABELS[rawState])
  }
  if (!hasFailure && anyToken(tokens, HELD)) {
    return canonicalPresentation('held', rawState || failureToken, artifactAvailable, packReady, RAW_LABELS[rawState])
  }
  if (hasFailure) {
    return canonicalPresentation('terminal_failure', rawState || 'failed', artifactAvailable, packReady, RAW_LABELS[rawState])
  }
  if (anyToken(tokens, NEEDS_REVIEW)) {
    return canonicalPresentation('needs_review', rawState || 'needs_review', artifactAvailable, packReady)
  }

  const readySignal = anyToken(tokens, READY)
  if (readySignal) {
    if (!artifactAvailable) {
      return canonicalPresentation('needs_review', rawState || 'ready', false, packReady, 'Draft unavailable')
    }
    if (!packReady) {
      return canonicalPresentation('packaging', rawState || 'ready', true, false)
    }
    return canonicalPresentation('ready', rawState || 'ready', true, true, RAW_LABELS[rawState])
  }

  if (artifactAvailable && packToken && !READY.has(packToken)) {
    return canonicalPresentation('packaging', rawState || packToken, true, false)
  }

  const activeToken = stageToken || stateToken || statusToken || packToken
  const active = ACTIVE_TO_CANONICAL[activeToken]
  if (active) {
    return canonicalPresentation(active, rawState || activeToken, artifactAvailable, packReady, RAW_LABELS[activeToken])
  }

  return canonicalPresentation('unknown', rawState, artifactAvailable, false)
}

// Compatibility surface for the established Studio/operator pure helpers.
export interface JobStatePresentation {
  state: string
  label: string
  phase: JobPhase
  isTerminal: boolean
  isSuccess: boolean
}

export const UNKNOWN_STATE_LABEL = 'Updating status...'
export const SUCCESS_LABELS: ReadonlySet<string> = new Set(['Complete', 'Ready'])
export const KNOWN_JOB_STATES: readonly string[] = [
  'queued',
  'validating_source',
  'downloading_source',
  'transcribing',
  'ready_for_edit',
  'rendering',
  'rendered',
  'uploading_artifact',
  'creating_clip',
  'waiting_for_clip',
  'downloading',
  'complete',
  'ready',
  'failed',
  'retryable_failed',
  'expired',
  'purged',
  'auth_required',
  'source_unavailable',
  'vod_unavailable',
]

export function canUseFinalArtifact(job: {
  state: string
  artifact_available?: number | boolean | null
}): boolean {
  return presentCreatorWorkflowState(job, { boundary: 'job' }).canUseArtifact
}

export function resolveJobStatePresentation(state: string): JobStatePresentation {
  const normalized = token(state)
  // This legacy helper describes state-machine phase only. Artifact use still
  // goes through canUseFinalArtifact, which requires the availability flag.
  const stateOnly = READY.has(normalized)
    ? { state: normalized, artifact_available: true }
    : { state: normalized }
  const presented = presentCreatorWorkflowState(stateOnly, { boundary: 'job' })
  if (presented.canonicalState === 'unknown') {
    return {
      state: normalized,
      label: UNKNOWN_STATE_LABEL,
      phase: 'unknown',
      isTerminal: false,
      isSuccess: false,
    }
  }
  return {
    state: normalized,
    label: RAW_LABELS[normalized] || presented.label,
    phase: presented.phase,
    isTerminal: presented.isTerminal,
    isSuccess: presented.isSuccess,
  }
}

export function effectiveJobState(
  jobState: string,
  renderStatus?: string,
  isTranscribing?: boolean,
): string {
  const base = resolveJobStatePresentation(jobState)
  if (base.phase !== 'active') return base.state
  if (isTranscribing) return 'transcribing'
  if (renderStatus === 'rendering') return 'rendering'
  return base.state
}

export function resolveProgressPresentation(
  jobState: string,
  renderStatus?: string,
  isTranscribing?: boolean,
): JobStatePresentation {
  return resolveJobStatePresentation(effectiveJobState(jobState, renderStatus, isTranscribing))
}

/**
 * Make's one status line, shown in the same order everywhere:
 * Idea, Making, Needs you, Ready, Handed off; Failed and Expired branch off.
 * Idea is a Moment nobody has forged yet and Handed off comes from the
 * handoff record, so neither is ever derived from a workflow state here.
 * Unknown stays its own honest status and never reads as Ready.
 */
export type MakeStatus =
  | 'idea'
  | 'making'
  | 'needs_you'
  | 'ready'
  | 'handed_off'
  | 'failed'
  | 'expired'
  | 'unknown'

export const MAKE_STATUS_ORDER: readonly MakeStatus[] = [
  'idea',
  'making',
  'needs_you',
  'ready',
  'handed_off',
  'failed',
  'expired',
]

export const MAKE_STATUS_LABELS: Record<MakeStatus, string> = {
  idea: 'Idea',
  making: 'Making',
  needs_you: 'Needs you',
  ready: 'Ready',
  handed_off: 'Handed off',
  failed: 'Failed',
  expired: 'Expired',
  unknown: 'Status unavailable',
}

export function makeStatus(state: CreatorWorkflowState): MakeStatus {
  switch (state) {
    case 'queued':
    case 'importing':
    case 'preparing':
    case 'formatting':
    case 'rendering':
    case 'packaging':
      return 'making'
    case 'needs_review':
    case 'held':
      return 'needs_you'
    case 'ready':
      return 'ready'
    case 'retryable_failure':
    case 'terminal_failure':
      return 'failed'
    case 'purged':
    case 'missing':
      return 'expired'
    default:
      return 'unknown'
  }
}

/** The six named stages, in order, for the numbered making lamps. */
export const MAKE_STAGE_ORDER: readonly CreatorWorkflowStage[] = [
  'importing',
  'preparing',
  'formatting',
  'rendering',
  'packaging',
  'ready',
]

export const MAKE_STAGE_LABELS: Record<CreatorWorkflowStage, string> = {
  importing: 'Import',
  preparing: 'Prepare',
  formatting: 'Format',
  rendering: 'Render',
  packaging: 'Package',
  ready: 'Ready',
}

/** 1-based lamp number for a stage, or 0 when no stage is known. */
export function makeStageNumber(stage: CreatorWorkflowStage | null): number {
  if (!stage) return 0
  return MAKE_STAGE_ORDER.indexOf(stage) + 1
}
