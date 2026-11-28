/** Camera views are optional export content, never a prerequisite for export. */
export function canIncludeWebExportCameraViews(
  cameraViews: readonly unknown[] | null | undefined
): boolean {
  return Array.isArray(cameraViews) && cameraViews.length > 0
}

export interface WebExportHdrResolution {
  includeHDR: boolean
  enabled: boolean
  groundProjectionEnabled: boolean
}

/** Keep every generated HDR flag aligned with the presence of real Radiance bytes. */
export function resolveWebExportHdrState(input: {
  requested: boolean
  hasRadianceSource: boolean
  editorEnabled: boolean
  editorGroundProjectionEnabled: boolean
}): WebExportHdrResolution {
  const includeHDR = input.requested && input.hasRadianceSource && input.editorEnabled
  return {
    includeHDR,
    enabled: includeHDR && input.editorEnabled,
    groundProjectionEnabled: includeHDR && input.editorGroundProjectionEnabled
  }
}
