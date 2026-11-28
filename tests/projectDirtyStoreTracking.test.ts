import { describe, expect, it } from 'vitest'
import { useAppStore } from '../src/store/useAppStore'
import { didPersistedProjectStateChange } from '../src/utils/projectDirtyStoreTracking'

describe('project store dirty tracking', () => {
  it('detects persisted settings but ignores transient loading UI', () => {
    const previous = useAppStore.getState()
    expect(didPersistedProjectStateChange(
      { ...previous, ambientIntensity: previous.ambientIntensity + 0.1 },
      previous
    )).toBe(true)
    expect(didPersistedProjectStateChange(
      { ...previous, loading: !previous.loading, loadingMessage: 'Loading model' },
      previous
    )).toBe(false)
  })

  it('treats a scene revision as an authored change', () => {
    const previous = useAppStore.getState()
    expect(didPersistedProjectStateChange(
      { ...previous, sceneRevision: previous.sceneRevision + 1 },
      previous
    )).toBe(true)
  })
})
