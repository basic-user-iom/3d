import {
  PRODUCTION_READINESS,
  type ProductionReadiness
} from './productionReadiness'

export type ModelFormat =
  | 'gltf'
  | 'glb'
  | 'fbx'
  | 'obj'
  | 'stl'
  | 'ply'
  | 'splat-ply'
  | '3mf'
  | 'dae'
  | '3ds'
  | '3dm'
  | 'dxf'
  | 'dwg'
  | 'ifc'
  | 'zip'
  | 'splat'
  | 'ksplat'
  | 'unknown'

export type ModelSupportTier = 'production' | 'labs' | 'unavailable'

export interface ModelCapabilityDefinition {
  format: Exclude<ModelFormat, 'unknown' | 'splat-ply'>
  label: string
  extensions: readonly string[]
  mimeType: string
  supportTier: ModelSupportTier
  /** Short evidence/status text suitable for help and unavailable messages. */
  status: string
  /** ZIP main-file extensions implemented by zipLoader for this format. */
  zipMainExtensions?: readonly string[]
  zipSupportTier?: Exclude<ModelSupportTier, 'unavailable'>
}

export interface ModelCapability extends ModelCapabilityDefinition {
  selectable: boolean
  loaderEnabled: boolean
  zipMainEnabled: boolean
  unavailableReason?: string
}

export interface ModelCapabilityProjection {
  capabilities: readonly ModelCapability[]
  selectableCapabilities: readonly ModelCapability[]
  selectableModelExtensions: readonly string[]
  supportedModelFormatLabels: string
  supportedZipModelFormatLabels: string
  modelFilePickerAccept: Record<string, string[]>
  modelFileInputAccept: string
  importFilePickerAccept: Record<string, string[]>
  importFileInputAccept: string
}

export const ZIP_PRODUCTION_SUBSET_DESCRIPTION =
  'bounded ZIP archives with a GLB, self-contained glTF, OBJ (plus optional MTL/textures), or PLY main model'

const LABS_FIXTURE_STATUS =
  'Labs: loader is implemented, but this release has no controlled fixture acceptance evidence.'

/**
 * Canonical import contract. Detection, production/Labs gating, chooser filters,
 * drag/drop, ZIP discovery, loader guards, help text, and tests project from this
 * table so advertised support cannot drift from the release evidence.
 */
export const MODEL_CAPABILITY_MANIFEST: readonly ModelCapabilityDefinition[] = [
  {
    format: 'glb',
    label: 'GLB',
    extensions: ['glb'],
    mimeType: 'model/gltf-binary',
    supportTier: 'production',
    status: 'Production: accepted with the controlled warehouse GLB fixture.',
    zipMainExtensions: ['glb'],
    zipSupportTier: 'production'
  },
  {
    format: 'gltf',
    label: 'GLTF',
    extensions: ['gltf'],
    mimeType: 'model/gltf+json',
    supportTier: 'production',
    status: 'Production: synthetic acceptance covers self-contained glTF.',
    zipMainExtensions: ['gltf'],
    zipSupportTier: 'production'
  },
  {
    format: 'obj',
    label: 'OBJ',
    extensions: ['obj'],
    mimeType: 'text/plain',
    supportTier: 'production',
    status: 'Production: synthetic OBJ, MTL, and texture dependency coverage is passing.',
    zipMainExtensions: ['obj'],
    zipSupportTier: 'production'
  },
  {
    format: 'ply',
    label: 'PLY',
    extensions: ['ply'],
    mimeType: 'application/octet-stream',
    supportTier: 'production',
    status: 'Production: synthetic mesh and point-cloud PLY coverage is passing.',
    zipMainExtensions: ['ply'],
    zipSupportTier: 'production'
  },
  {
    format: 'zip',
    label: 'ZIP',
    extensions: ['zip'],
    mimeType: 'application/zip',
    supportTier: 'production',
    status: `Production: ${ZIP_PRODUCTION_SUBSET_DESCRIPTION}.`
  },
  {
    format: 'fbx',
    label: 'FBX',
    extensions: ['fbx'],
    mimeType: 'application/octet-stream',
    supportTier: 'labs',
    status: LABS_FIXTURE_STATUS,
    zipMainExtensions: ['fbx'],
    zipSupportTier: 'labs'
  },
  {
    format: 'stl',
    label: 'STL',
    extensions: ['stl'],
    mimeType: 'model/stl',
    supportTier: 'labs',
    status: LABS_FIXTURE_STATUS,
    zipMainExtensions: ['stl'],
    zipSupportTier: 'labs'
  },
  {
    format: '3mf',
    label: '3MF',
    extensions: ['3mf'],
    mimeType: 'model/3mf',
    supportTier: 'labs',
    status: LABS_FIXTURE_STATUS,
    zipMainExtensions: ['3mf'],
    zipSupportTier: 'labs'
  },
  {
    format: 'dae',
    label: 'DAE',
    extensions: ['dae', 'collada'],
    mimeType: 'model/vnd.collada+xml',
    supportTier: 'labs',
    status: LABS_FIXTURE_STATUS,
    zipMainExtensions: ['dae'],
    zipSupportTier: 'labs'
  },
  {
    format: '3ds',
    label: '3DS',
    extensions: ['3ds'],
    mimeType: 'application/octet-stream',
    supportTier: 'labs',
    status: 'Labs: the TDSLoader path exists, but no controlled 3DS fixture has passed acceptance.',
    zipMainExtensions: ['3ds'],
    zipSupportTier: 'labs'
  },
  {
    format: '3dm',
    label: '3DM',
    extensions: ['3dm'],
    mimeType: 'application/octet-stream',
    supportTier: 'labs',
    status: 'Labs: requires the external Rhino rhino3dm runtime until that runtime is vendored.'
  },
  {
    format: 'dxf',
    label: 'DXF',
    extensions: ['dxf'],
    mimeType: 'application/dxf',
    supportTier: 'labs',
    status: LABS_FIXTURE_STATUS
  },
  {
    format: 'ifc',
    label: 'IFC',
    extensions: ['ifc'],
    mimeType: 'application/ifc',
    supportTier: 'labs',
    status: 'Labs: the lazy IFC loader exists, but no controlled IFC fixture has passed acceptance.'
  },
  {
    format: 'splat',
    label: 'SPLAT',
    extensions: ['splat'],
    mimeType: 'application/octet-stream',
    supportTier: 'labs',
    status: LABS_FIXTURE_STATUS
  },
  {
    format: 'ksplat',
    label: 'KSPLAT',
    extensions: ['ksplat'],
    mimeType: 'application/octet-stream',
    supportTier: 'labs',
    status: LABS_FIXTURE_STATUS
  },
  {
    format: 'dwg',
    label: 'DWG',
    extensions: ['dwg'],
    mimeType: 'application/acad',
    supportTier: 'unavailable',
    status: 'Unavailable: DWG has no in-browser loader. Export the drawing as DXF or GLB first.'
  }
] as const

export const IMPORT_COMPANION_EXTENSIONS = [
  'jpg', 'jpeg', 'png', 'tga', 'bmp', 'webp', 'hdr', 'exr', 'ktx2', 'basis', 'bin', 'mtl'
] as const

const formatByExtension = new Map<string, ModelFormat>()
for (const capability of MODEL_CAPABILITY_MANIFEST) {
  for (const extension of capability.extensions) {
    formatByExtension.set(extension.toLowerCase(), capability.format)
  }
}

function tierEnabled(
  tier: ModelSupportTier,
  readiness: Pick<ProductionReadiness, 'labs'>
): boolean {
  return tier === 'production' || (tier === 'labs' && readiness.labs.enabled)
}

function createUnavailableReason(
  definition: ModelCapabilityDefinition,
  readiness: Pick<ProductionReadiness, 'labs'>
): string | undefined {
  if (definition.supportTier === 'production' || tierEnabled(definition.supportTier, readiness)) {
    return undefined
  }
  if (definition.supportTier === 'labs') {
    const detail = definition.status.replace(/^Labs:\s*/i, '')
    return `${definition.label} is available only in Labs. ${detail} Enable Labs in production with VITE_ENABLE_LABS=true.`
  }
  return definition.status
}

export function buildModelFilePickerAccept(
  capabilities: readonly ModelCapability[]
): Record<string, string[]> {
  const accept: Record<string, string[]> = {}
  for (const capability of capabilities) {
    if (!capability.selectable || !capability.loaderEnabled) continue
    const extensions = accept[capability.mimeType] ?? []
    for (const extension of capability.extensions) {
      const dotted = `.${extension}`
      if (!extensions.includes(dotted)) extensions.push(dotted)
    }
    accept[capability.mimeType] = extensions
  }
  return accept
}

function buildImportFilePickerAccept(
  modelFilePickerAccept: Record<string, string[]>
): Record<string, string[]> {
  return {
    ...modelFilePickerAccept,
    'image/jpeg': ['.jpg', '.jpeg'],
    'image/png': ['.png'],
    'image/webp': ['.webp'],
    'image/bmp': ['.bmp'],
    'image/vnd.ktx': ['.ktx2'],
    'image/vnd.radiance': ['.hdr'],
    'image/exr': ['.exr'],
    'text/plain': [
      ...(modelFilePickerAccept['text/plain'] ?? []),
      '.mtl'
    ]
  }
}

export function createModelCapabilityProjection(
  readiness: Pick<ProductionReadiness, 'labs'>
): ModelCapabilityProjection {
  const capabilities = MODEL_CAPABILITY_MANIFEST.map((definition): ModelCapability => {
    const loaderEnabled = tierEnabled(definition.supportTier, readiness)
    const zipMainEnabled = Boolean(
      definition.zipMainExtensions &&
      definition.zipSupportTier &&
      tierEnabled(definition.zipSupportTier, readiness)
    )
    return {
      ...definition,
      selectable: loaderEnabled,
      loaderEnabled,
      zipMainEnabled,
      unavailableReason: createUnavailableReason(definition, readiness)
    }
  })
  const selectableCapabilities = capabilities.filter(
    (capability) => capability.selectable && capability.loaderEnabled
  )
  const selectableModelExtensions = selectableCapabilities.flatMap(
    (capability) => [...capability.extensions]
  )
  const supportedModelFormatLabels = selectableCapabilities
    .map((capability) => capability.label)
    .join(', ')
  const supportedZipModelFormatLabels = capabilities
    .filter((capability) => capability.zipMainEnabled)
    .map((capability) => capability.label)
    .join(', ')
  const modelFilePickerAccept = buildModelFilePickerAccept(selectableCapabilities)
  const modelFileInputAccept = selectableModelExtensions
    .map((extension) => `.${extension}`)
    .join(',')
  const importFileInputAccept = [
    modelFileInputAccept,
    ...IMPORT_COMPANION_EXTENSIONS.map((extension) => `.${extension}`)
  ].filter(Boolean).join(',')

  return {
    capabilities,
    selectableCapabilities,
    selectableModelExtensions,
    supportedModelFormatLabels,
    supportedZipModelFormatLabels,
    modelFilePickerAccept,
    modelFileInputAccept,
    importFilePickerAccept: buildImportFilePickerAccept(modelFilePickerAccept),
    importFileInputAccept
  }
}

export const MODEL_CAPABILITY_PROJECTION = createModelCapabilityProjection(PRODUCTION_READINESS)
export const MODEL_CAPABILITIES = MODEL_CAPABILITY_PROJECTION.capabilities
export const SELECTABLE_MODEL_CAPABILITIES = MODEL_CAPABILITY_PROJECTION.selectableCapabilities
export const SELECTABLE_MODEL_EXTENSIONS = MODEL_CAPABILITY_PROJECTION.selectableModelExtensions
export const SUPPORTED_MODEL_FORMAT_LABELS = MODEL_CAPABILITY_PROJECTION.supportedModelFormatLabels
export const SUPPORTED_ZIP_MODEL_FORMAT_LABELS =
  MODEL_CAPABILITY_PROJECTION.supportedZipModelFormatLabels
export const MODEL_FILE_PICKER_ACCEPT = MODEL_CAPABILITY_PROJECTION.modelFilePickerAccept
export const MODEL_FILE_INPUT_ACCEPT = MODEL_CAPABILITY_PROJECTION.modelFileInputAccept
export const IMPORT_FILE_PICKER_ACCEPT = MODEL_CAPABILITY_PROJECTION.importFilePickerAccept
export const IMPORT_FILE_INPUT_ACCEPT = MODEL_CAPABILITY_PROJECTION.importFileInputAccept

export function getModelCapability(
  format: ModelFormat,
  capabilities: readonly ModelCapability[] = MODEL_CAPABILITIES
): ModelCapability | undefined {
  // Gaussian-splat PLY is a specialist splat path, not conventional PLY.
  const projectedFormat = format === 'splat-ply' ? 'splat' : format
  return capabilities.find((capability) => capability.format === projectedFormat)
}

export function assertModelFormatLoadable(
  format: ModelFormat,
  capabilities: readonly ModelCapability[] = MODEL_CAPABILITIES
): void {
  const capability = getModelCapability(format, capabilities)
  if (capability && !capability.loaderEnabled) {
    throw new Error(capability.unavailableReason || `${capability.label} is not supported`)
  }
}

export function modelFormatFromExtension(extension: string): ModelFormat {
  return formatByExtension.get(extension.toLowerCase().replace(/^\./, '')) ?? 'unknown'
}

export function isSelectableModelFileName(
  fileName: string,
  capabilities: readonly ModelCapability[] = MODEL_CAPABILITIES
): boolean {
  const extension = fileName.toLowerCase().split('.').pop() ?? ''
  const capability = getModelCapability(modelFormatFromExtension(extension), capabilities)
  return Boolean(capability?.selectable && capability.loaderEnabled)
}

export function isImportCompanionFileName(fileName: string): boolean {
  const extension = fileName.toLowerCase().split('.').pop() ?? ''
  return (IMPORT_COMPANION_EXTENSIONS as readonly string[]).includes(extension)
}

export function findZipMainModelPath(
  paths: readonly string[],
  capabilities: readonly ModelCapability[] = MODEL_CAPABILITIES
): string | null {
  const lowerPaths = paths.map((path) => path.toLowerCase())
  for (const capability of capabilities) {
    if (!capability.zipMainEnabled) continue
    for (const extension of capability.zipMainExtensions ?? []) {
      const index = lowerPaths.findIndex((path) => path.endsWith(`.${extension}`))
      if (index !== -1) return paths[index]
    }
  }
  return null
}
