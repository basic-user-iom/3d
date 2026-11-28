export type WebExportRuntimeMode = 'cdn' | 'bundled'

export const WEB_EXPORT_RUNTIME_VERSIONS = Object.freeze({
  three: '0.181.1',
  meshoptimizer: '0.25.0'
})

export interface WebExportRuntimeConfig {
  mode: WebExportRuntimeMode
  importMap: Record<string, string>
  meshoptSimplifierUrl: string
  scriptSources: string[]
}

/**
 * Resolve runtime URLs without consulting floating "latest" CDN aliases.
 * ZIP exports use the matching source files bundled from installed packages.
 */
export function getWebExportRuntimeConfig(
  mode: WebExportRuntimeMode = 'cdn'
): WebExportRuntimeConfig {
  if (mode === 'bundled') {
    return {
      mode,
      importMap: {
        three: './vendor/three/three.module.js',
        'three/addons/': './vendor/three/addons/'
      },
      meshoptSimplifierUrl: './vendor/meshoptimizer/meshopt_simplifier.module.js',
      scriptSources: ["'self'"]
    }
  }

  const threeBase = `https://cdn.jsdelivr.net/npm/three@${WEB_EXPORT_RUNTIME_VERSIONS.three}`
  return {
    mode,
    importMap: {
      three: `${threeBase}/build/three.module.js`,
      'three/addons/': `${threeBase}/examples/jsm/`
    },
    meshoptSimplifierUrl:
      `https://cdn.jsdelivr.net/npm/meshoptimizer@${WEB_EXPORT_RUNTIME_VERSIONS.meshoptimizer}/meshopt_simplifier.module.js`,
    scriptSources: ['https://cdn.jsdelivr.net']
  }
}

