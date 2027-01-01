export interface WorkspaceChoice {
  workspace_id: string
}

export function chooseWorkspaceId(
  workspaces: WorkspaceChoice[],
  serverWorkspaceId: string | null | undefined,
  rememberedWorkspaceId: string,
) {
  if (rememberedWorkspaceId && workspaces.some(item => item.workspace_id === rememberedWorkspaceId)) {
    return rememberedWorkspaceId
  }
  if (serverWorkspaceId && workspaces.some(item => item.workspace_id === serverWorkspaceId)) {
    return serverWorkspaceId
  }
  return workspaces.length === 1 ? workspaces[0].workspace_id : ''
}

/** Creator + legacy Studio roots accepted by RF_TWITCH_OIDC_RETURN_ROOTS. */
export const AUTH_RETURN_ROOTS = [
  '/',
  '/new',
  '/studio',
  '/library',
  '/moments',
  '/clips',
  '/approvals',
  '/published',
  '/channels',
  '/settings',
  '/candidates',
  '/handoff',
  '/internal/ops',
  // The editor: /editor.html is the local build of it.
  '/editor',
  '/editor.html',
] as const

export function safeAuthReturnPath(path: string) {
  const value =
    path.startsWith('/') && !path.startsWith('//') && !path.includes('?') && !path.includes('#')
      ? path
      : '/'
  for (const root of AUTH_RETURN_ROOTS) {
    if (root === '/') continue
    if (value === root || value.startsWith(`${root}/`)) return value
  }
  return value === '/' ? '/' : '/moments'
}

export function shouldRetryApiFailure(status: number, failureCount: number) {
  if (status === 401 || status === 403) return false
  return failureCount < 2
}

/** Latch AuthGate only for true session loss — not invite/capability/product errors. */
export function shouldLatchAuthGate(status: number, errorCode: string) {
  if (status !== 401) return false
  const code = errorCode.trim()
  return !code
    || code === 'session_required'
    || code === 'session_invalid'
    || code === 'unauthorized'
}
