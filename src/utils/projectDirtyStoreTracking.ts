import { useAppStore, type AppState } from '../store/useAppStore'
import { markProjectDirty } from './projectDirtyState'

/** Snapshot-backed fields plus revision/history proxies for direct scene edits. */
export const PERSISTED_PROJECT_STATE_KEYS = [
  'menuLayout', 'menuRowBreaks',
  'showGrid', 'showAxes', 'showBoundingBoxes', 'showStats', 'showShadowPlane',
  'shadowPlaneTransparent', 'pivotMode',
  'ambientIntensity', 'shadowsEnabled', 'shadowIntensity', 'shadowBias',
  'shadowOpacityEnabled', 'shadowOpacity', 'shadowColor', 'directionalLights',
  'selectedLightId', 'pathTracerLighting',
  'hdrEnabled', 'hdrIntensity', 'hdrRotationAzimuth', 'hdrRotationElevation',
  'hdrBackgroundVisible', 'hdrGroundProjectionEnabled', 'hdrGroundProjectionHeight',
  'hdrGroundProjectionRadius', 'northOffset', 'hdrFile', 'hdrUrl',
  'enableStandaloneWeather', 'weatherPreset', 'cloudDensity', 'cloudThickness',
  'cloudDetail', 'cloudScale', 'cloudStorminess', 'cloudShadowStrength',
  'cloudColor', 'fogDensity', 'fogHeight', 'fogColor', 'rainIntensity',
  'snowIntensity', 'windIntensity', 'timeOfDay', 'skyTurbidity',
  'skyAtmosphereDensity', 'skyRayleigh', 'skyMieCoefficient',
  'skyMieDirectionalG', 'skyExposure', 'dynamicSkyEnabled', 'sunSize',
  'moonSize', 'weatherQuality', 'rainParticleScale', 'rainParticleSpeed',
  'rainCollisionEnabled', 'snowParticleScale', 'snowParticleSpeed',
  'snowCollisionEnabled', 'windGustsEnabled',
  'textureAnisotropy', 'pixelRatio', 'maxPixelRatio', 'useLogarithmicDepthBuffer',
  'useHighPerformanceGPU', 'preferCPU', 'vsyncEnabled', 'maxFPS',
  'upscalingEnabled', 'upscalingQuality',
  'waterEnabled', 'waterLevel', 'waterColor', 'waterOpacity', 'waveSpeed',
  'waveHeight', 'waterReflectivity', 'waterMode', 'marchingCubesResolution',
  'marchingCubesIsolation', 'marchingCubesMetaballCount',
  'oceanDistortionScale', 'oceanSize',
  'pathTracerActive', 'pathTracerMode', 'pathTracerSettings',
  'postProcessingEnabled', 'bloomEnabled', 'bloomStrength', 'bloomRadius',
  'bloomThreshold', 'lutEnabled', 'lutIntensity', 'anamorphicEnabled',
  'anamorphicIntensity', 'anamorphicThreshold', 'anamorphicScale',
  'anamorphicColor', 'aoEnabled', 'aoOutput', 'aoIntensity',
  'ssrEnabled', 'ssrIntensity', 'sssEnabled', 'sssIntensity', 'places',
  'osmBuildingsEnabled', 'osmBuildingsColor', 'osmBuildingsOpacity',
  'osmBuildingsDefaultHeight', 'osmBuildingsMetersPerLevel',
  'streetsGLGroundEnabled', 'streetsGLGroundSize', 'streetsGLGroundOpacity',
  'streetsGLGroundLat', 'streetsGLGroundLon', 'streetsGLGroundZoom',
  'streetsGLGroundLayerType', 'streetsGLIframeOverlay',
  'streetsGLIframeInteractive', 'streetsGLShowUI', 'streetsGLHiddenBuildingIds',
  'projectObjects', 'renderMode',
  'cameraBoundsEnabled', 'cameraBoundsMode', 'cameraBoundsAutoSync',
  'cameraBoundsDiscRadius', 'cameraBoundsCenterX', 'cameraBoundsCenterZ',
  'cameraBoundsMin', 'cameraBoundsMax', 'gridSize', 'selectedObject',
  'cameraViews', 'cameraViewThumbnails',
  'sceneRevision', 'undoStack', 'redoStack'
] as const satisfies readonly (keyof AppState)[]

export function didPersistedProjectStateChange(
  state: AppState,
  previousState: AppState
): boolean {
  return PERSISTED_PROJECT_STATE_KEYS.some((key) => state[key] !== previousState[key])
}

/** Mark unsaved state whenever a persisted setting or scene revision changes. */
export function installProjectDirtyStoreTracking(): () => void {
  return useAppStore.subscribe((state, previousState) => {
    if (didPersistedProjectStateChange(state, previousState)) {
      markProjectDirty('project settings changed')
    }
  })
}
