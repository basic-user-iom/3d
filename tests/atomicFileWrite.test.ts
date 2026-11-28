import { describe, expect, test } from 'vitest'
import { ProjectFileWriteError, replaceFileAtomically } from '../src/utils/atomicFileWrite'

function bytes(text: string) {
  return new TextEncoder().encode(text)
}

function text(data: Uint8Array): string {
  return new TextDecoder().decode(data)
}

function createHandle(initial: string, options?: { truncateOnCreate?: boolean; failWrite?: boolean; commitShort?: boolean }) {
  let stored = bytes(initial)
  const calls = { write: 0, close: 0, abort: 0, create: 0 }
  return {
    calls,
    snapshot: () => text(stored),
    async getFile() {
      return new File([stored], 'project.json', { type: 'application/json' })
    },
    async createWritable() {
      calls.create += 1
      const firstWriter = calls.create === 1
      if (options?.truncateOnCreate && firstWriter) stored = bytes('')
      let staged = bytes('')
      const writable = {
        async write(blob: Blob) {
          calls.write += 1
          if (options?.failWrite && firstWriter) throw new Error('disk full')
          staged = new Uint8Array(await blob.arrayBuffer())
        },
        async close() {
          calls.close += 1
          stored = options?.commitShort && firstWriter ? staged.slice(0, 4) : staged
        },
        async abort() {
          calls.abort += 1
        }
      }
      return writable
    }
  }
}

describe('replaceFileAtomically', () => {
  test('replaces the destination only after the full payload is accepted', async () => {
    const handle = createHandle('previous-valid')
    const next = new Blob(['next-valid-project'])
    await replaceFileAtomically(handle, next)
    expect(handle.snapshot()).toBe('next-valid-project')
    expect(handle.calls.abort).toBe(0)
    expect(handle.calls.close).toBe(1)
  })

  test('a failed write keeps the previous bytes and does not commit', async () => {
    const handle = createHandle('previous-valid', { failWrite: true })
    const next = new Blob(['replacement-that-fails'])
    await expect(replaceFileAtomically(handle, next)).rejects.toThrow(/previous file was left unchanged/i)
    expect(handle.snapshot()).toBe('previous-valid')
    expect(handle.calls.close).toBe(0)
    expect(handle.calls.abort).toBe(1)
  })

  test('a writer that truncates before failing is rolled back to the previous bytes', async () => {
    const handle = createHandle('previous-valid', { truncateOnCreate: true, failWrite: true })
    await expect(replaceFileAtomically(handle, new Blob(['new']))).rejects.toThrow(/left unchanged/i)
    expect(handle.snapshot()).toBe('previous-valid')
  })

  test('a short commit is replaced with the previous bytes', async () => {
    const handle = createHandle('previous-valid-file', { commitShort: true })
    await expect(replaceFileAtomically(handle, new Blob(['0123456789']))).rejects.toThrow(/incomplete/i)
    expect(handle.snapshot()).toBe('previous-valid-file')
  })
})
