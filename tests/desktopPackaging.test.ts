import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'

test('the desktop package contains each local dependency of the main entry point', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const entry = await readFile(new URL('../electron/main.cjs', import.meta.url), 'utf8')
  const requires = [...entry.matchAll(/require\(['"]\.\/([^'"]+\.cjs)['"]\)/g)]
  expect(requires.length).toBeGreaterThan(0)
  for (const [, name] of requires) {
    expect(manifest.build.files).toContain('electron/' + name)
  }
})
