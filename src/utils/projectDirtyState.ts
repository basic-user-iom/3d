let projectDirty = false
let dirtyReason: string | null = null
let dirtyRevision = 0

export type ProjectDirtyRevision = number

export function markProjectDirty(reason = 'project changed'): void {
  dirtyRevision += 1
  projectDirty = true
  dirtyReason = reason
}

export function markProjectSaved(): void {
  projectDirty = false
  dirtyReason = null
}

export function isProjectDirty(): boolean {
  return projectDirty
}

export function getProjectDirtyReason(): string | null {
  return dirtyReason
}

export function confirmDiscardDirtyProject(
  confirmAction: (message: string) => boolean = (message) => window.confirm(message)
): boolean {
  if (!projectDirty) return true
  const reason = dirtyReason ? ` Last change: ${dirtyReason}.` : ''
  return confirmAction(
    `This project has unsaved changes.${reason}\n\nLoad another project and discard those changes?`
  )
}

/** Capture the latest project-mutation revision before starting an async save. */
export function getProjectDirtyRevision(): ProjectDirtyRevision {
  return dirtyRevision
}

/**
 * Mark the project clean only when no mutation has occurred since the caller
 * captured its revision. Returns whether the clean transition was applied.
 */
export function markProjectSavedIfRevisionUnchanged(
  revision: ProjectDirtyRevision
): boolean {
  if (revision !== dirtyRevision) return false
  markProjectSaved()
  return true
}

export function handleProjectBeforeUnload(event: BeforeUnloadEvent): string | void {
  if (!projectDirty) return
  event.preventDefault()
  // Modern browsers show their own localized copy; assigning returnValue is
  // still required for Chromium/Electron and older browser implementations.
  event.returnValue = ''
  return ''
}

export function installProjectDirtyGuard(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window
): () => void {
  target.addEventListener('beforeunload', handleProjectBeforeUnload as EventListener)
  return () => target.removeEventListener('beforeunload', handleProjectBeforeUnload as EventListener)
}

/** Test-only reset. */
export function __resetProjectDirtyStateForTests(): void {
  markProjectSaved()
}
