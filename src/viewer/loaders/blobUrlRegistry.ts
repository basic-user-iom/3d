/**
 * Tracks blob URLs created by loaders so they can be revoked on model replace/unmount.
 */

import type { Object3D } from 'three'

const activeUrls = new Set<string>()
const urlsByOwner = new WeakMap<Object3D, Set<string>>()

export function registerBlobUrl(url: string): void {
  if (url.startsWith('blob:')) {
    activeUrls.add(url)
  }
}

export function registerBlobUrls(urls: Iterable<string>): void {
  for (const url of urls) {
    registerBlobUrl(url)
  }
}

/** Associate decoded dependency URLs with the model that keeps them alive. */
export function registerBlobUrlsForOwner(owner: Object3D, urls: Iterable<string>): void {
  const owned = urlsByOwner.get(owner) ?? new Set<string>()
  for (const url of urls) {
    if (!url.startsWith('blob:')) continue
    registerBlobUrl(url)
    owned.add(url)
  }
  if (owned.size > 0) urlsByOwner.set(owner, owned)
}

export function revokeBlobUrl(url: string): void {
  if (activeUrls.has(url)) {
    URL.revokeObjectURL(url)
    activeUrls.delete(url)
  }
}

export function revokeAllLoaderBlobUrls(): void {
  for (const url of activeUrls) {
    URL.revokeObjectURL(url)
  }
  activeUrls.clear()
}

/** Release dependency URLs attached to any owned model inside a disposed subtree. */
export function revokeLoaderBlobUrlsForSubtree(root: Object3D): void {
  root.traverse((object) => {
    const owned = urlsByOwner.get(object)
    if (!owned) return
    for (const url of owned) revokeBlobUrl(url)
    owned.clear()
    urlsByOwner.delete(object)
  })
}

export function trackBlobUrlMap(map: Map<unknown, string>): () => void {
  for (const url of map.values()) {
    registerBlobUrl(url)
  }
  return () => {
    for (const url of map.values()) {
      revokeBlobUrl(url)
    }
  }
}
