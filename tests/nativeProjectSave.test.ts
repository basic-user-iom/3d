import { expect, test } from 'vitest'
import { mkdtemp, readFile, rm, writeFile, readdir, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const { writeProjectAtomically } = createRequire(import.meta.url)('../electron/projectFileSave.cjs')

test('native Save As replaces a complete file and cleans up a failed rename', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'viewer-save-'))
  try {
    const target = join(folder, 'scene.json')
    await writeFile(target, 'old')
    await writeProjectAtomically(target, Buffer.from('new project'))
    expect(await readFile(target, 'utf8')).toBe('new project')
    await mkdir(join(folder, 'occupied'))
    await expect(writeProjectAtomically(join(folder, 'occupied'), Buffer.from('x'))).rejects.toThrow()
    expect((await readdir(folder)).sort()).toEqual(['occupied', 'scene.json'])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
