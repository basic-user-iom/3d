import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  __resetProjectDirtyStateForTests,
  confirmDiscardDirtyProject,
  getProjectDirtyRevision,
  getProjectDirtyReason,
  handleProjectBeforeUnload,
  installProjectDirtyGuard,
  isProjectDirty,
  markProjectDirty,
  markProjectSaved,
  markProjectSavedIfRevisionUnchanged
} from '../src/utils/projectDirtyState'

afterEach(() => __resetProjectDirtyStateForTests())

describe('project dirty-state guard', () => {
  it('requires confirmation before replacing a dirty project', () => {
    const confirmAction = vi.fn(() => false)
    expect(confirmDiscardDirtyProject(confirmAction)).toBe(true)
    expect(confirmAction).not.toHaveBeenCalled()

    markProjectDirty('object hidden')
    expect(confirmDiscardDirtyProject(confirmAction)).toBe(false)
    expect(confirmAction).toHaveBeenCalledWith(
      expect.stringMatching(/unsaved changes[\s\S]*object hidden[\s\S]*load another project/i)
    )

    confirmAction.mockReturnValue(true)
    expect(confirmDiscardDirtyProject(confirmAction)).toBe(true)
  })

  it('warns only after a project mutation and clears after save/load', () => {
    const cleanEvent = { preventDefault: vi.fn(), returnValue: undefined }
    expect(handleProjectBeforeUnload(cleanEvent as unknown as BeforeUnloadEvent)).toBeUndefined()
    expect(cleanEvent.preventDefault).not.toHaveBeenCalled()

    markProjectDirty('camera changed')
    expect(isProjectDirty()).toBe(true)
    expect(getProjectDirtyReason()).toBe('camera changed')
    const dirtyEvent = { preventDefault: vi.fn(), returnValue: undefined }
    expect(handleProjectBeforeUnload(dirtyEvent as unknown as BeforeUnloadEvent)).toBe('')
    expect(dirtyEvent.preventDefault).toHaveBeenCalledTimes(1)
    expect(dirtyEvent.returnValue).toBe('')

    markProjectSaved()
    expect(isProjectDirty()).toBe(false)
  })

  it('installs and removes one beforeunload listener', () => {
    const target = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }
    const cleanup = installProjectDirtyGuard(target as unknown as Window)
    expect(target.addEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function))
    cleanup()
    expect(target.removeEventListener).toHaveBeenCalledWith('beforeunload', expect.any(Function))
  })

  it('advances the revision monotonically across dirty and saved states', () => {
    const initialRevision = getProjectDirtyRevision()

    markProjectDirty('first edit')
    const firstEditRevision = getProjectDirtyRevision()
    expect(firstEditRevision).toBeGreaterThan(initialRevision)

    markProjectSaved()
    expect(getProjectDirtyRevision()).toBe(firstEditRevision)

    markProjectDirty('second edit')
    expect(getProjectDirtyRevision()).toBeGreaterThan(firstEditRevision)
  })

  it('does not clear an edit made while an async save is in flight', async () => {
    markProjectDirty('before save')
    const saveRevision = getProjectDirtyRevision()
    let finishSave!: () => void
    const saveWork = new Promise<void>((resolve) => {
      finishSave = resolve
    })
    const completeSave = (async () => {
      await saveWork
      return markProjectSavedIfRevisionUnchanged(saveRevision)
    })()

    markProjectDirty('edit during save')
    finishSave()

    await expect(completeSave).resolves.toBe(false)
    expect(isProjectDirty()).toBe(true)
    expect(getProjectDirtyReason()).toBe('edit during save')
  })

  it('clears the project when an async save completes at the captured revision', async () => {
    markProjectDirty('before save')
    const saveRevision = getProjectDirtyRevision()

    await Promise.resolve()

    expect(markProjectSavedIfRevisionUnchanged(saveRevision)).toBe(true)
    expect(isProjectDirty()).toBe(false)
    expect(getProjectDirtyReason()).toBeNull()
  })
})
