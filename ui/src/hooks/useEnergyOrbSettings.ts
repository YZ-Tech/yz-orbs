import { useEffect, useState } from 'react'

export type TimerVariant = 'none' | 'rings' | 'satellites'

export type OrbMode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'boot'

export interface EnergyOrbSettings {
  particleCount: number
  baseRadius: number
  perspective: number
  trailFade: number
  spinMultiplier: number
  glowIntensity: number
  coreSize: number
  chaosMultiplier: number
  windMultiplier: number
  timerVariant: TimerVariant
  // Per-mode base colour as hex. The orb draws in HSL internally — only the
  // hue of each colour drives the look; saturation/lightness vary with amp.
  modeColors: Record<OrbMode, string>
}

// Defaults match the prior MODE_PROFILES baseHues: idle 215, listening 195,
// thinking 290, speaking 200, boot 45. Hex below is `hsl(<hue>, 100%, 50%)`.
export const ORB_DEFAULTS: EnergyOrbSettings = {
  particleCount: 320,
  baseRadius: 0.8,
  perspective: 600,
  trailFade: 0.25,
  spinMultiplier: 1,
  glowIntensity: 1,
  coreSize: 1,
  chaosMultiplier: 1,
  windMultiplier: 1,
  timerVariant: 'rings',
  modeColors: {
    idle:      '#006AFF',
    listening: '#00BFFF',
    thinking:  '#B400FF',
    speaking:  '#0080FF',
    boot:      '#FFBF00',
  },
}

const KEY = 'energyOrb.settings'

const read = (): EnergyOrbSettings => {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return ORB_DEFAULTS
    const parsed = JSON.parse(raw)
    return {
      ...ORB_DEFAULTS,
      ...parsed,
      // Deep-merge modeColors so a partial entry (e.g. localStorage from a
      // pre-mode-colors build) doesn't drop the other modes.
      modeColors: { ...ORB_DEFAULTS.modeColors, ...(parsed.modeColors || {}) },
    }
  } catch {
    return ORB_DEFAULTS
  }
}

export function useEnergyOrbSettings(): [
  EnergyOrbSettings,
  (patch: Partial<EnergyOrbSettings>) => void,
  () => void,
] {
  const [settings, setSettings] = useState<EnergyOrbSettings>(read)

  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(settings))
  }, [settings])

  const update = (patch: Partial<EnergyOrbSettings>) =>
    setSettings((s) => ({ ...s, ...patch }))
  const reset = () => setSettings(ORB_DEFAULTS)

  return [settings, update, reset]
}
