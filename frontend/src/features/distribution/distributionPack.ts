export interface DistributionCover {
  id: string
  time_ms: number
  storage_kind: 'local' | 'r2'
  object_key: string | null
  sha256: string
  width: number
  height: number
  score: number
  reason_codes: string[]
  source: 'generated' | 'manual_frame' | 'upload'
  recipe?: {
    input_kind: 'final_artifact' | 'upload'
    input_sha256: string
    input_width: number
    input_height: number
    crop: { x: number; y: number; width: number; height: number }
    safe_area_profile: 'vertical_default'
  }
}

export interface DistributionCopyOption {
  id: string
  title: string | null
  description: string | null
  caption: string | null
  hashtags: string[]
  provenance: Array<{ field: string; source: string }>
}

export interface DistributionPlatformVariant {
  platform: 'youtube_shorts' | 'tiktok' | 'instagram_reels' | 'x'
  copy_options: DistributionCopyOption[]
  selected_copy_id: string
  settings: Record<string, unknown>
  capability_check: { registry_version: string; status: 'pass' | 'warning' | 'blocked'; issues: string[] }
}

export interface DistributionPackDocument {
  pack_id: string
  revision_id: string
  revision: number
  job_id: string
  covers: DistributionCover[]
  cover_generation_status: 'complete' | 'degraded'
  selected_cover_id: string
  platform_variants: DistributionPlatformVariant[]
  rights: { scan_status: string; risk_level: string; operator_action: string }
  revision_change?: {
    kind: 'copy_edit' | 'copy_selection' | 'copy_restore' | 'cover_edit' | 'rights_edit' | 'platform_settings' | 'mixed'
    reason: 'factual_correction' | 'style' | 'platform_fit' | 'other' | null
    source_revision: number | null
    platform: DistributionPlatformVariant['platform'] | null
  }
}

export interface DistributionRevisionView {
  id: string
  pack_id: string
  revision: number
  pack_sha256: string
  created_by: string
  created_at: number
  document: DistributionPackDocument
}

export interface DistributionPackHeadResponse {
  pack: { id: string; job_id: string; artifact_sha256: string; current_revision: number; created_at: number }
  current_revision: DistributionRevisionView
  last_approved_revision: Record<string, unknown> | null
}

export interface DistributionRevisionResponse {
  revision: DistributionRevisionView
  approval_history: PackApprovalRecord[]
  active_approval: PackApprovalRecord | null
  approval_submission?: {
    id: string
    submitted_by: string
    created_at: number
    revision: number
  } | null
  warnings: Array<{ code: string; message: string }>
}

export interface DistributionRevisionEdit {
  base_revision: number
  selected_cover_id?: string
  manual_cover_time_ms?: number
  restore_copy?: { revision: number; platform?: DistributionPlatformVariant['platform'] | null }
  selected_copy_ids?: Partial<Record<DistributionPlatformVariant['platform'], string>>
  copy_edits?: Partial<Record<DistributionPlatformVariant['platform'], Record<string, unknown>>>
  platform_settings?: Partial<Record<DistributionPlatformVariant['platform'], Record<string, unknown>>>
  rights_action?: 'none' | 'mute_ranges' | 'trim_out' | 'keep_with_warning'
  edit_reason?: 'factual_correction' | 'style' | 'platform_fit' | 'other'
}

export interface DistributionRevisionEditResponse {
  revision: DistributionRevisionView
  warnings: Array<{ code: string; message: string }>
}

export interface PackApprovalRecord {
  id: string
  decision: 'approved' | 'rejected' | 'revoked'
  decided_by: string
  created_at: number
  reason?: string | null
  unattended_policy_allowed: boolean
  rights_policy: { decision: string; reason_code?: string; message: string; remediation: string | null }
}

export interface ExternalPublication {
  id: string
  pack_id: string
  pack_revision_id: string
  pack_revision: number
  platform: DistributionPlatformVariant['platform']
  delivery_mode: 'manual_external'
  state: 'published'
  external_url: string
  verification_status: 'unverified' | 'provider_verified'
  created_at: number
  updated_at: number
  events: Array<{
    id: string
    event_type: 'manual_attached' | 'manual_url_updated'
    canonical_url: string
    actor_id: string
    created_at: number
  }>
}
