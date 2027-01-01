/** In-memory request scope. AuthGate validates and persists the creator choice. */
let selectedWorkspaceId = ''

export function setSelectedWorkspaceId(workspaceId: string): void {
  selectedWorkspaceId = workspaceId.trim()
}

export function selectedWorkspaceHeader(): Record<string, string> {
  return selectedWorkspaceId ? { 'X-RF-Workspace': selectedWorkspaceId } : {}
}
