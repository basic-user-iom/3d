import { expect, test, type Page } from '@playwright/test'

const triangle = 'o LEFT\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'
const square = 'o RIGHT\nv 0 0 0\nv 2 0 0\nv 0 2 0\nv 2 2 0\nf 1 2 3\nf 2 4 3\n'

async function geometry(page: Page) {
  return page.evaluate(() => {
    const result: Record<string, number> = {}
    ;(window as any).sharedViewer?.scene.traverse((node: any) => {
      if (node.isMesh && ['LEFT', 'RIGHT'].includes(node.name)) result[node.name] = node.geometry.attributes.position.count
    })
    return result
  })
}

test('different part.obj files retain their geometry in a fresh browser context', async ({ page, browser, baseURL }, testInfo) => {
  await page.goto('/')
  await page.waitForFunction(() => (window as any).sharedViewer)
  const files = page.locator('input[type=file][multiple][accept]')
  for (const [name, content] of [['LEFT', triangle], ['RIGHT', square]]) {
    await files.setInputFiles({ name: 'part.obj', mimeType: 'text/plain', buffer: Buffer.from(content) })
    await expect.poll(() => geometry(page)).toHaveProperty(name)
  }
  await page.getByRole('button', { name: /Save Project/ }).first().click()
  const downloaded = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: /Save Project \(JSON\)$/ }).click()
  const project = testInfo.outputPath('parts.json')
  await (await downloaded).saveAs(project)
  const context = await browser.newContext({ baseURL })
  try {
    const fresh = await context.newPage()
    fresh.on('dialog', dialog => dialog.accept())
    await fresh.goto('/')
    await fresh.waitForFunction(() => (window as any).sharedViewer)
    const picker = fresh.waitForEvent('filechooser')
    await fresh.getByRole('button', { name: /Load Project/ }).click()
    await (await picker).setFiles(project)
    await expect.poll(() => geometry(fresh)).toEqual({ LEFT: 3, RIGHT: 6 })
  } finally {
    await context.close()
  }
})

for (const invalidFirst of [false, true]) {
  test('batch import identifies the failed file with invalid input ' + (invalidFirst ? 'first' : 'last'), async ({ page }) => {
    await page.goto('/')
    await page.waitForFunction(() => (window as any).sharedViewer)
    const inputs = [
      { name: 'valid.obj', mimeType: 'text/plain', buffer: Buffer.from(triangle) },
      { name: 'bad.glb', mimeType: 'application/octet-stream', buffer: Buffer.from('unfinished export') },
    ]
    await page.locator('input[type=file][multiple][accept]').setInputFiles(invalidFirst ? inputs.reverse() : inputs)
    await expect(page.getByRole('alert')).toContainText('bad.glb')
    await expect.poll(() => geometry(page)).toEqual({ LEFT: 3 })
  })
}
