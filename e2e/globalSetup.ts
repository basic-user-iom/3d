import type { FullConfig } from '@playwright/test'
import { preview } from 'vite'

export default async function startPreview(config: FullConfig): Promise<() => Promise<void>> {
  const baseURL = config.projects[0]?.use.baseURL
  if (typeof baseURL !== 'string') {
    throw new Error('Playwright baseURL must be configured before starting the preview server')
  }

  const url = new URL(baseURL)
  const port = Number(url.port)
  const server = await preview({
    root: process.cwd(),
    build: { outDir: process.env.PLAYWRIGHT_BUILD_DIR || 'dist' },
    logLevel: 'warn',
    preview: {
      host: url.hostname,
      port,
      strictPort: true
    }
  })

  return async () => {
    await server.close()
  }
}
