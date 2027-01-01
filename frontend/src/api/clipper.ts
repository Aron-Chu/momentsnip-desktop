import { CLIPPER_BASE } from '../config'
import { safeAuthReturnPath } from './authSession.js'
import { ApiError, clipperHeaders, clipperRequest, readApiJson } from './transport.js'
import { resolveJobStatePresentation } from './workflowState.js'
export {
  ApiError,
  clipperRequest,
  onClipperAuthFailure,
  readApiJson,
  resetClipperAuthFailure,
  setActiveClipperWorkspace,
} from './transport.js'
import type {
  DistributionPackHeadResponse,
  DistributionRevisionEdit,
  DistributionRevisionEditResponse,
  DistributionRevisionResponse,
  ExternalPublication,
} from '../features/distribution/distributionPack'
import type { PlatformCapabilitiesResponse } from '../features/distribution/platformCapabilities'
import type { PublishingCalendarResponse } from '../features/distribution/publishingCalendar'
import type { PublishFeatureOffRegistry } from '../features/distribution/publishFeatureOff'
import type { ContentHoldWireItem } from '../features/rights/contentHolds'
import type { ChannelAuthorizationWire, ChannelHoldWire } from '../features/channels/channelsPresentation'
import type { RecoveryBundle, SupportBundle } from '../components/studio/recoveryPresentation'

/** One TypeScript runtime owns the browser API contract. */

export type WorkspaceRole = 'owner' | 'editor' | 'approver' | 'publisher' | 'viewer'

export interface AuthWorkspace {
  workspace_id: string
  name: string
  role: WorkspaceRole
}

export interface AuthSession {
  user_id: string
  twitch_sub?: string
  display_name: string
  workspace_id?: string | null
  workspaces: AuthWorkspace[]
}

export interface WorkspaceMember {
  user_id: string
  display_name: string
  role: WorkspaceRole
}

export interface AuthSessionRecord {
  session_id: string
  is_current: boolean
  last_seen_at: number
}

/** A one-time BrainChat link code: shown once, never stored. */
export interface BrainchatLinkCode {
  code: string
  expires_at: number
}

/** The workspace's one BrainChat link. `expires_at` is the sooner of 30 days unused and 90 in all. */
export type BrainchatLinkStatus =
  | { linked: false }
  | { linked: true; linked_at: number; last_used_at: number; expires_at: number; label: string; scopes: string[] }

export interface WorkspaceSecurityAuditEvent {
  id: string
  action: string
  /** The member the change was about, when the server names one. */
  target_user_id?: string | null
  created_at: number
}

export interface WorkspaceOnboarding {
  schema_version?: number
  workspace_id?: string
  version?: number
  created_at?: number
  updated_at?: number
  completed_at?: number | null
  watched_channel_count?: number
  workspace_name: string
  cohort: string
  role: WorkspaceRole
  state: 'pending' | 'deferred' | 'completed'
  job_count: number
  sources: {
    streampulse: { state: 'configured' | 'unavailable'; action_path: string }
    twitch_clip: { state: 'available'; action_path: string }
  }
}

export interface OperatorSession {
  user_id: string
  bootstrap_admin: boolean
  recent_auth_until: number | null
  capabilities: OperatorCapability[]
}

export type OperatorCapability =
  | 'trend.manage'
  | 'abuse.manage'
  | 'queue.inspect'
  | 'queue.replay'
  | 'entitlement.grant'
  | 'incident.read'

export interface OperatorGrant {
  id: string
  user_id: string
  capability: OperatorCapability
  source: 'bootstrap' | 'grant'
  expires_at: number | null
  revoked_at: number | null
}

export interface OperatorAuditEvent {
  id: string
  action: string
  capability: OperatorCapability
  target_type: string
  target_id: string
  reason_code: string
  created_at: number
}

async function json<T>(res: Response): Promise<T> {
  return readApiJson<T>(res)
}

export interface ClipperMomentContext {
  candidate_id?: string
  stream_id?: string
  minute_ts?: string
  vod_id?: string
  vod_offset_seconds?: number
  vod_segment_start?: number
  source_kind?: 'live' | 'vod' | string
  viewer_count?: number
  chat_per_min?: number
  emote_per_min?: number
  top_emotes?: Array<{ name: string; count: number; image_url?: string; imageUrl?: string }>
  chat_multiplier?: number
  pick_reason?: 'viewer_spike' | 'chat_spike' | 'emote_spike' | 'manual' | string
  moment_score?: number
  confidence?: number
}

export interface ClipperJob {
  id: string
  channel: string
  broadcaster_id?: string
  trigger_type: string
  reason?: string
  moment_context?: ClipperMomentContext | null
  title?: string
  requested_duration?: number
  source_duration: number
  final_duration: number
  event_latency_offset: number
  trigger_detected_at: number
  peak_chat_ts?: number
  message_count?: number
  twitch_clip_id?: string
  twitch_edit_url?: string
  twitch_clip_url?: string
  twitch_clip_duration?: number
  raw_path?: string
  captions_path?: string
  final_path?: string
  preview_path?: string
  state: 'queued' | 'creating_clip' | 'waiting_for_clip' | 'downloading' | 'transcribing' | 'rendering' | 'ready' | 'failed' | 'purged'
  failure_code?: string
  error_message?: string
  warnings: string[]
  suppressed_count: number
  artifact_available: number
  preview_available: boolean
  active_plan_id?: string | null
  /** Present when a forge_workflows row links this job (GET /v1/jobs enrichment). */
  workflow_id?: string | null
  forge_workflow_id?: string | null
  created_at: number
  updated_at: number
  started_at?: number
  finished_at?: number
  /**
   * Jobs list only: epoch ms when this clip's media becomes eligible for
   * purge (the server's configured final retention, or the durable
   * manifest's retention). Purge happens at or after this time, never
   * before, so the value can already be in the past while the media still
   * plays: show it as "removing soon", never "kept until" a past time.
   * Null when the server cannot say.
   */
  media_expires_at?: number | null
}

export interface ClipperJobsResponse {
  items: ClipperJob[]
}

export interface ClipperJobResponse {
  job: ClipperJob
  events: Array<{ id: number; job_id: string; state: string; message: string; created_at: number }>
  distribution_pack?: DistributionPackSummary | null
  source_preview?: SourcePreview | null
}

export interface CaptionWordTiming {
  text: string
  start: number
  end: number
}

export interface CaptionTransform {
  x: number
  y: number
  rotation: number
  scale: number
}

export type CaptionEffect = 'none' | 'pop' | 'glow' | 'bounce' | 'shake'

export interface CaptionWord {
  start: number
  end: number
  text: string
  words?: CaptionWordTiming[]
  transform?: CaptionTransform
  effect?: CaptionEffect
}

export interface LayoutCompatibilityWarning {
  schema_version: 1
  code: string
  requested_layout: string
  effective_layout: string
  message: string
}

export interface ClipperTemplate {
  id: string
  name: string
  description: string
  format_preset: string
  caption_preset: string
  max_words_per_line: number
  layout?: string
  compatibility_warnings?: LayoutCompatibilityWarning[]
  has_intro_zoom: boolean
  has_vignette: boolean
  noise_reduce: string | null
}

export interface ClipperTemplatesResponse {
  items: ClipperTemplate[]
}

export interface ExportProfile {
  id: string
  name: string
  platform: string
  video: {
    width: number
    height: number
    fps: number
    codec: string
    crf?: number
    max_bitrate_kbps?: number
    estimate_bitrate_kbps?: number
    preset?: string
    pixel_format?: string
  }
  audio: {
    codec: string
    bitrate_kbps: number
    sample_rate?: number
    channels?: string
  }
  constraints: {
    max_file_size_mb?: number | null
    max_duration_seconds?: number | null
  }
  layout: {
    crop_mode?: string
    background?: string
  }
}

export interface ExportProfilesResponse {
  items: ExportProfile[]
}

export interface ExportSizeEstimate {
  profile_id: string
  profile_name: string
  quality_tier: ExportQualityTier
  duration_seconds: number
  video_bitrate_kbps: number
  audio_bitrate_kbps: number
  estimated_bytes: number
  estimated_mb: number
  max_file_size_mb?: number | null
  over_limit: boolean
  margin_mb?: number | null
  resolved_crf?: number | null
  cap_enforced?: boolean
  remediation?: string | null
}

export type FormulaSourceType = 'builtin' | 'reference' | 'fork' | 'manual' | string
export type FormulaVariantKind = 'faithful' | 'faster' | 'cleaner'

export interface FormulaSlotDefinition {
  percent_start?: number
  percent_end?: number
  source_priority?: string[]
}

export interface FormulaCaptionRules {
  preset?: CaptionPreset | string
  max_words_per_line?: number
  position?: CaptionPosition | string
  karaoke?: boolean
  emphasis_on_loud_words?: boolean
}

export interface FormulaCutRules {
  remove_silence_over_ms?: number
  min_segment_ms?: number
  jump_cut_style?: string
}

export interface FormulaEffectRules {
  intro_hook_zoom?: Record<string, unknown>
  zoom_on_loud_words?: Record<string, unknown>
  impact_frame_on_payoff?: Record<string, unknown>
  shake_on_payoff?: Record<string, unknown>
  [key: string]: unknown
}

export interface FormulaVariantProfile {
  effect_multiplier?: number
  cut_aggression?: number
  duration_scale?: number
  description?: string
}

export interface FormulaSummary {
  id: string
  name: string
  description?: string
  source_type?: FormulaSourceType
  format_preset?: string
  aspect_ratio?: string
  duration_target_seconds?: number
  tags?: string[]
  structure?: string[]
  favorite?: boolean
  collection?: string
  version?: number
}

export interface StyleFormula extends FormulaSummary {
  schema_version?: number
  slots?: Record<string, FormulaSlotDefinition>
  caption_rules?: FormulaCaptionRules
  cut_rules?: FormulaCutRules
  effect_rules?: FormulaEffectRules
  audio_rules?: AudioEnhanceOptions
  layout_rules?: {
    layout?: string
    layout_split_ratio?: number
    safe_area_profile?: string
  }
  variant_profiles?: Partial<Record<FormulaVariantKind, FormulaVariantProfile>>
  created_at?: string
  updated_at?: string
  version?: number
  metadata?: { controlled_properties?: Partial<FormulaControlledProperties> }
  display_order?: number
  source_reference_id?: string
}

export interface ClipperFormulasResponse {
  items: FormulaSummary[]
}

export interface TranscriptCandidate {
  start: number
  end?: number
  text?: string
  score?: number
  reason?: string
}

export interface TargetAnalysis {
  schema_version?: number
  analyzed_at?: string
  source_duration_seconds?: number
  transcript?: {
    segments?: Array<{ start: number; end: number; text?: string; words?: Array<Record<string, unknown>> }>
    hook_candidates?: TranscriptCandidate[]
    punchline_candidates?: TranscriptCandidate[]
  }
  audio?: {
    silence_regions?: Array<{ start: number; end: number; duration_ms?: number }>
    loudness_peaks?: Array<{ time: number; rms_db?: number; score?: number }>
  }
  moment?: {
    peak_chat_ts_ms?: number
    peak_chat_offset_seconds?: number
    pick_reason?: string
    viewer_count?: number
    chat_multiplier?: number
    top_emotes?: Array<{ name: string; count?: number; image_url?: string }>
  }
  payoff_candidates?: Array<{ time: number; source?: string; score?: number }>
  recommended_trim?: { start: number; duration: number; reason?: string }
}

export interface AppliedPlanSlot {
  start: number
  end: number
  anchor_time?: number
  source?: string
}

export interface AppliedPlanCut {
  at: number
  type?: string
  reason?: string
  remove_ms?: number
}

export interface AppliedPlanEffect {
  at: number
  type: string
  duration_ms?: number
  scale?: number
  strength?: number
  reason?: string
}

export interface AppliedEditPlan {
  schema_version?: number
  id: string
  job_id?: string
  formula_id: string
  variant: FormulaVariantKind
  trim_start: number
  trim_duration: number
  effect_count?: number
  cut_count?: number
  slot_mapping?: Record<string, AppliedPlanSlot>
  cuts?: AppliedPlanCut[]
  effects?: AppliedPlanEffect[]
  captions?: CaptionWord[]
  overlays?: Array<Record<string, unknown>>
  layout?: string
  layout_split_ratio?: number
  format_preset?: string
  caption_preset?: CaptionPreset | string
  caption_size?: CaptionSize
  caption_position?: CaptionPosition | string
  export_profile_id?: string
  quality_tier?: ExportQualityTier
  planner?: { engine?: string; version?: number | string }
  created_at?: string
  preview_path?: string
  state?: string
  formula_version?: number
  formula_sha256?: string
  creative_asset_ids?: string[]
  preview_attempt_state?: string
  preview_attempt_id?: string
}

export interface PlanSummary {
  id: string
  variant: FormulaVariantKind
  trim_duration?: number
  effect_count?: number
  cut_count?: number
  formula_id?: string
  preview_path?: string
  state?: string
}

export interface ClipperPlansResponse {
  plans?: PlanSummary[]
  items?: PlanSummary[]
}

export interface PlanClipperJobBody {
  formula_id: string
  variants?: FormulaVariantKind[]
  trim_hint?: {
    start: number
    duration: number
  }
  creative_asset_ids?: string[]
}

export interface ClipperCaptionsResponse {
  captions: CaptionWord[]
}

export const getClipperJobs = (limit = 100, channel = ''): Promise<ClipperJobsResponse> => {
  const params = new URLSearchParams({ limit: String(limit) })
  if (channel) params.set('channel', channel)
  return clipperRequest(`${CLIPPER_BASE}/jobs?${params}`).then(r => json<ClipperJobsResponse>(r))
}

export const getClipperJob = (jobId: string): Promise<ClipperJobResponse> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}`).then(r => json<ClipperJobResponse>(r))

export const getClipperJobCaptions = (jobId: string): Promise<ClipperCaptionsResponse> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/captions`).then(r => json<ClipperCaptionsResponse>(r))

export const getClipperTemplates = (): Promise<ClipperTemplatesResponse> =>
  clipperRequest(`${CLIPPER_BASE}/templates`).then(r => json<ClipperTemplatesResponse>(r))

export const getClipperExportProfiles = (): Promise<ExportProfilesResponse> =>
  clipperRequest(`${CLIPPER_BASE}/export-profiles`).then(r => json<ExportProfilesResponse>(r))

export const getClipperFormulas = (params?: {
  tag?: string
  search?: string
  source_type?: FormulaSourceType
}): Promise<ClipperFormulasResponse> => {
  const qs = new URLSearchParams()
  if (params?.tag) qs.set('tag', params.tag)
  if (params?.search) qs.set('search', params.search)
  if (params?.source_type) qs.set('source_type', params.source_type)
  const suffix = qs.toString() ? `?${qs}` : ''
  return clipperRequest(`${CLIPPER_BASE}/formulas${suffix}`).then(r => json<ClipperFormulasResponse>(r))
}

export const analyzeClipperJob = (jobId: string, force = false): Promise<{ status: string; analysis: TargetAnalysis }> => {
  const suffix = force ? '?force=1' : ''
  return clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/analyze${suffix}`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
  }).then(r => json<{ status: string; analysis: TargetAnalysis }>(r))
}

export const getClipperJobAnalysis = (jobId: string): Promise<{ analysis: TargetAnalysis }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/analysis`).then(r => json<{ analysis: TargetAnalysis }>(r))

export const planClipperJob = (
  jobId: string,
  body: PlanClipperJobBody,
): Promise<{ plans: PlanSummary[]; asset_warnings?: string[] }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/plan`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  }).then(r => json<{ plans: PlanSummary[] }>(r))

export const getClipperJobPlans = (jobId: string): Promise<ClipperPlansResponse> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/plans`).then(r => json<ClipperPlansResponse>(r))

export const getClipperJobPlan = (jobId: string, planId: string): Promise<AppliedEditPlan> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/plans/${encodeURIComponent(planId)}`)
    .then(r => json<AppliedEditPlan | { plan: AppliedEditPlan }>(r))
    .then(body => ('plan' in body ? body.plan : body))

export const previewClipperPlan = (jobId: string, planId: string): Promise<{ status: string; plan_id: string; attempt_id: string }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/plans/${encodeURIComponent(planId)}/preview`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
  }).then(r => json<{ status: string; plan_id: string; attempt_id: string }>(r))

export const renderClipperPlan = (jobId: string, planId: string, options?: Record<string, unknown>): Promise<{ status: string; job_id?: string; plan_id: string; compatibility_warnings?: LayoutCompatibilityWarning[] }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/plans/${encodeURIComponent(planId)}/render`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(options ?? {}),
  }).then(r => json<{ status: string; job_id?: string; plan_id: string; compatibility_warnings?: LayoutCompatibilityWarning[] }>(r))

export const getClipperPlanPreviewUrl = (jobId: string, planId: string): string =>
  `${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/plans/${encodeURIComponent(planId)}/preview.mp4`

export const updateClipperJobCaptions = (jobId: string, captions: CaptionWord[]): Promise<{ status: string }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/captions`, {
    method: 'PUT',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ captions }),
  }).then(r => json<{ status: string }>(r))



export type CaptionPreset =
  | 'default'
  | 'tiktok_pop'
  | 'karaoke_pop'
  | 'subtitle_bar'
  | 'gaming'
  | 'none'

export type CaptionSize = 'sm' | 'md' | 'lg'
export type CaptionPosition = 'top' | 'center' | 'bottom'
export type ExportQualityTier = 'high' | 'balanced' | 'small' | 'custom'

export interface AudioEnhanceOptions {
  normalize?: boolean
  voice_clarity?: boolean
  noise_reduce?: 'light' | null
  limit_peaks?: boolean
  highpass?: boolean
  compressor?: boolean
  sfx_profile?: string
  reference_audio_reused?: boolean
}

export const renderClipperJob = (
  jobId: string,
  options: {
    trim_start?: number
    trim_duration?: number
    format_preset?: 'tiktok' | 'youtube' | 'youtube_short' | 'instagram_reel' | 'twitter'
    caption_preset?: CaptionPreset
    template_id?: string
    caption_size?: CaptionSize
    caption_position?: CaptionPosition
    layout?: string
    layout_split_ratio?: number
    emote_map?: Record<string, string>
    export_profile_id?: string
    quality_tier?: ExportQualityTier
    audio?: AudioEnhanceOptions
  },
): Promise<{ status: string; job_id: string; compatibility_warnings?: LayoutCompatibilityWarning[] }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/render`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(options),
  }).then(r => json<{ status: string; job_id: string; compatibility_warnings?: LayoutCompatibilityWarning[] }>(r))

export const estimateClipperJobSize = (
  jobId: string,
  options: {
    export_profile_id: string
    trim_duration: number
    quality_tier?: ExportQualityTier
  },
): Promise<{ estimate: ExportSizeEstimate }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/estimate-size`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(options),
  }).then(r => json<{ estimate: ExportSizeEstimate }>(r))

export const transcribeClipperJob = (
  jobId: string,
  options: {
    trim_start?: number
    trim_duration?: number
    max_words_per_line?: number
  },
): Promise<{ status: string; job_id: string }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/transcribe`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(options),
  }).then(r => json<{ status: string; job_id: string }>(r))

export const retryClipperJob = (jobId: string): Promise<{ job: ClipperJob }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/retry`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
  }).then(r => json<{ job: ClipperJob }>(r))

export interface ClipperEditorProject {
  trim_start?: number
  trim_end?: number
  format_preset?: string
  caption_preset?: CaptionPreset
  caption_size?: CaptionSize
  caption_position?: CaptionPosition
  layout?: string
  layout_split_ratio?: number
  /** Visual-layout epochs (not formula/edit segments). */
  layout_scenes?: unknown
  selected_template_id?: string | null
  export_profile_id?: string
  quality_tier?: ExportQualityTier
  audio?: AudioEnhanceOptions
  selected_formula_id?: string | null
  applied_plan_ids?: Partial<Record<FormulaVariantKind, string>>
  selected_variant?: FormulaVariantKind | null
  captions?: CaptionWord[]
  composition_aspect?: string
  fade?: boolean
  remove_silence?: boolean
  remove_silence_over_ms?: number
  music_scan?: MusicScanResult | null
  music_risk_acknowledged?: boolean
  creative_asset_ids?: string[]
}

export const getClipperJobProject = (jobId: string): Promise<ClipperProjectResponse> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/project`).then(r => json<ClipperProjectResponse>(r))

export const updateClipperJobProject = (jobId: string, project: ClipperEditorProject, expectedRevision?: number, changeKind = 'autosave'): Promise<{ status: string; revision: number }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/project`, {
    method: 'PUT',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ project, expected_revision: expectedRevision, change_kind: changeKind }),
  }).then(r => json<{ status: string; revision: number }>(r))

export const previewClipperJob = (
  jobId: string,
  options: Parameters<typeof renderClipperJob>[1],
): Promise<{ status: string; job_id: string; compatibility_warnings?: LayoutCompatibilityWarning[] }> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/preview`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(options),
  }).then(r => json<{ status: string; job_id: string }>(r))

export const getClipperPreviewVideoUrl = (jobId: string): string =>
  `${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/preview.mp4`


export type {
  ApprovalInboxDecision,
  ApprovalInboxItem,
  ApprovalInboxResponse,
  ApprovalInboxScaffold,
  ApprovalInboxStatus,
  ApprovalInboxStatusFilter,
} from '../features/distribution/approvalInbox'

export const getApprovalInbox = (params?: {
  status?: import('../features/distribution/approvalInbox').ApprovalInboxStatusFilter
  limit?: number
}): Promise<import('../features/distribution/approvalInbox').ApprovalInboxResponse> => {
  const query = new URLSearchParams()
  if (params?.status) query.set('status', params.status)
  if (params?.limit != null) query.set('limit', String(params.limit))
  const suffix = query.size ? `?${query}` : ''
  return clipperRequest(`${CLIPPER_BASE}/workspaces/current/approval-inbox${suffix}`, {
    headers: clipperHeaders(),
  }).then(response => json(response))
}


/** Persisted workspace experiment cell draft. */
export interface ExperimentDraftRecord {
  id: string
  pack_id: string
  pack_revision: number
  experiment_id: string
  controlled_axis: 'cover' | 'copy' | 'plan'
  protocol: Record<string, unknown>
  protocol_sha256: string
  cells: Array<{
    id: string
    treatment_ref: string
    allocation_weight: number
    binding: {
      controlled_axis: string
      pack_id: string
      pack_revision: number
      option_id: string
    }
  }>
  claims: Record<string, boolean>
  status: 'draft' | 'bound'
  bound_cell_id: string | null
  bound_pack_revision: number | null
  first_publication_at: string | null
  lineage: {
    assignment_explicit: boolean
    publish_lineage_explicit: boolean
    causal_inference: boolean
  }
}

export interface PersistExperimentDraftBody {
  pack_revision: number
  controlled_axis: 'cover' | 'copy' | 'plan'
  hypothesis: { statement: string; expected_direction: 'increase' | 'decrease' | 'noninferior' }
  primary_metric: {
    name: string
    kind?: 'binary_rate'
    success_value?: boolean
    decision_threshold?: number | null
  }
  platform: 'youtube_shorts' | 'tiktok' | 'instagram_reels' | 'x'
  cells: Array<{
    id: string
    option_id: string
    allocation_weight?: number
  }>
  registered_at: string
  observation_window: { starts_at: string; ends_at: string }
  experiment_id?: string
  first_publication_at?: string | null
}

export const persistExperimentDraft = (
  packId: string,
  body: PersistExperimentDraftBody,
): Promise<ExperimentDraftRecord> => {
  const id = encodeURIComponent(String(packId || '').trim())
  return clipperRequest(`${CLIPPER_BASE}/distribution-packs/${id}/experiment-draft`, {
    method: 'PUT',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  }).then(response => json(response))
}

export const getExperimentDraft = (
  packId: string,
): Promise<ExperimentDraftRecord> => {
  const id = encodeURIComponent(String(packId || '').trim())
  return clipperRequest(`${CLIPPER_BASE}/distribution-packs/${id}/experiment-draft`, {
    headers: clipperHeaders(),
  }).then(response => json(response))
}

export const bindExperimentDraftCell = (
  packId: string,
  body: { draft_id: string; cell_id: string; base_revision: number },
): Promise<{
  draft: ExperimentDraftRecord
  pack_revision: number
  experiment: { experiment_id: string; cell_id: string; hypothesis: string }
  claims: Record<string, boolean>
}> => {
  const id = encodeURIComponent(String(packId || '').trim())
  return clipperRequest(`${CLIPPER_BASE}/distribution-packs/${id}/experiment-draft/bind`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  }).then(response => json(response))
}

export interface JobSourceRegionPayload {
  schema_version: 1
  job_id: string
  availability: {
    status: 'unavailable' | 'abstained' | 'proposed'
    reason?: string
    detail?: string
    proposal?: Record<string, unknown>
  }
  residuals: {
    detector_binding: string
    plan_v2_compile: string
    layout_verification: string
  }
}

export const getJobSourceRegion = (jobId: string): Promise<JobSourceRegionPayload> =>
  clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/source-region`, {
    headers: clipperHeaders(),
  }).then(r => json<JobSourceRegionPayload>(r))

export function describeClipperFailure(job: Pick<ClipperJob, 'failure_code' | 'error_message'>): string {
  switch (job.failure_code) {
    case 'missing_scope':
      return 'Twitch didn’t give Make permission to create clips. Reconnect Twitch, then use Retry.'
    case 'twitch_not_configured':
      return 'Twitch clipping isn’t set up on this server yet. Contact support.'
    case 'invalid_token':
      return 'Make’s Twitch sign-in expired or was revoked. Reconnect Twitch, then use Retry.'
    case 'clip_restricted':
      return 'Twitch rejected clip creation for this channel (clips may be disabled or restricted).'
    case 'clip_not_ready':
      return 'Twitch made the clip but it wasn’t ready in time. Use Retry: Make picks up the same clip and doesn’t make a second one.'
    case 'offline':
    case 'not_found':
      if (job.error_message?.toLowerCase().includes('offline')) {
        return 'Twitch only creates clips from live broadcasts. For past stream moments, use Export moment when a VOD ID is available.'
      }
      if (job.failure_code === 'offline') {
        return 'The channel was offline when clip creation was attempted. For past streams, use Export moment from analytics when VOD metadata is synced.'
      }
      return job.error_message || 'Clip request failed (channel may be offline or unavailable).'
    case 'vod_auth_failed':
      return 'Twitch refused Make’s sign-in while fetching the VOD. Reconnect Twitch, then use Retry.'
    case 'vod_resolve_failed':
    case 'vod_download_failed':
    case 'vod_download_timeout':
    case 'vod_resolve_timeout':
      return job.error_message || 'VOD segment download failed. Confirm the VOD is still available on Twitch and retry.'
    case 'vod_invalid':
      return 'This moment has no VOD to export from.'
    case 'job_failed':
    case 'transcribe_failed':
    case 'render_failed':
      return job.error_message || 'Make couldn’t finish this clip. Use Retry; if it fails again, contact support.'
    default:
      if (job.error_message?.includes('source video')) {
        return 'Twitch may still be processing the source video. Wait a minute, then use Retry.'
      }
      return job.error_message || 'Make couldn’t get the source video yet. Use Retry once Twitch finishes processing the clip.'
  }
}

export function isClipperJobInProgress(job: Pick<ClipperJob, 'state'>): boolean {
  return !resolveJobStatePresentation(job.state).isTerminal
}

const CLIPPER_AUTH_FAILURE_CODES = new Set([
  'invalid_token',
  'twitch_not_configured',
  'missing_scope',
  'client_id_mismatch',
  'vod_auth_failed',
])

export function isClipperAuthFailure(job: Pick<ClipperJob, 'failure_code'>): boolean {
  return CLIPPER_AUTH_FAILURE_CODES.has(job.failure_code || '')
}

export function isClipperAuthFailureMessage(message?: string): boolean {
  const lower = (message || '').toLowerCase()
  return (
    lower.includes('oauth') ||
    lower.includes('expired') ||
    lower.includes('invalid_token') ||
    lower.includes('twitch-local-auth') ||
    lower.includes('clips:edit') ||
    lower.includes('authenticate with twitch')
  )
}

export const getClipperSourceVideoUrl = (jobId: string): string =>
  `${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/source.mp4`

export const getClipperFinalVideoUrl = (jobId: string): string =>
  `${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/final.mp4`

// ---------------------------------------------------------------------------
// Shared API contract declarations
// ---------------------------------------------------------------------------
// These declarations and implementations compile into the same browser module.

export type CreatorRecoveryBundle = RecoveryBundle
export type CreatorSupportBundle = SupportBundle

export interface ClipperQueueStatus {
  queued_count?: number | null
  active_count?: number | null
  worker_busy?: boolean | null
  worker_running?: boolean | null
  processing?: Record<string, number> | null
  queued?: number | null
  active?: number | null
  workers?: number | null
}

export interface SourcePreview {
  available: boolean
  url?: string
  duration?: number
}

export interface MusicRiskSegment {
  start: number
  end: number
  confidence: number
  label?: string
  reason?: string
  type: string
}

export interface MusicScanResult {
  scan_status: 'unknown' | 'unavailable' | 'failed' | 'complete'
  risk_level?: 'none' | 'low' | 'medium' | 'high'
  status?: 'idle' | 'unknown' | 'unavailable' | 'failed' | 'done' | 'scanning'
  segments: MusicRiskSegment[]
  risk_segments?: MusicRiskSegment[]
  suggested_actions: string[]
}

export interface MuteRange {
  start: number
  end: number
}

export interface ClipperProjectRevision {
  revision: number
  project: ClipperEditorProject
  created_at?: number
  change_kind: string
  changed_fields: string[]
  restored_from_revision?: number | null
}

export interface ClipperProjectResponse {
  project: ClipperEditorProject
  revision: number
  history: ClipperProjectRevision[]
  compatibility_warnings?: LayoutCompatibilityWarning[]
}

export interface DistributionPackSummary {
  pack_id?: string
  id?: string
  current_revision?: number
  state: 'ready' | 'pending' | 'retryable_failed' | 'generating' | 'terminal_failed' | null
}

export interface FormulaControlledProperties {
  duration_target_seconds: number
  caption_preset: 'accessible' | 'clean' | 'gaming' | 'subtitle_bar'
  layout: string
  effect_intensity: number
  sfx_enabled: boolean
  brand_primary_color: string
  brand_accent_color: string
  safe_area_profile: 'vertical_default' | 'accessible'
}

export interface FormulaPropertyPreview {
  base_version: number
  save_mode: 'fork' | 'new_version'
  diff: Array<{ field: string; before: unknown; after: unknown }>
}

export interface FormulaDetailResponse {
  formula: StyleFormula
  current_version: number
  sha256?: string
  controlled_properties?: FormulaControlledProperties
  collection?: string
  display_order?: number
  forked_from?: string | null
  versions?: Array<{ version: number; sha256?: string; created_at?: number }>
}

export interface CreativeAssetSummary {
  id: string
  name: string
  kind: 'sfx' | 'caption_preset' | 'overlay' | 'stinger'
  available: boolean
  display_order?: number
  render?: Record<string, unknown>
  license?: { attribution_text: string; license_type: string; snapshot_id?: string; source_url?: string; terms_sha256?: string }
}

export interface FormulaReferenceSummary {
  id: string
  original_filename?: string
  duration_seconds?: number | null
  width?: number | null
  height?: number | null
  size_bytes?: number | null
  retention_expires_at?: number
  export_excluded?: boolean
  rights_attested?: boolean
}

export interface FormulaExtractResponse {
  extraction?: {
    engine: string
    quality_claim?: string
    confidence: number
    reasons?: string[]
    audio_reused: boolean
    persisted: boolean
    reference_id?: string
    export_excluded?: boolean
    review_required?: boolean
  }
  draft?: StyleFormula
}

// ---------------------------------------------------------------------------
// Runtime API clients (single TypeScript module; clipper.js removed)
// ---------------------------------------------------------------------------

function absolutizeClipperMediaUrl(raw: string): string {
  if (/^https?:\/\//i.test(raw)) return raw
  if (raw.startsWith('/')) {
    try {
      return `${new URL(CLIPPER_BASE).origin}${raw}`
    } catch {
      return `${CLIPPER_BASE.replace(/\/v1\/?$/, '')}${raw}`
    }
  }
  return raw
}

async function parsePlaybackUrlResponse(
  r: Response,
  defaultKind: string,
): Promise<{ url: string; expires_in?: number; kind: string; durable?: boolean }> {
  const body = await json<Record<string, unknown> | string>(r)
  if (!r.ok) {
    const code = typeof body === 'object' && body && typeof body.error === 'string'
      ? body.error
      : r.statusText
    throw new ApiError(code || 'playback unavailable', r.status)
  }
  const raw = typeof body === 'string'
    ? body
    : (body.url ?? body.signed_url ?? body.playback_url ?? body.download_url)
  if (typeof raw !== 'string' || !raw) {
    throw new ApiError('playback URL missing from response', 502)
  }
  const expiresIn = typeof body === 'object' && typeof body.expires_in === 'number'
    ? body.expires_in
    : undefined
  const kind = typeof body === 'object' && typeof body.kind === 'string'
    ? body.kind
    : defaultKind
  const durable = typeof body === 'object' && typeof body.durable === 'boolean'
    ? body.durable
    : undefined
  return { url: absolutizeClipperMediaUrl(raw), expires_in: expiresIn, kind, durable }
}

export const getAuthSession = (): Promise<AuthSession> => clipperRequest(`${CLIPPER_BASE}/auth/session`).then(response => json(response))

export const logoutAuthSession = (): Promise<void> => clipperRequest(`${CLIPPER_BASE}/auth/session`, { method: 'DELETE' }).then(response => {
    if (!response.ok && response.status !== 401)
        return json(response).then(() => undefined);
})

export const getWorkspaceMembers = (): Promise<{ items: WorkspaceMember[] }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/members`).then(response => json(response))

export const addWorkspaceMember = (userId: string, role: WorkspaceRole): Promise<{ member: WorkspaceMember }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/members`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, role }),
}).then(response => json(response))

export const changeWorkspaceMemberRole = (userId: string, role: WorkspaceRole): Promise<{ member: WorkspaceMember }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/members/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role }),
}).then(response => json(response))

export const removeWorkspaceMember = (userId: string): Promise<void> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/members/${encodeURIComponent(userId)}`, {
    method: 'DELETE',
}).then(response => {
    if (!response.ok)
        return json(response).then(() => undefined);
})

export const getAuthSessions = (): Promise<{ items: AuthSessionRecord[] }> => clipperRequest(`${CLIPPER_BASE}/auth/sessions`).then(response => json(response))

export const revokeOtherAuthSessions = (): Promise<{ revoked: number }> => clipperRequest(`${CLIPPER_BASE}/auth/sessions/others`, { method: 'DELETE' }).then(response => json(response))

export const getWorkspaceSecurityAudit = (): Promise<{ items: WorkspaceSecurityAuditEvent[] }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/security-audit?limit=20`).then(response => json(response))

export const getProductTelemetrySummary = (): Promise<{ telemetry_enabled: boolean }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/product-telemetry`).then(response => json(response))

export const setProductTelemetryEnabled = (enabled: boolean): Promise<{ enabled: boolean }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/product-telemetry`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
}).then(response => json(response))

/** Owner only. A new code retires any open one; the code is shown once. */
export const createBrainchatLinkCode = (): Promise<BrainchatLinkCode> => clipperRequest(`${CLIPPER_BASE}/brainchat/device-links`, { method: 'POST' }).then(response => json(response))

export const getBrainchatLink = (): Promise<BrainchatLinkStatus> => clipperRequest(`${CLIPPER_BASE}/brainchat/device-link`).then(response => json(response))

export const revokeBrainchatLink = (): Promise<{ revoked: boolean }> => clipperRequest(`${CLIPPER_BASE}/brainchat/device-link`, { method: 'DELETE' }).then(response => json(response))

export const getContentHolds = (): Promise<{ items: ContentHoldWireItem[] }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/content-holds`).then(response => json(response))

export const appealContentHold = (holdId: string, reasonCode: string): Promise<{ status: string }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/content-holds/${encodeURIComponent(holdId)}/appeal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason_code: reasonCode }),
}).then(response => json(response))

/** Channels this workspace may clip (owner only: workspace.manage). */
export const getChannelAuthorizations = (): Promise<{ items: ChannelAuthorizationWire[] }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/source-authorizations`).then(response => json(response))

/** Add the owner's own Twitch channel; the server matches it to their Twitch sign-in. */
export const addOwnChannel = (creatorLogin: string): Promise<{ assignment: ChannelAuthorizationWire }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/source-authorizations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'twitch', creator_login: creatorLogin }),
}).then(response => json(response))

export const removeChannelAuthorization = (assignmentId: string, reasonCode: string): Promise<{ event: unknown }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/source-authorizations/${encodeURIComponent(assignmentId)}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason_code: reasonCode }),
}).then(response => json(response))

export const getChannelHolds = (): Promise<{ items: ChannelHoldWire[] }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/abuse-holds`).then(response => json(response))

export const appealChannelHold = (holdId: string, reasonCode: string): Promise<{ event: unknown }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/abuse-holds/${encodeURIComponent(holdId)}/appeal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason_code: reasonCode }),
}).then(response => json(response))

/** Owners may release burst holds only; the server refuses the rest. */
export const releaseChannelHold = (holdId: string, reasonCode: string): Promise<{ event: unknown }> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/abuse-holds/${encodeURIComponent(holdId)}/release`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason_code: reasonCode }),
}).then(response => json(response))

export const getWorkspaceOnboarding = (): Promise<WorkspaceOnboarding> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/onboarding`).then(response => json(response))

export const updateWorkspaceOnboarding = (input: { action?: 'defer' | 'complete'; workspace_name?: string }): Promise<WorkspaceOnboarding> => clipperRequest(`${CLIPPER_BASE}/workspaces/current/onboarding`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
}).then(response => json(response))

export const getOperatorSession = (): Promise<OperatorSession> => clipperRequest(`${CLIPPER_BASE}/internal/ops/session`).then(response => json(response))

export const getOperatorGrants = (includeInactive?: boolean): Promise<{ items: OperatorGrant[] }> => clipperRequest(`${CLIPPER_BASE}/internal/ops/grants?include_inactive=${includeInactive}&limit=100`).then(response => json(response))

export const createOperatorGrant = (input: { user_id: string; capability: OperatorCapability; reason_code: string; expires_in_seconds?: number }): Promise<OperatorGrant> => clipperRequest(`${CLIPPER_BASE}/internal/ops/grants`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
}).then(response => json(response))

export const revokeOperatorGrant = (grantId: string, reasonCode: string): Promise<void> => clipperRequest(`${CLIPPER_BASE}/internal/ops/grants/${encodeURIComponent(grantId)}`, {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason_code: reasonCode }),
}).then(response => json(response))

export const getOperatorAudit = (): Promise<{ items: OperatorAuditEvent[] }> => clipperRequest(`${CLIPPER_BASE}/internal/ops/audit?limit=100`).then(response => json(response))

export function twitchLoginUrl(returnPath: string): string {
    const safePath = safeAuthReturnPath(returnPath);
    return `${CLIPPER_BASE}/auth/twitch/start?return_to=${encodeURIComponent(safePath)}`;
}

/** Whether the server offers its local demo sign-in: only in development, to a browser on the same computer. */
export const getLocalDemoSignIn = (): Promise<{ available: boolean }> => clipperRequest(`${CLIPPER_BASE}/auth/local-demo`).then(response => json(response))

export function localDemoSignInUrl(returnPath: string): string {
    const safePath = safeAuthReturnPath(returnPath);
    return `${CLIPPER_BASE}/auth/local-demo/start?return_to=${encodeURIComponent(safePath)}`;
}

export const getPublishingCalendar = (params?: { limit?: number }): Promise<PublishingCalendarResponse> => {
    const query = new URLSearchParams();
    if (params?.limit != null)
        query.set('limit', String(params.limit));
    const suffix = query.size ? `?${query}` : '';
    return clipperRequest(`${CLIPPER_BASE}/workspaces/current/publishing-calendar${suffix}`, {
        headers: clipperHeaders(),
    }).then(response => json(response));
};
export const getClipperQueueStatus = (): Promise<ClipperQueueStatus> => clipperRequest(`${CLIPPER_BASE}/queue`).then(r => json(r))

export const getClipperFormulaDetail = (id: string): Promise<FormulaDetailResponse> => clipperRequest(`${CLIPPER_BASE}/formulas/${encodeURIComponent(id)}`).then(r => json(r))

export const getClipperFormulaVersion = (id: string, version: number): Promise<FormulaDetailResponse> => clipperRequest(`${CLIPPER_BASE}/formulas/${encodeURIComponent(id)}/versions/${version}`).then(r => json(r))

export const forkClipperFormula = (id: string, version?: number): Promise<FormulaDetailResponse> => clipperRequest(`${CLIPPER_BASE}/formulas/${encodeURIComponent(id)}/fork`, {
    method: 'POST', headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(version ? { version } : {}),
}).then(r => json(r))

export const previewClipperFormulaProperties = (id: string, expectedHeadVersion: number, properties: Partial<FormulaControlledProperties>): Promise<FormulaPropertyPreview> => clipperRequest(`${CLIPPER_BASE}/formulas/${encodeURIComponent(id)}/properties/preview`, {
    method: 'POST', headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ expected_head_version: expectedHeadVersion, properties }),
}).then(r => json(r))

export const saveClipperFormulaProperties = (id: string, expectedHeadVersion: number, properties: Partial<FormulaControlledProperties>): Promise<FormulaDetailResponse> => clipperRequest(`${CLIPPER_BASE}/formulas/${encodeURIComponent(id)}/properties/save`, {
    method: 'POST', headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ expected_head_version: expectedHeadVersion, properties }),
}).then(r => json(r))

export const favoriteClipperFormula = (id: string, favorite: boolean): Promise<FormulaDetailResponse> => clipperRequest(`${CLIPPER_BASE}/formulas/${encodeURIComponent(id)}/favorite`, {
    method: 'PUT', headers: clipperHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ favorite }),
}).then(r => json(r))

export const listFormulaReferences = (limit = 50): Promise<{ items: FormulaReferenceSummary[] }> => clipperRequest(`${CLIPPER_BASE}/formula-references?limit=${Math.max(1, Math.min(limit, 100))}`)
    .then(r => json(r))

export const extractFormulaReference = (referenceId: string): Promise<FormulaExtractResponse> => clipperRequest(`${CLIPPER_BASE}/formula-references/${encodeURIComponent(referenceId)}/extract`, {
    method: 'POST',
    headers: clipperHeaders(),
}).then(r => json(r))

export const deleteFormulaReference = (referenceId: string): Promise<void> => clipperRequest(`${CLIPPER_BASE}/formula-references/${encodeURIComponent(referenceId)}`, {
    method: 'DELETE',
    headers: clipperHeaders(),
}).then(() => undefined)

export const getCreativeAssets = (): Promise<{ catalog_id: string; catalog_version: number; items: CreativeAssetSummary[] }> => clipperRequest(`${CLIPPER_BASE}/assets`).then(r => json(r))

export const getClipperPlanPreviewAttempt = (jobId: string, planId: string, attemptId: string): Promise<{ attempt: { state: string; error_message?: string | null } }> => clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/plans/${encodeURIComponent(planId)}/preview-attempts/${encodeURIComponent(attemptId)}`)
    .then(r => json(r))

export const cancelClipperPlanPreviewAttempt = (jobId: string, planId: string, attemptId: string): Promise<{ status: string; attempt_id: string }> => clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/plans/${encodeURIComponent(planId)}/preview-attempts/${encodeURIComponent(attemptId)}/cancel`, {
    method: 'POST', headers: clipperHeaders({ 'Content-Type': 'application/json' }),
}).then(r => json(r))

export const scanClipperJobMusic = (jobId: string, body?: Record<string, unknown>): Promise<MusicScanResult> => clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/scan-music`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
}).then(r => json(r))

export const getCreatorRecovery = (jobId: string): Promise<CreatorRecoveryBundle> => clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/recovery`, {
    headers: clipperHeaders(),
}).then(r => json(r))

export const getCreatorSupportBundle = (jobId: string): Promise<CreatorSupportBundle> => clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/support-bundle`, {
    headers: clipperHeaders(),
}).then(r => json(r))

export const retryDistributionPack = (jobId: string): Promise<{ retry_requested: boolean }> => clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/distribution-packs/retry`, {
    method: 'POST', headers: clipperHeaders({ 'Content-Type': 'application/json' }),
}).then(r => json(r))

export const restoreClipperJobProjectRevision = (jobId: string, revision: number, expectedRevision: number): Promise<ClipperProjectResponse> => clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/project/revisions/${revision}/restore`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ expected_revision: expectedRevision }),
}).then(r => json(r))

export const getClipperPlaybackUrl = (jobId: string): Promise<{ url: string; expires_in?: number; kind: string; durable?: boolean }> => clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/playback`, {
    headers: clipperHeaders(),
}).then(r => parsePlaybackUrlResponse(r, 'playback'));

export const getClipperDownloadUrl = (jobId: string): Promise<{ url: string; expires_in?: number; kind: string; durable?: boolean }> => clipperRequest(`${CLIPPER_BASE}/jobs/${encodeURIComponent(jobId)}/download`, {
    headers: clipperHeaders(),
}).then(r => parsePlaybackUrlResponse(r, 'download'))

export const getPlatformCapabilities = (version?: string): Promise<PlatformCapabilitiesResponse> => {
    const query = version ? `?version=${encodeURIComponent(version)}` : '';
    return clipperRequest(`${CLIPPER_BASE}/platform-capabilities${query}`, {
        headers: clipperHeaders(),
    }).then(r => json(r));
}

export const getPublishFeatureOffRegistry = (): Promise<PublishFeatureOffRegistry> => clipperRequest(`${CLIPPER_BASE}/publish-adapters/feature-off`, {
    headers: clipperHeaders(),
}).then(r => json(r))

export const getDistributionPack = (packId: string): Promise<DistributionPackHeadResponse> => clipperRequest(`${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}`, {
    headers: clipperHeaders(),
}).then(r => json(r))

export const getDistributionPackRevision = (packId: string, revision: number): Promise<DistributionRevisionResponse> => clipperRequest(`${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/revisions/${revision}`, { headers: clipperHeaders() }).then(r => json(r))

export const editDistributionPackRevision = (packId: string, edit: DistributionRevisionEdit): Promise<DistributionRevisionEditResponse> => clipperRequest(`${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/revisions`, {
    method: 'POST',
    headers: clipperHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(edit),
}).then(r => json(r))

export const getDistributionCoverUrl = (packId: string, revision: number, coverId: string): string => `${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/revisions/${revision}/covers/${encodeURIComponent(coverId)}`

export const getDistributionCoverScrub = (packId: string, revision: number, anchorMs: number): Promise<{ anchor_ms: number; frames: Array<{ time_ms: number }> }> => clipperRequest(`${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/revisions/${revision}/cover-scrub?anchor_ms=${Math.round(anchorMs)}`, {
    headers: clipperHeaders(),
}).then(r => json(r))

export const getDistributionCoverScrubFrameUrl = (packId: string, revision: number, timeMs: number): string => `${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/revisions/${revision}/cover-scrub/${Math.round(timeMs)}`

export const uploadDistributionCover = (packId: string, baseRevision: number, file: File, crop: { x: number; y: number; width: number; height: number }): Promise<DistributionRevisionEditResponse> => {
    const query = new URLSearchParams({
        base_revision: String(baseRevision), crop_x: String(crop.x), crop_y: String(crop.y),
        crop_width: String(crop.width), crop_height: String(crop.height),
    });
    return clipperRequest(`${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/covers/upload?${query}`, {
        method: 'POST', headers: clipperHeaders({ 'Content-Type': file.type }), body: file,
    }).then(r => json(r));
}

export const decideDistributionPackApproval = (packId: string, revision: number, body: { decision: 'approve' | 'reject' | 'revoke'; reason?: string; rights_action?: string; target_approval_id?: string }): Promise<DistributionRevisionResponse> => clipperRequest(`${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/revisions/${revision}/approval`, {
    method: 'POST', headers: clipperHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body),
}).then(r => json(r));
export const submitDistributionPackForApproval = (packId: string, revision: number): Promise<DistributionRevisionResponse> => clipperRequest(`${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/revisions/${revision}/submit-for-approval`, {
    method: 'POST', headers: clipperHeaders(),
}).then(r => json(r))

export const getExternalPublications = (packId: string): Promise<{ items: ExternalPublication[] }> => clipperRequest(`${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/external-publications`, {
    headers: clipperHeaders(),
}).then(r => json(r))

export const attachExternalPublication = (packId: string, body: Pick<ExternalPublication, 'platform'> & { url: string; revision?: number; intent_id?: string }): Promise<{ publication: ExternalPublication }> => clipperRequest(`${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/external-publications`, {
    method: 'POST', headers: clipperHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify(body),
}).then(r => json(r))

export async function getDistributionBundle(packId: string, revision: number): Promise<{ state: 'building'; retryAfter: number } | { state: 'ready'; kind: 'durable'; url: string; filename: string } | { state: 'ready'; kind: 'local'; blob: Blob; filename: string }> {
    const response = await clipperRequest(`${CLIPPER_BASE}/distribution-packs/${encodeURIComponent(packId)}/revisions/${revision}/bundle`, { headers: clipperHeaders() });
    if (response.status === 202) {
        const body = await response.json();
        return { state: 'building', retryAfter: Math.max(1, Number(body.retry_after) || 2) };
    }
    if (!response.ok)
        return json(response);
    const filename = `tiltup-distribution-pack-r${revision}.zip`;
    if ((response.headers.get('content-type') ?? '').includes('application/json')) {
        const body = await response.json();
        return { state: 'ready', kind: 'durable', url: body.url, filename };
    }
    return { state: 'ready', kind: 'local', blob: await response.blob(), filename };
}
