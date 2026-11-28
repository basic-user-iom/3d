import type { Object3D } from 'three'

export interface ModelAttribution {
  title?: string
  author?: string
  license?: string
  source?: string
}

const ATTRIBUTION_FIELDS = ['title', 'author', 'license', 'source'] as const

function cleanAttributionValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

export function extractModelAttribution(asset: unknown): ModelAttribution | null {
  if (!asset || typeof asset !== 'object') return null
  const extras = (asset as { extras?: unknown }).extras
  if (!extras || typeof extras !== 'object') return null

  const attribution: ModelAttribution = {}
  for (const field of ATTRIBUTION_FIELDS) {
    const value = cleanAttributionValue((extras as Record<string, unknown>)[field])
    if (value) attribution[field] = value
  }

  return Object.keys(attribution).length > 0 ? attribution : null
}

export function collectModelAttributions(root: Object3D): ModelAttribution[] {
  const attributions: ModelAttribution[] = []
  const seen = new Set<string>()

  root.traverse((object) => {
    const value = object.userData?.modelAttribution as ModelAttribution | undefined
    if (!value || typeof value !== 'object') return

    const normalized: ModelAttribution = {}
    for (const field of ATTRIBUTION_FIELDS) {
      const entry = cleanAttributionValue(value[field])
      if (entry) normalized[field] = entry
    }
    if (Object.keys(normalized).length === 0) return

    const key = ATTRIBUTION_FIELDS.map((field) => normalized[field] ?? '').join('\u0000')
    if (!seen.has(key)) {
      seen.add(key)
      attributions.push(normalized)
    }
  })

  return attributions
}

export function formatModelAttributionNotice(attributions: ModelAttribution[]): string {
  const sections = attributions.map((attribution, index) => {
    const lines = [`Model ${index + 1}`]
    if (attribution.title) lines.push(`Title: ${attribution.title}`)
    if (attribution.author) lines.push(`Creator: ${attribution.author}`)
    if (attribution.license) lines.push(`License: ${attribution.license}`)
    if (attribution.source) lines.push(`Source: ${attribution.source}`)
    return lines.join('\n')
  })

  return [
    '3D MODEL ATTRIBUTIONS',
    '',
    'Retain this notice when redistributing the included model.',
    '',
    ...sections
  ].join('\n') + '\n'
}
