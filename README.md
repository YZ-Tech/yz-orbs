# yz-orbs

Reactive **orb visualizers** for JarvYZ — dashboard **variants 4/5/6**.
Extracted from the in-core `V4`/`V5`/`V6` dashboard components.

Three full-screen canvas visualizers that react to JarvYZ's live audio:

- **Energy Orb** (variant 4) — a bright energy core; TTS loudness drives the
  core, glow, hue and size, mic level drives the outer wind. Timer-aware.
- **Malevolent Orb** (variant 5) — a darker, turbulent variant.
- **Holocore** (variant 6) — a holographic core.

All three are driven by the host WS bus (`tts_level`, `audio_level`, and timer
events) and persist their own look-and-feel settings to `localStorage`. Pure
canvas 2D — no WebGL / three.js dependency.

## UI-only satellite

There is no backend here — **no Python package, no wheel, no process, no
`service` block**. The only deliverable is the **dynamic-module IIFE**
(`yz-orbs.iife.js`) + its `manifest.json`, which JarvYZ's
`SatelliteDashboardLoader` mounts for variants 4/5/6 (reading the host's WS bus
for audio data). The release workflow builds and attaches exactly those two.

## Develop

```
cd ui
npm install
npm run dev          # standalone SPA with a variant switcher (idle orbs — no host)
npm run ship         # build the IIFE + install it into JarvYZ's modules dir
```

`npm run ship` builds `dist-lib/yz-orbs.iife.js` and copies it plus
`manifest.json` into both `frontend/public/modules/` and
`backend/jarvyz/web/static/modules/` (the drift check asserts the IIFE actually
exports the components the manifest claims).
