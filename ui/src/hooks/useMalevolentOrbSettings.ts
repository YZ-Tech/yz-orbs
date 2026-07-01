import { useEffect, useState } from 'react'

export type TimerVariant = 'none' | 'veins' | 'carved' | 'heartbeat'

export interface MalevolentOrbSettings {
  timerVariant: TimerVariant
}

export const MALEVOLENT_DEFAULTS: MalevolentOrbSettings = {
  timerVariant: 'veins',
}

const KEY = 'malevolentOrb.settings'

const read = (): MalevolentOrbSettings => {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return MALEVOLENT_DEFAULTS
    return { ...MALEVOLENT_DEFAULTS, ...JSON.parse(raw) }
  } catch {
    return MALEVOLENT_DEFAULTS
  }
}

export function useMalevolentOrbSettings(): [
  MalevolentOrbSettings,
  (patch: Partial<MalevolentOrbSettings>) => void,
  () => void,
] {
  const [settings, setSettings] = useState<MalevolentOrbSettings>(read)
  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(settings))
  }, [settings])
  const update = (patch: Partial<MalevolentOrbSettings>) =>
    setSettings((s) => ({ ...s, ...patch }))
  const reset = () => setSettings(MALEVOLENT_DEFAULTS)
  return [settings, update, reset]
}
