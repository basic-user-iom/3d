import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'

type SavedProjectProbe = {
  version: number
  camera: unknown
  sceneObjects: Array<{
    type: string
    name: string
    fileName?: string
    position: unknown
    rotation: unknown
    scale: unknown
    visible: boolean
  }>
  store: {
    selections: unknown
    lighting: unknown
    rendering: unknown
    gridSize: unknown
  }
}

async function saveJsonProject(page: Page): Promise<SavedProjectProbe> {
  await page.getByRole('button', { name: /Save Project/ }).first().click()
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: /Save Project \(JSON\)$/ }).click()
  const download = await downloadPromise
  const path = await download.path()
  if (!path) throw new Error('Playwright did not retain the project download')
  return JSON.parse(await readFile(path, 'utf8')) as SavedProjectProbe
}

function projectCore(project: SavedProjectProbe) {
  return {
    version: project.version,
    camera: project.camera,
    sceneObjects: project.sceneObjects.map((object) => ({
      type: object.type,
      name: object.name,
      fileName: object.fileName,
      position: object.position,
      rotation: object.rotation,
      scale: object.scale,
      visible: object.visible
    })),
    selections: project.store.selections,
    lighting: project.store.lighting,
    rendering: project.store.rendering,
    gridSize: project.store.gridSize
  }
}

test('warehouse import → save → reload preserves core project state', async ({ page }, testInfo) => {
  test.setTimeout(120_000)
  await page.goto('/')

  await expect.poll(
    () => page.evaluate(() => Boolean((window as any).sharedViewer)),
    { message: 'wait for the viewer instance', timeout: 15_000 }
  ).toBe(true)
  const initialCameraPosition = await page.evaluate(() => {
    const position = (window as any).sharedViewer.camera.position
    return { x: position.x, y: position.y, z: position.z }
  })

  await page.getByRole('textbox', { name: 'Model URL' }).fill('/models/warehouse.glb')
  await page.getByRole('button', { name: 'Load URL', exact: true }).click()
  await expect.poll(
    () => page.evaluate(({ fileName, initialCameraPosition }) => {
      const viewer = (window as any).sharedViewer
      const loadedModel = viewer?.scene.children.find(
        (object: any) =>
          (object.userData?.isModel || object.userData?.isImportedModel) &&
          object.userData?.fileName === fileName
      )
      if (!loadedModel?.visible) return false

      let visibleMeshCount = 0
      loadedModel.traverse((object: any) => {
        if (object.isMesh && object.visible) visibleMeshCount += 1
      })
      const cameraPosition = viewer.camera.position
      const cameraWasFramed =
        cameraPosition.x !== initialCameraPosition.x ||
        cameraPosition.y !== initialCameraPosition.y ||
        cameraPosition.z !== initialCameraPosition.z
      return visibleMeshCount > 0 && cameraWasFramed
    }, { fileName: 'warehouse.glb', initialCameraPosition }),
    {
      message: 'wait for the warehouse model to be visible and framed',
      timeout: 60_000
    }
  ).toBe(true)
  await expect(page.locator('[role="alert"]')).toHaveCount(0)

  const first = await saveJsonProject(page)
  expect(first.version).toBe(7)
  const importedObject = first.sceneObjects.find(
    (object) => object.type === 'imported' && object.fileName === 'warehouse.glb'
  )
  expect(importedObject).toBeDefined()
  expect(importedObject?.fileName).toBeTruthy()

  const capturedLoadedModel = await page.evaluate((fileName) => {
    const viewer = (window as any).sharedViewer
    const loadedModel = viewer?.scene.children.find(
      (object: any) =>
        (object.userData?.isModel || object.userData?.isImportedModel) &&
        object.userData?.fileName === fileName
    )
    ;(window as any).__projectRoundTripOriginalModel = loadedModel
    return Boolean(loadedModel)
  }, importedObject!.fileName)
  expect(capturedLoadedModel).toBe(true)

  const firstDownloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: /Save Project/ }).first().click()
  await page.getByRole('menuitem', { name: /Save Project \(JSON\)$/ }).click()
  const projectDownload = await firstDownloadPromise
  const projectPath = testInfo.outputPath('warehouse.json')
  await projectDownload.saveAs(projectPath)

  await page.locator('input[type="file"][accept*="application/json"]').setInputFiles(projectPath)
  await page.waitForFunction(
    (fileName) => {
      const viewer = (window as any).sharedViewer
      const originalModel = (window as any).__projectRoundTripOriginalModel
      const restoredModel = viewer?.scene.children.find(
        (object: any) =>
          object !== originalModel &&
          (object.userData?.isModel || object.userData?.isImportedModel) &&
          object.userData?.fileName === fileName
      )
      if (!restoredModel?.visible) return false

      let visibleMeshCount = 0
      restoredModel.traverse((object: any) => {
        if (object.isMesh && object.visible) visibleMeshCount += 1
      })
      return visibleMeshCount > 0
    },
    importedObject!.fileName,
    { polling: 'raf', timeout: 60_000 }
  )
  await expect(page.locator('[role="alert"]')).toHaveCount(0)

  const second = await saveJsonProject(page)
  expect(projectCore(second)).toEqual(projectCore(first))
})
