// Dashboard-variant wrappers for the three orb visualizers.
//
// Each is shipped as a react-dynamic-module IIFE export (e.g.
// `window.YzOrbs.EnergyOrb`) loaded by JarvYZ's SatelliteDashboardLoader, and
// rendered directly by the standalone SPA (src/App.tsx). The host passes the
// conventional satellite-UI prop shape: `theme` / `wsApi` / `api` /
// `capabilities`.
//
// React context can't cross the IIFE bundle boundary by identity, so the
// host's theme + WS values arrive as PROPS; we re-establish module-local
// providers here (the same pattern as yz-head / yz-body). The orbs read only
// the theme + the WS bridge (audio/tts levels + timer events) and persist
// their own settings to localStorage — no store or api adapter needed.

import { ThemeProvider, type Theme } from '@mui/material/styles'
import { WSContext, type WSApi } from './lib/ws'
import { EnergyOrbView } from './EnergyOrb'
import { MalevolentOrbView } from './MalevolentOrb'
import { HolocoreView } from './Holocore'

export interface OrbDashboardProps {
  /** MUI theme from the host (`useTheme()`), re-applied via our own
   *  ThemeProvider so MUI components inside the IIFE pick it up. */
  theme: Theme
  /** WS bridge from the host — drives tts_level / audio_level / timer events. */
  wsApi: WSApi
  /** Present for prop-shape parity with other satellites; the orbs use neither
   *  (localStorage settings, no backend). */
  api?: unknown
  capabilities?: unknown
}

function OrbFrame({ theme, wsApi, children }: OrbDashboardProps & { children: React.ReactNode }) {
  return (
    <ThemeProvider theme={theme}>
      <WSContext.Provider value={wsApi}>{children}</WSContext.Provider>
    </ThemeProvider>
  )
}

/** Dashboard variant 4 — the energy orb. */
export function EnergyOrb(props: OrbDashboardProps) {
  return (
    <OrbFrame {...props}>
      <EnergyOrbView />
    </OrbFrame>
  )
}

/** Dashboard variant 5 — the malevolent orb. */
export function MalevolentOrb(props: OrbDashboardProps) {
  return (
    <OrbFrame {...props}>
      <MalevolentOrbView />
    </OrbFrame>
  )
}

/** Dashboard variant 6 — the holocore. */
export function Holocore(props: OrbDashboardProps) {
  return (
    <OrbFrame {...props}>
      <HolocoreView />
    </OrbFrame>
  )
}
