import { readProjectFile } from './readProjectFile'
import { getModelSource, usesImportedImage } from './projectAssetSources'
import { assertZipArchiveBounds, ZIP_ARCHIVE_BOUNDS } from './zipArchiveBounds'
import * as THREE from 'three'
import JSZip from 'jszip'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import {
  cloneMenuLayout,
  cloneMenuRowBreaks,
  MENU_STORAGE_KEY,
  type MenuLayout,
  type MenuRowBreaks
} from '../config/toolbarMenu'
import { useAppStore, type ProjectObject } from '../store/useAppStore'
import { getSharedViewer } from '../viewer/useViewer'
import { loadModel } from '../viewer/loaders'
import {
  bumpViewerSessionGeneration,
  discardStaleLoadedModel,
  getViewerSessionGeneration
} from '../viewer/viewerLoadSession'
import { renderModeForStreetsGLOverlay } from './streetsGLSessionPersistence'
import {
  applyStreetsGLRegistryToScene,
  extractStreetsGLFieldsFromMesh,
  normalizeProjectObjectsForLoad,
  rebuildProjectObjectsFromSceneForLegacyLoad,
  serializeProjectObjectsForSave
} from '../viewer/streetsGLRegistryPersistence'
import {
  applySavedHierarchyInPlace,
  applySavedMaterialsInPlace,
  ensureInstanceId,
  shouldReuseImportedInstanceByFileName
} from './projectInstanceRestore'
import {
  collectProjectOwnedSceneRoots,
  commitSceneObjectSwap,
  discardStagedSceneRoots,
  disposeDetachedSceneRoots,
  ProjectScenePreservedError
} from './projectAtomicLoad'
import { replaceFileAtomically } from './atomicFileWrite'
import {
  JsonBoundsError,
  PROJECT_JSON_BOUNDS,
  parseJsonBounded,
  assertJsonStructureBounds
} from './safeJsonParse'
import {
  MODEL_FILE_INPUT_ACCEPT,
  MODEL_FILE_PICKER_ACCEPT
} from '../config/modelCapabilities'
import { markProjectSaved } from './projectDirtyState'
import {
  announceHotspotProjectRestore,
  HOTSPOTS_STORAGE_KEY,
  normalizeRestoredHotspotProjectState
} from './hotspotProjectState'
import {
  collectModelAttributions,
  formatModelAttributionNotice
} from './modelAttribution'

/**
 * Global File Registry - Tracks original File objects for project save/load
 * This allows us to embed actual file data in packaged projects
 * Based on best practices: maintain a registry of loaded files
 */
class FileRegistry {
  private modelFiles = new Map<string, File>() // fileName -> File
  private textureFiles = new Map<string, File>() // textureName -> File
  private hdrFiles = new Map<string, File>() // hdrName -> File
  private modelFileUrls = new Map<string, string>() // fileName -> restorable URL

  /**
   * Register a model file when it's loaded
   * Also registers by filename only (without path) for flexible lookup
   */
  registerModelFile(fileName: string, file: File, exact = false): void {
    // Register with full filename (may include path)
    this.modelFiles.set(fileName, file)
    if (exact) return
    
    // Also register with just the filename (without path) for flexible lookup
    const fileNameOnly = fileName.split('/').pop()?.split('\\').pop() || fileName
    if (fileNameOnly !== fileName) {
      // Only register separately if they're different
      this.modelFiles.set(fileNameOnly, file)
      console.log(`[FileRegistry] Registered model file: ${fileName} (also as ${fileNameOnly}) (${(file.size / 1024 / 1024).toFixed(2)} MB)`)
    } else {
    console.log(`[FileRegistry] Registered model file: ${fileName} (${(file.size / 1024 / 1024).toFixed(2)} MB)`)
    }
  }

  /**
   * Register a texture file
   */
  registerTextureFile(textureName: string, file: File): void {
    this.textureFiles.set(textureName, file)
  }

  /**
   * Register an HDR file
   */
  registerHdrFile(fileName: string, file: File): void {
    this.hdrFiles.set(fileName, file)
  }

  /**
   * Get a registered model file
   * Supports exact match and filename-only match (handles path variations)
   */
  getModelFile(fileName: string, exact = false): File | undefined {
    if (exact) return this.modelFiles.get(fileName)
    // First try exact match
    let file = this.modelFiles.get(fileName)
    if (file) return file
    
    // Try filename-only match (handles "path/file.glb" vs "file.glb")
    const fileNameOnly = fileName.split('/').pop()?.split('\\').pop() || fileName
    file = this.modelFiles.get(fileNameOnly)
    if (file) {
      console.log(`[FileRegistry] Found file by filename match: "${fileName}" -> "${fileNameOnly}"`)
      return file
    }
    
    // Try case-insensitive match
    const fileNameLower = fileName.toLowerCase()
    for (const [key, value] of this.modelFiles.entries()) {
      if (key.toLowerCase() === fileNameLower) {
        console.log(`[FileRegistry] Found file by case-insensitive match: "${fileName}" -> "${key}"`)
        return value
      }
    }
    
    // Try filename-only case-insensitive match
    const fileNameOnlyLower = fileNameOnly.toLowerCase()
    for (const [key, value] of this.modelFiles.entries()) {
      const keyOnly = key.split('/').pop()?.split('\\').pop() || key
      if (keyOnly.toLowerCase() === fileNameOnlyLower) {
        console.log(`[FileRegistry] Found file by filename case-insensitive match: "${fileName}" -> "${key}"`)
        return value
      }
    }
    
    return undefined
  }

  /**
   * Get all registered model files
   */
  getAllModelFiles(): Map<string, File> {
    return new Map(this.modelFiles)
  }

  /**
   * Get all registered texture files
   */
  getAllTextureFiles(): Map<string, File> {
    return new Map(this.textureFiles)
  }

  /**
   * Get all registered HDR files
   */
  getAllHdrFiles(): Map<string, File> {
    return new Map(this.hdrFiles)
  }

  registerModelFileUrl(fileName: string, url: string): void {
    this.modelFileUrls.set(fileName, url)
  }

  getModelFileUrl(fileName: string): string | undefined {
    return this.modelFileUrls.get(fileName)
  }

  captureState(): {
    modelFiles: Map<string, File>
    textureFiles: Map<string, File>
    hdrFiles: Map<string, File>
    modelFileUrls: Map<string, string>
  } {
    return {
      modelFiles: new Map(this.modelFiles),
      textureFiles: new Map(this.textureFiles),
      hdrFiles: new Map(this.hdrFiles),
      modelFileUrls: new Map(this.modelFileUrls)
    }
  }

  restoreState(state: ReturnType<FileRegistry['captureState']>): void {
    this.modelFiles = new Map(state.modelFiles)
    this.textureFiles = new Map(state.textureFiles)
    this.hdrFiles = new Map(state.hdrFiles)
    this.modelFileUrls = new Map(state.modelFileUrls)
  }

  /**
   * Clear all registered files
   */
  clear(): void {
    this.modelFiles.clear()
    this.textureFiles.clear()
    this.hdrFiles.clear()
    this.modelFileUrls.clear()
    console.log('[FileRegistry] Cleared all registered files')
  }

  /**
   * Remove a specific model file
   */
  unregisterModelFile(fileName: string): void {
    this.modelFiles.delete(fileName)
  }
}

// Global file registry instance
export const fileRegistry = new FileRegistry()

type HdrSerialized =
  | {
      type: 'url'
      url: string
    }
  | {
      type: 'embedded'
      name: string
      mimeType: string
      data: string
    }
  | null

export interface SavedMaterial {
  textureSettings?: Partial<Record<typeof textureSlots[number], ReturnType<typeof textureSettings>>>
  type: string
  color?: string
  emissive?: string
  emissiveIntensity?: number
  opacity?: number
  transparent?: boolean
  side?: 'Front' | 'Back' | 'Double'
  roughness?: number
  metalness?: number
  clearcoat?: number
  clearcoatRoughness?: number
  transmission?: number
  thickness?: number
  ior?: number
  specularIntensity?: number
  specularColor?: string
  sheen?: number
  sheenRoughness?: number
  sheenColor?: string
  wireframe?: boolean
  map?: string // Base64 encoded texture or URL
  normalMap?: string
  roughnessMap?: string
  metalnessMap?: string
  aoMap?: string
  emissiveMap?: string
  bumpMap?: string
  displacementMap?: string
  alphaMap?: string
  lightMap?: string
  clearcoatMap?: string
  clearcoatNormalMap?: string
  clearcoatRoughnessMap?: string
  sheenColorMap?: string
  sheenRoughnessMap?: string
  transmissionMap?: string
  thicknessMap?: string
  specularMap?: string
  specularIntensityMap?: string
  specularColorMap?: string
}

export interface SavedSceneObject {
  id: string
  name: string
  type: 'imported' | 'primitive' | 'polygon' | 'other'
  // Transform
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
  visible: boolean
  // For imported models
  fileName?: string
  fileUrl?: string
  fileData?: string // Base64 encoded file data
  /** DATA-1: Stable per-occurrence id (distinct from asset fileName). */
  assetId?: string
  instanceId?: string
  // For primitives
  primitiveType?: 'box' | 'sphere' | 'plane' | 'cone' | 'cylinder' | 'torus' | 'tetrahedron' | 'octahedron'
  primitiveSize?: { x: number; y: number; z: number }
  // For polygons
  polygonVertices?: Array<{ x: number; y: number; z: number }>
  polygonFillOpacity?: number
  // Materials - array for multi-material objects
  materials: SavedMaterial[]
  // User data
  userData?: Record<string, any>
  // Children (for groups)
  children?: SavedSceneObject[]
}

export interface SavedProject {
  version: number
  savedAt: string
  camera: {
    position: { x: number; y: number; z: number }
    target: { x: number; y: number; z: number }
  }
  menuLayout: MenuLayout
  menuRowBreaks?: MenuRowBreaks
  sceneObjects?: SavedSceneObject[] // New: All scene objects with materials and transformations
  store: {
    selections: {
      showGrid: boolean
      showAxes: boolean
      showBoundingBoxes: boolean
      showStats: boolean
      showShadowPlane: boolean
      shadowPlaneTransparent: boolean
      pivotMode: 'center' | 'bottom'
    }
    lighting: {
      ambientIntensity: number
      shadowsEnabled: boolean
      shadowIntensity: number
      shadowBias: number
      shadowOpacityEnabled: boolean
      shadowOpacity: number
      shadowColor: string
      directionalLights: ReturnType<typeof useAppStore.getState>['directionalLights']
      selectedLightId: string | null
      pathTracerLighting: ReturnType<typeof useAppStore.getState>['pathTracerLighting']
    }
    hdr: {
      enabled: boolean
      intensity: number
      rotationAzimuth: number
      rotationElevation: number
      backgroundVisible: boolean
      groundProjectionEnabled: boolean
      groundProjectionHeight: number
      groundProjectionRadius: number
      northOffset: number
      serialization: HdrSerialized
    }
    weather: {
      enableStandaloneWeather?: boolean
      weatherPreset: string
      cloudDensity: number
      cloudThickness: number
      cloudDetail: number
      cloudScale: number
      cloudStorminess: number
      cloudShadowStrength: number
      cloudColor: string
      fogDensity: number
      fogHeight: number
      fogColor: string
      rainIntensity: number
      snowIntensity: number
      windIntensity: number
      timeOfDay: number
      skyTurbidity: number
      skyAtmosphereDensity: number
      skyRayleigh?: number
      skyMieCoefficient?: number
      skyMieDirectionalG?: number
      skyExposure?: number
      dynamicSkyEnabled: boolean
      sunSize: number
      moonSize: number
      weatherQuality: 'low' | 'medium' | 'high' | 'ultra'
      rainParticleScale: number
      rainParticleSpeed: number
      rainCollisionEnabled: boolean
      snowParticleScale: number
      snowParticleSpeed: number
      snowCollisionEnabled: boolean
      windGustsEnabled: boolean
    }
    rendering: {
      textureAnisotropy: number
      pixelRatio: number
      maxPixelRatio: number
      useLogarithmicDepthBuffer: boolean
      useHighPerformanceGPU: boolean
      preferCPU: boolean
      vsyncEnabled?: boolean
      maxFPS?: number
      upscalingEnabled?: boolean
      upscalingQuality?: number
    }
    water?: {
      enabled: boolean
      level: number
      color: string
      opacity: number
      waveSpeed: number
      waveHeight: number
      reflectivity: number
      mode: 'plane' | 'marchingCubes' | 'ocean'
      marchingCubesResolution: number
      marchingCubesIsolation: number
      marchingCubesMetaballCount: number
      oceanDistortionScale: number
      oceanSize: number
    }
    pathTracer?: {
      active: boolean
      mode: 'gpu' | 'cpu'
      settings: ReturnType<typeof useAppStore.getState>['pathTracerSettings']
      lighting: ReturnType<typeof useAppStore.getState>['pathTracerLighting']
    }
    postProcessing?: {
      enabled: boolean
      bloomEnabled: boolean
      bloomStrength: number
      bloomRadius: number
      bloomThreshold: number
      lutEnabled: boolean
      lutIntensity: number
      anamorphicEnabled: boolean
      anamorphicIntensity: number
      anamorphicThreshold: number
      anamorphicScale: number
      anamorphicColor: string
      aoEnabled: boolean
      aoOutput: number
      aoRadius: number
      aoIntensity: number
      ssrEnabled: boolean
      ssrIntensity: number
      ssrJitter: number
      sssEnabled: boolean
      sssIntensity: number
      sssJitter: number
    }
    places?: ReturnType<typeof useAppStore.getState>['places']
    osmBuildings?: {
      enabled: boolean
      color: string
      opacity: number
      defaultHeight: number
      metersPerLevel: number
    }
    streetsGL?: {
      groundEnabled: boolean
      groundSize: number
      groundOpacity: number
      groundLat: number
      groundLon: number
      groundZoom: number
      groundLayerType: string
      iframeOverlay: boolean
      iframeInteractive: boolean
      showUI: boolean
      /** Packed Streets GL building feature ids hidden by the user */
      hiddenBuildingIds?: string[]
    }
    /**
     * Phase 2: object registry with Streets GL anchors / visibility / presence.
     * Restored before ResyncCoordinator re-adds into the iframe.
     */
    projectObjects?: ProjectObject[]
    /** Product / City / Hybrid — required so Streets GL iframe remounts after load */
    renderMode?: 'product' | 'city' | 'hybrid'
    cameraBounds?: {
      enabled: boolean
      mode: 'disc' | 'box'
      autoSync: boolean
      discRadius: number
      centerX: number
      centerZ: number
      min: { x: number; y: number; z: number }
      max: { x: number; y: number; z: number }
    }
    gridSize?: number
    selectedObjectId?: string | null // UUID of selected object
    cameraViews: ReturnType<typeof useAppStore.getState>['cameraViews']
    cameraViewThumbnails?: Record<string, string> // Map of viewId -> thumbnail data URL
    hotspots?: Array<{
      id: string
      name: string
      position: { x: number; y: number; z: number }
      targetObjectId?: string
      targetEndpointPosition?: { x: number; y: number; z: number }
      // When false, hotspot icon pin is hidden (only label/panel shown)
      showIcon?: boolean
      icon?: {
        type: 'default' | 'emoji' | 'custom' | 'custom-image' | 'symbol'
        value: string
      }
      panelState?: 'open' | 'closed'
      content: {
        type: 'text' | 'image' | 'youtube' | 'video' | 'interactive' | 'html'
        data: string
        formatting?: {
          fontFamily?: string
          fontSize?: number
          color?: string
          bold?: boolean
          italic?: boolean
          underline?: boolean
          align?: 'left' | 'center' | 'right' | 'justify'
          backgroundColor?: string
          padding?: number
        }
        popupSettings?: {
          width?: number
          height?: number
          maxWidth?: number
          maxHeight?: number
          backgroundColor?: string
          borderRadius?: number
          showOnClick?: boolean
        }
      }
      label?: {
        text: string
        visible: 'always' | 'hover' | 'click'
        fontSize?: number
        color?: string
        backgroundColor?: string
        borderWidth?: number
        borderColor?: string
        borderRadius?: number
        widthPixels?: number | null
        heightPixels?: number | null
        offsetX?: number
        offsetY?: number
        faceCamera?: boolean
      }
      faceCamera?: boolean
      frozenRotation?: { x: number; y: number; z: number; w: number }
      // Panel border styling
      panelBorder?: {
        width?: number
        color?: string
        borderRadius?: number
      }
      // Panel dimensions in pixels (null = auto)
      panelDimensions?: {
        widthPixels?: number | null
        heightPixels?: number | null
      }
      // Lock flag from editor
      locked?: boolean
    }>
    textureMergeMappings?: Map<string, string> // Map<textureNameToMerge, canonicalTextureName>
    modelFiles?: Array<{
      assetId?: string
      dependencyOf?: string
      archivePath?: string
      fileName: string
      fileUrl?: string
      fileData?: string // Base64 encoded file data
      requiresManualReload?: boolean // True if file was too large to embed and needs manual reload
      originalFileSize?: number // Original file size in bytes (for large files that weren't embedded)
    }>
  }
}

const arrayBufferToBase64 = (buffer: ArrayBuffer): string => {
  let binary = ''
  const bytes = new Uint8Array(buffer)
  const len = bytes.byteLength
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

/** Exact decoded byte count for padded or unpadded base64 text. */
export const getBase64DecodedByteLength = (base64: string): number => {
  const cleanBase64 = base64.trim().replace(/\s/g, '')
  if (cleanBase64.length === 0) return 0

  const padding = cleanBase64.endsWith('==')
    ? 2
    : cleanBase64.endsWith('=')
      ? 1
      : 0
  return Math.max(0, Math.floor((cleanBase64.length * 3) / 4) - padding)
}

const base64ToArrayBuffer = (base64: string): ArrayBuffer => {
  // Remove any whitespace and validate base64 format
  const cleanBase64 = base64.trim().replace(/\s/g, '')
  
  // Basic base64 validation (should only contain A-Z, a-z, 0-9, +, /, and =)
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleanBase64)) {
    throw new Error('Invalid base64 string format')
  }
  
  try {
    const binaryString = atob(cleanBase64)
  const len = binaryString.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }
  return bytes.buffer
  } catch (error) {
    throw new Error(`Failed to decode base64: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// Helper to yield to browser to prevent blocking
const yieldToBrowser = (): Promise<void> => {
  return new Promise(resolve => {
    // Use requestIdleCallback if available, otherwise setTimeout
    if (typeof requestIdleCallback !== 'undefined') {
      requestIdleCallback(() => resolve(), { timeout: 50 })
    } else {
      setTimeout(() => resolve(), 0)
    }
  })
}

const textureSlots = [
    'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap',
    'bumpMap', 'displacementMap', 'alphaMap', 'lightMap', 'clearcoatMap',
    'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap',
    'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'specularMap',
    'specularIntensityMap', 'specularColorMap'
  ] as const

function textureSettings(texture: THREE.Texture) {
  return {
    id: texture.uuid, flipY: texture.flipY, colorSpace: texture.colorSpace, channel: texture.channel,
    wrapS: texture.wrapS, wrapT: texture.wrapT, repeat: texture.repeat.toArray(),
    offset: texture.offset.toArray(), center: texture.center.toArray(), rotation: texture.rotation,
    magFilter: texture.magFilter, minFilter: texture.minFilter, anisotropy: texture.anisotropy,
    matrixAutoUpdate: texture.matrixAutoUpdate, matrix: texture.matrix.toArray()
  }
}

// Serialize material properties
const serializeMaterial = async (
  material: THREE.Material, 
  node: THREE.Object3D,
  materialIndex: number
): Promise<SavedMaterial> => {
  const saved: SavedMaterial = {
    type: material.type
  }

  if ('color' in material && material.color instanceof THREE.Color) {
    saved.color = '#' + material.color.getHexString()
  }
  if ('emissive' in material && material.emissive instanceof THREE.Color) {
    saved.emissive = '#' + material.emissive.getHexString()
    saved.emissiveIntensity = ('emissiveIntensity' in material) ? (material as any).emissiveIntensity : 0
  }
  if ('opacity' in material) {
    saved.opacity = material.opacity
  }
  if ('transparent' in material) {
    saved.transparent = material.transparent
  }
  if ('side' in material) {
    if (material.side === THREE.DoubleSide) saved.side = 'Double'
    else if (material.side === THREE.BackSide) saved.side = 'Back'
    else saved.side = 'Front'
  }
  if ('wireframe' in material && typeof (material as any).wireframe === 'boolean') {
    saved.wireframe = (material as any).wireframe
  }

  // PBR properties
  if (material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshPhysicalMaterial) {
    saved.roughness = material.roughness
    saved.metalness = material.metalness
  }

  // Physical material properties
  if (material instanceof THREE.MeshPhysicalMaterial) {
    saved.clearcoat = material.clearcoat
    saved.clearcoatRoughness = material.clearcoatRoughness
    saved.transmission = material.transmission
    saved.thickness = material.thickness
    saved.ior = material.ior
    saved.specularIntensity = material.specularIntensity
    if (material.specularColor instanceof THREE.Color) {
      saved.specularColor = '#' + material.specularColor.getHexString()
    }
    saved.sheen = material.sheen
    saved.sheenRoughness = material.sheenRoughness
    if (material.sheenColor instanceof THREE.Color) {
      saved.sheenColor = '#' + material.sheenColor.getHexString()
    }
  }

  saved.textureSettings = {}
  for (const slot of textureSlots) {
    const texture = (material as any)[slot] as THREE.Texture | undefined
    if (!texture?.isTexture) continue
    saved.textureSettings[slot] = textureSettings(texture)
    if (usesImportedImage(node, materialIndex, slot, texture)) {
      saved[slot] = 'source'
      continue
    }
    const image = texture.image as (HTMLImageElement & { data?: Uint8Array }) | undefined
    if (!image?.width || !image.height) throw new Error('Texture is not ready to save: ' + slot)
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not save texture: ' + slot)
    if (image.data instanceof Uint8Array && image.data.length === image.width * image.height * 4) {
      context.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0)
    } else {
      context.drawImage(image, 0, 0)
    }
    saved[slot] = canvas.toDataURL('image/png')
  }
  return saved
}

type SerializablePrimitiveType = NonNullable<SavedSceneObject['primitiveType']>

const SERIALIZABLE_PRIMITIVE_TYPES = new Set<SerializablePrimitiveType>([
  'box',
  'sphere',
  'plane',
  'cone',
  'cylinder',
  'torus',
  'tetrahedron',
  'octahedron'
])

const normalizePrimitiveType = (value: unknown): SerializablePrimitiveType | null => {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase() as SerializablePrimitiveType
  return SERIALIZABLE_PRIMITIVE_TYPES.has(normalized) ? normalized : null
}

/**
 * Primitive names were the original persistence discriminator. Newer objects also carry
 * userData.isPrimitive/primitiveType, which keeps renamed authored primitives restorable.
 */
const getSerializablePrimitiveType = (obj: THREE.Object3D): SerializablePrimitiveType | null => {
  if (!(obj instanceof THREE.Mesh) || !obj.geometry) return null

  if (obj.userData.isPrimitive === true) {
    const explicitType = normalizePrimitiveType(obj.userData.primitiveType)
    if (explicitType) return explicitType
  }

  const nameMatch = obj.name.match(
    /^(Box|Sphere|Plane|Cone|Cylinder|Torus|Tetrahedron|Octahedron)(?:\s|$)/i
  )
  return normalizePrimitiveType(nameMatch?.[1])
}

type SavedPolygonVertex = NonNullable<SavedSceneObject['polygonVertices']>[number]

const toSavedPolygonVertex = (value: unknown): SavedPolygonVertex | null => {
  if (!value || typeof value !== 'object') return null
  const candidate = value as { x?: unknown; y?: unknown; z?: unknown }
  if (
    typeof candidate.x !== 'number' ||
    typeof candidate.y !== 'number' ||
    typeof candidate.z !== 'number' ||
    !Number.isFinite(candidate.x) ||
    !Number.isFinite(candidate.y) ||
    !Number.isFinite(candidate.z)
  ) {
    return null
  }
  return { x: candidate.x, y: candidate.y, z: candidate.z }
}

const getPolygonFillMesh = (obj: THREE.Object3D): THREE.Mesh | null => {
  let firstMesh: THREE.Mesh | null = null
  let namedFillMesh: THREE.Mesh | null = null
  obj.traverse((candidate) => {
    if (!(candidate instanceof THREE.Mesh)) return
    firstMesh ||= candidate
    if (!namedFillMesh && candidate.name === 'Polygon Fill') {
      namedFillMesh = candidate
    }
  })
  return namedFillMesh || firstMesh
}

/**
 * PolygonDrawingPanel historically did not copy its authored points to userData.vertices.
 * Recover them from the fill mesh so those real user objects are not discarded by the
 * typed top-level filter. Returned coordinates are local to the polygon root, matching
 * restoreSceneObject's transform handling.
 */
const getSerializablePolygonVertices = (
  obj: THREE.Object3D
): SavedSceneObject['polygonVertices'] | null => {
  if (obj.userData.isPolygon !== true) return null

  if (Array.isArray(obj.userData.vertices)) {
    const vertices = obj.userData.vertices
      .map(toSavedPolygonVertex)
      .filter((vertex): vertex is SavedPolygonVertex => vertex !== null)
    if (vertices.length >= 3) return vertices
  }

  const fillMesh = getPolygonFillMesh(obj)
  const position = fillMesh?.geometry?.getAttribute('position')
  if (!fillMesh || !position || position.itemSize < 3 || position.count < 3) return null

  obj.updateWorldMatrix(true, false)
  fillMesh.updateWorldMatrix(true, false)
  const vertices: SavedPolygonVertex[] = []
  for (let index = 0; index < position.count; index++) {
    const vertex = new THREE.Vector3(position.getX(index), position.getY(index), position.getZ(index))
    fillMesh.localToWorld(vertex)
    obj.worldToLocal(vertex)
    const savedVertex = toSavedPolygonVertex(vertex)
    if (savedVertex) vertices.push(savedVertex)
  }

  return vertices.length >= 3 ? vertices : null
}

type SerializableRootKind = 'imported' | 'primitive' | 'polygon'

const isPivotWrappedAuthoredRoot = (
  obj: THREE.Object3D,
  scene: THREE.Scene
): boolean => Boolean(
  obj.parent?.userData.isPivotWrapper && obj.parent.parent === scene
)

const getPivotWrappedAuthoredRoot = (wrapper: THREE.Object3D): THREE.Object3D | null => {
  if (!wrapper.userData.isPivotWrapper) return null

  const originalModel = wrapper.userData.originalModel
  if (originalModel instanceof THREE.Object3D && originalModel.parent === wrapper) {
    return originalModel
  }

  return wrapper.children.find((child) => Boolean(
    child.userData.fileName ||
    child.userData.isModel ||
    child.userData.isImportedModel ||
    child.userData.isPrimitive ||
    child.userData.isPolygon
  )) ?? null
}

/** Resolve editor-only top-level pivot wrappers to their authored object without reparenting. */
const collectAuthoredSceneRoots = (scene: THREE.Scene): THREE.Object3D[] => {
  const roots: THREE.Object3D[] = []
  const seen = new Set<THREE.Object3D>()

  for (const child of scene.children) {
    const authoredRoot = child.userData.isPivotWrapper
      ? getPivotWrappedAuthoredRoot(child)
      : child
    if (authoredRoot && !seen.has(authoredRoot)) {
      seen.add(authoredRoot)
      roots.push(authoredRoot)
    }
  }

  return roots
}

const getSerializableTransform = (
  obj: THREE.Object3D,
  scene: THREE.Scene,
  isTopLevel: boolean
): {
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
} => {
  if (!isTopLevel || !isPivotWrappedAuthoredRoot(obj, scene)) {
    return {
      position: { x: obj.position.x, y: obj.position.y, z: obj.position.z },
      rotation: { x: obj.rotation.x, y: obj.rotation.y, z: obj.rotation.z },
      scale: { x: obj.scale.x, y: obj.scale.y, z: obj.scale.z }
    }
  }

  obj.updateWorldMatrix(true, false)
  const position = new THREE.Vector3()
  const quaternion = new THREE.Quaternion()
  const scale = new THREE.Vector3()
  obj.matrixWorld.decompose(position, quaternion, scale)
  const rotation = new THREE.Euler().setFromQuaternion(quaternion, obj.rotation.order)
  return {
    position: { x: position.x, y: position.y, z: position.z },
    rotation: { x: rotation.x, y: rotation.y, z: rotation.z },
    scale: { x: scale.x, y: scale.y, z: scale.z }
  }
}

const cloneAuthoredRootForExport = (
  obj: THREE.Object3D,
  scene: THREE.Scene
): THREE.Object3D => {
  const clone = obj.clone(true)
  if (isPivotWrappedAuthoredRoot(obj, scene)) {
    obj.updateWorldMatrix(true, false)
    obj.matrixWorld.decompose(clone.position, clone.quaternion, clone.scale)
    clone.updateMatrix()
  }
  return clone
}

/**
 * A top-level project entry is written only when the matching restore branch has all of
 * the data it requires. Generic scene nodes are runtime/rendering infrastructure unless
 * and until they gain an explicit, lossless schema.
 */
const getSerializableRootKind = (
  obj: THREE.Object3D,
  scene: THREE.Scene,
  primitiveType: SerializablePrimitiveType | null,
  polygonVertices: SavedSceneObject['polygonVertices'] | null
): SerializableRootKind | null => {
  if (obj.parent !== scene && !isPivotWrappedAuthoredRoot(obj, scene)) return null
  if (typeof obj.userData.fileName === 'string' && obj.userData.fileName.trim() !== '') {
    return 'imported'
  }
  if (primitiveType) return 'primitive'
  if (polygonVertices && polygonVertices.length >= 3) return 'polygon'
  return null
}

// Serialize a scene object recursively
const serializeSceneObject = async (obj: THREE.Object3D, scene: THREE.Scene, isTopLevel: boolean = false): Promise<SavedSceneObject | null> => {
  // Skip helper objects, lights, cameras, and internal groups
  if (
    obj instanceof THREE.Light ||
    obj instanceof THREE.Camera ||
    obj.type === 'GridHelper' ||
    obj.type === 'AxesHelper' ||
    obj.type === 'TransformControls' ||
    obj.userData.isStartingObjectsGroup ||
    obj.userData.isNativeObjectsGroup ||
    obj.userData.isPivotWrapper
  ) {
    return null
  }

  const primitiveType = getSerializablePrimitiveType(obj)
  const polygonVertices = getSerializablePolygonVertices(obj)
  const rootKind = isTopLevel
    ? getSerializableRootKind(obj, scene, primitiveType, polygonVertices)
    : null

  // P0 persistence truthfulness: do not serialize arbitrary top-level renderer state as
  // generic project content. The old material/child heuristic captured TransformControls,
  // shadow helpers and effect meshes, then restoreSceneObject could only create empty groups.
  if (isTopLevel && !rootKind) {
    console.debug(
      `[ProjectPersistence] Skipping non-restorable scene root: "${obj.name || 'unnamed'}" (${obj.type})`
    )
    return null
  }

  const transform = getSerializableTransform(obj, scene, isTopLevel)
  const saved: SavedSceneObject = {
    id: obj.uuid,
    name: obj.name || 'Unnamed Object',
    type: 'other',
    position: transform.position,
    rotation: transform.rotation,
    scale: transform.scale,
    visible: obj.visible,
    materials: [],
    userData: {}
  }

  // CRITICAL: Only treat as "imported model" if:
  // 1. It's a top-level object (direct child of scene) AND
  // 2. It has a fileName
  // This prevents child objects inside models from being saved as separate models
  const isDirectChildOfScene = obj.parent === scene || isPivotWrappedAuthoredRoot(obj, scene)
  const hasFileName = typeof obj.userData.fileName === 'string' && obj.userData.fileName.trim() !== ''
  
  // Only mark as "imported" model if it's a top-level object with a fileName
  // Child objects should never be saved as models, even if they have the isModel flag
  if (hasFileName && isDirectChildOfScene && (!isTopLevel || rootKind === 'imported')) {
    saved.userData!.fileName = obj.userData.fileName
    saved.userData!.isModel = obj.userData.isModel
    saved.userData!.isImportedModel = obj.userData.isImportedModel
    
      saved.type = 'imported'
      saved.fileName = obj.userData.fileName
    // DATA-1: Persist a per-occurrence instance id so identical fileNames stay distinct.
    const instanceId = ensureInstanceId(obj.userData, obj.uuid)
    saved.assetId = obj.userData.projectAssetId || instanceId
    saved.instanceId = instanceId
    saved.userData!.instanceId = instanceId
    // Also save fileUrl if available (for loading referenced files)
    if (obj.userData.fileUrl) {
      saved.fileUrl = obj.userData.fileUrl
    }
  }

  // Phase 2: persist Streets GL registry fields on scene objects (belt-and-suspenders
  // with store.projectObjects). Includes projectObjectId + Mercator anchors + channel.
  if (isDirectChildOfScene && (obj.userData.isModel || obj.userData.isImportedModel || obj.userData.isPrimitive)) {
    const streetsFields = extractStreetsGLFieldsFromMesh(obj)
    if (Object.keys(streetsFields).length > 0) {
      saved.userData = { ...(saved.userData || {}), ...streetsFields }
    }
  }
  
  // Check for primitives (only if not already marked as imported)
  if (saved.type === 'other' && primitiveType) {
    saved.type = 'primitive'
    saved.primitiveType = primitiveType
    if (obj instanceof THREE.Mesh && obj.geometry) {
      const box = new THREE.Box3().setFromObject(obj)
      saved.primitiveSize = {
        x: box.max.x - box.min.x,
        y: box.max.y - box.min.y,
        z: box.max.z - box.min.z
      }
    }
  } else if (polygonVertices) {
    saved.type = 'polygon'
    saved.polygonVertices = polygonVertices
    if (obj.userData.fillOpacity !== undefined) {
      saved.polygonFillOpacity = obj.userData.fillOpacity
    }
  }

  // Serialize materials
  // CRITICAL: Pass textureFilesInModelFiles to skip embedding textures that are already saved
  const materialOwner = obj instanceof THREE.Mesh
    ? obj
    : saved.type === 'polygon'
      ? getPolygonFillMesh(obj)
      : null
  if (materialOwner?.material) {
    const materials = Array.isArray(materialOwner.material)
      ? materialOwner.material
      : [materialOwner.material]
    for (const [index, mat] of materials.entries()) {
      const serialized = await serializeMaterial(mat, materialOwner, index)
      saved.materials.push(serialized)
    }
  }

  // Imported descendants are state overlays for the freshly loaded asset hierarchy, so
  // they are meaningful even though their saved type is usually "other". Primitive and
  // polygon children are renderer representations/helpers; both root types are rebuilt
  // directly and must not acquire empty Group placeholders during restore.
  if (obj.children.length > 0 && (!isTopLevel || saved.type === 'imported')) {
    saved.children = []
    for (const child of obj.children) {
      const childSaved = await serializeSceneObject(child, scene, false)
      if (childSaved) {
        saved.children.push(childSaved)
      }
    }
  }

  return saved
}

// Serialize all scene objects with periodic yields to prevent blocking
const serializeSceneObjects = async (
  scene: THREE.Scene
): Promise<SavedSceneObject[]> => {
  const objects: SavedSceneObject[] = []
  const children = collectAuthoredSceneRoots(scene)
  let processed = 0
  
  console.log(`[ProjectPersistence] Serializing ${children.length} scene object(s)...`)
  
  for (const child of children) {
    // Top-level objects are direct children of the scene
    // Log models being serialized for debugging
    if (child.userData.isModel || child.userData.isImportedModel) {
      console.log(`[ProjectPersistence] Serializing model: "${child.name}" (fileName: ${child.userData.fileName || 'none'}, isAutoLoaded: ${child.userData.isAutoLoaded || false})`)
    } else if (!child.userData.isStartingObjectsGroup && !child.userData.isNativeObjectsGroup && !(child instanceof THREE.Light) && !(child instanceof THREE.Camera)) {
      // Log other objects that might become "Unnamed Object" entries
      const childCount = child.children.length
      const isMesh = child instanceof THREE.Mesh
      const hasGeometry = isMesh && (child as THREE.Mesh).geometry !== undefined
      console.log(`[ProjectPersistence] Serializing object: "${child.name || 'unnamed'}" (type: ${child.type}, children: ${childCount}, isMesh: ${isMesh}, hasGeometry: ${hasGeometry})`)
    }
    
    const saved = await serializeSceneObject(child, scene, true)
    if (saved) {
      objects.push(saved)
      if (saved.type === 'imported') {
        console.log(`[ProjectPersistence] ✅ Serialized imported model: "${saved.name}" (${saved.fileName})`)
      }
    } else if (child.userData.isModel || child.userData.isImportedModel) {
      console.warn(`[ProjectPersistence] ⚠️ Model "${child.name}" (${child.userData.fileName || 'no fileName'}) was skipped during serialization`)
    }
    
    processed++
    // Yield to browser every 5 objects to prevent blocking
    if (processed % 5 === 0) {
      await yieldToBrowser()
      console.log(`[ProjectPersistence] Progress: ${processed}/${children.length} objects serialized`)
    }
  }
  
  console.log(`[ProjectPersistence] ✅ Serialized ${objects.length} scene object(s)`)
  return objects
}

/** Test helper: serialize top-level scene objects without requiring a full viewer snapshot. */
export async function serializeSceneObjectsForTests(
  scene: THREE.Scene
): Promise<SavedSceneObject[]> {
  return serializeSceneObjects(scene)
}

export async function createProjectSnapshot(onProgress?: (progress: number, message: string) => void, attachments?: Map<string, File>): Promise<SavedProject> {
  const store = useAppStore.getState()
  const viewer = getSharedViewer()
  if (!viewer) {
    throw new Error('Viewer not ready; please wait until the scene finishes loading.')
  }

  const cameraState = viewer.getCameraState()
  let hdrSerialization: HdrSerialized = null

  if (store.hdrFile) {
    const buffer = await store.hdrFile.arrayBuffer()
    hdrSerialization = {
      type: 'embedded',
      name: store.hdrFile.name,
      mimeType: store.hdrFile.type || 'application/octet-stream',
      data: arrayBufferToBase64(buffer)
    }
  } else if (store.hdrUrl && !store.hdrUrl.startsWith('blob:')) {
    hdrSerialization = {
      type: 'url',
      url: store.hdrUrl
    }
  }

  onProgress?.(5, 'Collecting scene objects...')
  
  // Serialize all scene objects before collecting the remaining project state.
  const sceneObjects = await serializeSceneObjects(viewer.scene)
  onProgress?.(10, 'Scene objects collected')

  // Load hotspots from localStorage
  let hotspots: SavedProject['store']['hotspots'] = []
  try {
    const hotspotsStorage = localStorage.getItem(HOTSPOTS_STORAGE_KEY)
    if (hotspotsStorage) {
      const parsed = JSON.parse(hotspotsStorage)
      if (Array.isArray(parsed)) {
        hotspots = parsed
        console.log(`[ProjectPersistence] Saving ${hotspots.length} hotspot(s)`)
      }
    }
  } catch (e) {
    console.warn('[ProjectPersistence] Failed to load hotspots from storage:', e)
  }

  onProgress?.(15, 'Collecting model files...')

  // Collect model files from scene objects - IMPROVED: Include file data if available
  // CRITICAL: Only process top-level models (direct children of scene) to match serialization logic
  const modelFiles: SavedProject['store']['modelFiles'] = []
  let embeddedBytes = 0
  async function appendFile(fileName: string, file: File, identity: { assetId?: string; dependencyOf?: string }) {
    const entry = { fileName, ...identity }
    if (attachments) {
      if (file.size > ZIP_ARCHIVE_BOUNDS.maxEntryUncompressedBytes) {
        throw new Error('Project ZIP supports files up to 256 MiB each: ' + fileName)
      }
      const archivePath = 'assets/' + attachments.size
      attachments.set(archivePath, file)
      modelFiles.push({ ...entry, archivePath })
    } else {
      embeddedBytes += file.size
      if (file.size >= 50 * 1024 * 1024 || embeddedBytes > PROJECT_JSON_BOUNDS.maxEmbeddedBase64Bytes) {
        throw new Error('Project was not saved. JSON supports files under 50 MiB and up to 100 MiB of source data. Choose Save Packaged Project (ZIP).')
      }
      modelFiles.push({ ...entry, fileData: arrayBufferToBase64(await file.arrayBuffer()) })
    }
  }

  for (const root of collectAuthoredSceneRoots(viewer.scene)) {
    const record = sceneObjects.find(object => object.type === 'imported' && object.id === root.uuid)
    if (!record?.fileName || !record.assetId) continue
    const source = getModelSource(root)
    const original = source?.file ?? fileRegistry.getModelFile(record.fileName)
    if (!original) throw new Error('Project was not saved because the source file is unavailable: ' + record.fileName)
    await appendFile(record.fileName, original, { assetId: record.assetId })
    const dependencies = new Map<string, File>()
    if (record.fileName.toLowerCase().endsWith('.gltf')) {
      const gltf = JSON.parse(await original.text())
      for (const item of [...(gltf.buffers ?? []), ...(gltf.images ?? [])]) {
        const uri = item.uri
        if (typeof uri !== 'string' || uri.startsWith('data:') || dependencies.has(uri)) continue
        const name = uri.split('/').pop() || uri
        const inputs = source?.companions
        let file = inputs?.get(uri) ?? inputs?.get(decodeURI(uri)) ?? inputs?.get(name)
        if (!file && !source && !record.fileUrl) file = fileRegistry.getModelFile(uri)
        if (!file && record.fileUrl) {
          const base = new URL(record.fileUrl, window.location.href)
          const response = await fetch(new URL(uri, base))
          if (response.ok) file = new File([await response.blob()], name)
        }
        if (!file) throw new Error('Project was not saved because a required file is unavailable: ' + uri)
        dependencies.set(uri, file)
      }
    } else if (source?.companions) {
      for (const [name, file] of source.companions) dependencies.set(name, file)
    }
    for (const [path, file] of dependencies) {
      await appendFile(path, file, { dependencyOf: record.assetId })
    }
  }

  return {
    version: 7, // Scoped model sources and texture sampling state.
    savedAt: new Date().toISOString(),
    camera: {
      position: { x: cameraState.position.x, y: cameraState.position.y, z: cameraState.position.z },
      target: { x: cameraState.target.x, y: cameraState.target.y, z: cameraState.target.z }
    },
    menuLayout: cloneMenuLayout(store.menuLayout),
    menuRowBreaks: cloneMenuRowBreaks(store.menuRowBreaks),
    sceneObjects, // Include all scene objects with materials and transformations
    store: {
      selections: {
        showGrid: store.showGrid,
        showAxes: store.showAxes,
        showBoundingBoxes: store.showBoundingBoxes,
        showStats: store.showStats,
        showShadowPlane: store.showShadowPlane,
        shadowPlaneTransparent: store.shadowPlaneTransparent,
        pivotMode: store.pivotMode
      },
      lighting: {
        ambientIntensity: store.ambientIntensity,
        shadowsEnabled: store.shadowsEnabled,
        shadowIntensity: store.shadowIntensity,
        shadowBias: store.shadowBias,
        shadowOpacityEnabled: store.shadowOpacityEnabled,
        shadowOpacity: store.shadowOpacity,
        shadowColor: store.shadowColor,
        directionalLights: store.directionalLights.map((light) => ({ ...light })),
        selectedLightId: store.selectedLightId,
        pathTracerLighting: { ...store.pathTracerLighting }
      },
      hdr: {
        enabled: store.hdrEnabled,
        intensity: store.hdrIntensity,
        rotationAzimuth: store.hdrRotationAzimuth,
        rotationElevation: store.hdrRotationElevation,
        backgroundVisible: store.hdrBackgroundVisible,
        groundProjectionEnabled: store.hdrGroundProjectionEnabled,
        groundProjectionHeight: store.hdrGroundProjectionHeight,
        groundProjectionRadius: store.hdrGroundProjectionRadius,
        northOffset: store.northOffset,
        serialization: hdrSerialization
      },
      weather: {
        enableStandaloneWeather: store.enableStandaloneWeather,
        weatherPreset: store.weatherPreset,
        cloudDensity: store.cloudDensity,
        cloudThickness: store.cloudThickness,
        cloudDetail: store.cloudDetail,
        cloudScale: store.cloudScale,
        cloudStorminess: store.cloudStorminess,
        cloudShadowStrength: store.cloudShadowStrength,
        cloudColor: store.cloudColor,
        fogDensity: store.fogDensity,
        fogHeight: store.fogHeight,
        fogColor: store.fogColor,
        rainIntensity: store.rainIntensity,
        snowIntensity: store.snowIntensity,
        windIntensity: store.windIntensity,
        timeOfDay: store.timeOfDay,
        skyTurbidity: store.skyTurbidity,
        skyAtmosphereDensity: store.skyAtmosphereDensity,
        skyRayleigh: store.skyRayleigh,
        skyMieCoefficient: store.skyMieCoefficient,
        skyMieDirectionalG: store.skyMieDirectionalG,
        skyExposure: store.skyExposure,
        dynamicSkyEnabled: store.dynamicSkyEnabled,
        sunSize: store.sunSize,
        moonSize: store.moonSize,
        weatherQuality: store.weatherQuality,
        rainParticleScale: store.rainParticleScale,
        rainParticleSpeed: store.rainParticleSpeed,
        rainCollisionEnabled: store.rainCollisionEnabled,
        snowParticleScale: store.snowParticleScale,
        snowParticleSpeed: store.snowParticleSpeed,
        snowCollisionEnabled: store.snowCollisionEnabled,
        windGustsEnabled: store.windGustsEnabled
      },
      rendering: {
        textureAnisotropy: store.textureAnisotropy,
        pixelRatio: store.pixelRatio,
        maxPixelRatio: store.maxPixelRatio,
        useLogarithmicDepthBuffer: store.useLogarithmicDepthBuffer,
        useHighPerformanceGPU: store.useHighPerformanceGPU,
        preferCPU: store.preferCPU,
        vsyncEnabled: store.vsyncEnabled,
        maxFPS: store.maxFPS,
        upscalingEnabled: store.upscalingEnabled,
        upscalingQuality: store.upscalingQuality
      },
      water: {
        enabled: store.waterEnabled,
        level: store.waterLevel,
        color: store.waterColor,
        opacity: store.waterOpacity,
        waveSpeed: store.waveSpeed,
        waveHeight: store.waveHeight,
        reflectivity: store.waterReflectivity,
        mode: store.waterMode,
        marchingCubesResolution: store.marchingCubesResolution,
        marchingCubesIsolation: store.marchingCubesIsolation,
        marchingCubesMetaballCount: store.marchingCubesMetaballCount,
        oceanDistortionScale: store.oceanDistortionScale,
        oceanSize: store.oceanSize
      },
      pathTracer: {
        active: store.pathTracerActive,
        mode: store.pathTracerMode,
        settings: { ...store.pathTracerSettings },
        lighting: { ...store.pathTracerLighting }
      },
      postProcessing: {
        enabled: store.postProcessingEnabled,
        bloomEnabled: store.bloomEnabled,
        bloomStrength: store.bloomStrength,
        bloomRadius: store.bloomRadius,
        bloomThreshold: store.bloomThreshold,
        lutEnabled: store.lutEnabled,
        lutIntensity: store.lutIntensity,
        anamorphicEnabled: store.anamorphicEnabled,
        anamorphicIntensity: store.anamorphicIntensity,
        anamorphicThreshold: store.anamorphicThreshold,
        anamorphicScale: store.anamorphicScale,
        anamorphicColor: store.anamorphicColor,
        aoEnabled: (store as any).aoEnabled ?? false,
        aoOutput: (store as any).aoOutput ?? 0,
        aoRadius: (store as any).aoRadius,
        aoIntensity: (store as any).aoIntensity ?? 1,
        ssrEnabled: store.ssrEnabled,
        ssrIntensity: store.ssrIntensity,
        ssrJitter: (store as any).ssrJitter,
        sssEnabled: store.sssEnabled,
        sssIntensity: store.sssIntensity,
        sssJitter: (store as any).sssJitter
      },
      places: store.places.map((place) => ({ ...place })),
      osmBuildings: {
        enabled: store.osmBuildingsEnabled,
        color: store.osmBuildingsColor,
        opacity: store.osmBuildingsOpacity,
        defaultHeight: store.osmBuildingsDefaultHeight,
        metersPerLevel: store.osmBuildingsMetersPerLevel
      },
      streetsGL: {
        groundEnabled: store.streetsGLGroundEnabled,
        groundSize: store.streetsGLGroundSize,
        groundOpacity: store.streetsGLGroundOpacity,
        groundLat: store.streetsGLGroundLat,
        groundLon: store.streetsGLGroundLon,
        groundZoom: store.streetsGLGroundZoom,
        groundLayerType: store.streetsGLGroundLayerType,
        iframeOverlay: store.streetsGLIframeOverlay,
        iframeInteractive: store.streetsGLIframeInteractive,
        showUI: store.streetsGLShowUI,
        hiddenBuildingIds: [...store.streetsGLHiddenBuildingIds]
      },
      // Phase 2: registry anchors / streetsGLVisible / presence for reload re-add
      projectObjects: serializeProjectObjectsForSave(store.projectObjects),
      renderMode: store.renderMode,
      cameraBounds: {
        enabled: store.cameraBoundsEnabled,
        mode: store.cameraBoundsMode,
        autoSync: store.cameraBoundsAutoSync,
        discRadius: store.cameraBoundsDiscRadius,
        centerX: store.cameraBoundsCenterX,
        centerZ: store.cameraBoundsCenterZ,
        min: { ...store.cameraBoundsMin },
        max: { ...store.cameraBoundsMax }
      },
      gridSize: store.gridSize,
      selectedObjectId: store.selectedObject?.uuid || null,
      cameraViews: store.cameraViews.map((view) => ({ ...view })),
      cameraViewThumbnails: store.cameraViewThumbnails.size > 0 
        ? Object.fromEntries(store.cameraViewThumbnails) 
        : undefined,
      hotspots: hotspots,
      modelFiles: modelFiles.length > 0 ? modelFiles : undefined
    }
  }
}

/**
 * Save project snapshot with folder selection
 * Uses File System Access API if available, falls back to download
 */
export async function downloadProjectSnapshot(
  chooseFolder: boolean = false,
  onProgress?: (progress: number, message: string) => void
): Promise<boolean> {
  try {
    console.log(`[ProjectPersistence] Starting project save...`)
    const snapshot = await createProjectSnapshot(onProgress)
    console.log(`[ProjectPersistence] Project snapshot created successfully`)
    
  assertJsonStructureBounds(snapshot)
  const json = JSON.stringify(snapshot, null, 2)
  const blob = new Blob([json], { type: 'application/json' })
  if (blob.size > PROJECT_JSON_BOUNDS.maxJsonBytes) throw new Error('JSON exceeds 250 MiB. Choose Save Packaged Project (ZIP).')
    const blobSizeMB = (blob.size / 1024 / 1024).toFixed(2)
    console.log(`[ProjectPersistence] Project JSON size: ${blobSizeMB} MB`)
    
  const timestamp = new Date(snapshot.savedAt).toISOString().replace(/[:.]/g, '-')
  const fileName = `viewer-project-${timestamp}.json`

  // Use File System Access API if available and user wants to choose folder
  if (chooseFolder && window.electronAPI?.saveProjectAs) {
    return await window.electronAPI.saveProjectAs('json', new Uint8Array(await blob.arrayBuffer()))
  }
  if (chooseFolder && 'showSaveFilePicker' in window) {
    try {
      const fileHandle = await (window as any).showSaveFilePicker({
        suggestedName: fileName,
        types: [{
          description: 'Project Files',
          accept: {
            'application/json': ['.json']
          }
        }]
      })

      await replaceFileAtomically(fileHandle, blob)
      
      console.log(`[ProjectPersistence] ✅ Project saved to: ${fileHandle.name}`)
      console.log(`[ProjectPersistence] ✅ Project save completed successfully!`)
      return true
    } catch (error: any) {
      if (error.name === 'AbortError') {
        return false
      }
      console.error('[ProjectPersistence] Project file was not replaced:', error)
      throw error
    }
  }

  // Fallback: Use download link (browser's default download folder)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
  
  console.log(`[ProjectPersistence] ✅ Project downloaded: ${fileName}`)
  console.log(`[ProjectPersistence] ✅ Project save completed successfully!`)
  return true
  } catch (error) {
    console.error(`[ProjectPersistence] ❌ CRITICAL ERROR during project save:`, error)
    throw error
  }
}



/**
 * Create a packaged project with all resources in a folder structure
 * Similar to 3DVista - everything in one place
 */
export async function createPackagedProject(includeResources: boolean = true): Promise<Blob> {
  const store = useAppStore.getState()
  const viewer = getSharedViewer()
  if (!viewer) {
    throw new Error('Viewer not ready; please wait until the scene finishes loading.')
  }

  // Create project snapshot
  const attachments = new Map<string, File>()
  const snapshot = await createProjectSnapshot(undefined, attachments)
  
  // Create ZIP archive
  const zip = new JSZip()
  const projectFolder = zip.folder('project')
  
  if (!projectFolder) {
    throw new Error('Failed to create project folder in ZIP')
  }

  // Add project JSON file
  assertJsonStructureBounds(snapshot)
  const projectJson = JSON.stringify(snapshot, null, 2)
  const metadataBytes = new Blob([projectJson]).size
  if (metadataBytes > PROJECT_JSON_BOUNDS.maxJsonBytes) throw new Error('Project metadata exceeds 250 MiB.')
  const sourceBytes = [...attachments.values()].reduce((size, file) => size + file.size, 0)
  if (attachments.size + 6 > ZIP_ARCHIVE_BOUNDS.maxEntries || sourceBytes + metadataBytes > ZIP_ARCHIVE_BOUNDS.maxCompressedBytes) {
    throw new Error('Project exceeds the ZIP size or file count limit.')
  }
  projectFolder.file('project.json', projectJson, { compression: 'STORE' })
  for (const [path, file] of attachments) {
    projectFolder.file(path, await file.arrayBuffer(), { compression: 'STORE' })
  }

  if (includeResources) {
    // Collect resources
    const modelAttributions = collectModelAttributions(viewer.scene)
    if (modelAttributions.length > 0) {
      projectFolder.file(
        'MODEL_ATTRIBUTIONS.txt',
        formatModelAttributionNotice(modelAttributions)
      )
    }
    
    // Create folder structure
    const modelsFolder = projectFolder.folder('models')
    projectFolder.folder('textures')
    const hdrFolder = projectFolder.folder('hdr')

    // Add HDR file if available
    if (store.hdrFile) {
      const hdrData = await store.hdrFile.arrayBuffer()
      const hdrFileName = store.hdrFile.name || 'environment.hdr'
      hdrFolder?.file(hdrFileName, hdrData, { compression: 'STORE' })

    }

    const readme = 'Open this ZIP directly with Load Project in 3D Viewer. Keep the archive intact to preserve its source assets.'
    projectFolder.file('README.txt', readme)

    // The editable archive already contains the original files. Limit the optional preview copy.
    if (sourceBytes < 50 * 1024 * 1024) {
      try {
        const exporter = new GLTFExporter()

        // Create a clean scene copy for export (exclude helpers, lights, etc.)
        const exportScene = new THREE.Scene()
        collectAuthoredSceneRoots(viewer.scene).forEach((child) => {
          // Only export user-created objects (models, primitives, etc.)
          if (
            (child.userData.isModel || child.userData.isImportedModel || child.userData.isPolygon) &&
            !(child instanceof THREE.Light) &&
            !(child instanceof THREE.Camera) &&
            child.type !== 'GridHelper' &&
            child.type !== 'AxesHelper' &&
            child.type !== 'TransformControls'
          ) {
            exportScene.add(cloneAuthoredRootForExport(child, viewer.scene))
          }
        })

        // Export scene to GLB
        const glbData = await new Promise<ArrayBuffer>((resolve, reject) => {
          exporter.parse(
            exportScene,
            (result) => {
              if (result instanceof ArrayBuffer) {
                resolve(result)
              } else {
                reject(new Error('GLTFExporter returned non-binary data'))
              }
            },
            (error) => reject(error),
            { binary: true, includeCustomExtensions: true, animations: [] }
          )
        })

        if (glbData.byteLength > ZIP_ARCHIVE_BOUNDS.maxEntryUncompressedBytes) throw new Error('Optional scene preview exceeds ZIP entry limit.')
        modelsFolder?.file('scene-export.glb', glbData, { compression: 'STORE' })
        projectFolder.file('scene-export-info.txt', `This GLB file contains the complete scene with all models and embedded textures.
  You can load this file instead of individual models to restore the scene.
  Note: This is an export and may not preserve all material modifications perfectly.
  For best results, use the project.json file to restore the exact project state.`)
      } catch (error) {
        console.warn('[ProjectPersistence] Failed to export scene as GLB:', error)
        // Continue without GLB export - it's optional
      }
    }
  }

  // Generate ZIP file
  const zipBlob = await zip.generateAsync({ 
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 } // Balance between size and speed
  })

  if (zipBlob.size > ZIP_ARCHIVE_BOUNDS.maxCompressedBytes) throw new Error('Project ZIP exceeds the 512 MiB limit.')
  return zipBlob
}

/**
 * Download project as packaged ZIP file (like 3DVista)
 * Uses File System Access API if available to choose folder
 */
export async function downloadPackagedProject(includeResources: boolean = true, chooseFolder: boolean = false): Promise<boolean> {
  try {
    const zipBlob = await createPackagedProject(includeResources)
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    const fileName = `viewer-project-${timestamp}.zip`

    // Use File System Access API if available and user wants to choose folder
    if (chooseFolder && window.electronAPI?.saveProjectAs) {
      return await window.electronAPI.saveProjectAs('zip', new Uint8Array(await zipBlob.arrayBuffer()))
    }
    if (chooseFolder && 'showSaveFilePicker' in window) {
      try {
        const fileHandle = await (window as any).showSaveFilePicker({
          suggestedName: fileName,
          types: [{
            description: 'ZIP Archives',
            accept: {
              'application/zip': ['.zip']
            }
          }]
        })

        await replaceFileAtomically(fileHandle, zipBlob)
        
        console.log(`[ProjectPersistence] ✅ Packaged project saved to: ${fileHandle.name}`)
        return true
      } catch (error: any) {
        if (error.name === 'AbortError') {
          return false
        }
        console.error('[ProjectPersistence] Packaged project file was not replaced:', error)
        throw error
      }
    }

    // Fallback: Use download link (browser's default download folder)
    const url = URL.createObjectURL(zipBlob)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    
    console.log('[ProjectPersistence] ✅ Packaged project downloaded')
    return true
  } catch (error) {
    console.error('[ProjectPersistence] ❌ Failed to create packaged project:', error)
    throw error
  }
}

const applyStoreSelections = (snapshot: SavedProject['store']['selections']) => {
  useAppStore.setState({
    showGrid: snapshot.showGrid,
    showAxes: snapshot.showAxes,
    showBoundingBoxes: snapshot.showBoundingBoxes,
    showStats: snapshot.showStats,
    showShadowPlane: snapshot.showShadowPlane,
    shadowPlaneTransparent: snapshot.shadowPlaneTransparent,
    pivotMode: snapshot.pivotMode
  })
}

const applyLighting = (snapshot: SavedProject['store']['lighting']) => {
  useAppStore.setState({
    ambientIntensity: snapshot.ambientIntensity,
    shadowsEnabled: snapshot.shadowsEnabled,
    shadowIntensity: snapshot.shadowIntensity,
    shadowBias: snapshot.shadowBias,
    shadowOpacityEnabled: snapshot.shadowOpacityEnabled,
    shadowOpacity: snapshot.shadowOpacity,
    shadowColor: snapshot.shadowColor,
    directionalLights: snapshot.directionalLights.map((light) => ({ ...light })),
    selectedLightId: snapshot.selectedLightId,
    pathTracerLighting: { ...snapshot.pathTracerLighting }
  })
}

const applyRendering = (snapshot: SavedProject['store']['rendering']) => {
  useAppStore.setState({
    textureAnisotropy: snapshot.textureAnisotropy,
    pixelRatio: snapshot.pixelRatio,
    maxPixelRatio: snapshot.maxPixelRatio,
    useLogarithmicDepthBuffer: snapshot.useLogarithmicDepthBuffer,
    useHighPerformanceGPU: snapshot.useHighPerformanceGPU,
    preferCPU: snapshot.preferCPU,
    vsyncEnabled: snapshot.vsyncEnabled ?? true,
    maxFPS: snapshot.maxFPS ?? 0,
    upscalingEnabled: snapshot.upscalingEnabled ?? false,
    upscalingQuality: snapshot.upscalingQuality ?? 75
  })
}

const applyWeather = (snapshot: SavedProject['store']['weather']) => {
  useAppStore.setState({
    enableStandaloneWeather: snapshot.enableStandaloneWeather ?? false,
    weatherPreset: snapshot.weatherPreset,
    cloudDensity: snapshot.cloudDensity,
    cloudThickness: snapshot.cloudThickness,
    cloudDetail: snapshot.cloudDetail,
    cloudScale: snapshot.cloudScale,
    cloudStorminess: snapshot.cloudStorminess,
    cloudShadowStrength: snapshot.cloudShadowStrength,
    cloudColor: snapshot.cloudColor,
    fogDensity: snapshot.fogDensity,
    fogHeight: snapshot.fogHeight,
    fogColor: snapshot.fogColor,
    rainIntensity: snapshot.rainIntensity,
    snowIntensity: snapshot.snowIntensity,
    windIntensity: snapshot.windIntensity,
    timeOfDay: snapshot.timeOfDay,
    skyTurbidity: snapshot.skyTurbidity,
    skyAtmosphereDensity: snapshot.skyAtmosphereDensity,
    skyRayleigh: snapshot.skyRayleigh,
    skyMieCoefficient: snapshot.skyMieCoefficient,
    skyMieDirectionalG: snapshot.skyMieDirectionalG,
    skyExposure: snapshot.skyExposure,
    dynamicSkyEnabled: snapshot.dynamicSkyEnabled,
    sunSize: snapshot.sunSize,
    moonSize: snapshot.moonSize,
    weatherQuality: snapshot.weatherQuality,
    rainParticleScale: snapshot.rainParticleScale,
    rainParticleSpeed: snapshot.rainParticleSpeed,
    rainCollisionEnabled: snapshot.rainCollisionEnabled,
    snowParticleScale: snapshot.snowParticleScale,
    snowParticleSpeed: snapshot.snowParticleSpeed,
    snowCollisionEnabled: snapshot.snowCollisionEnabled,
    windGustsEnabled: snapshot.windGustsEnabled
  })
}

const restoreHdr = async (hdr: SavedProject['store']['hdr']) => {
  const store = useAppStore.getState()
  useAppStore.setState({
    hdrEnabled: hdr.enabled,
    hdrIntensity: hdr.intensity,
    hdrRotationAzimuth: hdr.rotationAzimuth,
    hdrRotationElevation: hdr.rotationElevation,
    hdrBackgroundVisible: hdr.backgroundVisible,
    hdrGroundProjectionEnabled: hdr.groundProjectionEnabled,
    hdrGroundProjectionHeight: hdr.groundProjectionHeight,
    hdrGroundProjectionRadius: hdr.groundProjectionRadius,
    northOffset: hdr.northOffset
  })

  const serialization = hdr.serialization
  if (!serialization) {
    store.setHdrFile(null)
    store.setHdrUrl(null)
    return
  }

  if (serialization.type === 'url') {
    store.setHdrFile(null)
    store.setHdrUrl(serialization.url)
    return
  }

  try {
    const arrayBuffer = base64ToArrayBuffer(serialization.data)
    const blob = new Blob([arrayBuffer], { type: serialization.mimeType })
    const file = new File([blob], serialization.name, { type: serialization.mimeType })
    const objectUrl = URL.createObjectURL(blob)
    store.setHdrFile(file)
    store.setHdrUrl(objectUrl)
  } catch (error) {
    console.error('[ProjectPersistence] Failed to restore HDR file:', error)
  }
}

/**
 * Prompt user to load missing files automatically
 */
function createProjectLoadAbortError(message: string): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

function isProjectLoadAbortError(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

async function promptForMissingFiles(
  missingFiles: Array<{ fileName: string; savedObject: SavedSceneObject }>,
  viewer: any
): Promise<void> {
  if (missingFiles.length === 0) return

  console.log(`[ProjectPersistence] Automatically prompting for ${missingFiles.length} missing file(s)...`)

  const loadCompleteSelection = async (files: File[]): Promise<void> => {
    const loadedCount = await loadMissingFiles(files, missingFiles, viewer)
    if (loadedCount !== missingFiles.length) {
      throw new Error(
        `Project recovery restored ${loadedCount} of ${missingFiles.length} missing model(s); previous project preserved`
      )
    }
  }

  const anyWindow = window as typeof window & {
    showOpenFilePicker?: (options?: any) => Promise<FileSystemFileHandle[]>
  }

  if (anyWindow.showOpenFilePicker) {
    let handles: FileSystemFileHandle[] | null = null
    try {
      handles = await anyWindow.showOpenFilePicker({
        multiple: true,
        types: [{
          description: '3D Model Files',
          accept: MODEL_FILE_PICKER_ACCEPT
        }]
      })
    } catch (error) {
      if (isProjectLoadAbortError(error)) {
        console.log('[ProjectPersistence] User cancelled missing-file recovery')
        throw error
      }
      console.warn('[ProjectPersistence] File System Access API failed, using fallback:', error)
    }

    if (handles) {
      const files: File[] = []
      for (const handle of handles) {
        if (handle.kind === 'file') {
          files.push(await handle.getFile())
        }
      }
      if (files.length === 0) {
        throw createProjectLoadAbortError('Project load cancelled while selecting missing model files')
      }
      await loadCompleteSelection(files)
      return
    }
  }

  const files = await new Promise<File[]>((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.accept = MODEL_FILE_INPUT_ACCEPT
    input.style.display = 'none'
    let settled = false
    let timeoutId: ReturnType<typeof setTimeout> | undefined

    const cleanup = () => {
      if (timeoutId !== undefined) clearTimeout(timeoutId)
      if (document.body.contains(input)) document.body.removeChild(input)
    }
    const finish = (callback: () => void) => {
      if (settled) return
      settled = true
      cleanup()
      callback()
    }

    input.addEventListener('change', () => {
      const selection = input.files ? Array.from(input.files) : []
      if (selection.length > 0) {
        finish(() => resolve(selection))
      } else {
        finish(() => reject(
          createProjectLoadAbortError('Project load cancelled while selecting missing model files')
        ))
      }
    }, { once: true })
    input.addEventListener('cancel', () => {
      finish(() => reject(
        createProjectLoadAbortError('Project load cancelled while selecting missing model files')
      ))
    }, { once: true })

    timeoutId = setTimeout(() => {
      finish(() => reject(
        createProjectLoadAbortError('Project load timed out while selecting missing model files')
      ))
    }, 60000)
    document.body.appendChild(input)
    input.click()
  })

  await loadCompleteSelection(files)
}

/**
 * Load missing files and restore their transformations
 */
async function loadMissingFiles(
  selectedFiles: File[],
  missingFiles: Array<{ fileName: string; savedObject: SavedSceneObject }>,
  viewer: any
): Promise<number> {
  console.log(`[ProjectPersistence] Loading ${selectedFiles.length} selected file(s) for ${missingFiles.length} missing model(s)...`)
  
  // Create a map of filename -> saved object for quick lookup
  const fileNameToSaved = new Map<string, SavedSceneObject>()
  missingFiles.forEach(({ fileName, savedObject }) => {
    // Match by exact filename or just the filename part (without path)
    const fileNameOnly = fileName.split('/').pop()?.split('\\').pop() || fileName
    fileNameToSaved.set(fileName.toLowerCase(), savedObject)
    fileNameToSaved.set(fileNameOnly.toLowerCase(), savedObject)
  })
  
  // Match selected files to saved objects
  const filesToLoad: Array<{ file: File; savedObject: SavedSceneObject }> = []
  
  for (const file of selectedFiles) {
    const fileNameLower = file.name.toLowerCase()
    const savedObject = fileNameToSaved.get(fileNameLower)
    
    if (savedObject) {
      filesToLoad.push({ file, savedObject })
      console.log(`[ProjectPersistence] ✅ Matched file "${file.name}" to saved model "${savedObject.name || savedObject.fileName}"`)
    } else {
      // Try matching by filename only (without extension)
      const fileNameWithoutExt = file.name.replace(/\.[^/.]+$/, '').toLowerCase()
      for (const [key, value] of fileNameToSaved.entries()) {
        const keyWithoutExt = key.replace(/\.[^/.]+$/, '')
        if (keyWithoutExt === fileNameWithoutExt) {
          filesToLoad.push({ file, savedObject: value })
          console.log(`[ProjectPersistence] ✅ Matched file "${file.name}" to saved model "${value.name || value.fileName}" by name (without extension)`)
          break
        }
      }
    }
  }
  
  if (filesToLoad.length === 0) {
    console.warn('[ProjectPersistence] ⚠️ No selected files matched missing models. Please ensure filenames match.')
    return 0
  }

  let loadedCount = 0
  // Load files and restore transformations
  for (const { file, savedObject } of filesToLoad) {
    try {
      console.log(`[ProjectPersistence] 🔄 Loading file "${file.name}" and restoring transformations...`)
      
      // Load the model
      const loadedModel = await loadModel({ file })
      if (!loadedModel || !loadedModel.scene) {
        console.error(`[ProjectPersistence] Failed to load model from file: ${file.name}`)
        continue
      }
      
      const obj = loadedModel.scene
      
      // Mark as imported model
      obj.userData.isModel = true
      obj.userData.isImportedModel = true
      obj.userData.fileName = savedObject.fileName || file.name
      obj.userData.excludeFromSkyModifications = true
      obj.userData.excludeFromWeatherModifications = true
      
      // Set fileName on all children
      obj.traverse((child) => {
        if (!child.userData.fileName) {
          child.userData.fileName = savedObject.fileName || file.name
        }
      })
      
      // Restore transformations from saved object
      if (savedObject.position) {
        obj.position.set(savedObject.position.x, savedObject.position.y, savedObject.position.z)
      }
      if (savedObject.rotation) {
        obj.rotation.set(savedObject.rotation.x, savedObject.rotation.y, savedObject.rotation.z)
      }
      if (savedObject.scale) {
        obj.scale.set(savedObject.scale.x, savedObject.scale.y, savedObject.scale.z)
      }
      obj.visible = savedObject.visible !== false
      applySavedHierarchyInPlace(obj, savedObject.children)
      applySavedMaterialsToHierarchy(obj, savedObject.children)
      
      // Restore name and UUID
      if (savedObject.name) {
        obj.name = savedObject.name
      }
      if (savedObject.id) {
        obj.uuid = savedObject.id
      }
      obj.userData.instanceId =
        (typeof savedObject.instanceId === 'string' && savedObject.instanceId.trim() !== ''
          ? savedObject.instanceId
          : null) ||
        ensureInstanceId(obj.userData, savedObject.id || obj.uuid)
      obj.userData._restoredFromProject = true
      
      // Register file in registry
      fileRegistry.registerModelFile(savedObject.fileName || file.name, file)
      
      // Add to scene
      viewer.scene.add(obj)
      
      // Restore materials if saved
      if (savedObject.materials && savedObject.materials.length > 0) {
        obj.traverse((child) => {
          if (child instanceof THREE.Mesh && child.material) {
            const materials = Array.isArray(child.material) ? child.material : [child.material]
            // Try to restore materials (simplified - full restoration would need material matching)
            if (materials.length > 0 && savedObject.materials && savedObject.materials.length > 0) {
              const restoredMat = restoreMaterial(savedObject.materials[0])
              if (restoredMat) {
                child.material = restoredMat
              }
            }
          }
        })
      }
      
      console.log(`[ProjectPersistence] ✅ Successfully loaded and restored "${file.name}"`)
      loadedCount++
    } catch (error) {
      console.error(`[ProjectPersistence] ❌ Failed to load file "${file.name}":`, error)
    }
  }
  
  console.log(`[ProjectPersistence] Loaded ${loadedCount} missing file(s)`)
  return loadedCount
}

const restoreCameraViews = (views: SavedProject['store']['cameraViews'], thumbnails?: SavedProject['store']['cameraViewThumbnails']) => {
  useAppStore.setState({ cameraViews: views.map((view) => ({ ...view })) })
  
  // Restore thumbnails if available
  if (thumbnails && Object.keys(thumbnails).length > 0) {
    const thumbnailMap = new Map<string, string>(Object.entries(thumbnails))
    useAppStore.getState().setCameraViewThumbnails(thumbnailMap)
    console.log(`[ProjectPersistence] Restored ${thumbnailMap.size} camera view thumbnail(s)`)
  } else {
    // Clear thumbnails if not in snapshot (they'll be regenerated automatically)
    useAppStore.getState().clearCameraViewThumbnails()
  }
}

const applyWater = (snapshot: SavedProject['store']['water'] | undefined) => {
  if (!snapshot) return
  useAppStore.setState({
    waterEnabled: snapshot.enabled,
    waterLevel: snapshot.level,
    waterColor: snapshot.color,
    waterOpacity: snapshot.opacity,
    waveSpeed: snapshot.waveSpeed,
    waveHeight: snapshot.waveHeight,
    waterReflectivity: snapshot.reflectivity,
    waterMode: snapshot.mode,
    marchingCubesResolution: snapshot.marchingCubesResolution,
    marchingCubesIsolation: snapshot.marchingCubesIsolation,
    marchingCubesMetaballCount: snapshot.marchingCubesMetaballCount,
    oceanDistortionScale: snapshot.oceanDistortionScale,
    oceanSize: snapshot.oceanSize
  })
}

const applyPathTracer = (snapshot: SavedProject['store']['pathTracer'] | undefined) => {
  if (!snapshot) return
  useAppStore.setState({
    pathTracerActive: snapshot.active,
    pathTracerMode: snapshot.mode,
    pathTracerSettings: { ...snapshot.settings },
    pathTracerLighting: { ...snapshot.lighting }
  })
}

const applyPostProcessing = (snapshot: SavedProject['store']['postProcessing'] | undefined) => {
  if (!snapshot) return
  useAppStore.setState({
    postProcessingEnabled: snapshot.enabled,
    bloomEnabled: snapshot.bloomEnabled,
    bloomStrength: snapshot.bloomStrength,
    bloomRadius: snapshot.bloomRadius,
    bloomThreshold: snapshot.bloomThreshold,
    lutEnabled: snapshot.lutEnabled,
    lutIntensity: snapshot.lutIntensity,
    anamorphicEnabled: snapshot.anamorphicEnabled,
    anamorphicIntensity: snapshot.anamorphicIntensity,
    anamorphicThreshold: snapshot.anamorphicThreshold,
    anamorphicScale: snapshot.anamorphicScale,
    anamorphicColor: snapshot.anamorphicColor,
    aoEnabled: snapshot.aoEnabled,
    aoOutput: snapshot.aoOutput,
    // aoRadius: (snapshot as any).aoRadius, // Not in AppState, skip for now
    aoIntensity: snapshot.aoIntensity,
    ssrEnabled: snapshot.ssrEnabled,
    ssrIntensity: snapshot.ssrIntensity,
    // ssrJitter: (snapshot as any).ssrJitter, // Not in AppState, skip for now
    sssEnabled: snapshot.sssEnabled,
    sssIntensity: snapshot.sssIntensity
    // sssJitter: (snapshot as any).sssJitter // Not in AppState, skip for now
  } as any)
}

const applyPlaces = (snapshot: SavedProject['store']['places'] | undefined) => {
  if (!snapshot) return
  const store = useAppStore.getState()
  store.clearPlaces()
  snapshot.forEach(place => {
    store.addPlace(place)
  })
}

const applyOSMBuildings = (snapshot: SavedProject['store']['osmBuildings'] | undefined) => {
  if (!snapshot) return
  useAppStore.setState({
    osmBuildingsEnabled: snapshot.enabled,
    osmBuildingsColor: snapshot.color,
    osmBuildingsOpacity: snapshot.opacity,
    osmBuildingsDefaultHeight: snapshot.defaultHeight,
    osmBuildingsMetersPerLevel: snapshot.metersPerLevel
  })
}

const applyStreetsGL = (snapshot: SavedProject['store']['streetsGL'] | undefined) => {
  if (!snapshot) return
  const currentMode = useAppStore.getState().renderMode
  // Overlay only draws when renderMode is city/hybrid (see StreetsGLIframeOverlay)
  const nextRenderMode = renderModeForStreetsGLOverlay(!!snapshot.iframeOverlay, currentMode)
  const hiddenBuildingIds = Array.isArray(snapshot.hiddenBuildingIds)
    ? snapshot.hiddenBuildingIds.map((id) => String(id)).filter(Boolean)
    : []
  useAppStore.setState({
    streetsGLGroundEnabled: snapshot.groundEnabled,
    streetsGLGroundSize: snapshot.groundSize,
    streetsGLGroundOpacity: snapshot.groundOpacity,
    streetsGLGroundLat: snapshot.groundLat,
    streetsGLGroundLon: snapshot.groundLon,
    streetsGLGroundZoom: snapshot.groundZoom,
    streetsGLGroundLayerType: snapshot.groundLayerType as any,
    streetsGLIframeOverlay: snapshot.iframeOverlay,
    streetsGLIframeInteractive: snapshot.iframeInteractive,
    streetsGLShowUI: snapshot.showUI,
    streetsGLHiddenBuildingIds: hiddenBuildingIds,
    renderMode: nextRenderMode
  })

  // Re-apply hides into the iframe once the bridge is ready (tiles may still be loading).
  const bridge = useAppStore.getState().streetsGLBridge
  if (bridge?.isReady) {
    const numericIds = hiddenBuildingIds
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id))
    void bridge.syncHiddenBuildings(numericIds)
  }
}

/**
 * Phase 2: restore projectObjects (Mercator anchors, streetsGLVisible, presence→absent).
 * Phase 3: also used after legacy scene rebuild (already-normalized or raw both OK).
 * ResyncCoordinator re-adds into the iframe when Streets GL is ready — do not rewrite anchors from GPS.
 */
const applyProjectObjects = (snapshot: SavedProject['store']['projectObjects'] | undefined) => {
  const normalized = normalizeProjectObjectsForLoad(snapshot)
  useAppStore.setState({
    projectObjects: normalized,
    sceneRevision: useAppStore.getState().sceneRevision + 1
  })
  if (normalized.length > 0) {
    console.log(
      `[ProjectPersistence] Restored ${normalized.length} project object descriptor(s) (Streets GL registry)`
    )
  }
}

const applyRenderMode = (mode: SavedProject['store']['renderMode'] | undefined) => {
  if (!mode) return
  if (mode !== 'product' && mode !== 'city' && mode !== 'hybrid') return
  // Never leave product + overlay on — iframe mounts only in city/hybrid
  const overlay = useAppStore.getState().streetsGLIframeOverlay
  useAppStore.setState({
    renderMode: renderModeForStreetsGLOverlay(overlay, mode)
  })
}

const applyCameraBounds = (snapshot: SavedProject['store']['cameraBounds'] | undefined) => {
  if (!snapshot) return
  useAppStore.setState({
    cameraBoundsEnabled: snapshot.enabled,
    cameraBoundsMode: snapshot.mode === 'box' ? 'box' : 'disc',
    cameraBoundsAutoSync: snapshot.autoSync !== false,
    cameraBoundsDiscRadius: snapshot.discRadius,
    cameraBoundsCenterX: snapshot.centerX,
    cameraBoundsCenterZ: snapshot.centerZ,
    cameraBoundsMin: { ...snapshot.min },
    cameraBoundsMax: { ...snapshot.max }
  })
}

// Restore material from saved data
const restoreMaterial = (saved: SavedMaterial, source?: THREE.Material, cache = new Map<string, THREE.Texture>()): THREE.Material => {
  let material: THREE.Material

  // Create material based on type
  if (source?.type === saved.type) {
    material = source.clone()
  } else if (saved.type.includes('Physical')) {
    material = new THREE.MeshPhysicalMaterial()
  } else if (saved.type.includes('Standard')) {
    material = new THREE.MeshStandardMaterial()
  } else if (saved.type.includes('Basic')) {
    material = new THREE.MeshBasicMaterial()
  } else {
    material = new THREE.MeshStandardMaterial()
  }

  // Apply common properties
  if (saved.color && 'color' in material && material.color instanceof THREE.Color) {
    material.color.setHex(parseInt(saved.color.replace('#', ''), 16))
  }
  if (saved.emissive && 'emissive' in material && material.emissive instanceof THREE.Color) {
    material.emissive.setHex(parseInt(saved.emissive.replace('#', ''), 16))
    if ('emissiveIntensity' in material && saved.emissiveIntensity !== undefined) {
      (material as any).emissiveIntensity = saved.emissiveIntensity
    }
  }
  if (saved.opacity !== undefined) {
    material.opacity = saved.opacity
  }
  if (saved.transparent !== undefined) {
    material.transparent = saved.transparent
  }
  if (saved.side) {
    if (saved.side === 'Double') material.side = THREE.DoubleSide
    else if (saved.side === 'Back') material.side = THREE.BackSide
    else material.side = THREE.FrontSide
  }
  if (saved.wireframe !== undefined && 'wireframe' in material) {
    material.wireframe = saved.wireframe
  }

  // Apply PBR properties
  if (material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshPhysicalMaterial) {
    if (saved.roughness !== undefined) material.roughness = saved.roughness
    if (saved.metalness !== undefined) material.metalness = saved.metalness
  }

  // Apply physical material properties
  if (material instanceof THREE.MeshPhysicalMaterial) {
    if (saved.clearcoat !== undefined) material.clearcoat = saved.clearcoat
    if (saved.clearcoatRoughness !== undefined) material.clearcoatRoughness = saved.clearcoatRoughness
    if (saved.transmission !== undefined) material.transmission = saved.transmission
    if (saved.thickness !== undefined) material.thickness = saved.thickness
    if (saved.ior !== undefined) material.ior = saved.ior
    if (saved.specularIntensity !== undefined) material.specularIntensity = saved.specularIntensity
    if (saved.specularColor && material.specularColor instanceof THREE.Color) {
      material.specularColor.setHex(parseInt(saved.specularColor.replace('#', ''), 16))
    }
    if (saved.sheen !== undefined) material.sheen = saved.sheen
    if (saved.sheenRoughness !== undefined) material.sheenRoughness = saved.sheenRoughness
    if (saved.sheenColor && material.sheenColor instanceof THREE.Color) {
      material.sheenColor.setHex(parseInt(saved.sheenColor.replace('#', ''), 16))
    }
  }

  for (const slot of textureSlots) {
    if (!(slot in material)) continue
    const ref = saved[slot]
    const sampler = saved.textureSettings?.[slot]
    const original = (source as any)?.[slot] as THREE.Texture | undefined
    if (!ref) {
      if (saved.textureSettings) (material as any)[slot] = null
      continue
    }
    const cacheKey = sampler?.id ?? ref
    let texture = cache.get(cacheKey)
    if (!texture) {
      if (ref === 'source' || ref.startsWith('texture:')) {
        if (!original) throw new Error('Project source texture unavailable: ' + slot)
        texture = original
        if (sampler && JSON.stringify({ ...textureSettings(original), id: sampler.id }) !== JSON.stringify(sampler)) {
          texture = original.clone()
        }
      } else {
        texture = new THREE.TextureLoader().load(ref)
      }
      const settings = sampler ?? (original && textureSettings(original))
      if (settings) {
        texture.flipY = settings.flipY
        texture.colorSpace = settings.colorSpace
        texture.channel = settings.channel
        texture.wrapS = settings.wrapS
        texture.wrapT = settings.wrapT
        texture.repeat.fromArray(settings.repeat)
        texture.offset.fromArray(settings.offset)
        texture.center.fromArray(settings.center)
        texture.rotation = settings.rotation
        texture.magFilter = settings.magFilter
        texture.minFilter = settings.minFilter
        texture.anisotropy = settings.anisotropy
        texture.matrixAutoUpdate = settings.matrixAutoUpdate
        texture.matrix.fromArray(settings.matrix)
        texture.needsUpdate = true
      }
      cache.set(cacheKey, texture)
    }
    ;(material as any)[slot] = texture
  }

  material.needsUpdate = true
  return material
}

/** DATA-1: Apply saved materials onto matching nodes in an already-loaded hierarchy. */
const applySavedMaterialsToHierarchy = (
  liveRoot: THREE.Object3D,
  savedChildren: SavedSceneObject[] | undefined
): void => {
  const cache = new Map<string, THREE.Texture>()
  applySavedMaterialsInPlace(liveRoot, savedChildren as any, (saved, original) =>
    restoreMaterial(saved as SavedMaterial, original, cache)
  )
}

// Restore a scene object recursively
const restoreSceneObject = async (
  saved: SavedSceneObject,
  scene: THREE.Scene,
  viewer: any,
  missingFiles?: Array<{ fileName: string; savedObject: SavedSceneObject }>
): Promise<THREE.Object3D | null> => {
  let obj: THREE.Object3D | null = null
  let isExistingObject = false

  try {
    // DATA-1: Never collapse multiple saved imports that share a fileName into one object.
    // Each saved imported entry must load (or restore) its own root instance.
    if (saved.type === 'imported' && saved.fileName && shouldReuseImportedInstanceByFileName()) {
      // Intentionally unreachable — kept as an explicit guard against regressions.
      console.warn(`[ProjectPersistence] Unexpected fileName instance reuse attempted for "${saved.fileName}"`)
    }

    // UUID match only when this exact occurrence was already restored in this pass
    // (not merely same fileName). Prefer instanceId when present.
    const existingByInstanceId =
      saved.instanceId
        ? (() => {
            let found: THREE.Object3D | null = null
            scene.traverse((candidate) => {
              if (
                !found &&
                candidate.parent === scene &&
                candidate.userData?._restoredFromProject &&
                candidate.userData?.instanceId === saved.instanceId
              ) {
                found = candidate
              }
            })
            return found
          })()
        : null
    const existingById = saved.id ? scene.getObjectByProperty('uuid', saved.id) : null
    const existing =
      existingByInstanceId ||
      (existingById &&
      (existingById as any).userData?._restoredFromProject &&
      (!saved.instanceId || (existingById as any).userData?.instanceId === saved.instanceId)
        ? existingById
        : null)

    if (saved.type === 'imported' && saved.fileName) {
      // Reuse only the exact same occurrence (instanceId/uuid), never another copy of the asset.
      if (existing && (existing as THREE.Object3D).userData._restoredFromProject) {
        obj = existing as THREE.Object3D
        isExistingObject = true
        console.log(
          `[ProjectPersistence] Reusing already-restored instance "${saved.instanceId || saved.id}" for "${saved.fileName}"`
        )
        obj.visible = true
        // DATA-2: Do not attach to the live scene here — restoreSceneObjects commits atomically.
      } else {
        // Need to load a fresh instance of this asset
        console.log(`[ProjectPersistence] Loading instance for "${saved.fileName}" (instanceId: ${saved.instanceId || saved.id || 'none'})`)
        
        // Model not found - try to load from embedded file data or registry
        const modelFile = fileRegistry.getModelFile(saved.assetId ?? saved.fileName, Boolean(saved.assetId))
        if (modelFile) {
          try {
            // Validate file before loading
            if (!modelFile || modelFile.size === 0) {
              console.warn(`[ProjectPersistence] Invalid model file in registry: ${saved.fileName} (size: ${modelFile?.size || 0})`)
        return null
            }
            
            console.log(`[ProjectPersistence] 🔄 Loading embedded model file: ${saved.fileName} (${(modelFile.size / 1024 / 1024).toFixed(2)} MB)`)
            console.log(`[ProjectPersistence]   File type: ${modelFile.type || 'unknown'}`)
            console.log(`[ProjectPersistence]   File in registry: ✅`)
            
            // CRITICAL: For GLTF files, check if they reference external .bin files and textures
            // If so, we need to set up URL modifiers to handle these file requests
            const dependencyFiles = new Map<string, File>()
            const project = (viewer as any).lastLoadedSnapshot as SavedProject | undefined
            for (const entry of project?.store.modelFiles ?? []) {
              if (saved.assetId && entry.dependencyOf === saved.assetId) {
                const backing = fileRegistry.getModelFile(scopedFileKey(entry), true)
                if (backing) dependencyFiles.set(entry.fileName, backing)
              }
            }
            if (saved.fileName.toLowerCase().endsWith('.gltf')) {
              try {
                const gltf = JSON.parse(await modelFile.text())
                for (const { uri } of [...(gltf.buffers ?? []), ...(gltf.images ?? [])]) {
                  if (typeof uri !== 'string' || uri.startsWith('data:')) continue
                  const file = dependencyFiles.get(uri) ?? (!saved.assetId ? fileRegistry.getModelFile(uri) : undefined)
                  if (!file) throw new Error('Missing required file: ' + uri)
                  dependencyFiles.set(uri, file)
                }
              } catch (error) {
                throw new ProjectScenePreservedError('Project model "' + saved.fileName + '" could not be read (' + String(error) + '). The current scene was not replaced.')
              }
            }
            // loadModel owns the cancellable operation timeout. Do not race it
            // with an uncancelled timer, which could publish a late model.
            const loadedModel = await loadModel({
              file: modelFile,
              textureFiles: dependencyFiles.size > 0 ? dependencyFiles : undefined
            })
            
            if (loadedModel && loadedModel.scene) {
              obj = loadedModel.scene
              
              // CRITICAL: Verify the scene has actual content (meshes, groups, etc.)
              let hasContent = false
              obj.traverse((child) => {
                if (child instanceof THREE.Mesh || child instanceof THREE.Group) {
                  hasContent = true
                }
              })
              
              if (!hasContent) {
                console.warn(`[ProjectPersistence] ⚠️ Loaded model "${saved.fileName}" has no visible content (no meshes or groups)`)
              }
              
              // Mark as imported model
              obj.userData.isModel = true
              obj.userData.isImportedModel = true
              obj.userData.fileName = saved.fileName
              obj.userData.projectAssetId = saved.assetId
              // Store fileUrl if available (for future saves)
              if (saved.fileUrl) {
                obj.userData.fileUrl = saved.fileUrl
              }
              obj.userData.excludeFromSkyModifications = true
              obj.userData.excludeFromWeatherModifications = true
              // Preserve the saved UUID if possible (for consistency)
              if (saved.id) {
                obj.uuid = saved.id
              }
              // Set name
              if (saved.name) {
                obj.name = saved.name
              }
              
              // CRITICAL: Ensure object is visible
              obj.visible = true
              
              // IMPORTANT: loadModel doesn't add to scene automatically, so we'll add it in restoreSceneObjects
              // Mark as not existing so it gets added to scene
              isExistingObject = false
              
              // Log detailed info about the loaded model
              let meshCount = 0
              let groupCount = 0
              obj.traverse((child) => {
                if (child instanceof THREE.Mesh) meshCount++
                if (child instanceof THREE.Group) groupCount++
              })
              
              console.log(`[ProjectPersistence] ✅ Loaded model from embedded file: ${saved.fileName}`)
              console.log(`[ProjectPersistence] Model content: ${meshCount} mesh(es), ${groupCount} group(s), visible: ${obj.visible}`)
              console.log(`[ProjectPersistence] Model position: (${obj.position.x.toFixed(2)}, ${obj.position.y.toFixed(2)}, ${obj.position.z.toFixed(2)})`)
              console.log(`[ProjectPersistence] Model scale: (${obj.scale.x.toFixed(2)}, ${obj.scale.y.toFixed(2)}, ${obj.scale.z.toFixed(2)})`)
            } else {
              console.warn(`[ProjectPersistence] Failed to load model from file: ${saved.fileName} - loadModel returned null or no scene`)
              return null
            }
          } catch (error: any) {
            if (error instanceof ProjectScenePreservedError) throw error
            console.error(`[ProjectPersistence] Error loading embedded model file ${saved.fileName}:`, error)
            // Provide more diagnostic information
            if (error.message?.includes('typed array') || error.message?.includes('Invalid typed array length')) {
              console.error(`[ProjectPersistence] ❌ File data corruption detected!`)
              console.error(`[ProjectPersistence] File size: ${modelFile.size} bytes`)
              console.error(`[ProjectPersistence] File type: ${modelFile.type}`)
              console.error(`[ProjectPersistence] File name: ${modelFile.name}`)
              
              // Try to diagnose the issue
              const fileFromRegistry = fileRegistry.getModelFile(saved.assetId ?? saved.fileName, Boolean(saved.assetId))
              if (fileFromRegistry) {
                console.error(`[ProjectPersistence] File in registry size: ${fileFromRegistry.size} bytes`)
                console.error(`[ProjectPersistence] File in registry type: ${fileFromRegistry.type}`)
                
                // Try to read first few bytes to check if file is readable
                try {
                  const firstBytes = await fileFromRegistry.slice(0, 4).arrayBuffer()
                  const view = new Uint8Array(firstBytes)
                  console.error(`[ProjectPersistence] First 4 bytes: [${Array.from(view).map(b => '0x' + b.toString(16).padStart(2, '0')).join(', ')}]`)
                  
                  // Check if it's a GLB file
                  if (saved.fileName.toLowerCase().endsWith('.glb')) {
                    const magic = (view[3] << 24) | (view[2] << 16) | (view[1] << 8) | view[0]
                    if (magic === 0x46546C67) {
                      console.error(`[ProjectPersistence] ✅ GLB magic number is valid (0x${magic.toString(16)})`)
                    } else {
                      console.error(`[ProjectPersistence] ❌ GLB magic number is invalid (got 0x${magic.toString(16)}, expected 0x46546C67)`)
                    }
                  }
                } catch (readError) {
                  console.error(`[ProjectPersistence] ❌ Could not read file bytes:`, readError)
                }
              }
              
              console.error(`[ProjectPersistence] 💡 Recommendation: Re-save the project or load the model file directly to regenerate the embedded data.`)
            } else {
              console.error(`[ProjectPersistence] Error details:`, {
                message: error.message,
                stack: error.stack,
                fileName: saved.fileName,
                fileSize: modelFile?.size
              })
            }
            throw new ProjectScenePreservedError(
              `Project model "${saved.fileName}" could not be opened (${error?.message || 'invalid file data'}). The current scene was not replaced.`
            )
          }
        } else {
          // Model file not found in registry - try to load from URL if available
          const fileUrl = fileRegistry.getModelFileUrl(saved.fileName) || saved.fileUrl
          
          if (fileUrl) {
            try {
              console.log(`[ProjectPersistence] Loading model from URL: ${saved.fileName} (${fileUrl})`)
              // Use loadModel directly to avoid side effects from loadFromUrl (like removing previous models)
              const loadedModel = await loadModel({ url: fileUrl })
              if (loadedModel && loadedModel.scene) {
                obj = loadedModel.scene
                // Mark as imported model
                obj.userData.isModel = true
                obj.userData.isImportedModel = true
                obj.userData.fileName = saved.fileName
                obj.userData.fileUrl = fileUrl // Store URL for future reference
                obj.userData.excludeFromSkyModifications = true
                obj.userData.excludeFromWeatherModifications = true
                
                // CRITICAL: Also set fileName on all children (GLTF models often have root named "Scene")
                // This ensures verification can find the model even if root is named "Scene"
                obj.traverse((child) => {
                  if (!child.userData.fileName) {
                    child.userData.fileName = saved.fileName
                  }
                })
                // Preserve the saved UUID if possible (for consistency)
                if (saved.id) {
                  obj.uuid = saved.id
                }
                // Set name
                if (saved.name) {
                  obj.name = saved.name
                }
                // Retain the bytes already transferred by loadModel for future saves.
                if (loadedModel.sourceFile) {
                  fileRegistry.registerModelFile(saved.fileName, loadedModel.sourceFile)
                  console.log(`[ProjectPersistence] ✅ Registered loaded model bytes for future saves: ${saved.fileName}`)
                }
                // IMPORTANT: loadModel doesn't add to scene automatically, so we'll add it in restoreSceneObjects
                // Mark as not existing so it gets added to scene
                isExistingObject = false
                console.log(`[ProjectPersistence] ✅ Loaded model from URL: ${saved.fileName}`)
              } else {
                console.warn(`[ProjectPersistence] Failed to load model from URL: ${saved.fileName}`)
                return null
              }
            } catch (error) {
              console.error(`[ProjectPersistence] Error loading model from URL ${saved.fileName}:`, error)
              console.warn(`[ProjectPersistence] ⚠️ Could not load model "${saved.name}" (${saved.fileName}) from URL. The file may need to be manually reloaded.`)
              return null
            }
          } else {
            // Model file not found in registry - try to auto-load from multiple path variations
            const snapshot = (viewer as any).lastLoadedSnapshot as SavedProject | undefined
            const fileEntry = snapshot?.store?.modelFiles?.find(f => f.fileName === saved.fileName)
            const fileUrl = fileEntry?.fileUrl || saved.fileName
            
            // Extract filename from path (handles both absolute and relative paths)
            const fileNameOnly = saved.fileName.split('/').pop()?.split('\\').pop() || saved.fileName
            
            // Try multiple path variations automatically
            const pathsToTry: string[] = []
            
            // 1. Original URL/path if available (skip blob/data URLs)
            if (fileUrl && !fileUrl.startsWith('blob:') && !fileUrl.startsWith('data:')) {
              pathsToTry.push(fileUrl)
              
              // If it's an absolute Windows path, try to convert to relative
              const windowsPathMatch = fileUrl.match(/^([A-Za-z]):[/\\](.+)$/i)
              if (windowsPathMatch) {
                const path = windowsPathMatch[2]
                const normalizedPath = path.replace(/\\/g, '/')
                // Try relative path from root
                pathsToTry.push('/' + normalizedPath)
                // Try without leading slash
                pathsToTry.push(normalizedPath)
                // Extract just the filename part and try common directories
                const pathParts = normalizedPath.split('/')
                if (pathParts.length > 1) {
                  // Try with files-upload prefix (common location)
                  pathsToTry.push('files-upload/' + pathParts[pathParts.length - 1])
                  // Try just the last directory + filename
                  if (pathParts.length > 2) {
                    pathsToTry.push(pathParts[pathParts.length - 2] + '/' + pathParts[pathParts.length - 1])
                  }
                }
              }
            }
            
            // 2. Try common relative paths
            pathsToTry.push(fileNameOnly) // Just filename
            pathsToTry.push('files-upload/' + fileNameOnly) // Common location
            pathsToTry.push('models/' + fileNameOnly) // Models directory
            pathsToTry.push('./' + fileNameOnly) // Current directory
            
            // 3. If original path had directory structure, try to preserve it
            if (saved.fileName.includes('/') || saved.fileName.includes('\\')) {
              const normalizedPath = saved.fileName.replace(/\\/g, '/')
              // Remove Windows drive letter if present
              const cleanPath = normalizedPath.replace(/^[A-Za-z]:\//, '').replace(/^[A-Za-z]:\\/, '')
              if (!pathsToTry.includes(cleanPath)) {
                pathsToTry.push(cleanPath)
              }
              // Try with files-upload prefix
              if (!cleanPath.startsWith('files-upload/')) {
                pathsToTry.push('files-upload/' + cleanPath)
              }
            }
            
            // Try each path until one works
            let loaded = false
            console.log(`[ProjectPersistence] 🔄 Attempting to auto-load model: "${saved.name || 'unnamed'}" (${saved.fileName})`)
            console.log(`[ProjectPersistence]   Will try ${pathsToTry.length} path variation(s)`)
            
            for (const pathToTry of pathsToTry) {
              try {
                if (pathsToTry.indexOf(pathToTry) < 3 || pathsToTry.length <= 5) {
                  console.log(`[ProjectPersistence]   Trying path ${pathsToTry.indexOf(pathToTry) + 1}/${pathsToTry.length}: ${pathToTry}`)
                }
                
                const loadedModel = await loadModel({ url: pathToTry })
                
                if (loadedModel && loadedModel.scene) {
                  obj = loadedModel.scene
                  if (loadedModel.sourceFile) {
                    fileRegistry.registerModelFile(saved.fileName, loadedModel.sourceFile)
                  }
                  // Mark as imported model
                  obj.userData.isModel = true
                  obj.userData.isImportedModel = true
                  obj.userData.fileName = saved.fileName
                  obj.userData.fileUrl = pathToTry
                  obj.userData.excludeFromSkyModifications = true
                  obj.userData.excludeFromWeatherModifications = true
                  
                  // Set fileName on all children
                  obj.traverse((child) => {
                    if (!child.userData.fileName) {
                      child.userData.fileName = saved.fileName
                    }
                  })
                  
                  // Restore transformations
                  if (saved.position) {
                    obj.position.set(saved.position.x, saved.position.y, saved.position.z)
                  }
                  if (saved.rotation) {
                    obj.rotation.set(saved.rotation.x, saved.rotation.y, saved.rotation.z)
                  }
                  if (saved.scale) {
                    obj.scale.set(saved.scale.x, saved.scale.y, saved.scale.z)
                  }
                  obj.visible = saved.visible !== false
                  
                  // Restore name and UUID
                  if (saved.name) {
                    obj.name = saved.name
                  }
                  if (saved.id) {
                    obj.uuid = saved.id
                  }
                  
                  // IMPORTANT: loadModel doesn't add to scene automatically
                  isExistingObject = false
                  
                  console.log(`[ProjectPersistence] ✅ Successfully auto-loaded model from: ${pathToTry}`)
                  loaded = true
                  break // Success! Stop trying other paths
                }
              } catch (pathError) {
                // This path didn't work, try next one
                // Log first few failures, then only debug for the rest
                if (pathsToTry.indexOf(pathToTry) < 3) {
                  console.log(`[ProjectPersistence]   Path attempt ${pathsToTry.indexOf(pathToTry) + 1}/${pathsToTry.length} failed: ${pathToTry}`)
                } else {
                  console.debug(`[ProjectPersistence]   Path failed: ${pathToTry} (${pathError instanceof Error ? pathError.message : String(pathError)})`)
                }
                continue
              }
            }
            
            // If all automatic attempts failed, mark as missing and prompt for file picker
            if (!loaded && !obj) {
              const requiresManualReload = (fileEntry as any)?.requiresManualReload || false
              const originalFileSize = (fileEntry as any)?.originalFileSize
              
              console.error(`[ProjectPersistence] ❌ Could not auto-load model "${saved.name || 'unnamed'}" (${saved.fileName})`)
              console.error(`[ProjectPersistence]   Tried ${pathsToTry.length} path(s):`)
              pathsToTry.slice(0, 5).forEach((path, idx) => {
                console.error(`[ProjectPersistence]     ${idx + 1}. ${path}`)
              })
              if (pathsToTry.length > 5) {
                console.error(`[ProjectPersistence]     ... and ${pathsToTry.length - 5} more`)
              }
              if (requiresManualReload) {
                console.error(`[ProjectPersistence]   - File was too large to embed (${originalFileSize ? (originalFileSize / 1024 / 1024).toFixed(2) + ' MB' : 'unknown size'})`)
              }
              console.error(`[ProjectPersistence] 💡 Will prompt for file picker to select: ${saved.fileName}`)
              
              // Track this as a missing file that needs to be loaded
              if (missingFiles && saved.type === 'imported' && saved.fileName) {
                missingFiles.push({ fileName: saved.fileName, savedObject: saved })
              }
              return null
            }
          }
        }
      }
    } else if (saved.type === 'primitive' && saved.primitiveType) {
      // Restore primitive
      let geometry: THREE.BufferGeometry
      const size = saved.primitiveSize || { x: 1, y: 1, z: 1 }

      switch (saved.primitiveType) {
        case 'box':
          geometry = new THREE.BoxGeometry(size.x, size.y, size.z)
          break
        case 'sphere':
          geometry = new THREE.SphereGeometry(size.x / 2, 32, 32)
          break
        case 'plane':
          geometry = new THREE.PlaneGeometry(size.x, size.y)
          break
        case 'cone':
          geometry = new THREE.ConeGeometry(size.x / 2, size.y, 32)
          break
        case 'cylinder':
          geometry = new THREE.CylinderGeometry(size.x / 2, size.x / 2, size.y, 32)
          break
        case 'torus':
          geometry = new THREE.TorusGeometry(size.x / 2, size.y / 4, 16, 100)
          break
        case 'tetrahedron':
          geometry = new THREE.TetrahedronGeometry(size.x / 2)
          break
        case 'octahedron':
          geometry = new THREE.OctahedronGeometry(size.x / 2)
          break
        default:
          geometry = new THREE.BoxGeometry(size.x, size.y, size.z)
      }

      const material = saved.materials.length > 0
        ? restoreMaterial(saved.materials[0])
        : new THREE.MeshStandardMaterial({ color: 0x888888 })

      obj = new THREE.Mesh(geometry, material)
      obj.name = saved.name
      obj.userData.isModel = true
      obj.userData.isImportedModel = true
      obj.castShadow = true
      obj.receiveShadow = true

      if (saved.primitiveType === 'plane') {
        material.side = THREE.DoubleSide
      }
    } else if (saved.type === 'polygon' && saved.polygonVertices) {
      // Restore polygon - this is complex, we'll create a basic representation
      // The full polygon restoration would require the polygon drawing system
      const shape = new THREE.Shape()
      if (saved.polygonVertices.length > 0) {
        const first = saved.polygonVertices[0]
        shape.moveTo(first.x, first.z) // Use x and z for 2D shape
        for (let i = 1; i < saved.polygonVertices.length; i++) {
          const v = saved.polygonVertices[i]
          shape.lineTo(v.x, v.z)
        }
        shape.lineTo(first.x, first.z) // Close the shape
      }

      const geometry = new THREE.ShapeGeometry(shape)
      const material = saved.materials.length > 0
        ? restoreMaterial(saved.materials[0])
        : new THREE.MeshBasicMaterial({ 
            color: 0x00ff00, 
            transparent: true, 
            opacity: saved.polygonFillOpacity || 0.5,
            side: THREE.DoubleSide 
          })

      obj = new THREE.Mesh(geometry, material)
      obj.name = saved.name
      obj.userData.isPolygon = true
      obj.userData.vertices = saved.polygonVertices.map(v => new THREE.Vector3(v.x, v.y, v.z))
      obj.userData.fillOpacity = saved.polygonFillOpacity || 0.5
    } else {
      // Generic object - create a placeholder
      // CRITICAL: Skip restoring empty "other" type objects (they appear as empty "Unnamed Object" entries)
      // Only restore if it has children or materials (actual content)
      const hasContent = (saved.children && saved.children.length > 0) || 
                         (saved.materials && saved.materials.length > 0) ||
                         (saved.userData && Object.keys(saved.userData).length > 0)
      
      if (!hasContent) {
        console.log(`[ProjectPersistence] Skipping restoration of empty "other" type object: "${saved.name}" (no content)`)
        return null
      }
      
      obj = new THREE.Group()
      obj.name = saved.name
    }

    // Apply transform (always apply, even for existing objects)
    if (obj) {
      obj.position.set(saved.position.x, saved.position.y, saved.position.z)
      obj.rotation.set(saved.rotation.x, saved.rotation.y, saved.rotation.z)
      obj.scale.set(saved.scale.x, saved.scale.y, saved.scale.z)
      obj.visible = saved.visible

      // Restore userData
      if (saved.userData) {
        Object.assign(obj.userData, saved.userData)
      }

      // DATA-1: Keep a stable per-occurrence id on imported roots (distinct from fileName).
      if (saved.type === 'imported') {
        const instanceId =
          (typeof saved.instanceId === 'string' && saved.instanceId.trim() !== ''
            ? saved.instanceId
            : null) ||
          ensureInstanceId(obj.userData, saved.id || obj.uuid)
        obj.userData.instanceId = instanceId
      }
      
      // Mark that this object was restored (so we don't add it twice)
      obj.userData._restoredFromProject = true

      // Restore materials if it's a mesh (always restore, even for existing objects to apply material modifications)
      if (obj instanceof THREE.Mesh && saved.materials.length > 0) {
        if (saved.materials.length === 1) {
          const restoredMat = restoreMaterial(saved.materials[0], Array.isArray(obj.material) ? obj.material[0] : obj.material)
          // If it's an existing object, we need to update the material in place or replace it
          if (isExistingObject && obj.material) {
            // Update existing material properties
            if (obj.material instanceof THREE.Material) {
              const existingMat = Array.isArray(obj.material) ? obj.material[0] : obj.material
              // Copy properties from restored material to existing
              if (restoredMat instanceof THREE.MeshStandardMaterial && existingMat instanceof THREE.MeshStandardMaterial) {
                existingMat.color.copy(restoredMat.color)
                existingMat.roughness = restoredMat.roughness
                existingMat.metalness = restoredMat.metalness
                existingMat.opacity = restoredMat.opacity
                existingMat.transparent = restoredMat.transparent
                if (restoredMat.emissive && existingMat.emissive) {
                  existingMat.emissive.copy(restoredMat.emissive)
                }
                existingMat.needsUpdate = true
              } else {
                // If material types don't match, replace it
                obj.material = restoredMat
              }
            }
          } else {
            obj.material = restoredMat
          }
        } else {
          const previous = Array.isArray(obj.material) ? obj.material : [obj.material]
          const cache = new Map<string, THREE.Texture>()
          obj.material = saved.materials.map((m, index) => restoreMaterial(m, previous[index], cache))
        }
      }

      // Restore children
      if (saved.children && saved.children.length > 0) {
        const isLoadedImportWithHierarchy =
          saved.type === 'imported' &&
          Boolean(obj.userData.isImportedModel || obj.userData.isModel) &&
          obj.children.length > 0

        if (isLoadedImportWithHierarchy) {
          // DATA-1: Apply saved descendant state onto the loaded asset tree in place.
          // Do not recreate loaded descendants as empty Group placeholders.
          applySavedHierarchyInPlace(obj, saved.children)
          applySavedMaterialsToHierarchy(obj, saved.children)
        } else {
          for (const childSaved of saved.children) {
            const child = await restoreSceneObject(childSaved, scene, viewer, missingFiles)
            if (child) {
              obj.add(child)
            }
          }
        }
      }
    }
  } catch (error) {
    if (error instanceof ProjectScenePreservedError) throw error
    console.error(`[ProjectPersistence] Failed to restore object "${saved.name}":`, error)
    return null
  }

  return obj
}

// Restore all scene objects
const restoreSceneObjects = async (
  savedObjects: SavedSceneObject[],
  scene: THREE.Scene,
  viewer: any
): Promise<Array<{ fileName: string; savedObject: SavedSceneObject }>> => {
  // Track missing files that need to be loaded
  const missingFiles: Array<{ fileName: string; savedObject: SavedSceneObject }> = []

  // DATA-2: Keep the live scene intact until the new roots are fully staged.
  const previousRoots = collectProjectOwnedSceneRoots(scene)
  const fileNamesToRestore = new Set(
    savedObjects.filter((obj) => obj.type === 'imported' && obj.fileName).map((obj) => obj.fileName!)
  )
  if (previousRoots.length > 0) {
    console.log(
      `[ProjectPersistence] Staging restore with ${previousRoots.length} existing model(s) kept until success`
    )
    console.log(
      `[ProjectPersistence]   Will restore ${fileNamesToRestore.size} model(s) from snapshot:`,
      Array.from(fileNamesToRestore).join(', ')
    )
  }

  const stagedRoots: THREE.Object3D[] = []
  let restoredCount = 0
  let failedCount = 0
  let unrecoverableImportedFailureCount = 0
  const failedObjects: Array<{ name: string; fileName?: string; error?: string }> = []

  console.log(`[ProjectPersistence] Starting restoration of ${savedObjects.length} object(s)...`)
  // The flag means "restored during this pass". A previous open leaves it set,
  // and a later corrupt file would otherwise reuse the live model and report success.
  scene.traverse((obj) => {
    if (obj.userData?._restoredFromProject) delete obj.userData._restoredFromProject
  })

  try {
    for (let i = 0; i < savedObjects.length; i++) {
      const saved = savedObjects[i]
      try {
        if (i % 10 === 0 && i > 0) {
          console.log(`[ProjectPersistence] Progress: ${i}/${savedObjects.length} objects processed...`)
        }

        const obj = await restoreSceneObject(saved, scene, viewer, missingFiles)
        if (obj) {
          // Stage only top-level roots; nested children are parented under their restored root.
          const isTopLevel =
            !obj.parent || obj.parent === scene || previousRoots.includes(obj)
          if (isTopLevel && !stagedRoots.includes(obj)) {
            stagedRoots.push(obj)
          }

          if (obj.userData.isModel || obj.userData.isImportedModel) {
            let meshCount = 0
            obj.traverse((child) => {
              if (child instanceof THREE.Mesh) {
                meshCount++
              }
            })
            console.log(
              `[ProjectPersistence] Staged model "${saved.name || saved.fileName || 'unnamed'}" (${meshCount} mesh(es), visible: ${obj.visible})`
            )
          }

          restoredCount++
        } else {
          failedCount++
          const isRecoverableMissingFile = missingFiles.some(
            ({ savedObject }) => savedObject === saved
          )
          if (saved.type === 'imported' && !isRecoverableMissingFile) {
            unrecoverableImportedFailureCount++
          }
          const errorMsg = `Failed to restore object: ${saved.name || saved.fileName || 'unnamed'}`
          console.warn(`[ProjectPersistence] ⚠️ ${errorMsg}`)
          failedObjects.push({
            name: saved.name || 'unnamed',
            fileName: saved.fileName,
            error: 'restoreSceneObject returned null'
          })
        }
      } catch (error) {
        if (error instanceof ProjectScenePreservedError) throw error
        failedCount++
        if (saved.type === 'imported') {
          unrecoverableImportedFailureCount++
        }
        const errorMsg = error instanceof Error ? error.message : String(error)
        console.error(
          `[ProjectPersistence] ❌ Error restoring object "${saved.name || saved.fileName || 'unnamed'}":`,
          error
        )
        failedObjects.push({
          name: saved.name || 'unnamed',
          fileName: saved.fileName,
          error: errorMsg
        })
      }
    }

    // A decoder/loader failure is not a valid partial project, even when sibling roots
    // staged successfully. Abort before commit so the outer transaction can roll back.
    if (unrecoverableImportedFailureCount > 0) {
      const detail = failedObjects
        .map((failed) => failed.fileName || failed.name)
        .filter(Boolean)
        .slice(0, 6)
        .join(', ')
      throw new ProjectScenePreservedError(
        `Project was not opened because ${unrecoverableImportedFailureCount} model(s) could not be restored${detail ? ` (${detail})` : ''}. The current scene was not replaced.`
      )
    }

    // Missing assets are a recoverable state: commit the snapshot's empty staging set,
    // then let applyProjectSnapshot open the existing missing-file picker. A hard load
    // failure with no recoverable filename still aborts and preserves the previous scene.
    if (savedObjects.length > 0 && restoredCount === 0 && missingFiles.length === 0) {
      throw new ProjectScenePreservedError(
        'Project was not opened because no objects could be restored. The current scene was not replaced.'
      )
    }

    // Atomic commit: only now remove previous roots / attach staged ones.
    commitSceneObjectSwap(scene, previousRoots, stagedRoots)
    // The empty-state overlay reads the live scene only when sceneRevision changes.
    // applyProjectObjects bumps that revision before these roots exist, so publish
    // the committed scene or a restored model stays hidden behind "No model loaded".
    useAppStore.getState().markSceneRevision()
    console.log(
      `[ProjectPersistence] ✅ Atomic scene swap committed (${stagedRoots.length} root(s), removed ${previousRoots.filter((r) => !stagedRoots.includes(r)).length})`
    )
  } catch (error) {
    // Hard failure before commit — discard staged orphans and keep the previous scene.
    discardStagedSceneRoots(scene, stagedRoots)
    console.error(
      `[ProjectPersistence] ❌ Scene restore aborted; previous scene preserved:`,
      error
    )
    throw error
  }
  
  // Log failed objects details
  if (failedObjects.length > 0) {
    console.error(`[ProjectPersistence] ========================================`)
    console.error(`[ProjectPersistence] ❌ FAILED OBJECTS DETAILS:`)
    failedObjects.forEach((failed, idx) => {
      console.error(`[ProjectPersistence]   ${idx + 1}. "${failed.name}"${failed.fileName ? ` (${failed.fileName})` : ''}`)
      if (failed.error) {
        console.error(`[ProjectPersistence]      Error: ${failed.error}`)
      }
    })
    console.error(`[ProjectPersistence] ========================================`)
  }
  
  console.log(`[ProjectPersistence] ========================================`)
  console.log(`[ProjectPersistence] Restore summary: ${restoredCount} restored, ${failedCount} failed out of ${savedObjects.length} total`)
  if (failedCount > 0) {
    console.error(`[ProjectPersistence] ⚠️ ${failedCount} object(s) failed to restore. Check logs above for details.`)
  }
  if (missingFiles.length > 0) {
    console.error(`[ProjectPersistence] ⚠️ ${missingFiles.length} model file(s) need to be loaded manually:`)
    missingFiles.forEach(({ fileName }) => {
      console.error(`[ProjectPersistence]   - ${fileName}`)
    })
  }
  console.log(`[ProjectPersistence] ========================================`)
  
  // CRITICAL: Verify models are actually visible in the scene
  // Only check top-level objects (direct children of scene), not child objects
  console.log(`[ProjectPersistence] Verifying restored models in scene...`)
  let visibleModelCount = 0
  let hiddenModelCount = 0
  let missingModelCount = 0
  const missingModelNames: string[] = []
  
  // First, check which models from the snapshot were supposed to be restored
  const expectedModelNames = new Set<string>()
  savedObjects.forEach(saved => {
    if (saved.type === 'imported' && saved.fileName) {
      expectedModelNames.add(saved.fileName)
    }
  })
  
  for (const obj of scene.children) {
    // Only check direct children of scene that are marked as models
    if (obj.userData.isModel || obj.userData.isImportedModel) {
      if (obj.visible) {
        visibleModelCount++
        // Count meshes in this model (traverse only this object and its children)
        let meshCount = 0
        obj.traverse((child) => {
          if (child instanceof THREE.Mesh && child.visible) {
            meshCount++
          }
        })
        console.log(`[ProjectPersistence] ✅ Model "${obj.name || 'unnamed'}" (${obj.userData.fileName || 'no file'}) is visible with ${meshCount} visible mesh(es)`)
      } else {
        hiddenModelCount++
        console.warn(`[ProjectPersistence] ⚠️ Model "${obj.name || 'unnamed'}" (${obj.userData.fileName || 'no file'}) is hidden (visible=false)`)
      }
    }
  }
  
  // Check for missing models
  // CRITICAL: Check both fileName and traverse children to find models
  // Also handle case-insensitive matching and path variations
  // IMPORTANT: GLTF models often have root named "Scene", so we need to check userData.fileName
  expectedModelNames.forEach(fileName => {
    let found = false
    const fileNameLower = fileName.toLowerCase()
    const fileNameBase = fileName.split('/').pop()?.split('\\').pop()?.toLowerCase() || fileNameLower
    
    // First check direct children
    for (const obj of scene.children) {
      if (obj.userData.isModel || obj.userData.isImportedModel) {
        const objFileName = obj.userData.fileName
        if (objFileName) {
          const objFileNameLower = objFileName.toLowerCase()
          const objFileNameBase = objFileName.split('/').pop()?.split('\\').pop()?.toLowerCase() || objFileNameLower
          
          // Match by exact fileName, case-insensitive fileName, or base filename
          if (objFileName === fileName || 
              objFileNameLower === fileNameLower || 
              objFileNameBase === fileNameBase) {
            found = true
            console.log(`[ProjectPersistence] ✅ Found model "${fileName}" as "${obj.name || 'unnamed'}" (fileName: ${objFileName})`)
            break
          }
        }
      }
      
      // Also check if any child has this fileName (for GLTF scenes where root might be named "Scene")
      obj.traverse((child) => {
        if ((child.userData.isModel || child.userData.isImportedModel) && child.userData.fileName) {
          const childFileName = child.userData.fileName
          const childFileNameLower = childFileName.toLowerCase()
          const childFileNameBase = childFileName.split('/').pop()?.split('\\').pop()?.toLowerCase() || childFileNameLower
          
          if (childFileName === fileName || 
              childFileNameLower === fileNameLower || 
              childFileNameBase === fileNameBase) {
            found = true
            console.log(`[ProjectPersistence] ✅ Found model "${fileName}" in child "${child.name || 'unnamed'}" (fileName: ${childFileName})`)
          }
        }
      })
      if (found) break
    }
    
    if (!found) {
      // Additional check: look for models that were loaded but might have different fileName format
      // This handles cases where the fileName might have been modified or the model structure changed
      console.warn(`[ProjectPersistence] ⚠️ Model "${fileName}" not found in scene. Checking all models...`)
      for (const obj of scene.children) {
        if (obj.userData.isModel || obj.userData.isImportedModel) {
          console.log(`[ProjectPersistence]   Found model: name="${obj.name}", fileName="${obj.userData.fileName}", visible=${obj.visible}`)
        }
      }
      
      missingModelCount++
      missingModelNames.push(fileName)
    }
  })
  
  console.log(`[ProjectPersistence] Scene verification: ${visibleModelCount} visible model(s), ${hiddenModelCount} hidden model(s), ${missingModelCount} missing model(s)`)
  if (missingModelCount > 0) {
    console.error(`[ProjectPersistence] ❌ Missing models that should have been restored:`)
    missingModelNames.forEach(fileName => {
      console.error(`[ProjectPersistence]   - ${fileName}`)
    })
    console.error(`[ProjectPersistence] 💡 These models were not found in the registry and had no URL. They may need to be manually reloaded.`)
  }
  
  // Update bounding boxes if available
  if (viewer && (viewer as any).updateBoundingBoxes) {
    setTimeout(() => {
      (viewer as any).updateBoundingBoxes()
    }, 100)
  }
  
  // Return missing files for automatic loading
  return missingFiles
}

// Flag to prevent auto-loading while a project is being loaded
let isProjectLoading = false

export function isProjectCurrentlyLoading(): boolean {
  return isProjectLoading
}

type StorageValueSnapshot = {
  available: boolean
  value: string | null
}

const captureStorageValue = (key: string): StorageValueSnapshot => {
  try {
    if (typeof localStorage === 'undefined') return { available: false, value: null }
    return { available: true, value: localStorage.getItem(key) }
  } catch {
    return { available: false, value: null }
  }
}

const restoreStorageValue = (key: string, snapshot: StorageValueSnapshot): void => {
  if (!snapshot.available || typeof localStorage === 'undefined') return
  if (snapshot.value === null) {
    localStorage.removeItem(key)
  } else {
    localStorage.setItem(key, snapshot.value)
  }
}

function scopedFileKey(entry: NonNullable<SavedProject['store']['modelFiles']>[number]) {
  return entry.assetId ?? (entry.dependencyOf ? JSON.stringify([entry.dependencyOf, entry.fileName]) : entry.fileName)
}

export async function applyProjectSnapshot(snapshot: SavedProject, attachments: ReadonlyMap<string, File> = new Map()): Promise<void> {
  if (
    snapshot.version !== 1 &&
    snapshot.version !== 2 &&
    snapshot.version !== 3 &&
    snapshot.version !== 4 &&
    snapshot.version !== 5 &&
    snapshot.version !== 6 && snapshot.version !== 7
  ) {
    throw new Error(`Unsupported project snapshot version: ${snapshot.version}`)
  }
  
  let viewer = getSharedViewer()
  for (let attempt = 0; !viewer && attempt < 50; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100))
    viewer = getSharedViewer()
  }
  if (!viewer) throw new Error('Could not open the project because the 3D viewport is unavailable. Your scene was preserved.')
  const previousStoreState = useAppStore.getState()
  const previousFileRegistryState = fileRegistry.captureState()
  const previousMenuStorage = captureStorageValue(MENU_STORAGE_KEY)
  const previousHotspotStorage = captureStorageValue(HOTSPOTS_STORAGE_KEY)
  const previousProjectRoots = viewer
    ? collectProjectOwnedSceneRoots(viewer.scene)
    : []
  const previousCameraState = viewer && typeof viewer.getCameraState === 'function'
    ? viewer.getCameraState()
    : null
  const hadPreviousSnapshot = Boolean(
    viewer && Object.prototype.hasOwnProperty.call(viewer, 'lastLoadedSnapshot')
  )
  const previousLoadedSnapshot = viewer ? (viewer as any).lastLoadedSnapshot : undefined

  // Set flag to prevent auto-loading during project restoration
  isProjectLoading = true

  try {
  // A project owns its own asset namespace. Clear stale same-name files and URLs before
  // registering this snapshot; the catch path restores the prior namespace on failure.
  fileRegistry.clear()
  // LIFE-1: abort in-flight viewer imports so they cannot attach after restore begins
  bumpViewerSessionGeneration('project restore started')

  const setMenuLayout = useAppStore.getState().setMenuLayout
  const saveMenuLayout = useAppStore.getState().saveMenuLayoutToStorage

  const layoutInput =
    snapshot.menuRowBreaks && snapshot.menuRowBreaks
      ? { layout: snapshot.menuLayout, rowBreaks: snapshot.menuRowBreaks }
      : snapshot.menuLayout

  setMenuLayout(layoutInput)
  saveMenuLayout()

  applyStoreSelections(snapshot.store.selections)
  applyLighting(snapshot.store.lighting)
  await restoreHdr(snapshot.store.hdr)
  applyWeather(snapshot.store.weather)
  applyRendering(snapshot.store.rendering)
  
  // Phase 3: missing projectObjects → rebuild registry from scene after restore
  const legacyMissingProjectObjects = snapshot.store.projectObjects == null

  // Restore new settings (version 3+)
  if (snapshot.version >= 3) {
    if (snapshot.store.water) {
      applyWater(snapshot.store.water)
    }
    if (snapshot.store.pathTracer) {
      applyPathTracer(snapshot.store.pathTracer)
    }
    if (snapshot.store.postProcessing) {
      applyPostProcessing(snapshot.store.postProcessing)
    }
    if (snapshot.store.places) {
      applyPlaces(snapshot.store.places)
    }
    if (snapshot.store.osmBuildings) {
      applyOSMBuildings(snapshot.store.osmBuildings)
    }
    if (snapshot.store.streetsGL) {
      applyStreetsGL(snapshot.store.streetsGL)
    }
    // Phase 2: restore registry before scene stamp / ResyncCoordinator re-add
    if (snapshot.store.projectObjects) {
      applyProjectObjects(snapshot.store.projectObjects)
    } else {
      // Legacy projects: clear stale in-memory registry so load does not mix sessions
      applyProjectObjects([])
    }
    // Apply after streetsGL so explicit project renderMode wins over overlay fallback
    if (snapshot.store.renderMode) {
      applyRenderMode(snapshot.store.renderMode)
    } else if (snapshot.store.streetsGL?.iframeOverlay) {
      // Legacy projects: overlay saved without renderMode → ensure iframe can mount
      applyRenderMode('hybrid')
    }
    if (snapshot.store.cameraBounds) {
      applyCameraBounds(snapshot.store.cameraBounds)
    }
    if (snapshot.store.gridSize !== undefined) {
      useAppStore.setState({ gridSize: snapshot.store.gridSize })
    }
  }
  
  restoreCameraViews(snapshot.store.cameraViews, snapshot.store.cameraViewThumbnails)

  // Always replace the previous session's hotspots. Legacy projects and v4+
  // snapshots without this optional field intentionally restore an empty list.
  try {
    const restoredHotspots = normalizeRestoredHotspotProjectState(
      snapshot.version,
      snapshot.store.hotspots
    )
    localStorage.setItem(HOTSPOTS_STORAGE_KEY, JSON.stringify(restoredHotspots))
    announceHotspotProjectRestore(restoredHotspots)
    console.log(`[ProjectPersistence] Restored ${restoredHotspots.length} hotspot(s)`)
  } catch (e) {
    console.warn('[ProjectPersistence] Failed to restore hotspots:', e)
  }

  if (viewer) {
    // CRITICAL: Store snapshot on viewer so it can be accessed during restoration
    // This is needed for restoring .bin files and textures that are referenced in GLTF files
    (viewer as any).lastLoadedSnapshot = snapshot
    
    // CRITICAL: Restore model files to registry FIRST (before restoring scene objects)
    // This ensures embedded model files are available when restoreSceneObject tries to load them
    if (snapshot.version >= 5 && snapshot.store.modelFiles && snapshot.store.modelFiles.length > 0) {
      console.log(`[ProjectPersistence] Restoring ${snapshot.store.modelFiles.length} model file(s) to registry...`)
      
      for (const modelFile of snapshot.store.modelFiles) {
        const key = scopedFileKey(modelFile)
        if (modelFile.archivePath) {
          const file = attachments.get(modelFile.archivePath)
          if (!file) throw new Error('Missing project attachment: ' + modelFile.fileName)
          fileRegistry.registerModelFile(key, file, Boolean(modelFile.assetId || modelFile.dependencyOf))
          continue
        }
        // If file data is embedded, restore it to registry
        if (modelFile.fileData) {
          try {
            // Validate base64 string before decoding
            if (!modelFile.fileData || typeof modelFile.fileData !== 'string') {
              console.warn(`[ProjectPersistence] Invalid fileData for ${modelFile.fileName}: expected string, got ${typeof modelFile.fileData}`)
              continue
            }
            
            // Remove any whitespace that might have been introduced during JSON serialization
            const cleanBase64 = modelFile.fileData.trim().replace(/\s/g, '')
            
            // Decode base64 to ArrayBuffer
            const arrayBuffer = base64ToArrayBuffer(cleanBase64)
            
            // Validate ArrayBuffer size (should be > 0)
            if (!arrayBuffer || arrayBuffer.byteLength === 0) {
              console.warn(`[ProjectPersistence] Invalid ArrayBuffer for ${modelFile.fileName}: size is 0`)
              continue
            }
            
            // Exact padding-aware check avoids false warnings for payloads ending in '=' / '=='.
            const expectedDecodedSize = getBase64DecodedByteLength(cleanBase64)
            if (arrayBuffer.byteLength !== expectedDecodedSize) {
              console.warn(`[ProjectPersistence] ArrayBuffer size validation warning for ${modelFile.fileName}: ` +
                `decoded size=${arrayBuffer.byteLength}, expected ${expectedDecodedSize} ` +
                `(base64 length=${cleanBase64.length})`)
              // Continue anyway - might still be valid
            }
            
            // Create Blob and File with proper MIME type based on file extension
            const fileName = modelFile.fileName || 'model.glb'
            const extension = fileName.toLowerCase().split('.').pop() || 'glb'
            let mimeType = 'application/octet-stream'
            if (extension === 'gltf') {
              mimeType = 'model/gltf+json'
            } else if (extension === 'glb') {
              mimeType = 'model/gltf-binary'
            } else if (extension === 'fbx') {
              mimeType = 'application/octet-stream'
            }
            
            // CRITICAL: Create File directly from ArrayBuffer (not wrapped in Blob)
            // This ensures the FileReader in GLTF loader can properly read the binary data
            const file = new File([arrayBuffer], fileName, { 
              type: mimeType,
              lastModified: Date.now()
            })
            
            // Validate file size matches ArrayBuffer size
            if (file.size !== arrayBuffer.byteLength) {
              console.error(`[ProjectPersistence] ❌ File size mismatch for ${fileName}: file.size=${file.size}, arrayBuffer.byteLength=${arrayBuffer.byteLength}`)
              // Try alternative: create from Uint8Array view
              const uint8Array = new Uint8Array(arrayBuffer)
              const fileAlt = new File([uint8Array], fileName, { 
                type: mimeType,
                lastModified: Date.now()
              })
              if (fileAlt.size === arrayBuffer.byteLength) {
                console.log(`[ProjectPersistence] ✅ Created File from Uint8Array (size matches)`)
                fileRegistry.registerModelFile(key, fileAlt, Boolean(modelFile.assetId || modelFile.dependencyOf))
                console.log(`[ProjectPersistence] ✅ Restored embedded model file: ${fileName} (${(fileAlt.size / 1024 / 1024).toFixed(2)} MB, buffer: ${arrayBuffer.byteLength} bytes)`)
                continue
              } else {
                console.error(`[ProjectPersistence] ❌ Alternative File creation also failed: fileAlt.size=${fileAlt.size}`)
                continue
              }
            }
            
            // Additional validation: Check if GLB/GLTF file has valid header
            if (extension === 'glb' || extension === 'gltf') {
              const headerView = new Uint8Array(arrayBuffer.slice(0, 4))
              // GLB files start with "glTF" magic number (0x46546C67)
              // GLTF JSON files start with "{" or whitespace
              if (extension === 'glb') {
                const magic = (headerView[3] << 24) | (headerView[2] << 16) | (headerView[1] << 8) | headerView[0]
                if (magic !== 0x46546C67) {
                  console.warn(`[ProjectPersistence] ⚠️ GLB file ${fileName} has invalid magic number: 0x${magic.toString(16)} (expected 0x46546C67)`)
                  // Continue anyway - might still be valid
                }
              }
            }
            
            fileRegistry.registerModelFile(key, file, Boolean(modelFile.assetId || modelFile.dependencyOf))
            console.log(`[ProjectPersistence] ✅ Restored embedded model file: ${fileName} (${(file.size / 1024 / 1024).toFixed(2)} MB, buffer: ${arrayBuffer.byteLength} bytes)`)
          } catch (error) {
            console.error(`[ProjectPersistence] Failed to restore embedded model file ${modelFile.fileName}:`, error)
            // Continue with other files even if one fails
          }
        } else if (modelFile.fileUrl) {
          // Model file is referenced by URL - try to load it
          try {
            console.log(`[ProjectPersistence] Attempting to load referenced model file from URL: ${modelFile.fileName}`)
            // Check if it's a blob URL or data URL (these are safe to load)
            if (modelFile.fileUrl.startsWith('blob:') || modelFile.fileUrl.startsWith('data:')) {
              // For blob/data URLs, we can't directly create a File object, but we can try to load from URL
              // Store the URL in userData so restoreSceneObject can use it
              // Note: We don't register a null file, just store the URL
              fileRegistry.registerModelFileUrl(modelFile.fileName, modelFile.fileUrl)
              console.log(`[ProjectPersistence] ✅ Registered model file URL (blob/data) for ${modelFile.fileName}`)
            } else {
              // External URL - we'll try to load it when restoring the scene object
              // Try to fetch and register the file if it's a non-blob/data URL
              if (modelFile.fileUrl.startsWith('http://') || modelFile.fileUrl.startsWith('https://')) {
                try {
                  const response = await fetch(modelFile.fileUrl)
                  if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`)
                  const blob = await response.blob()
                  const file = new File([blob], modelFile.fileName, { type: blob.type })
                  fileRegistry.registerModelFile(modelFile.fileName, file)
                  console.log(`[ProjectPersistence] ✅ Fetched and registered referenced model file: ${modelFile.fileName}`)
                } catch (error) {
                  console.warn(`[ProjectPersistence] Failed to fetch or register model file from URL ${modelFile.fileName}:`, error)
                  // Still register the URL even if fetch fails, so restoreSceneObject can try to load it
                  fileRegistry.registerModelFileUrl(modelFile.fileName, modelFile.fileUrl)
                }
              } else {
                // Other URL types - just store the URL
                fileRegistry.registerModelFileUrl(modelFile.fileName, modelFile.fileUrl)
                console.log(`[ProjectPersistence] ✅ Registered external model file URL for ${modelFile.fileName}`)
              }
            }
          } catch (error) {
            console.warn(`[ProjectPersistence] Failed to register model file URL ${modelFile.fileName}:`, error)
          }
        } else {
          console.log(`[ProjectPersistence] Model file ${modelFile.fileName} is referenced (not embedded and no URL). Please ensure the file is available.`)
        }
      }
    } else if (snapshot.version >= 4 && snapshot.store.modelFiles && snapshot.store.modelFiles.length > 0) {
      // Legacy version 4 - just log
      console.log(`[ProjectPersistence] Project contains ${snapshot.store.modelFiles.length} model file(s):`, 
        snapshot.store.modelFiles.map(f => f.fileName).join(', '))
      console.log('[ProjectPersistence] 💡 Note: Model files are referenced by name. Make sure they are available when loading the project.')
    }

    // Restore camera state (continues where you left off)
    const { camera } = snapshot
    const position = new THREE.Vector3(camera.position.x, camera.position.y, camera.position.z)
    const target = new THREE.Vector3(camera.target.x, camera.target.y, camera.target.z)
    viewer.setCameraState(position, target, false)

    // Restore scene objects (version 3+)
    // Model files are now in registry, so restoreSceneObject can load them if needed
    if (snapshot.version >= 3 && snapshot.sceneObjects && snapshot.sceneObjects.length > 0) {
      console.log(`[ProjectPersistence] ========================================`)
      console.log(`[ProjectPersistence] Restoring ${snapshot.sceneObjects.length} scene object(s)...`)
      console.log(`[ProjectPersistence] ========================================`)
      
      let missingFiles: Array<{ fileName: string; savedObject: SavedSceneObject }> = []
      try {
        missingFiles = await restoreSceneObjects(snapshot.sceneObjects, viewer.scene, viewer)
        console.log('[ProjectPersistence] ✅ Scene objects restoration completed')
      } catch (restoreError) {
        console.error(`[ProjectPersistence] ❌ CRITICAL ERROR during scene restoration:`, restoreError)
        console.error(`[ProjectPersistence] Error details:`, {
          message: restoreError instanceof Error ? restoreError.message : String(restoreError),
          stack: restoreError instanceof Error ? restoreError.stack : undefined,
          sceneObjectsCount: snapshot.sceneObjects.length
        })
        // DATA-2: Do not continue with a half-applied project when scene restore aborts.
        throw restoreError
      }
      
      // Automatically prompt for missing files
      if (missingFiles.length > 0) {
        console.log(`[ProjectPersistence] 📋 ${missingFiles.length} file(s) need to be loaded:`, missingFiles.map(f => f.fileName).join(', '))
        try {
          await promptForMissingFiles(missingFiles, viewer)
        } catch (promptError) {
          console.error(`[ProjectPersistence] Failed to prompt for missing files:`, promptError)
          throw promptError
        }
      }
      
      // Restore selected object if it exists
      if (snapshot.store.selectedObjectId) {
        const selectedObject = viewer.scene.getObjectByProperty('uuid', snapshot.store.selectedObjectId)
        if (selectedObject) {
          useAppStore.getState().setSelectedObject(selectedObject)
          console.log('[ProjectPersistence] ✅ Selected object restored')
        }
      }

      // Phase 3: legacy / scene-only — rebuild registry from restored scene so channel
      // defaults + presence absent exist before ResyncCoordinator (never copy Three.js hide).
      if (legacyMissingProjectObjects) {
        const streetsGLContext =
          !!snapshot.store.streetsGL?.iframeOverlay ||
          snapshot.store.renderMode === 'city' ||
          snapshot.store.renderMode === 'hybrid'
        const rebuilt = rebuildProjectObjectsFromSceneForLegacyLoad(viewer.scene, {
          streetsGLContext
        })
        if (rebuilt.length > 0) {
          applyProjectObjects(rebuilt)
          console.log(
            `[ProjectPersistence] Phase 3: rebuilt ${rebuilt.length} project object(s) from legacy scene`
          )
        }
      }

      // Phase 2/3: stamp restored registry Streets GL fields onto live meshes
      // (anchors + streetsGLVisible + ids). ResyncCoordinator re-adds when bridge is ready.
      const registry = useAppStore.getState().projectObjects
      if (registry.length > 0) {
        const stamped = applyStreetsGLRegistryToScene(viewer.scene, registry)
        console.log(
          `[ProjectPersistence] Stamped Streets GL registry onto ${stamped} scene object(s)`
        )
      }
    } else if (snapshot.version >= 3 && Array.isArray(snapshot.sceneObjects)) {
      commitSceneObjectSwap(viewer.scene, previousProjectRoots, [])
      console.log('[ProjectPersistence] Restored an empty project scene')
    }

    // Final summary
    console.log(`[ProjectPersistence] ========================================`)
    console.log(`[ProjectPersistence] 📊 PROJECT RESTORATION SUMMARY`)
    console.log(`[ProjectPersistence] ========================================`)
    const totalModels = snapshot.sceneObjects?.filter(obj => obj.type === 'imported').length || 0
    const loadedModels = Array.from(viewer.scene.children).filter(obj =>
      obj.userData.isModel || obj.userData.isImportedModel
    )
    const visibleModels = loadedModels.filter(obj => obj.visible).length
    console.log(`[ProjectPersistence] Expected models: ${totalModels}`)
    console.log(`[ProjectPersistence] Loaded models in scene: ${loadedModels.length}`)
    console.log(`[ProjectPersistence] Visible models in scene: ${visibleModels}`)
    if (totalModels > loadedModels.length) {
      console.warn(`[ProjectPersistence] ⚠️ ${totalModels - loadedModels.length} model(s) failed to load. Check console for details.`)
    } else if (loadedModels.length > 0) {
      console.log(`[ProjectPersistence] ✅ All models loaded successfully!`)
    }
    console.log(`[ProjectPersistence] ========================================`)
    
    // After project restoration, if Pagani model is not in the scene and auto-load is enabled,
    // auto-load it (but only if it wasn't in the snapshot)
    const hasPagani = Array.from(viewer.scene.children).some(obj => 
      (obj.userData.isModel || obj.userData.isImportedModel) &&
      obj.userData.fileName && 
      obj.userData.fileName.includes('Pagani')
    )
    
    if (import.meta.env.VITE_ENABLE_SHOWCASE_AUTOLOAD === 'true' && !hasPagani) {
      // Check if Pagani was supposed to be in the snapshot
      const paganiInSnapshot = snapshot.sceneObjects?.some(obj => 
        obj.type === 'imported' && 
        obj.fileName && 
        obj.fileName.includes('Pagani')
      )
      
      if (!paganiInSnapshot) {
        // Pagani wasn't in snapshot, so auto-load it after a short delay
        console.log(`[ProjectPersistence] Pagani model not in snapshot and not in scene - will auto-load after restoration`)
        const postRestoreSessionGeneration = getViewerSessionGeneration()
        const restoreViewer = viewer
        setTimeout(async () => {
          try {
            if (
              getViewerSessionGeneration() !== postRestoreSessionGeneration ||
              getSharedViewer() !== restoreViewer
            ) {
              console.log('[ProjectPersistence] Skipping post-restore Pagani auto-load: viewer session changed')
              return
            }
            const hasNonAutoModels = restoreViewer.scene.children.some(
              (obj) =>
                (obj.userData?.isModel || obj.userData?.isImportedModel) &&
                !obj.userData?.isAutoLoaded
            )
            if (hasNonAutoModels) {
              console.log('[ProjectPersistence] Skipping post-restore Pagani auto-load: project models present')
              return
            }

            const autoLoadPath = 'files-upload/Pagani-glb/Pagani Utopia 2023.gltf'
            const loadedModel = await loadModel({ url: autoLoadPath })
            
            if (loadedModel && loadedModel.scene) {
              if (
                getViewerSessionGeneration() !== postRestoreSessionGeneration ||
                getSharedViewer() !== restoreViewer
              ) {
                discardStaleLoadedModel(loadedModel)
                console.log('[ProjectPersistence] Discarded stale post-restore Pagani auto-load')
                return
              }

              // Mark as auto-loaded model
              loadedModel.scene.userData.isModel = true
              loadedModel.scene.userData.isImportedModel = true
              loadedModel.scene.userData.isAutoLoaded = true
              loadedModel.scene.userData.fileName = 'Pagani Utopia 2023.gltf'
              loadedModel.scene.userData.fileUrl = autoLoadPath
              loadedModel.scene.userData.excludeFromSkyModifications = true
              loadedModel.scene.userData.excludeFromWeatherModifications = true
              
              // Add to scene
              restoreViewer.scene.add(loadedModel.scene)
              
              if (loadedModel.sourceFile) {
                fileRegistry.registerModelFile('Pagani Utopia 2023.gltf', loadedModel.sourceFile)
              }
              
              console.log(`[ProjectPersistence] ✅ Auto-loaded Pagani model after project restoration`)
            }
          } catch (error) {
            console.warn(`[ProjectPersistence] Failed to auto-load Pagani after project restoration:`, error)
          }
        }, 500)
      }
    }
  }

  if (viewer) {
    disposeDetachedSceneRoots(viewer.scene, previousProjectRoots)
  }
  } catch (error) {
    // DATA-2: roll back settings/registry/storage as well as the scene when restoration
    // aborts. This prevents a syntactically valid but unloadable project from leaving a
    // hybrid of the old scene and the failed project's settings.
    const failedHdrUrl = useAppStore.getState().hdrUrl
    if (
      typeof failedHdrUrl === 'string' &&
      failedHdrUrl !== previousStoreState.hdrUrl &&
      failedHdrUrl.startsWith('blob:')
    ) {
      try {
        URL.revokeObjectURL(failedHdrUrl)
      } catch {
        // Best-effort cleanup only; rollback must preserve the original load error.
      }
    }

    useAppStore.setState(previousStoreState)
    fileRegistry.restoreState(previousFileRegistryState)
    restoreStorageValue(MENU_STORAGE_KEY, previousMenuStorage)
    restoreStorageValue(HOTSPOTS_STORAGE_KEY, previousHotspotStorage)

    if (viewer) {
      const failedProjectRoots = collectProjectOwnedSceneRoots(viewer.scene)
      commitSceneObjectSwap(viewer.scene, failedProjectRoots, previousProjectRoots)
      disposeDetachedSceneRoots(viewer.scene, failedProjectRoots)
      if (previousCameraState && typeof viewer.setCameraState === 'function') {
        viewer.setCameraState(
          previousCameraState.position.clone(),
          previousCameraState.target.clone(),
          false
        )
      }
      if (hadPreviousSnapshot) {
        const mutableViewer = viewer as any
        mutableViewer.lastLoadedSnapshot = previousLoadedSnapshot
      } else {
        delete (viewer as any).lastLoadedSnapshot
      }
    }

    throw error
  } finally {
    isProjectLoading = false
  }
}

/**
 * Debug utility: Get detailed information about the current project state
 * Useful for diagnosing save/load issues
 */
export function debugProjectState(): {
  viewer: any | null
  sceneObjects: Array<{
    name: string
    fileName: string | undefined
    fileUrl: string | undefined
    uuid: string
    position: { x: number; y: number; z: number }
    rotation: { x: number; y: number; z: number }
    scale: { x: number; y: number; z: number }
  }>
  registeredFiles: Array<{
    fileName: string
    size: number
    sizeMB: string
  }>
  snapshotInfo: {
    canCreate: boolean
    estimatedSize: string
  }
} {
  const viewer = getSharedViewer()
  const sceneObjects: any[] = []
  
  if (viewer) {
    viewer.scene.traverse((obj: THREE.Object3D) => {
      if (obj.userData.isModel || obj.userData.isImportedModel) {
        sceneObjects.push({
          name: obj.name || 'unnamed',
          fileName: obj.userData.fileName,
          fileUrl: obj.userData.fileUrl,
          uuid: obj.uuid,
          position: {
            x: obj.position.x,
            y: obj.position.y,
            z: obj.position.z
          },
          rotation: {
            x: obj.rotation.x,
            y: obj.rotation.y,
            z: obj.rotation.z
          },
          scale: {
            x: obj.scale.x,
            y: obj.scale.y,
            z: obj.scale.z
          }
        })
      }
    })
  }
  
  const registeredFiles: any[] = []
  sceneObjects.forEach(obj => {
    if (obj.fileName) {
      const file = fileRegistry.getModelFile(obj.fileName)
      if (file) {
        registeredFiles.push({
          fileName: obj.fileName,
          size: file.size,
          sizeMB: (file.size / 1024 / 1024).toFixed(2)
        })
      }
    }
  })
  
  // Estimate snapshot size
  let estimatedSize = 0
  registeredFiles.forEach(file => {
    estimatedSize += file.size * 1.33 // Base64 encoding adds ~33%
  })
  estimatedSize += sceneObjects.length * 1000 // Rough estimate for object data
  const estimatedSizeMB = (estimatedSize / 1024 / 1024).toFixed(2)
  
  return {
    viewer: viewer ? {
      ready: true,
      sceneChildren: viewer.scene.children.length
    } : null,
    sceneObjects,
    registeredFiles,
    snapshotInfo: {
      canCreate: !!viewer,
      estimatedSize: `${estimatedSizeMB} MB`
    }
  }
}

/**
 * Debug utility: Validate a saved project snapshot
 */
export function validateProjectSnapshot(snapshot: SavedProject): {
  valid: boolean
  errors: string[]
  warnings: string[]
  info: {
    version: number
    sceneObjects: number
    modelFiles: number
    embeddedFiles: number
    urlReferences: number
  }
} {
  const errors: string[] = []
  const warnings: string[] = []
  
  // Validate version
  if (!snapshot.version || (snapshot.version < 1 || snapshot.version > 7)) {
    errors.push(`Invalid version: ${snapshot.version}`)
  }
  
  // Validate structure
  if (!snapshot.sceneObjects || !Array.isArray(snapshot.sceneObjects)) {
    errors.push('Missing or invalid sceneObjects array')
  }
  
  if (!snapshot.store || !snapshot.store.modelFiles) {
    warnings.push('No modelFiles in snapshot')
  }
  
  // Validate model files
  let embeddedFiles = 0
  let urlReferences = 0
  let totalEmbeddedDecodedBytes = 0
  const maxEmbeddedDecodedBytes = PROJECT_JSON_BOUNDS.maxEmbeddedBase64Bytes
  
  if (snapshot.store?.modelFiles) {
    snapshot.store.modelFiles.forEach((file, i) => {
      if (!file.fileName) {
        errors.push(`Model file ${i} missing fileName`)
      }
      
      if (file.fileData) {
        embeddedFiles++
        // Validate base64
        const cleanBase64 = file.fileData.trim().replace(/\s/g, '')
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleanBase64)) {
          errors.push(`Model file ${file.fileName} has invalid base64 data`)
        } else {
          // DATA-5: bound total embedded payload size on load (mirrors save-time 100MB cap).
          totalEmbeddedDecodedBytes += getBase64DecodedByteLength(cleanBase64)
        }
      }
      
      if (file.fileUrl) {
        urlReferences++
        if (file.fileUrl.startsWith('blob:')) {
          warnings.push(`Model file ${file.fileName} uses blob URL (may not work after page reload)`)
        }
      }
      
      if (!file.fileData && !file.fileUrl && !file.archivePath) {
        warnings.push(`Model file ${file.fileName} has no embedded data or URL`)
      }
    })

    if (totalEmbeddedDecodedBytes > maxEmbeddedDecodedBytes) {
      errors.push(
        `Embedded model data exceeds limit (${(totalEmbeddedDecodedBytes / (1024 * 1024)).toFixed(1)} MB; max ${Math.floor(maxEmbeddedDecodedBytes / (1024 * 1024))} MB)`
      )
    }
  }
  
  // Validate scene objects
  if (snapshot.sceneObjects) {
    const modelFileNames = new Set(snapshot.store?.modelFiles?.map(f => f.fileName) || [])
    snapshot.sceneObjects.forEach((obj, i) => {
      if (obj.type === 'imported' && obj.fileName) {
        if (!modelFileNames.has(obj.fileName)) {
          warnings.push(`Scene object ${i} (${obj.name || 'unnamed'}) references file "${obj.fileName}" not in modelFiles`)
        }
      }
    })
  }
  
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    info: {
      version: snapshot.version,
      sceneObjects: snapshot.sceneObjects?.length || 0,
      modelFiles: snapshot.store?.modelFiles?.length || 0,
      embeddedFiles,
      urlReferences
    }
  }
}

export async function loadProjectFromFile(file: File): Promise<void> {
  console.log(`[ProjectPersistence] Loading project file: ${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)`)
  
  // DATA-5: hard-reject oversized project JSON before allocating the full string/parse tree.
  const attachments = new Map<string, File>()
  // The picker can hand browsers a generated filename without an extension.
  const knownJson = /\.json$/i.test(file.name) || file.type === 'application/json'
  const header = knownJson ? null : new Uint8Array(await readProjectFile(() => file.slice(0, 4).arrayBuffer()))
  if (header?.[0] === 0x50 && header[1] === 0x4b) {
    if (file.size > ZIP_ARCHIVE_BOUNDS.maxCompressedBytes) throw new Error('Project ZIP exceeds the 512 MiB limit.')
    const zip = await JSZip.loadAsync(await readProjectFile(() => file.arrayBuffer()))
    assertZipArchiveBounds(zip, file.size)
    const manifest = zip.file('project/project.json')
    if (!manifest) throw new Error('Select a project ZIP containing project/project.json.')
    file = new File([await manifest.async('arraybuffer')], 'project.json', { type: 'application/json' })
    // Allocate only files referenced by the validated manifest below.
    const parsed = await parseJsonBounded<SavedProject>(await file.text())
    const validation = validateProjectSnapshot(parsed)
    if (!validation.valid) throw new Error('Invalid project snapshot: ' + validation.errors.join('; '))
    for (const entry of parsed.store.modelFiles ?? []) {
      if (!entry.archivePath || attachments.has(entry.archivePath)) continue
      if (!/^assets\/\d+$/.test(entry.archivePath)) throw new Error('Invalid project asset path.')
      const resource = zip.file('project/' + entry.archivePath)
      if (!resource) throw new Error('Missing project attachment: ' + entry.fileName)
      attachments.set(entry.archivePath, new File([await resource.async('arraybuffer')], entry.fileName.split('/').pop()!))
    }
    await applyProjectSnapshot(parsed, attachments)
    markProjectSaved()
    return
  }
  if (file.size > PROJECT_JSON_BOUNDS.maxJsonBytes) {
    throw new Error(
      `Project file is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB; max ${Math.floor(PROJECT_JSON_BOUNDS.maxJsonBytes / (1024 * 1024))} MB)`
    )
  }

  const fileSizeMB = file.size / 1024 / 1024
  if (fileSizeMB > 50) {
    console.warn(`[ProjectPersistence] ⚠️ Large project file detected (${fileSizeMB.toFixed(2)} MB). Loading may take a while...`)
  }
  
  try {
  const text = await readProjectFile(() => file.text())
    console.log(`[ProjectPersistence] File read successfully, parsing JSON...`)
    
  let parsed: SavedProject
  try {
      // DATA-5: size/structure bounds + Worker parse when available (timeout can terminate).
      parsed = await parseJsonBounded<SavedProject>(text)
      console.log(`[ProjectPersistence] JSON parsed successfully`)
  } catch (error) {
      if (error instanceof JsonBoundsError) {
        throw new Error(`Project file rejected: ${error.message}`)
      } else if (error instanceof SyntaxError) {
        throw new Error(`Failed to parse project file (invalid JSON): ${error.message}`)
      } else if (error instanceof Error && /Failed to parse JSON/i.test(error.message)) {
        throw new Error(`Failed to parse project file (invalid JSON): ${error.message}`)
      } else if (error instanceof Error && /timed out/i.test(error.message)) {
        throw new Error(`Project file is too large or corrupted. JSON parsing timed out.`)
      } else {
    throw new Error('Invalid project file. Please select a JSON project exported from the viewer.')
      }
  }

    // DATA-2: Validate before mutating the live scene/store.
    const validation = validateProjectSnapshot(parsed)
    if (!validation.valid) {
      throw new Error(
        `Invalid project snapshot: ${validation.errors.join('; ') || 'validation failed'}`
      )
    }
    if (validation.warnings.length > 0) {
      console.warn(`[ProjectPersistence] Snapshot warnings:`, validation.warnings)
    }

    console.log(`[ProjectPersistence] Applying project snapshot...`)
  await applyProjectSnapshot(parsed)
    markProjectSaved()
    console.log(`[ProjectPersistence] ✅ Project loaded successfully!`)
  } catch (error) {
    console.error(`[ProjectPersistence] ❌ Failed to load project:`, error)
    isProjectLoading = false // Clear flag on error
    throw error
  } finally {
    isProjectLoading = false // Always clear flag when done
  }
}
