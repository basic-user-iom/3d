/**
 * Production capability contract.
 *
 * Development keeps specialist and diagnostic surfaces available. Production
 * builds must opt in explicitly so a deployed UI cannot advertise services
 * that were not configured for that deployment.
 */
export type ReadinessEnvironment = {
  DEV?: boolean
  VITE_ENABLE_LABS?: string | boolean
  VITE_ENABLE_REVIT?: string | boolean
  VITE_ENABLE_STREETS_GL?: string | boolean
  VITE_ENABLE_PLACES?: string | boolean
}

export type CapabilityReadiness = {
  enabled: boolean
  reason: string | null
}

export type ProductionReadiness = {
  isDevelopment: boolean
  labs: CapabilityReadiness
  revit: CapabilityReadiness
  streetsGL: CapabilityReadiness
  city: CapabilityReadiness
  places: CapabilityReadiness
}

export function isExplicitlyEnabled(value: unknown): boolean {
  return value === true || (typeof value === 'string' && value.trim().toLowerCase() === 'true')
}

function capability(enabled: boolean, reason: string): CapabilityReadiness {
  return {
    enabled,
    reason: enabled ? null : reason
  }
}

export function createProductionReadiness(
  environment: ReadinessEnvironment
): ProductionReadiness {
  const isDevelopment = environment.DEV === true
  const labsEnabled = isDevelopment || isExplicitlyEnabled(environment.VITE_ENABLE_LABS)
  const revitEnabled = isDevelopment || isExplicitlyEnabled(environment.VITE_ENABLE_REVIT)
  const streetsGLEnabled =
    isDevelopment || isExplicitlyEnabled(environment.VITE_ENABLE_STREETS_GL)
  const placesEnabled = isDevelopment || isExplicitlyEnabled(environment.VITE_ENABLE_PLACES)

  return {
    isDevelopment,
    labs: capability(
      labsEnabled,
      'Developer and diagnostic tools require VITE_ENABLE_LABS=true.'
    ),
    revit: capability(
      revitEnabled,
      'Revit Live requires a configured service and VITE_ENABLE_REVIT=true.'
    ),
    streetsGL: capability(
      streetsGLEnabled,
      'Streets GL requires a configured service and VITE_ENABLE_STREETS_GL=true.'
    ),
    city: capability(
      streetsGLEnabled,
      'City and Hybrid modes require a configured Streets GL service and VITE_ENABLE_STREETS_GL=true.'
    ),
    places: capability(
      placesEnabled,
      'Places requires a configured provider and VITE_ENABLE_PLACES=true.'
    )
  }
}

export const PRODUCTION_READINESS = createProductionReadiness(import.meta.env)

/** Use this at every global instrumentation entry point, not only in the UI. */
export function shouldExposeDeveloperDiagnostics(
  readiness: ProductionReadiness = PRODUCTION_READINESS
): boolean {
  return readiness.labs.enabled
}
