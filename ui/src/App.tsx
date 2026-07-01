// Standalone SPA entry. Used by `vite dev` and `vite build --mode pages`.
// In this mode the page IS the orbs satellite — no JarvYZ wrapper. The orbs
// are driven by JarvYZ WS data (audio_level / tts_level / timer events) which
// won't fire without a host, so standalone renders an idle orb: it proves the
// bundle mounts + the visualizer renders, but there's no live reactivity.
//
// This is intentionally a minimal build-sanity stub (the orbs' real home is
// the JarvYZ dashboard). A small variant switcher lets you eyeball all three.

import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CssBaseline, ThemeProvider, ToggleButton, ToggleButtonGroup, createTheme } from '@mui/material'
import { EnergyOrb, MalevolentOrb, Holocore } from './dashboards'
import type { WSApi } from './lib/ws'

// No host → no WS. Orbs render idle; this satisfies the render/build check.
const NO_WS: WSApi = { send: () => {}, subscribe: () => () => {}, isConnected: false }

const theme = createTheme({
  palette: {
    mode: 'dark',
    primary: { main: '#7dd3fc' },
    background: { default: '#04060e', paper: '#0b0f1a' },
  },
})

const ORBS = {
  4: EnergyOrb,
  5: MalevolentOrb,
  6: Holocore,
} as const

function StandaloneRoot() {
  const [variant, setVariant] = useState<4 | 5 | 6>(4)
  const Orb = ORBS[variant]
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <div style={{ height: '100dvh', boxSizing: 'border-box', position: 'relative' }}>
        <ToggleButtonGroup
          size="small"
          exclusive
          value={variant}
          onChange={(_, v) => v && setVariant(v)}
          sx={{ position: 'absolute', top: 12, left: 12, zIndex: 10 }}
        >
          <ToggleButton value={4}>Energy</ToggleButton>
          <ToggleButton value={5}>Malevolent</ToggleButton>
          <ToggleButton value={6}>Holocore</ToggleButton>
        </ToggleButtonGroup>
        <Orb theme={theme} wsApi={NO_WS} capabilities={{ apiBase: '', deployTarget: 'standalone' }} />
      </div>
    </ThemeProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <StandaloneRoot />
  </StrictMode>,
)
