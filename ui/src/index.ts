// Lib (IIFE) entry. The IIFE attaches these exports to `window.YzOrbs`;
// JarvYZ loads it via @yz-dev/react-dynamic-module and looks up
// `createSatelliteApi` (api factory) + `EnergyOrb` / `MalevolentOrb` /
// `Holocore` (the variant 4/5/6 components) by name.

export { EnergyOrb, MalevolentOrb, Holocore } from './dashboards'
export type { OrbDashboardProps } from './dashboards'
export { createSatelliteApi } from './lib/api'
export type { OrbsApi } from './lib/api'
export type { WSApi } from './lib/ws'
