import FullscreenIcon from '@mui/icons-material/Fullscreen'
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit'
import RestoreIcon from '@mui/icons-material/Restore'
import SettingsIcon from '@mui/icons-material/Settings'
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Paper, Select, Slider, Stack, Typography } from '@mui/material'
import { type ChangeEvent, useEffect, useReducer, useRef, useState } from 'react'
import { IconBtn } from './components/IconBtn'
import { type OrbMode, type TimerVariant, useEnergyOrbSettings } from './hooks/useEnergyOrbSettings'

/** Hex (#rrggbb) → HSL hue in [0, 360). Used to feed the orb's existing
 *  hue-based renderer from a user-friendly colour picker. */
function hexToHue(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return 215
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 0xff) / 255
  const g = ((n >> 8) & 0xff) / 255
  const b = (n & 0xff) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (d === 0) return 0
  let h: number
  if (max === r) h = ((g - b) / d) % 6
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return (h * 60 + 360) % 360
}
import { useSubscription } from './lib/ws'
import { useWebSocket } from './lib/ws'

interface Particle {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  life: number
  maxLife: number
  hue: number
}

interface ActiveTimer {
  id: number
  label: string
  fires_at: number
  seconds: number
}

type TimerAction =
  | { type: 'init'; list: ActiveTimer[] }
  | { type: 'set'; id: number; label: string; seconds: number; fires_at: number }
  | { type: 'remove'; id: number }

function timerReduce(state: ActiveTimer[], a: TimerAction): ActiveTimer[] {
  if (a.type === 'init') {
    return a.list.filter((t) => typeof t.fires_at === 'number' && typeof t.seconds === 'number')
  }
  if (a.type === 'set') {
    return [
      ...state.filter((t) => t.id !== a.id),
      { id: a.id, label: a.label, seconds: a.seconds, fires_at: a.fires_at },
    ]
  }
  return state.filter((t) => t.id !== a.id)
}

type Mode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'boot'

interface ModeProfile {
  baseHue: number       // resting hue of particles & glow
  hueDrift: number      // amount of amp-driven hue shift on top of baseHue
  spinBase: number      // rad/s rotation baseline
  spinAmp: number       // amplitude-driven rotation gain
  pulseDir: number      // +1 outward (speak), -1 inward, 0 neutral
  externalForce: number // sideways "wind" hitting the orb from outside (listening)
  chaos: number         // random per-frame impulse magnitude (thinking)
  coreBrightness: number
  ambientPulse: number  // baseline breathing even at zero amp (idle)
}

const MODE_PROFILES: Record<Mode, ModeProfile> = {
  idle:      { baseHue: 215, hueDrift:  20, spinBase: 0.10, spinAmp: 0.4, pulseDir:  0, externalForce: 0,   chaos: 0.00, coreBrightness: 0.4,  ambientPulse: 0.18 },
  listening: { baseHue: 195, hueDrift:  10, spinBase: 0.20, spinAmp: 0.6, pulseDir:  0, externalForce: 1.6, chaos: 0.00, coreBrightness: 0.55, ambientPulse: 0.05 },
  thinking:  { baseHue: 290, hueDrift:  40, spinBase: 0.55, spinAmp: 1.6, pulseDir:  0, externalForce: 0,   chaos: 0.85, coreBrightness: 0.7,  ambientPulse: 0.10 },
  speaking:  { baseHue: 200, hueDrift: -80, spinBase: 0.18, spinAmp: 1.2, pulseDir:  1, externalForce: 0,   chaos: 0.05, coreBrightness: 0.8,  ambientPulse: 0.00 },
  boot:      { baseHue:  45, hueDrift:  20, spinBase: 0.15, spinAmp: 0.5, pulseDir:  0, externalForce: 0,   chaos: 0.00, coreBrightness: 0.55, ambientPulse: 0.30 },
}

/** Volumetric energy orb. Reacts to mode (palette + motion) and to mic
 *  amplitude while listening / TTS amplitude while speaking. Pure Canvas 2D. */
export function EnergyOrbView() {
  const { send, isConnected } = useWebSocket()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [orbSettings, updateOrbSettings, resetOrbSettings] = useEnergyOrbSettings()
  const settingsRef = useRef(orbSettings)
  useEffect(() => {
    settingsRef.current = orbSettings
  }, [orbSettings])
  const targetVoice = useRef(0)  // tts_level → drives core, glow, hue, size
  const targetMic = useRef(0)    // audio_level → drives only the external wind
  const voiceSmooth = useRef(0)
  const micSmooth = useRef(0)
  const particles = useRef<Particle[]>([])
  const rotation = useRef({ rx: 0, ry: 0 })
  // Direction the disturbance is blowing FROM (unit vector). Drifts slowly so
  // the listening "gust" doesn't always come from the same side.
  const windFrom = useRef({ x: -1, y: 0, z: 0 })
  const [mode, setMode] = useState<Mode>('idle')
  const modeRef = useRef<Mode>('idle')
  useEffect(() => {
    modeRef.current = mode
  }, [mode])

  // Active timers — mirrors the same source that drives v1's TimerList, plus
  // an initial fetch so rings appear even if the timer was set before this
  // tab was opened.
  const [timers, dispatchTimer] = useReducer(timerReduce, [])
  const timersRef = useRef<ActiveTimer[]>([])
  useEffect(() => {
    timersRef.current = timers
  }, [timers])
  useEffect(() => {
    let cancelled = false
    fetch('/api/timers')
      .then((r) => (r.ok ? r.json() : []))
      .then((list: ActiveTimer[]) => {
        if (!cancelled) dispatchTimer({ type: 'init', list })
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])
  useSubscription<{ event: string; id: number; label?: string; seconds?: number; fires_at?: number }>(
    'timer',
    (d) => {
      if (d.event === 'set' && typeof d.fires_at === 'number' && typeof d.seconds === 'number') {
        dispatchTimer({ type: 'set', id: d.id, label: d.label || '', seconds: d.seconds, fires_at: d.fires_at })
      } else if (d.event === 'fire' || d.event === 'cancel') {
        dispatchTimer({ type: 'remove', id: d.id })
      }
    },
  )

  // Subscribe to both level channels — only the one matching the current mode
  // actually drives amplitude (see the targetRms gating below).
  useEffect(() => {
    if (!isConnected) return
    send({ type: 'subscribe_event', event_type: 'tts_level' })
    send({ type: 'subscribe_event', event_type: 'audio_level' })
    return () => {
      send({ type: 'unsubscribe_event', event_type: 'tts_level' })
      send({ type: 'unsubscribe_event', event_type: 'audio_level' })
    }
  }, [send, isConnected])

  useSubscription<{ rms: number }>('tts_level', (d) => {
    if (modeRef.current === 'speaking') targetVoice.current = d.rms
  })
  useSubscription<{ rms: number }>('audio_level', (d) => {
    if (modeRef.current === 'listening') targetMic.current = d.rms
  })
  useSubscription<{ state: string }>('mode', (d) => {
    if (['idle', 'listening', 'thinking', 'speaking', 'boot'].includes(d.state)) {
      setMode(d.state as Mode)
    }
  })
  // Announce events (timer fires, etc.) play TTS without going through the
  // normal voice loop, so they don't emit `mode` events. Locally flip into
  // `speaking` for the duration so the orb reacts (and `tts_level` amplitude
  // is gated through the speaking profile). Restore the prior mode after.
  const preAnnounceModeRef = useRef<Mode | null>(null)
  useSubscription<{ state: string }>('announce', (d) => {
    if (d.state === 'start') {
      if (preAnnounceModeRef.current === null) preAnnounceModeRef.current = modeRef.current
      setMode('speaking')
    } else if (d.state === 'end') {
      const prev = preAnnounceModeRef.current ?? 'idle'
      preAnnounceModeRef.current = null
      setMode(prev)
    }
  })

  useEffect(() => {
    const arr: Particle[] = []
    for (let i = 0; i < orbSettings.particleCount; i++) arr.push(spawn(orbSettings.baseRadius))
    particles.current = arr
  }, [orbSettings.particleCount, orbSettings.baseRadius])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    let raf = 0
    let last = performance.now()

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const profile = MODE_PROFILES[modeRef.current]
      const cfg = settingsRef.current

      // Voice/mode amplitude — drives glow, bg, particle visuals. Floored by
      // the mode's ambient breathing pulse so silence still has a heartbeat.
      const breath = profile.ambientPulse * (0.6 + 0.4 * Math.sin(now * 0.0015))
      const voiceTarget = Math.max(targetVoice.current, breath / 9)
      voiceSmooth.current += (voiceTarget - voiceSmooth.current) * Math.min(1, dt * 14)
      targetVoice.current *= 0.92
      const voiceAmp = Math.min(1, voiceSmooth.current * 9)

      // Mic amplitude — drives ONLY the external wind disturbance.
      micSmooth.current += (targetMic.current - micSmooth.current) * Math.min(1, dt * 14)
      targetMic.current *= 0.92
      const micAmp = Math.min(1, micSmooth.current * 9)

      // Rotation: per-mode baseline plus voice-amp scaling.
      rotation.current.ry += dt * cfg.spinMultiplier * (profile.spinBase + voiceAmp * profile.spinAmp)
      rotation.current.rx += dt * cfg.spinMultiplier * (profile.spinBase * 0.3 + voiceAmp * profile.spinAmp * 0.25)

      const dpr = window.devicePixelRatio || 1
      const cssW = canvas.clientWidth
      const cssH = canvas.clientHeight
      if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
        canvas.width = cssW * dpr
        canvas.height = cssH * dpr
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

      // Trail: thinking has a faster fade to keep chaos crisp.
      const trailFade = (modeRef.current === 'thinking' ? 0.35 : cfg.trailFade)
      ctx.fillStyle = `rgba(4, 6, 14, ${trailFade})`
      ctx.fillRect(0, 0, cssW, cssH)

      const cx = cssW / 2
      const cy = cssH / 2
      const scale = Math.min(cssW, cssH) * 0.34

      // Per-mode base hue is now user-configurable via settings (modeColors).
      // The mode profile still drives motion/chaos/etc; only the hue is
      // sourced from the picker rather than the hard-coded baseHue.
      const baseHue = hexToHue(cfg.modeColors[modeRef.current])
      const glowHue = baseHue + voiceAmp * profile.hueDrift
      const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, scale * 2.6)
      gradient.addColorStop(0, `hsla(${glowHue}, 90%, 55%, ${(0.12 + voiceAmp * 0.45) * cfg.glowIntensity})`)
      gradient.addColorStop(0.5, `hsla(${glowHue + 40}, 80%, 40%, ${(0.04 + voiceAmp * 0.15) * cfg.glowIntensity})`)
      gradient.addColorStop(1, 'hsla(220, 50%, 5%, 0)')
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, cssW, cssH)

      const cosY = Math.cos(rotation.current.ry)
      const sinY = Math.sin(rotation.current.ry)
      const cosX = Math.cos(rotation.current.rx)
      const sinX = Math.sin(rotation.current.rx)
      const radialPush = voiceAmp * 0.9 * profile.pulseDir

      // Update wind direction: slowly orbit, faster when mic spikes (gust).
      if (profile.externalForce > 0) {
        const angle = now * 0.0004 + micAmp * 0.6
        windFrom.current.x = Math.cos(angle)
        windFrom.current.y = Math.sin(angle * 0.7) * 0.4
        windFrom.current.z = Math.sin(angle)
      }
      // The push direction is opposite of where the wind comes from.
      const wfx = windFrom.current.x
      const wfy = windFrom.current.y
      const wfz = windFrom.current.z
      const pushX = -wfx
      const pushY = -wfy
      const pushZ = -wfz

      const projected: Array<{
        sx: number
        sy: number
        size: number
        depth: number
        hue: number
        alpha: number
      }> = []

      for (const p of particles.current) {
        // Mode-driven radial push (positive=outward "exhale", negative=inward "inhale").
        if (Math.abs(radialPush) > 0.01) {
          const r = Math.hypot(p.x, p.y, p.z) || 1
          const k = (radialPush * dt * 2) / r
          p.vx += p.x * k
          p.vy += p.y * k
          p.vz += p.z * k
        }
        // External "wind" — driven by mic only. Particles on the windward side
        // get pushed across the orb. facing = how much they face into the wind.
        if (profile.externalForce > 0 && micAmp > 0.01) {
          const r = Math.hypot(p.x, p.y, p.z) || 1
          const facing = Math.max(0, (p.x * wfx + p.y * wfy + p.z * wfz) / r)
          if (facing > 0) {
            const f = profile.externalForce * cfg.windMultiplier * micAmp * facing * dt * 6
            p.vx += pushX * f
            p.vy += pushY * f
            p.vz += pushZ * f
          }
        }
        // Thinking: random jitters give a buzzing, neuron-fire feel.
        if (profile.chaos > 0) {
          const c = profile.chaos * cfg.chaosMultiplier * dt * 6
          p.vx += (Math.random() - 0.5) * c
          p.vy += (Math.random() - 0.5) * c
          p.vz += (Math.random() - 0.5) * c
        }
        // Restoring force toward base radius.
        const dist = Math.hypot(p.x, p.y, p.z)
        const restore = (cfg.baseRadius - dist) * 1.5 * dt
        if (dist > 0.001) {
          p.vx += (p.x / dist) * restore
          p.vy += (p.y / dist) * restore
          p.vz += (p.z / dist) * restore
        }
        const damp = 0.92 ** (dt * 60)
        p.vx *= damp
        p.vy *= damp
        p.vz *= damp
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.z += p.vz * dt
        p.life += dt
        if (p.life > p.maxLife) Object.assign(p, spawn(cfg.baseRadius))

        const x1 = p.x * cosY - p.z * sinY
        const z1 = p.x * sinY + p.z * cosY
        const y1 = p.y * cosX - z1 * sinX
        const z2 = p.y * sinX + z1 * cosX

        const persp = cfg.perspective / (cfg.perspective + z2 * scale)
        const sx = cx + x1 * scale * persp
        const sy = cy + y1 * scale * persp
        const depthAlpha = Math.max(0.15, Math.min(1, 0.55 + z2 * 0.45))
        const lifeAlpha = 1 - p.life / p.maxLife
        // Re-tint each particle toward the mode's base hue, with a small per-particle offset.
        const particleHue = baseHue + (p.hue % 60) - 30 + voiceAmp * profile.hueDrift
        projected.push({
          sx,
          sy,
          size: 1.5 + persp * (1.6 + voiceAmp * 1.4),
          depth: z2,
          hue: particleHue,
          alpha: depthAlpha * lifeAlpha * (0.45 + voiceAmp * 0.55),
        })
      }

      projected.sort((a, b) => a.depth - b.depth)

      ctx.globalCompositeOperation = 'lighter'
      for (const q of projected) {
        ctx.fillStyle = `hsla(${q.hue}, 95%, 65%, ${q.alpha})`
        ctx.beginPath()
        ctx.arc(q.sx, q.sy, q.size, 0, Math.PI * 2)
        ctx.fill()
      }

      const coreR = scale * (0.16 + voiceAmp * 0.22) * cfg.coreSize
      const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR)
      coreGrad.addColorStop(0, `hsla(${glowHue + 30}, 100%, 90%, ${profile.coreBrightness + voiceAmp * 0.3})`)
      coreGrad.addColorStop(0.4, `hsla(${glowHue}, 100%, 65%, ${0.4 + voiceAmp * 0.4})`)
      coreGrad.addColorStop(1, `hsla(${glowHue}, 100%, 50%, 0)`)
      ctx.fillStyle = coreGrad
      ctx.beginPath()
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2)
      ctx.fill()

      ctx.globalCompositeOperation = 'source-over'

      // ── Timer rings ────────────────────────────────────────────────
      // Each active timer gets its own concentric ring just outside the orb.
      // The ring drains clockwise; hue shifts green → red as it approaches 0.
      // Sorted by fires_at so the soonest timer is the innermost ring (most
      // attention-getting).
      // ── Timer satellites ──────────────────────────────────────────
      // Each timer is a small glowing satellite that orbits the main orb,
      // spiralling inward as it depletes. Hue shifts green → red. Multiple
      // timers are distributed evenly around the orbit, all rotating slowly.
      if (cfg.timerVariant === 'satellites' && timersRef.current.length > 0) {
        const nowS = Date.now() / 1000
        const sorted = [...timersRef.current].sort((a, b) => a.id - b.id)
        const orbR = scale * (cfg.baseRadius + 0.05)
        const farR = orbR + scale * 0.55     // position when frac = 1 (just spawned)
        const nearR = orbR + scale * 0.10    // position when frac = 0 (about to fire)
        const orbitRot = nowS * 0.18         // gentle ambient rotation, rad/s

        ctx.save()
        ctx.globalCompositeOperation = 'lighter'
        for (let i = 0; i < sorted.length; i++) {
          const t = sorted[i]
          const total = Math.max(1, t.seconds)
          const remaining = Math.max(0, t.fires_at - nowS)
          const frac = Math.min(1, remaining / total)
          const baseAngle = -Math.PI / 2 + (i / sorted.length) * Math.PI * 2
          const angle = baseAngle + orbitRot
          const r = nearR + (farR - nearR) * frac
          const sx = cx + Math.cos(angle) * r
          const sy = cy + Math.sin(angle) * r
          const hue = Math.max(0, Math.min(120, frac * 120))
          const satR = scale * 0.045 * (0.6 + 0.4 * frac)

          // Outer halo — soft, much larger than the core for glow.
          const haloR = satR * 3.5
          const halo = ctx.createRadialGradient(sx, sy, 0, sx, sy, haloR)
          halo.addColorStop(0, `hsla(${hue}, 100%, 65%, 0.55)`)
          halo.addColorStop(0.5, `hsla(${hue}, 90%, 50%, 0.18)`)
          halo.addColorStop(1, `hsla(${hue}, 90%, 50%, 0)`)
          ctx.fillStyle = halo
          ctx.beginPath()
          ctx.arc(sx, sy, haloR, 0, Math.PI * 2)
          ctx.fill()

          // Bright core.
          const core = ctx.createRadialGradient(sx, sy, 0, sx, sy, satR)
          core.addColorStop(0, `hsla(${hue + 20}, 100%, 92%, 1)`)
          core.addColorStop(0.45, `hsla(${hue}, 100%, 65%, 0.95)`)
          core.addColorStop(1, `hsla(${hue}, 100%, 55%, 0)`)
          ctx.fillStyle = core
          ctx.beginPath()
          ctx.arc(sx, sy, satR, 0, Math.PI * 2)
          ctx.fill()
        }
        ctx.restore()

        // Labels in a separate pass with normal blending so text stays crisp.
        ctx.save()
        ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif'
        ctx.textBaseline = 'middle'
        for (let i = 0; i < sorted.length; i++) {
          const t = sorted[i]
          const total = Math.max(1, t.seconds)
          const remaining = Math.max(0, t.fires_at - nowS)
          const frac = Math.min(1, remaining / total)
          const baseAngle = -Math.PI / 2 + (i / sorted.length) * Math.PI * 2
          const angle = baseAngle + orbitRot
          const r = nearR + (farR - nearR) * frac
          const sx = cx + Math.cos(angle) * r
          const sy = cy + Math.sin(angle) * r
          const hue = Math.max(0, Math.min(120, frac * 120))
          const satR = scale * 0.045 * (0.6 + 0.4 * frac)
          const labelOffset = satR * 3.5 + 8
          const lx = sx + Math.cos(angle) * labelOffset
          const ly = sy + Math.sin(angle) * labelOffset
          const remM = Math.floor(remaining / 60)
          const remS = Math.floor(remaining % 60)
          const stamp = `${remM.toString().padStart(2, '0')}:${remS.toString().padStart(2, '0')}`
          const text = t.label ? `${stamp} · ${t.label}` : stamp
          ctx.textAlign = Math.cos(angle) < 0 ? 'right' : 'left'
          ctx.fillStyle = `hsla(${hue}, 95%, 78%, 0.95)`
          ctx.fillText(text, lx + (Math.cos(angle) < 0 ? -4 : 4), ly)
        }
        ctx.restore()
      }

      if (cfg.timerVariant === 'rings' && timersRef.current.length > 0) {
        const nowS = Date.now() / 1000
        const sorted = [...timersRef.current].sort((a, b) => a.fires_at - b.fires_at)
        const orbR = scale * (cfg.baseRadius + 0.05)
        const ringStep = Math.max(10, scale * 0.10)
        ctx.save()
        ctx.lineCap = 'round'
        ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        sorted.forEach((t, i) => {
          const total = Math.max(1, t.seconds)
          const remaining = Math.max(0, t.fires_at - nowS)
          const frac = Math.min(1, remaining / total)
          const r = orbR + ringStep * (i + 1)
          const hue = Math.max(0, Math.min(120, frac * 120))

          // Track (full faint circle, so the ring is readable when nearly drained).
          ctx.strokeStyle = `hsla(${hue}, 60%, 30%, 0.25)`
          ctx.lineWidth = 3
          ctx.beginPath()
          ctx.arc(cx, cy, r, 0, Math.PI * 2)
          ctx.stroke()

          // Drain arc — from 12 o'clock, clockwise by `frac * 2π`.
          const start = -Math.PI / 2
          const end = start + frac * Math.PI * 2
          ctx.strokeStyle = `hsla(${hue}, 90%, 60%, 0.9)`
          ctx.lineWidth = 4
          ctx.beginPath()
          ctx.arc(cx, cy, r, start, end)
          ctx.stroke()

          // Label: countdown + name, drawn at the depletion head, slightly outside the ring.
          const remM = Math.floor(remaining / 60)
          const remS = Math.floor(remaining % 60)
          const stamp = `${remM.toString().padStart(2, '0')}:${remS.toString().padStart(2, '0')}`
          const text = t.label ? `${stamp} · ${t.label}` : stamp
          const labelR = r + 10
          const lx = cx + Math.cos(end) * labelR
          const ly = cy + Math.sin(end) * labelR
          // Flip alignment so labels on the left side don't run off-edge.
          ctx.textAlign = Math.cos(end) < 0 ? 'right' : 'left'
          ctx.fillStyle = `hsla(${hue}, 95%, 75%, 0.95)`
          ctx.fillText(text, lx + (Math.cos(end) < 0 ? -8 : 8), ly)
        })
        ctx.restore()
      }

      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === containerRef.current)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen()
    } else {
      containerRef.current?.requestFullscreen()
    }
  }

  return (
    <Paper
      ref={containerRef}
      sx={{
        p: 0,
        bgcolor: '#04060e',
        borderRadius: isFullscreen ? 0 : 2,
        overflow: 'hidden',
        position: 'relative',
        height: isFullscreen ? '100vh' : 'auto',
        userSelect: 'none',
      }}
    >
      <Box
        component="canvas"
        ref={canvasRef}
        sx={{
          display: 'block',
          width: '100%',
          // Non-fullscreen: fill the dashboard area minus the AppBar +
          // main padding + a small breathing room offset. Use dvh so mobile
          // browser chrome resizes correctly. On mobile we subtract an
          // additional 80px to clear the bottom audio dock.
          height: isFullscreen
            ? '100vh'
            : { xs: 'calc(100dvh - 200px)', md: 'calc(100dvh - 120px)' },
        }}
      />
      <Stack
        direction="row"
        spacing={0.5}
        sx={{
          position: 'absolute',
          top: 8,
          right: 8,
          bgcolor: 'rgba(4, 6, 14, 0.55)',
          backdropFilter: 'blur(6px)',
          borderRadius: 1,
          p: 0.25,
          // Hidden until the user hovers the toolbar itself (it stays an
          // invisible hot-zone in the corner). Settings dialog open ⇒ pin.
          opacity: settingsOpen ? 1 : 0,
          transition: 'opacity 180ms ease',
          '&:hover': { opacity: 1 },
        }}
      >
        <IconBtn
          label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          onClick={toggleFullscreen}
          sx={{ color: '#cfd6e6' }}
          icon={isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
        />
        <IconBtn
          label="Settings"
          onClick={() => setSettingsOpen(true)}
          sx={{ color: '#cfd6e6' }}
          icon={<SettingsIcon />}
        />
      </Stack>
      <Dialog open={settingsOpen} onClose={() => setSettingsOpen(false)} maxWidth="xs" fullWidth>
        <DialogTitle>Orb settings</DialogTitle>
        <DialogContent>
          <Stack spacing={2.5} sx={{ pt: 1 }}>
            <Box>
              <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <Typography variant="body2">Timers</Typography>
                <Select
                  size="small"
                  value={orbSettings.timerVariant}
                  onChange={(e) => updateOrbSettings({ timerVariant: e.target.value as TimerVariant })}
                  sx={{ minWidth: 120 }}
                >
                  <MenuItem value="none">None</MenuItem>
                  <MenuItem value="rings">Rings</MenuItem>
                  <MenuItem value="satellites">Satellites</MenuItem>
                </Select>
              </Stack>
            </Box>
            <OrbSlider label="Particle count" value={orbSettings.particleCount} min={50} max={1500} step={10}
              onChange={(v) => updateOrbSettings({ particleCount: v })} />
            <OrbSlider label="Base radius" value={orbSettings.baseRadius} min={0.3} max={1.5} step={0.05}
              onChange={(v) => updateOrbSettings({ baseRadius: v })} />
            <OrbSlider label="Perspective" value={orbSettings.perspective} min={150} max={1500} step={25}
              onChange={(v) => updateOrbSettings({ perspective: v })} />
            <OrbSlider label="Trail fade" value={orbSettings.trailFade} min={0.05} max={0.6} step={0.01}
              onChange={(v) => updateOrbSettings({ trailFade: v })} />
            <OrbSlider label="Spin × " value={orbSettings.spinMultiplier} min={0} max={3} step={0.05}
              onChange={(v) => updateOrbSettings({ spinMultiplier: v })} />
            <OrbSlider label="Glow × " value={orbSettings.glowIntensity} min={0} max={3} step={0.05}
              onChange={(v) => updateOrbSettings({ glowIntensity: v })} />
            <OrbSlider label="Core size × " value={orbSettings.coreSize} min={0.3} max={3} step={0.05}
              onChange={(v) => updateOrbSettings({ coreSize: v })} />
            <OrbSlider label="Chaos × " value={orbSettings.chaosMultiplier} min={0} max={3} step={0.05}
              onChange={(v) => updateOrbSettings({ chaosMultiplier: v })} />
            <OrbSlider label="Wind × " value={orbSettings.windMultiplier} min={0} max={3} step={0.05}
              onChange={(v) => updateOrbSettings({ windMultiplier: v })} />
            <Box sx={{ pt: 1 }}>
              <Typography variant="overline" color="text.secondary" sx={{ letterSpacing: '0.1em' }}>
                Mode colours
              </Typography>
              <Stack sx={{ gap: 0.5, pt: 0.5 }}>
                {(['idle', 'listening', 'thinking', 'speaking', 'boot'] as OrbMode[]).map((m) => (
                  <ColorRow
                    key={m}
                    label={m}
                    value={orbSettings.modeColors[m]}
                    onChange={(hex) =>
                      updateOrbSettings({
                        modeColors: { ...orbSettings.modeColors, [m]: hex },
                      })
                    }
                  />
                ))}
              </Stack>
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={resetOrbSettings} startIcon={<RestoreIcon />} color="inherit">Reset</Button>
          <Box sx={{ flexGrow: 1 }} />
          <Button onClick={() => setSettingsOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>
    </Paper>
  )
}

/** Spawn a particle on the unit sphere with a random tangential velocity. */
function spawn(baseRadius: number): Particle {
  // Uniform point on a sphere (Marsaglia method).
  let u: number, v: number, s: number
  do {
    u = Math.random() * 2 - 1
    v = Math.random() * 2 - 1
    s = u * u + v * v
  } while (s >= 1)
  const factor = 2 * Math.sqrt(1 - s)
  const x = u * factor * baseRadius
  const y = v * factor * baseRadius
  const z = (1 - 2 * s) * baseRadius

  // Tangential velocity (random vector minus radial component).
  let tx = Math.random() * 2 - 1
  let ty = Math.random() * 2 - 1
  let tz = Math.random() * 2 - 1
  const dot = tx * x + ty * y + tz * z
  const len = Math.hypot(x, y, z) || 1
  tx -= (dot * x) / (len * len)
  ty -= (dot * y) / (len * len)
  tz -= (dot * z) / (len * len)
  const speed = 0.4 + Math.random() * 0.6
  const tlen = Math.hypot(tx, ty, tz) || 1
  tx = (tx / tlen) * speed
  ty = (ty / tlen) * speed
  tz = (tz / tlen) * speed

  return {
    x,
    y,
    z,
    vx: tx,
    vy: ty,
    vz: tz,
    life: 0,
    maxLife: 2 + Math.random() * 4,
    hue: 180 + Math.random() * 80, // cyan→blue→purple base
  }
}

interface OrbSliderProps {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
}

function OrbSlider({ label, value, min, max, step, onChange }: OrbSliderProps) {
  return (
    <Box>
      <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Typography variant="body2">{label}</Typography>
        <Typography variant="caption" color="text.secondary">{value}</Typography>
      </Stack>
      <Slider
        size="small"
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(_, v) => onChange(Array.isArray(v) ? v[0] : v)}
      />
    </Box>
  )
}

interface ColorRowProps {
  label: string
  value: string
  onChange: (hex: string) => void
}

function ColorRow({ label, value, onChange }: ColorRowProps) {
  return (
    <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
      <Typography variant="body2" sx={{ textTransform: 'capitalize' }}>{label}</Typography>
      <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
        <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
          {value.toUpperCase()}
        </Typography>
        <Box
          component="input"
          type="color"
          value={value}
          onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
          sx={{
            // Native colour input styling — keep the swatch tight + bordered.
            width: 28,
            height: 22,
            border: '1px solid rgba(255,255,255,0.15)',
            borderRadius: 0.5,
            padding: 0,
            cursor: 'pointer',
            bgcolor: 'transparent',
            '&::-webkit-color-swatch-wrapper': { padding: 0 },
            '&::-webkit-color-swatch': { border: 'none', borderRadius: 2 },
            '&::-moz-color-swatch': { border: 'none', borderRadius: 2 },
          }}
        />
      </Stack>
    </Stack>
  )
}
