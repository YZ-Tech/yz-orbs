// Thin API factory for the orbs module.
//
// The orbs have NO backend — they persist settings to localStorage and read
// their data (audio/tts levels, timer events) off the WS bridge. But the host's
// SatelliteDashboardLoader REQUIRES every satellite IIFE to export a
// `createSatelliteApi` factory (it loads that export and renders a fallback if
// it's missing), so we ship a minimal one that just carries the resolved
// apiBase for prop-shape parity.

export interface OrbsApi {
  readonly apiBase: string
}

export function createSatelliteApi({ apiBase = '' }: { apiBase?: string } = {}): OrbsApi {
  const base = apiBase.endsWith('/') ? apiBase.slice(0, -1) : apiBase
  return { apiBase: base }
}
