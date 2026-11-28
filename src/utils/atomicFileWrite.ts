export class ProjectFileWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectFileWriteError'
  }
}

type WritableStreamLike = {
  write: (data: Blob) => Promise<void>
  close: () => Promise<void>
  abort?: () => Promise<void>
}

type FileHandleLike = {
  getFile: () => Promise<Blob>
  createWritable: () => Promise<WritableStreamLike>
}

async function blobsEqual(file: Blob, backup: ArrayBuffer): Promise<boolean> {
  if (file.size !== backup.byteLength) return false
  const current = await file.arrayBuffer()
  const left = new Uint8Array(current)
  const right = new Uint8Array(backup)
  if (left.byteLength !== right.byteLength) return false
  for (let i = 0; i < left.byteLength; i += 1) {
    if (left[i] !== right[i]) return false
  }
  return true
}

async function restoreBackup(fileHandle: FileHandleLike, backup: ArrayBuffer): Promise<void> {
  const writable = await fileHandle.createWritable()
  try {
    await writable.write(new Blob([backup]))
    await writable.close()
  } catch (error) {
    try {
      await writable.abort?.()
    } catch {
      // The failed restore must still surface the original save error.
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new ProjectFileWriteError(
      `Project save failed and the previous file could not be restored (${reason}).`
    )
  }

  const restored = await fileHandle.getFile()
  if (!(await blobsEqual(restored, backup))) {
    throw new ProjectFileWriteError(
      `Project save failed and the previous file could not be restored to its original ${backup.byteLength} bytes.`
    )
  }
}

/**
 * Replace a project file only after the full payload has been accepted.
 * A failed write aborts the swap. If the destination was already truncated,
 * the bytes captured before the write are put back.
 */
export async function replaceFileAtomically(fileHandle: FileHandleLike, blob: Blob): Promise<void> {
  let backup: ArrayBuffer | null = null
  try {
    const existing = await fileHandle.getFile()
    if (existing.size > 0) backup = await existing.arrayBuffer()
  } catch {
    backup = null
  }

  const writable = await fileHandle.createWritable()
  try {
    await writable.write(blob)
    await writable.close()
  } catch (error) {
    try {
      await writable.abort?.()
    } catch {
      // Abort discards a swap file. A truncate-in-place writer is repaired below.
    }
    if (backup && !(await blobsEqual(await fileHandle.getFile(), backup))) {
      await restoreBackup(fileHandle, backup)
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new ProjectFileWriteError(
      backup
        ? `Project was not saved (${reason}). The previous file was left unchanged.`
        : `Project was not saved (${reason}).`
    )
  }

  const written = await fileHandle.getFile()
  if (written.size !== blob.size) {
    if (backup) await restoreBackup(fileHandle, backup)
    throw new ProjectFileWriteError(
      backup
        ? `Project save was incomplete (${written.size} of ${blob.size} bytes). The previous file was left unchanged.`
        : `Project save was incomplete (${written.size} of ${blob.size} bytes).`
    )
  }
}
