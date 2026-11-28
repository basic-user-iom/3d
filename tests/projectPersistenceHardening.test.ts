import * as THREE from 'three'
import JSZip from 'jszip'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  getSharedViewer: vi.fn(),
  loadModel: vi.fn(),
  sessionGeneration: 1
}))

vi.mock('../src/viewer/useViewer', () => ({
  getSharedViewer: harness.getSharedViewer
}))

vi.mock('../src/viewer/loaders', () => ({
  loadModel: harness.loadModel
}))

vi.mock('../src/viewer/viewerLoadSession', () => ({
  bumpViewerSessionGeneration: vi.fn(() => ++harness.sessionGeneration),
  discardStaleLoadedModel: vi.fn(),
  getViewerSessionGeneration: vi.fn(() => harness.sessionGeneration)
}))

import { useAppStore } from '../src/store/useAppStore'
import {
  applyProjectSnapshot,
  createPackagedProject,
  fileRegistry,
  getBase64DecodedByteLength,
  type SavedProject,
  type SavedSceneObject
} from '../src/utils/projectPersistence'

class TestFileReader {
  result: ArrayBuffer | string | null = null
  onloadend: ((event: Event) => void) | null = null

  readAsArrayBuffer(blob: Blob): void {
    void blob.arrayBuffer().then((result) => {
      this.result = result
      this.onloadend?.(new Event('loadend'))
    })
  }

  readAsDataURL(blob: Blob): void {
    void blob.arrayBuffer().then((result) => {
      this.result =
        `data:${blob.type || 'application/octet-stream'};base64,` +
        Buffer.from(result).toString('base64')
      this.onloadend?.(new Event('loadend'))
    })
  }
}

const readGlbJson = (bytes: Uint8Array): Record<string, any> => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  expect(view.getUint32(0, true)).toBe(0x46546c67)
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const length = view.getUint32(offset, true)
    const type = view.getUint32(offset + 4, true)
    if (type === 0x4e4f534a) {
      const json = new TextDecoder()
        .decode(bytes.subarray(offset + 8, offset + 8 + length))
        .replace(/\u0000+$/g, '')
        .trim()
      return JSON.parse(json) as Record<string, any>
    }
    offset += 8 + length
  }
  throw new Error('GLB JSON chunk was not found')
}

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>()

  get length(): number {
    return this.values.size
  }

  clear(): void {
    this.values.clear()
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  key(index: number): string | null {
    return Array.from(this.values.keys())[index] ?? null
  }

  removeItem(key: string): void {
    this.values.delete(key)
  }

  setItem(key: string, value: string): void {
    this.values.set(key, String(value))
  }
}

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const originalStoreState = useAppStore.getState()
const storage = new MemoryStorage()
const showOpenFilePicker = vi.fn()

const makeImportedObject = (fileName: string): SavedSceneObject => ({
  id: `saved-${fileName}`,
  instanceId: `instance-${fileName}`,
  name: fileName,
  type: 'imported',
  fileName,
  position: { x: 1, y: 2, z: 3 },
  rotation: { x: 0, y: 0, z: 0 },
  scale: { x: 1, y: 1, z: 1 },
  visible: true,
  materials: []
})

const makeSnapshot = (
  fileName: string,
  modelFiles: NonNullable<SavedProject['store']['modelFiles']>,
  overrides: { showGrid?: boolean; ambientIntensity?: number } = {}
): SavedProject => {
  const state = useAppStore.getState()
  return {
    version: 6,
    savedAt: '2026-01-01T00:00:00.000Z',
    camera: {
      position: { x: 20, y: 21, z: 22 },
      target: { x: 1, y: 1, z: 1 }
    },
    menuLayout: state.menuLayout,
    menuRowBreaks: state.menuRowBreaks,
    sceneObjects: [makeImportedObject(fileName)],
    store: {
      selections: {
        showGrid: overrides.showGrid ?? state.showGrid,
        showAxes: state.showAxes,
        showBoundingBoxes: state.showBoundingBoxes,
        showStats: state.showStats,
        showShadowPlane: state.showShadowPlane,
        shadowPlaneTransparent: state.shadowPlaneTransparent,
        pivotMode: state.pivotMode
      },
      lighting: {
        ambientIntensity: overrides.ambientIntensity ?? state.ambientIntensity,
        shadowsEnabled: state.shadowsEnabled,
        shadowIntensity: state.shadowIntensity,
        shadowBias: state.shadowBias,
        shadowOpacityEnabled: state.shadowOpacityEnabled,
        shadowOpacity: state.shadowOpacity,
        shadowColor: state.shadowColor,
        directionalLights: state.directionalLights,
        selectedLightId: state.selectedLightId,
        pathTracerLighting: state.pathTracerLighting
      },
      hdr: {
        enabled: state.hdrEnabled,
        intensity: state.hdrIntensity,
        rotationAzimuth: state.hdrRotationAzimuth,
        rotationElevation: state.hdrRotationElevation,
        backgroundVisible: state.hdrBackgroundVisible,
        groundProjectionEnabled: state.hdrGroundProjectionEnabled,
        groundProjectionHeight: state.hdrGroundProjectionHeight,
        groundProjectionRadius: state.hdrGroundProjectionRadius,
        northOffset: state.northOffset,
        serialization: null
      },
      weather: {
        enableStandaloneWeather: state.enableStandaloneWeather,
        weatherPreset: state.weatherPreset,
        cloudDensity: state.cloudDensity,
        cloudThickness: state.cloudThickness,
        cloudDetail: state.cloudDetail,
        cloudScale: state.cloudScale,
        cloudStorminess: state.cloudStorminess,
        cloudShadowStrength: state.cloudShadowStrength,
        cloudColor: state.cloudColor,
        fogDensity: state.fogDensity,
        fogHeight: state.fogHeight,
        fogColor: state.fogColor,
        rainIntensity: state.rainIntensity,
        snowIntensity: state.snowIntensity,
        windIntensity: state.windIntensity,
        timeOfDay: state.timeOfDay,
        skyTurbidity: state.skyTurbidity,
        skyAtmosphereDensity: state.skyAtmosphereDensity,
        skyRayleigh: state.skyRayleigh,
        skyMieCoefficient: state.skyMieCoefficient,
        skyMieDirectionalG: state.skyMieDirectionalG,
        skyExposure: state.skyExposure,
        dynamicSkyEnabled: state.dynamicSkyEnabled,
        sunSize: state.sunSize,
        moonSize: state.moonSize,
        weatherQuality: state.weatherQuality,
        rainParticleScale: state.rainParticleScale,
        rainParticleSpeed: state.rainParticleSpeed,
        rainCollisionEnabled: state.rainCollisionEnabled,
        snowParticleScale: state.snowParticleScale,
        snowParticleSpeed: state.snowParticleSpeed,
        snowCollisionEnabled: state.snowCollisionEnabled,
        windGustsEnabled: state.windGustsEnabled
      },
      rendering: {
        textureAnisotropy: state.textureAnisotropy,
        pixelRatio: state.pixelRatio,
        maxPixelRatio: state.maxPixelRatio,
        useLogarithmicDepthBuffer: state.useLogarithmicDepthBuffer,
        useHighPerformanceGPU: state.useHighPerformanceGPU,
        preferCPU: state.preferCPU,
        vsyncEnabled: state.vsyncEnabled,
        maxFPS: state.maxFPS,
        upscalingEnabled: state.upscalingEnabled,
        upscalingQuality: state.upscalingQuality
      },
      projectObjects: [],
      selectedObjectId: null,
      cameraViews: [],
      hotspots: [],
      modelFiles
    }
  }
}

const makeViewer = () => {
  const scene = new THREE.Scene()
  let cameraState = {
    position: new THREE.Vector3(8, 9, 10),
    target: new THREE.Vector3(0, 2, 0)
  }
  return {
    scene,
    getCameraState: vi.fn(() => ({
      position: cameraState.position.clone(),
      target: cameraState.target.clone()
    })),
    setCameraState: vi.fn((position: THREE.Vector3, target: THREE.Vector3) => {
      cameraState = { position: position.clone(), target: target.clone() }
    }),
    getCurrentCameraState: () => cameraState,
    updateBoundingBoxes: vi.fn(),
    frameObject: vi.fn()
  }
}

beforeEach(() => {
  storage.clear()
  showOpenFilePicker.mockReset()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: storage
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: storage,
      showOpenFilePicker,
      dispatchEvent: vi.fn()
    }
  })
  useAppStore.setState(originalStoreState)
  fileRegistry.clear()
  harness.getSharedViewer.mockReset()
  harness.loadModel.mockReset()
})

afterEach(() => {
  useAppStore.setState(originalStoreState)
  fileRegistry.clear()
  vi.restoreAllMocks()
})

afterAll(() => {
  if (originalWindow) {
    Object.defineProperty(globalThis, 'window', originalWindow)
  } else {
    Reflect.deleteProperty(globalThis, 'window')
  }
  if (originalLocalStorage) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorage)
  } else {
    Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

describe('project persistence hardening', () => {
  test('counts decoded base64 bytes exactly for both padding forms', () => {
    expect(getBase64DecodedByteLength('AQ==')).toBe(1)
    expect(getBase64DecodedByteLength('AQI=')).toBe(2)
    expect(getBase64DecodedByteLength('AQID')).toBe(3)
    expect(getBase64DecodedByteLength('  AQI=\n')).toBe(2)
    expect(getBase64DecodedByteLength('AQ')).toBe(1)
  })

  test('rolls back when missing-file recovery is cancelled', async () => {
    const viewer = makeViewer()
    const previousRoot = new THREE.Group()
    previousRoot.userData.isModel = true
    previousRoot.userData.isImportedModel = true
    viewer.scene.add(previousRoot)
    harness.getSharedViewer.mockReturnValue(viewer)

    const staleFile = new File(['stale prior project bytes'], 'shared.glb')
    fileRegistry.registerModelFile('shared.glb', staleFile)
    harness.loadModel.mockRejectedValue(new Error('not available at candidate path'))
    showOpenFilePicker.mockRejectedValue(new DOMException('cancelled', 'AbortError'))

    await expect(
      applyProjectSnapshot(
        makeSnapshot('shared.glb', [
          { fileName: 'shared.glb', requiresManualReload: true }
        ])
      )
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(showOpenFilePicker).toHaveBeenCalledTimes(1)
    expect(harness.loadModel).toHaveBeenCalled()
    expect(harness.loadModel.mock.calls.every(([source]) => 'url' in source)).toBe(true)
    expect(fileRegistry.getModelFile('shared.glb')).toBe(staleFile)
    expect(viewer.scene.children).toContain(previousRoot)
  })

  test('commits a complete missing-file recovery selection', async () => {
    const viewer = makeViewer()
    const previousRoot = new THREE.Group()
    previousRoot.userData.isModel = true
    previousRoot.userData.isImportedModel = true
    viewer.scene.add(previousRoot)
    harness.getSharedViewer.mockReturnValue(viewer)

    const selectedFile = new File(['recovered bytes'], 'missing.glb')
    showOpenFilePicker.mockResolvedValue([{
      kind: 'file',
      getFile: vi.fn(async () => selectedFile)
    }])
    const recoveredRoot = new THREE.Group()
    recoveredRoot.name = 'Recovered model'
    harness.loadModel.mockImplementation(async (source) => {
      if ('url' in source) throw new Error('not available at candidate path')
      return { scene: recoveredRoot, animations: [] }
    })

    const snapshot = makeSnapshot(
      'missing.glb',
      [{ fileName: 'missing.glb', requiresManualReload: true }]
    )
    snapshot.sceneObjects![0].name = recoveredRoot.name
    snapshot.sceneObjects![0].visible = false

    await expect(applyProjectSnapshot(snapshot)).resolves.toBeUndefined()

    expect(showOpenFilePicker).toHaveBeenCalledTimes(1)
    expect(viewer.scene.children).not.toContain(previousRoot)
    expect(viewer.scene.children).toContain(recoveredRoot)
    expect(recoveredRoot.visible).toBe(false)
    expect(fileRegistry.getModelFile('missing.glb')).toBe(selectedFile)
  })

  test('preserves saved hierarchy visibility and disposes the replaced project', async () => {
    const viewer = makeViewer()
    const previousRoot = new THREE.Group()
    previousRoot.userData.isModel = true
    previousRoot.userData.isImportedModel = true
    const previousGeometry = new THREE.BoxGeometry(1, 1, 1)
    const previousMaterial = new THREE.MeshStandardMaterial()
    const geometryDispose = vi.spyOn(previousGeometry, 'dispose')
    const materialDispose = vi.spyOn(previousMaterial, 'dispose')
    previousRoot.add(new THREE.Mesh(previousGeometry, previousMaterial))
    viewer.scene.add(previousRoot)
    harness.getSharedViewer.mockReturnValue(viewer)

    const restoredRoot = new THREE.Group()
    restoredRoot.name = 'Hidden restored model'
    const restoredChild = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial()
    )
    restoredChild.name = 'Hidden child'
    restoredRoot.add(restoredChild)
    harness.loadModel.mockResolvedValue({ scene: restoredRoot, animations: [] })

    const snapshot = makeSnapshot(
      'hidden.glb',
      [{ fileName: 'hidden.glb', fileData: 'AQID' }]
    )
    const savedRoot = snapshot.sceneObjects![0]
    savedRoot.name = restoredRoot.name
    savedRoot.visible = false
    savedRoot.children = [{
      id: restoredChild.uuid,
      name: restoredChild.name,
      type: 'other',
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      visible: false,
      materials: []
    }]

    await expect(applyProjectSnapshot(snapshot)).resolves.toBeUndefined()

    expect(restoredRoot.visible).toBe(false)
    expect(restoredChild.visible).toBe(false)
    expect(viewer.scene.children).not.toContain(previousRoot)
    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(materialDispose).toHaveBeenCalledTimes(1)
  })

  test('an explicitly empty project clears and disposes the previous scene', async () => {
    const viewer = makeViewer()
    const previousRoot = new THREE.Group()
    previousRoot.userData.isModel = true
    previousRoot.userData.isImportedModel = true
    const geometry = new THREE.BoxGeometry(1, 1, 1)
    const material = new THREE.MeshStandardMaterial()
    const geometryDispose = vi.spyOn(geometry, 'dispose')
    const materialDispose = vi.spyOn(material, 'dispose')
    previousRoot.add(new THREE.Mesh(geometry, material))
    viewer.scene.add(previousRoot)
    harness.getSharedViewer.mockReturnValue(viewer)

    const snapshot = makeSnapshot('unused.glb', [])
    snapshot.sceneObjects = []

    await expect(applyProjectSnapshot(snapshot)).resolves.toBeUndefined()

    expect(viewer.scene.children).not.toContain(previousRoot)
    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(materialDispose).toHaveBeenCalledTimes(1)
    expect(harness.loadModel).not.toHaveBeenCalled()
  })

  test('rolls back store, storage, camera, scene, and registry after an unloadable embedded asset', async () => {
    const viewer = makeViewer()
    const previousRoot = new THREE.Group()
    previousRoot.name = 'previous project'
    previousRoot.userData.isModel = true
    previousRoot.userData.isImportedModel = true
    viewer.scene.add(previousRoot)
    harness.getSharedViewer.mockReturnValue(viewer)

    const previousFile = new File(['prior bytes'], 'shared.glb')
    fileRegistry.registerModelFile('shared.glb', previousFile)
    storage.setItem('viewer.menuLayout', 'previous-menu-layout')
    storage.setItem('3d-viewer-hotspots', 'previous-hotspots')

    useAppStore.setState({ showGrid: true, ambientIntensity: 0.314 })
    const previousCamera = viewer.getCurrentCameraState()
    const stagedGeometry = new THREE.BoxGeometry(1, 1, 1)
    const stagedMaterial = new THREE.MeshStandardMaterial()
    const stagedGeometryDispose = vi.spyOn(stagedGeometry, 'dispose')
    const stagedMaterialDispose = vi.spyOn(stagedMaterial, 'dispose')
    harness.loadModel.mockImplementation(async (source) => {
      if ('file' in source && source.file.name === 'recoverable-good.glb') {
        const restored = new THREE.Group()
        restored.name = 'staged sibling'
        restored.add(new THREE.Mesh(stagedGeometry, stagedMaterial))
        return { scene: restored, animations: [] }
      }
      throw new Error('decoder rejected corrupt bytes')
    })
    const sizeWarning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    const snapshot = makeSnapshot(
      'shared.glb',
      [{ fileName: 'shared.glb', fileData: 'AQI=' }],
      { showGrid: false, ambientIntensity: 0.999 }
    )
    snapshot.sceneObjects = [
      makeImportedObject('recoverable-good.glb'),
      ...snapshot.sceneObjects!
    ]
    snapshot.store.modelFiles = [
      { fileName: 'recoverable-good.glb', fileData: 'AQID' },
      ...snapshot.store.modelFiles!
    ]

    await expect(applyProjectSnapshot(snapshot)).rejects.toThrow(
      /could not be opened \(decoder rejected corrupt bytes\)\. The current scene was not replaced/i
    )

    expect(useAppStore.getState().showGrid).toBe(true)
    expect(useAppStore.getState().ambientIntensity).toBe(0.314)
    expect(storage.getItem('viewer.menuLayout')).toBe('previous-menu-layout')
    expect(storage.getItem('3d-viewer-hotspots')).toBe('previous-hotspots')
    expect(fileRegistry.getModelFile('shared.glb')).toBe(previousFile)
    expect(fileRegistry.getModelFile('recoverable-good.glb')).toBeUndefined()
    expect(viewer.scene.children).toContain(previousRoot)
    expect(viewer.scene.getObjectByName('staged sibling')).toBeUndefined()
    expect(stagedGeometryDispose).toHaveBeenCalledTimes(1)
    expect(stagedMaterialDispose).toHaveBeenCalledTimes(1)
    expect(viewer.getCurrentCameraState().position.toArray()).toEqual(
      previousCamera.position.toArray()
    )
    expect(viewer.getCurrentCameraState().target.toArray()).toEqual(
      previousCamera.target.toArray()
    )
    expect(
      sizeWarning.mock.calls.some(([message]) =>
        String(message).includes('ArrayBuffer size validation warning')
      )
    ).toBe(false)
  })

  test('packages a pivot-wrapped model, its source bytes, and attribution without mutating the live hierarchy', async () => {
    const viewer = makeViewer()
    const pivot = new THREE.Group()
    pivot.name = 'Editor pivot wrapper'
    pivot.position.set(10, 20, 30)
    pivot.userData.isPivotWrapper = true
    const model = new THREE.Group()
    model.name = 'Attributed model'
    model.position.set(1, 2, 3)
    model.userData.isModel = true
    model.userData.isImportedModel = true
    model.userData.fileName = 'attributed.glb'
    model.userData.modelAttribution = {
      title: 'Warehouse FBX Model Free',
      author: 'Nicholas-3D',
      license: 'CC-BY-4.0',
      source: 'https://sketchfab.com/example'
    }
    model.add(
      new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshStandardMaterial({ color: 0x336699 })
      )
    )
    pivot.userData.originalModel = model
    pivot.add(model)
    viewer.scene.add(pivot)
    model.updateWorldMatrix(true, false)
    const expectedWorldPosition = new THREE.Vector3()
    model.getWorldPosition(expectedWorldPosition)
    const originalModelPosition = model.position.clone()
    fileRegistry.registerModelFile(
      'attributed.glb',
      new File(['original attributed bytes'], 'attributed.glb')
    )
    harness.getSharedViewer.mockReturnValue(viewer)
    vi.stubGlobal('FileReader', TestFileReader)

    try {
      const packageBlob = await createPackagedProject(true)
      const zip = await JSZip.loadAsync(await packageBlob.arrayBuffer())
      const projectJson = JSON.parse(
        (await zip.file('project/project.json')?.async('string'))!
      ) as SavedProject
      expect(projectJson.sceneObjects).toHaveLength(1)
      expect(projectJson.sceneObjects?.[0].name).toBe('Attributed model')
      expect(projectJson.sceneObjects?.[0].position).toEqual({
        x: expectedWorldPosition.x,
        y: expectedWorldPosition.y,
        z: expectedWorldPosition.z
      })
      const embeddedModel = projectJson.store.modelFiles?.find(
        (entry) => entry.fileName === 'attributed.glb'
      )
      expect(embeddedModel?.archivePath).toBeTruthy()
      expect(await zip.file('project/' + embeddedModel!.archivePath)?.async('string')).toBe(
        'original attributed bytes'
      )

      const notice = await zip.file('project/MODEL_ATTRIBUTIONS.txt')?.async('string')
      expect(notice).toContain('Creator: Nicholas-3D')
      expect(notice).toContain('License: CC-BY-4.0')

      const glbBytes = await zip.file('project/models/scene-export.glb')?.async('uint8array')
      expect(glbBytes).toBeDefined()
      const glb = readGlbJson(glbBytes!)
      const attributedNode = (glb.nodes as Array<Record<string, any>>).find(
        (node) => node.name === 'Attributed model'
      )
      expect(attributedNode?.extras?.modelAttribution).toEqual(
        model.userData.modelAttribution
      )
      const exportedTranslation = attributedNode?.translation ??
        attributedNode?.matrix?.slice(12, 15)
      expect(exportedTranslation).toEqual(expectedWorldPosition.toArray())

      expect(pivot.parent).toBe(viewer.scene)
      expect(model.parent).toBe(pivot)
      expect(pivot.userData.originalModel).toBe(model)
      expect(model.position.toArray()).toEqual(originalModelPosition.toArray())
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
