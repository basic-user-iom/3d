import { markProjectDirty } from './projectDirtyState'

export const HOTSPOTS_STORAGE_KEY = '3d-viewer-hotspots'
export const HOTSPOTS_RESTORED_EVENT = 'viewer-hotspots-restored'

export function serializeHotspotProjectState(hotspots: readonly unknown[]): string {
  return JSON.stringify(hotspots)
}

/** Legacy/omitted hotspot state means an intentionally empty project, not stale session data. */
export function normalizeRestoredHotspotProjectState(
  projectVersion: number,
  hotspots: unknown
): readonly unknown[] {
  return projectVersion >= 4 && Array.isArray(hotspots) ? hotspots : []
}

/** Persist hotspot state and mark only changes made after a baseline was established. */
export function persistHotspotProjectState(
  hotspots: readonly unknown[],
  previousSerialized: string | null,
  storage: Pick<Storage, 'setItem'> = localStorage,
  markDirty: (reason?: string) => void = markProjectDirty
): string {
  const serialized = serializeHotspotProjectState(hotspots)
  storage.setItem(HOTSPOTS_STORAGE_KEY, serialized)
  if (previousSerialized !== null && previousSerialized !== serialized) {
    markDirty('hotspots changed')
  }
  return serialized
}

export function announceHotspotProjectRestore(
  hotspots: readonly unknown[],
  target: Pick<Window, 'dispatchEvent'> = window
): void {
  target.dispatchEvent(new CustomEvent(HOTSPOTS_RESTORED_EVENT, {
    detail: { hotspots }
  }))
}
