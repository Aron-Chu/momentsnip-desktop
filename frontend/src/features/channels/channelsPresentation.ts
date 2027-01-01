/**
 * Creator words for the Channels page: which channels this workspace may clip,
 * the holds on them, and what to do next. Display only — nothing here admits a
 * source. The server's own error text is never shown; a support ID rides along.
 */

/** GET /v1/workspaces/current/source-authorizations item (extra keys ignored). */
export interface ChannelAuthorizationWire {
  id: string
  provider?: string
  creator_login: string
  actor_type?: string
  evidence_kind?: string | null
  occurred_at?: number
}

/** GET /v1/workspaces/current/abuse-holds item (extra keys ignored). */
export interface ChannelHoldWire {
  id: string
  subject_kind?: string
  provider?: string
  creator_login?: string
  reason_code: string
  appealed?: boolean
  occurred_at?: number
}

export interface ChannelView {
  id: string
  login: string
  /** How the channel got here, in a few words. */
  origin: string
  added: string
}

export interface ChannelHoldView {
  id: string
  /** The channel, or the whole workspace. */
  subject: string
  reason: string
  /** What happens next, or what the owner can do. */
  next: string
  appealed: boolean
  /** Burst holds are the only ones an owner may release; the rest need an operator. */
  ownerCanRelease: boolean
  /** Holds every new clip in the workspace, not one channel's. */
  workspaceWide: boolean
  /** "Since 18 Nov 2026", or empty when the server sent no time. */
  since: string
  /** The reasons that make sense for this hold. One reason means no choice to make. */
  appealReasons: ReadonlyArray<{ value: HoldAppealReason; label: string }>
  /** The owner hasn't added their own channel yet, so this held one might be it. */
  canAddAsOwn: boolean
}

/** Stable reason codes this page sends. They name the action, never free text. */
export const REMOVE_REASON_CODE = 'owner_removed'
export const RELEASE_REASON_CODE = 'owner_reviewed_burst'

/**
 * Appeal reasons the page can send. There is no free-text field, so there is no
 * "more context" reason either: an appeal says only what it can carry.
 */
export const HOLD_APPEAL_REASONS = [
  { value: 'authorized_creator', label: 'I’m allowed to clip this channel' },
  { value: 'owner_dispute', label: 'This hold is a mistake' },
] as const

export type HoldAppealReason = (typeof HOLD_APPEAL_REASONS)[number]['value']

const MISTAKE_ONLY = HOLD_APPEAL_REASONS.filter(option => option.value === 'owner_dispute')
const DISPUTE_FIRST = [...MISTAKE_ONLY, ...HOLD_APPEAL_REASONS.filter(option => option.value !== 'owner_dispute')]

/** A workspace-wide hold can only be a mistake; a channel hold may also be a permission question. */
export function appealReasonsFor(reasonCode: string, workspaceWide: boolean) {
  if (workspaceWide) return MISTAKE_ONLY
  return reasonCode === 'source_authorization_required' ? HOLD_APPEAL_REASONS : DISPUTE_FIRST
}

/** Twitch logins: letters, numbers and underscores (the server lowercases). */
const TWITCH_LOGIN = /^[a-z0-9_]{1,25}$/

export function normalizeTwitchLogin(value: string): string {
  return value.trim().replace(/^@/, '').replace(/^(https?:\/\/)?(www\.)?twitch\.tv\//i, '').replace(/\/.*$/, '').toLowerCase()
}

export function isTwitchLogin(value: string): boolean {
  return TWITCH_LOGIN.test(normalizeTwitchLogin(value))
}

/**
 * A starting value for "your channel", only when the session's display name
 * already looks like a Twitch login. The server still checks it against the
 * Twitch account the owner signed in with.
 */
export function suggestOwnLogin(displayName: string | null | undefined): string {
  const candidate = String(displayName || '').trim().toLowerCase()
  return TWITCH_LOGIN.test(candidate) ? candidate : ''
}

export function dateLabel(epochMs: number | undefined): string {
  if (!epochMs || !Number.isFinite(epochMs) || epochMs <= 0) return ''
  return new Date(epochMs).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export function presentChannel(item: ChannelAuthorizationWire): ChannelView {
  const origin = item.evidence_kind === 'oidc_identity'
    ? 'Your channel, matched to your Twitch sign-in'
    : item.actor_type === 'operator'
      ? 'Reviewed by an operator'
      : 'Added by the workspace owner'
  const added = dateLabel(item.occurred_at)
  return { id: item.id, login: item.creator_login, origin, added: added ? `Added ${added}` : '' }
}

const HOLD_REASONS: Record<string, string> = {
  source_authorization_required: 'This workspace isn’t allowed to clip this channel yet.',
  source_assignment_ambiguous: 'More than one Twitch account is linked to this channel, so Make won’t pick one.',
  workspace_suspended: 'New clips are paused for this workspace.',
  source_suspended: 'New clips are paused for this channel.',
  burst_workspace_rate: 'Too many clips started in a short time in this workspace.',
  burst_source_rate: 'Too many clips started in a short time from this channel.',
  burst_account_rate: 'Too many clips started in a short time from this Twitch account.',
  burst_duplicate_source: 'The same moment was started many times in a short time.',
}

export function holdReason(reasonCode: string): string {
  return HOLD_REASONS[reasonCode] || 'Make is holding new clips here until someone looks.'
}

export function isBurstHold(reasonCode: string): boolean {
  return reasonCode.startsWith('burst_')
}

function holdNext(reasonCode: string, appealed: boolean, ownChannelAdded: boolean): string {
  if (appealed) return 'Appeal sent. An operator decides; the hold stays until then.'
  if (reasonCode === 'source_authorization_required') {
    // Adding your own channel lifts its hold; once it's added, a held channel is someone else's.
    return ownChannelAdded
      ? 'Another creator’s channel needs an operator’s review. Appeal to ask for one.'
      : 'If it’s your own channel, add it and the hold lifts. Another creator’s channel needs an operator’s review; appeal to ask for one.'
  }
  if (reasonCode === 'source_assignment_ambiguous') return 'An operator has to keep one account. Appeal to ask for that.'
  if (isBurstHold(reasonCode)) return 'If you started those clips, release it. If not, appeal.'
  return 'Appeal to ask an operator to lift it.'
}

export function presentHold(item: ChannelHoldWire, ownChannelAdded = false): ChannelHoldView {
  const login = String(item.creator_login || '').trim()
  const workspaceWide = item.subject_kind === 'workspace' || !login || login === 'local'
  const appealed = Boolean(item.appealed)
  const since = dateLabel(item.occurred_at)
  return {
    id: item.id,
    subject: workspaceWide ? 'This workspace' : login,
    reason: holdReason(item.reason_code),
    next: holdNext(item.reason_code, appealed, ownChannelAdded),
    appealed,
    ownerCanRelease: isBurstHold(item.reason_code) && !appealed,
    workspaceWide,
    since: since ? `Since ${since}` : '',
    appealReasons: appealReasonsFor(item.reason_code, workspaceWide),
    canAddAsOwn: item.reason_code === 'source_authorization_required' && !workspaceWide && !appealed && !ownChannelAdded,
  }
}

export interface ChannelErrorParts {
  message: string
  supportId: string | null
}

type ChannelAction = 'load' | 'load_holds' | 'add' | 'remove' | 'appeal' | 'release'

const ACTION_FAILED: Record<ChannelAction, string> = {
  load: 'Make couldn’t load your channels. Try again in a moment.',
  load_holds: 'Make couldn’t check for holds. Try again in a moment.',
  add: 'Make couldn’t add the channel. Try again in a moment.',
  remove: 'Make couldn’t remove the channel. Try again in a moment.',
  appeal: 'Make couldn’t send the appeal. Try again in a moment.',
  release: 'Make couldn’t release the hold. Try again in a moment.',
}

/**
 * A request that failed because the list is out of date (the hold was
 * already lifted, or the row is gone). The page refetches, so the copy's
 * "the list is up to date now" holds.
 */
export function isStaleListError(error: unknown): boolean {
  const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {}
  return String(record.code || '') === 'source_hold_already_released' || Number(record.status) === 404
}

/** Creator words for a Channels request that failed. */
export function channelErrorParts(error: unknown, action: ChannelAction): ChannelErrorParts {
  const record = typeof error === 'object' && error !== null ? error as Record<string, unknown> : {}
  const status = Number(record.status)
  const code = String(record.code || '')
  const supportId = String(record.supportId || record.correlationId || '').trim() || null
  let message = ACTION_FAILED[action]
  if (status === 0) message = 'Make couldn’t be reached. Check your connection and try again.'
  else if (code === 'source_identity_mismatch') {
    message = 'That isn’t the Twitch account you signed in with. Enter your own channel, or sign in with that channel’s Twitch account.'
  } else if (code === 'source_identity_not_verified') message = 'Sign in with Twitch first, then add your channel.'
  else if (code === 'invalid_creator_login') message = 'Use the name from your Twitch address: letters, numbers and underscores.'
  else if (code === 'source_hold_already_released') message = 'This hold was already lifted. The list is up to date now.'
  else if (code === 'operator_release_required') message = 'Only an operator can lift this hold. Appeal instead.'
  else if (status === 401) message = 'Your sign-in has ended. Sign in again, then try once more.'
  else if (status === 403) message = 'Only the workspace owner can change channels.'
  else if (status === 404) message = 'That isn’t here any more. The list is up to date now.'
  return { message, supportId }
}
