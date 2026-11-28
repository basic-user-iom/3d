import type { Object3D, Material, Texture } from 'three'

type ModelSource = { file: File; companions?: Map<string, File> }
const sources = new WeakMap<Object3D, ModelSource>()
const slotImages = new WeakMap<Object3D, Map<string, unknown>>()

export function rememberModelSource(root: Object3D, file: File, companions?: Map<string, File>) {
  sources.set(root, { file, companions })
  root.traverse(node => {
    const mesh = node as Object3D & { material?: Material | Material[] }
    if (!mesh.material) return
    const images = new Map<string, unknown>()
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    materials.forEach((material, index) => {
      for (const [slot, value] of Object.entries(material)) {
        const texture = value as Texture | undefined
        if (texture?.isTexture) images.set(index + '/' + slot, texture.image)
      }
    })
    slotImages.set(node, images)
  })
}

export function getModelSource(root: Object3D) {
  return sources.get(root)
}

export function usesImportedImage(node: Object3D, index: number, slot: string, texture: Texture) {
  return !!texture.image && slotImages.get(node)?.get(index + '/' + slot) === texture.image &&
    !(typeof HTMLCanvasElement !== 'undefined' && texture.image instanceof HTMLCanvasElement)
}
