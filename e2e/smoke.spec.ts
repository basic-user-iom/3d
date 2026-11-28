import { test, expect } from '@playwright/test'

test.describe('3D viewer smoke', () => {
  test('app shell loads', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('#root')).toBeVisible()
    await expect(page).toHaveTitle(/3D Model Viewer/i)
  })

  test('viewer canvas is mounted', async ({ page }) => {
    await page.goto('/')
    const canvas = page.locator('#viewer-canvas')
    await expect(canvas).toBeVisible({ timeout: 30_000 })
    await expect(canvas).toHaveAttribute('role', 'img')
    await expect(canvas).toHaveAttribute('aria-label', /3D model viewer/i)
  })

  test('toolbar remains within the viewport and operable at 900 by 700', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 })
    await page.goto('/')

    const toolbar = page.locator('.toolbar')
    await expect(toolbar).toBeVisible()
    const layout = await toolbar.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      return {
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: document.documentElement.clientWidth,
        toolbarLeft: bounds.left,
        toolbarRight: bounds.right
      }
    })
    expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth)
    expect(layout.toolbarLeft).toBeGreaterThanOrEqual(0)
    expect(layout.toolbarRight).toBeLessThanOrEqual(layout.viewportWidth)

    await page.getByRole('button', { name: 'Advanced', exact: true }).click()
    for (const name of [/Smooth/i, /Point Cloud/i]) {
      const button = page.getByRole('button', { name }).first()
      await button.scrollIntoViewIfNeeded()
      const hitTarget = await button.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2
        )
        return hit === element || element.contains(hit)
      })
      expect(hitTarget).toBe(true)
    }
  })
})
