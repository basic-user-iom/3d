export const WEB_EXPORT_USER_HIDDEN_FLAG = 'webExportUserHidden'

type ExportVisibilityObject = {
  visible: boolean
  userData?: Record<string, unknown>
}

type TraversableExportVisibilityObject = ExportVisibilityObject & {
  traverse: (callback: (object: ExportVisibilityObject) => void) => void
}

/** Record authored intent without changing renderer-owned visibility. */
export function markWebExportObjectVisibility(
  object: ExportVisibilityObject,
  visible: boolean
): void {
  object.userData ??= {}
  object.userData[WEB_EXPORT_USER_HIDDEN_FLAG] = !visible
}

/** Record an explicit Objects-panel choice so render self-healing cannot undo it. */
export function setWebExportObjectVisibility(
  object: ExportVisibilityObject,
  visible: boolean
): void {
  object.visible = visible
  markWebExportObjectVisibility(object, visible)
}

/** System visibility repair is allowed unless the user explicitly hid the object. */
export function canForceWebExportObjectVisible(object: ExportVisibilityObject): boolean {
  return object.userData?.[WEB_EXPORT_USER_HIDDEN_FLAG] !== true
}

/**
 * Add transient glTF extras for authored-hidden model nodes. An explicit marker
 * wins over Object3D.visible because hybrid/City ownership can hide the local
 * mesh while the authored object is still visible in Streets GL.
 */
export function stageWebExportVisibilityMetadata(
  roots: readonly TraversableExportVisibilityObject[]
): () => void {
  const snapshots: Array<{
    object: ExportVisibilityObject
    hadMarker: boolean
    marker: unknown
  }> = []
  const visited = new Set<ExportVisibilityObject>()

  for (const root of roots) {
    root.traverse((object) => {
      if (visited.has(object)) return
      visited.add(object)

      object.userData ??= {}
      const hadMarker = Object.prototype.hasOwnProperty.call(
        object.userData,
        WEB_EXPORT_USER_HIDDEN_FLAG
      )
      const marker = object.userData[WEB_EXPORT_USER_HIDDEN_FLAG]
      snapshots.push({ object, hadMarker, marker })

      const authoredHidden = typeof marker === 'boolean'
        ? marker
        : object.visible === false
      if (authoredHidden) {
        object.userData[WEB_EXPORT_USER_HIDDEN_FLAG] = true
      } else {
        delete object.userData[WEB_EXPORT_USER_HIDDEN_FLAG]
      }
    })
  }

  let restored = false
  return () => {
    if (restored) return
    restored = true
    for (const snapshot of snapshots) {
      snapshot.object.userData ??= {}
      if (snapshot.hadMarker) {
        snapshot.object.userData[WEB_EXPORT_USER_HIDDEN_FLAG] = snapshot.marker
      } else {
        delete snapshot.object.userData[WEB_EXPORT_USER_HIDDEN_FLAG]
      }
    }
  }
}

/** Equivalent dependency-free helpers embedded in the standalone viewer. */
export function generateWebExportVisibilityRuntimeJs(): string {
  return `
    const WEB_EXPORT_USER_HIDDEN_FLAG = ${JSON.stringify(WEB_EXPORT_USER_HIDDEN_FLAG)};

    function setWebExportObjectVisibility(object, visible) {
      if (!object) return;
      object.visible = visible;
      object.userData = object.userData || {};
      object.userData[WEB_EXPORT_USER_HIDDEN_FLAG] = !visible;
    }

    function canForceWebExportObjectVisible(object) {
      return !!object &&
        !(object.userData && object.userData[WEB_EXPORT_USER_HIDDEN_FLAG] === true);
    }
  `
}
