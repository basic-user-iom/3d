import * as THREE from 'three'
import { disposeSplatOverlay } from '../loaders/disposeSplatOverlay'
import { revokeLoaderBlobUrlsForSubtree } from '../loaders/blobUrlRegistry'
import {
  disposeAnimationMixersInSubtree,
  type AnimationHost
} from './modelAnimations'

const TEXTURE_PROPERTIES = [
  'map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap',
  'bumpMap', 'displacementMap', 'alphaMap', 'lightMap', 'clearcoatMap',
  'clearcoatNormalMap', 'clearcoatRoughnessMap', 'sheenColorMap',
  'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'specularMap',
  'specularIntensityMap', 'specularColorMap'
]

// Environment maps are viewer-level resources shared by many materials. Their
// owning HDR/environment system disposes them; model teardown only drops the
// material reference so one model cannot invalidate every other model.
const SHARED_TEXTURE_PROPERTIES = new Set(['envMap'])

function disposeMaterialTextures(
  material: THREE.Material,
  disposedTextures: Set<THREE.Texture>
): void {
  TEXTURE_PROPERTIES.forEach((prop) => {
    const texture = (material as any)[prop] as THREE.Texture | undefined
    if (texture instanceof THREE.Texture) {
      if (!disposedTextures.has(texture)) {
        disposedTextures.add(texture)
        try {
          texture.dispose()
        } catch {
          // Ignore disposal errors
        }
      }
      // Clear every reference even when one texture is assigned to more than one
      // material slot; the GPU resource itself is still disposed exactly once.
      (material as any)[prop] = null
    }
  })

  Object.keys(material).forEach((key) => {
    const value = (material as any)[key]
    if (value instanceof THREE.Texture) {
      if (SHARED_TEXTURE_PROPERTIES.has(key)) {
        (material as any)[key] = null
        return
      }
      if (!disposedTextures.has(value)) {
        disposedTextures.add(value)
        try {
          value.dispose()
        } catch {
          // Ignore disposal errors
        }
      }
      (material as any)[key] = null
    }
  })
}

function disposeRenderableResources(
  object: THREE.Object3D,
  disposedGeometries: Set<THREE.BufferGeometry>,
  disposedMaterials: Set<THREE.Material>,
  disposedTextures: Set<THREE.Texture>
): void {
  const renderable = object as THREE.Object3D & {
    geometry?: THREE.BufferGeometry
    material?: THREE.Material | THREE.Material[]
  }
  const geometry = renderable.geometry as (THREE.BufferGeometry & {
    boundsTree?: unknown
    disposeBoundsTree?: () => void
  }) | undefined

  if (
    geometry &&
    !disposedGeometries.has(geometry) &&
    geometry.boundsTree &&
    typeof geometry.disposeBoundsTree === 'function'
  ) {
    try {
      geometry.disposeBoundsTree()
    } catch {
      // Ignore BVH disposal errors
    }
  }

  if (geometry && !disposedGeometries.has(geometry)) {
    disposedGeometries.add(geometry)
    try {
      geometry.dispose()
    } catch {
      // Ignore geometry disposal errors
    }
  }

  const materials = Array.isArray(renderable.material)
    ? renderable.material
    : renderable.material
      ? [renderable.material]
      : []
  materials.forEach((material) => {
    if (!(material instanceof THREE.Material) || disposedMaterials.has(material)) return
    disposedMaterials.add(material)
    disposeMaterialTextures(material, disposedTextures)
    try {
      material.dispose()
    } catch {
      // Ignore material disposal errors
    }
  })
}

/**
 * Dispose GPU resources held by an object subtree (geometries, materials, textures).
 * LIFE-4: also stops/uncaches any AnimationMixers on the subtree before teardown.
 */
export function disposeObject3DSubtree(
  root: THREE.Object3D,
  animationHost?: AnimationHost | null
): void {
  disposeAnimationMixersInSubtree(animationHost, root)
  disposeSplatOverlay(root)

  // One model can share geometry, materials, and textures across many Mesh,
  // Points, Line, Sprite, or custom renderable nodes. Dispose each owned GPU
  // resource exactly once while still covering non-Mesh primitives.
  const disposedGeometries = new Set<THREE.BufferGeometry>()
  const disposedMaterials = new Set<THREE.Material>()
  const disposedTextures = new Set<THREE.Texture>()
  root.traverse((child) => {
    disposeRenderableResources(
      child,
      disposedGeometries,
      disposedMaterials,
      disposedTextures
    )
  })
  revokeLoaderBlobUrlsForSubtree(root)
}
