import { expect, test, vi } from 'vitest'
import { readProjectFile } from '../src/utils/readProjectFile'

test('opens a saved file once a transient file lock clears', async () => {
  vi.useFakeTimers()
  try {
    const read = vi.fn().mockRejectedValueOnce(new DOMException('busy', 'NotReadableError')).mockResolvedValue('project')
    const pending = readProjectFile(read)
    await vi.runAllTimersAsync()
    await expect(pending).resolves.toBe('project')
    expect(read).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

test('reports unrelated read failures immediately', async () => {
  const error = new DOMException('denied', 'NotAllowedError')
  const read = vi.fn().mockRejectedValue(error)
  await expect(readProjectFile(read)).rejects.toBe(error)
  expect(read).toHaveBeenCalledTimes(1)
})
