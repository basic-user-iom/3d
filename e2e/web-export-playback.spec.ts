import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import JSZip from 'jszip'
import { expect, test } from '@playwright/test'

const MIME_TYPES: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.hdr': 'application/octet-stream',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
}

function mimeTypeFor(fileName: string): string {
  const extension = fileName.slice(fileName.lastIndexOf('.')).toLowerCase()
  return MIME_TYPES[extension] ?? 'application/octet-stream'
}

test('generated ZIP plays on a clean host with one model transfer and settles when idle', async ({
  browser,
  page
}) => {
  test.setTimeout(180_000)
  page.on('dialog', (dialog) => void dialog.accept())

  await page.goto('/')
  await expect.poll(
    () => page.evaluate(() => Boolean((window as any).sharedViewer)),
    { message: 'wait for the viewer instance' }
  ).toBe(true)

  await page.getByRole('textbox', { name: 'Model URL' }).fill('/models/warehouse.glb')
  await page.getByRole('button', { name: 'Load URL', exact: true }).click()
  await expect.poll(
    () => page.evaluate(() => {
      const model = (window as any).sharedViewer?.scene.children.find(
        (object: any) =>
          (object.userData?.isModel || object.userData?.isImportedModel) &&
          object.userData?.fileName === 'warehouse.glb'
      )
      let visibleMeshes = 0
      model?.traverse((object: any) => {
        if (object.isMesh && object.visible) visibleMeshes += 1
      })
      return visibleMeshes
    }),
    { message: 'wait for the warehouse model', timeout: 60_000 }
  ).toBeGreaterThan(0)

  // Simulate an authored Objects-panel hide. The exporter must keep the node
  // in model.glb and carry its hidden intent through glTF extras.
  await page.evaluate(() => {
    const model = (window as any).sharedViewer?.scene.children.find(
      (object: any) =>
        (object.userData?.isModel || object.userData?.isImportedModel) &&
        object.userData?.fileName === 'warehouse.glb'
    )
    if (!model) throw new Error('Warehouse model disappeared before export')
    model.visible = false
  })

  const exportPanelButton = page.getByRole('button', { name: /Export Web/i }).first()
  await exportPanelButton.evaluate((button) => (button as HTMLButtonElement).click())
  await expect(page.locator('.web-export-panel')).toBeVisible()

  for (const option of [
    'Include HDR Environment',
    'Include Animations',
    'Enable Presentation Mode',
    'Compress Textures'
  ]) {
    const checkbox = page.locator('label', { hasText: option }).locator('input[type=checkbox]')
    if (await checkbox.isChecked()) await checkbox.uncheck()
  }

  const downloadPromise = page.waitForEvent('download', { timeout: 120_000 })
  await page.locator('.web-export-panel .export-button:not(.preview-button)').click()
  const download = await downloadPromise
  const downloadPath = await download.path()
  if (!downloadPath) throw new Error('Playwright did not retain the web-export ZIP')

  const zip = await JSZip.loadAsync(await readFile(downloadPath))
  for (const requiredFile of [
    'index.html',
    'model.glb',
    'MODEL_ATTRIBUTIONS.txt',
    'config.json',
    'vendor/three/three.module.js',
    'vendor/three/three.core.js'
  ]) {
    expect(zip.file(requiredFile), 'missing ' + requiredFile).not.toBeNull()
  }
  expect(zip.file('environment.hdr')).toBeNull()
  const attributionEntry = zip.file('MODEL_ATTRIBUTIONS.txt')
  if (!attributionEntry) throw new Error('Generated ZIP has no model attribution notice')
  const attributionNotice = await attributionEntry.async('string')
  expect(attributionNotice).toContain('Nicholas-3D')
  expect(attributionNotice).toContain('CC-BY-4.0')
  expect(attributionNotice).toContain('sketchfab.com/3d-models/warehouse-fbx-model-free')
  const configEntry = zip.file('config.json')
  if (!configEntry) throw new Error('Generated ZIP has no config.json')
  const exportConfig = JSON.parse(await configEntry.async('string')) as {
    options?: { includeHDR?: boolean }
    assets?: { hdr?: string }
  }
  expect(exportConfig.options?.includeHDR).toBe(false)
  expect(exportConfig.assets?.hdr).toBeUndefined()

  const hostedFiles = new Map<string, Buffer>()
  for (const [fileName, entry] of Object.entries(zip.files)) {
    if (!entry.dir) hostedFiles.set(fileName, await entry.async('nodebuffer'))
  }

  const servedRequests: string[] = []
  const server = createServer((request, response) => {
    const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1')
    const fileName = decodeURIComponent(requestUrl.pathname).replace(/^\/+/, '') || 'index.html'
    servedRequests.push(fileName)

    if (fileName.includes('..')) {
      response.writeHead(400).end('Invalid path')
      return
    }

    const body = hostedFiles.get(fileName)
    if (!body) {
      response.writeHead(404).end('Not found')
      return
    }

    response.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Length': body.byteLength,
      'Content-Type': mimeTypeFor(fileName)
    })
    response.end(body)
  })

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Clean-host server did not expose a TCP port')
  }
  const cleanOrigin = 'http://127.0.0.1:' + address.port

  const cleanContext = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 1280, height: 720 }
  })
  const playbackPage = await cleanContext.newPage()
  const consoleErrors: string[] = []
  const failedRequests: string[] = []
  const externalRequests: string[] = []
  const httpErrors: string[] = []

  playbackPage.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  playbackPage.on('pageerror', (error) => consoleErrors.push(String(error)))
  playbackPage.on('requestfailed', (request) => {
    failedRequests.push(
      request.method() + ' ' + request.url() + ' ' + (request.failure()?.errorText ?? '')
    )
  })
  playbackPage.on('request', (request) => {
    const url = new URL(request.url())
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== cleanOrigin) {
      externalRequests.push(request.url())
    }
  })
  playbackPage.on('response', (response) => {
    if (response.status() >= 400) {
      httpErrors.push(String(response.status()) + ' ' + response.url())
    }
  })

  try {
    await playbackPage.goto(cleanOrigin, { waitUntil: 'domcontentloaded' })
    await expect(playbackPage.locator('#canvas')).toBeVisible()
    await expect(playbackPage.locator('link[rel="icon"]')).toHaveAttribute('href', 'data:,')
    const loadingOverlay = playbackPage.locator('#loading-overlay')
    await expect.poll(
      async () =>
        await loadingOverlay.isHidden() ||
        /failed/i.test(await loadingOverlay.innerText()),
      { message: 'wait for exported model playback', timeout: 60_000 }
    ).toBe(true)
    if (!(await loadingOverlay.isHidden())) {
      const loadingText = await loadingOverlay.innerText()
      if (/failed/i.test(loadingText)) {
        throw new Error(JSON.stringify({
          loadingText,
          consoleErrors,
          failedRequests,
          externalRequests,
          httpErrors,
          servedRequests
        }, null, 2))
      }
      await expect(loadingOverlay).toBeHidden({ timeout: 60_000 })
    }
    await expect(playbackPage.locator('#objects-list .objects-tree-node').first()).toBeVisible()

    await expect.poll(
      () => playbackPage.evaluate(
        () => (window as any).__webExportRuntimeStats?.fullSceneFrames ?? 0
      ),
      { message: 'wait for the first complete exported-viewer render' }
    ).toBeGreaterThan(0)

    await playbackPage.waitForTimeout(1_500)
    const settledBefore = await playbackPage.evaluate(
      () => ({ ...(window as any).__webExportRuntimeStats })
    )
    await playbackPage.waitForTimeout(750)
    const settledAfter = await playbackPage.evaluate(
      () => ({ ...(window as any).__webExportRuntimeStats })
    )

    expect(settledAfter.fullSceneFrames - settledBefore.fullSceneFrames).toBeLessThanOrEqual(1)

    const authoredHiddenNode = playbackPage.locator('#objects-list .objects-tree-node').filter({
      has: playbackPage.locator('button[title=Show]')
    }).first()
    const authoredHiddenButton = authoredHiddenNode.locator('button[title=Show]')
    await expect(authoredHiddenButton).toHaveCount(1)
    const authoredHiddenNodeIndex = await authoredHiddenNode.evaluate((node) =>
      Array.from(document.querySelectorAll('#objects-list .objects-tree-node')).indexOf(node)
    )
    expect(authoredHiddenNodeIndex).toBeGreaterThanOrEqual(0)
    const stableAuthoredNode = playbackPage
      .locator('#objects-list .objects-tree-node')
      .nth(authoredHiddenNodeIndex)
    await authoredHiddenButton.evaluate((button) => (button as HTMLButtonElement).click())

    const hideButton = stableAuthoredNode.locator('button[title=Hide]')
    await expect(hideButton).toHaveCount(1)
    await hideButton.evaluate((button) => (button as HTMLButtonElement).click())
    const hiddenButton = stableAuthoredNode.locator('button[title=Show]')
    await expect(hiddenButton).toHaveCount(1)
    await playbackPage.keyboard.down('w')
    await playbackPage.waitForTimeout(300)
    await playbackPage.keyboard.up('w')
    await playbackPage.waitForTimeout(300)
    await expect(hiddenButton).toHaveCount(1)

    expect(servedRequests.filter((fileName) => fileName === 'model.glb')).toHaveLength(1)
    expect(externalRequests).toEqual([])
    expect(failedRequests).toEqual([])
    expect(httpErrors).toEqual([])
    expect(consoleErrors).toEqual([])
  } finally {
    await cleanContext.close()
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    })
  }
})
