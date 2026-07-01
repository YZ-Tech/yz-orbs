import { useEffect, useState } from 'react'

export type OrbMode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'boot'

export interface HolocoreSettings {
  // Static visual multipliers.
  morphMultiplier: number   // strength of the noise displacement on the SDF core
  glowMultiplier: number    // outer halo / aura intensity
  rotationSpeed: number     // rotation of the inner core
  // Mode + amp reactivity dampeners. Defaults are < 1 so the out-of-box look
  // is gentler than what the underlying MODE_PROFILES would produce raw.
  // Crank up past 1 for the full unhinged version.
  transitionSpeed: number   // how snappy mode profile transitions are
  voiceReactivity: number   // global multiplier on tts/mic amp before shader
  speakingIntensity: number // scales the speaking-mode outward expand
  thinkingChaos: number     // scales the thinking-mode chaos amount
  rotationChaos: number     // how much chaos accelerates rotation (was hard-coded 1.4)
  surfaceFlow: number       // always-on noise advection multiplier (the "drug")
  modeWarp: number          // how strongly mode + chaos add extra noise advection
  zoom: number              // camera zoom — also live-controlled by mousewheel
  /** Per-mode hex base colour. Same pattern as the EnergyOrb (v4). */
  modeColors: Record<OrbMode, string>
}

export const HOLOCORE_DEFAULTS: HolocoreSettings = {
  morphMultiplier: 1.0,
  glowMultiplier: 1.0,
  rotationSpeed: 1.0,
  transitionSpeed: 0.7,
  voiceReactivity: 0.85,
  speakingIntensity: 0.7,
  thinkingChaos: 0.8,
  rotationChaos: 1.0,
  surfaceFlow: 1.0,
  modeWarp: 0.6,
  zoom: 1.0,
  modeColors: {
    idle:      '#1656ff',
    listening: '#00d8ff',
    thinking:  '#b400ff',
    speaking:  '#26ffae',
    boot:      '#ffbf00',
  },
}

const KEY = 'holocore.settings'
const EVT = 'holocore.settings.change'

const read = (): HolocoreSettings => {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return HOLOCORE_DEFAULTS
    const parsed = JSON.parse(raw)
    return {
      ...HOLOCORE_DEFAULTS,
      ...parsed,
      modeColors: { ...HOLOCORE_DEFAULTS.modeColors, ...(parsed.modeColors || {}) },
    }
  } catch {
    return HOLOCORE_DEFAULTS
  }
}

export function useHolocoreSettings(): [
  HolocoreSettings,
  (patch: Partial<HolocoreSettings>) => void,
  () => void,
] {
  const [settings, setSettings] = useState<HolocoreSettings>(read)
  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(settings))
  }, [settings])
  // Sync with external updates (e.g. `ui_command` set_setting from Claude)
  // and cross-tab writes.
  useEffect(() => {
    const onChange = () => setSettings(read())
    window.addEventListener(EVT, onChange)
    window.addEventListener('storage', onChange)
    return () => {
      window.removeEventListener(EVT, onChange)
      window.removeEventListener('storage', onChange)
    }
  }, [])
  const update = (patch: Partial<HolocoreSettings>) =>
    setSettings((s) => {
      const next = { ...s, ...patch }
      // Mirror our own local update to the broadcast channel so any other
      // hook instance in the page picks it up too.
      localStorage.setItem(KEY, JSON.stringify(next))
      window.dispatchEvent(new Event(EVT))
      return next
    })
  const reset = () =>
    setSettings(() => {
      localStorage.setItem(KEY, JSON.stringify(HOLOCORE_DEFAULTS))
      window.dispatchEvent(new Event(EVT))
      return HOLOCORE_DEFAULTS
    })
  return [settings, update, reset]
}

