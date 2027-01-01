/** Signing in from the editor: the ways in, this browser's session, and leaving. Cookies carry the session. */
import { safeAuthReturnPath } from './authSession.js'
import type { AuthSession, AuthSessionRecord } from './clipper'
import { clipperRequest, readApiJson } from './transport.js'

/** A site people can sign in with. The server lists only the ones that are set up. */
export type LoginProviderId = 'google' | 'twitch'
export interface LoginProvider {
  id: LoginProviderId
  name: string
}

/** One way in to the signed-in account. */
export interface LoginIdentity {
  id: string
  provider: LoginProviderId
  name: string
  added_at: number
  /** This browser signed in with it. */
  current: boolean
  can_remove: boolean
}

export interface AccountDeletion {
  allowed: boolean
  reason: string | null
  channels: number
  /** What has to be typed before the account is deleted. */
  words: string
}

const call = async <T>(method: string, path: string, body?: object): Promise<T> =>
  readApiJson<T>(await clipperRequest(`/v1/auth${path}`, {
    method,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  }))
const back = (path: string) => ({ return_to: safeAuthReturnPath(path) })
const part = encodeURIComponent

export const loginUrl = (provider: LoginProviderId, returnPath: string): string =>
  `/v1/auth/${provider}/start?return_to=${part(safeAuthReturnPath(returnPath))}`

export const getLoginProviders = () => call<{ items: LoginProvider[] }>('GET', '/providers')
/** Makes the account for someone new, after they were asked. */
export const finishSignUp = () => call<{ display_name: string }>('POST', '/sign-up')

/** `recent_ms_left` is how long the ways in can still be changed before signing in again; 0 means not now. */
export const getLoginIdentities = () => call<{ items: LoginIdentity[]; recent_ms_left: number }>('GET', '/identities')
/** Both answer with the address of the site's own page, for a new tab. */
export const linkLogin = (provider: LoginProviderId, returnPath: string) => call<{ authorize_url: string }>('POST', `/identities/${provider}/link`, back(returnPath))
export const confirmLogin = (identityId: string, returnPath: string) => call<{ authorize_url: string }>('POST', `/identities/${part(identityId)}/confirm`, back(returnPath))
export const removeLogin = (identityId: string) => call<{ signed_out: boolean }>('DELETE', `/identities/${part(identityId)}`)

export const getSession = () => call<AuthSession>('GET', '/session')
export const getSessions = () => call<{ items: AuthSessionRecord[] }>('GET', '/sessions')
export const signOutOthers = () => call<{ revoked: number }>('DELETE', '/sessions/others')
export const signOutHere = () => call<void>('DELETE', '/session')

export const getAccountDeletion = () => call<AccountDeletion>('GET', '/account/deletion')
export const deleteAccount = (confirm: string) => call<{ deleted: boolean }>('POST', '/account/delete', { confirm })
