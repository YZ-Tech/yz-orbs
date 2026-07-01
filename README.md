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

There is no device or model runtime here and **no `service` block** in the
manifest: JarvYZ neither spawns nor proxies anything. The satellite ships two
things —

- the **dynamic-module IIFE** (`yz-orbs.iife.js`) that JarvYZ's
  `SatelliteDashboardLoader` mounts for variants 4/5/6, and
- a tiny **standalone SPA** (`python -m yz_orbs` → `127.0.0.1:9008`, override
  `YZ_ORBS_PORT`) that renders the orbs idle for isolated visual dev (no host =
  no audio data).

## Develop

```
cd ui
npm install
npm run dev          # standalone SPA with a variant switcher
npm run ship         # build the IIFE + install it into JarvYZ's modules dir
```

`npm run ship` builds `dist-lib/yz-orbs.iife.js` and copies it plus
`manifest.json` into both `frontend/public/modules/` and
`backend/jarvyz/web/static/modules/` (the drift check asserts the IIFE actually
exports the components the manifest claims).
