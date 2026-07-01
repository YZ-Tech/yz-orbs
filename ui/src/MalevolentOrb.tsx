import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Paper,
  Select,
  Stack,
  Typography,
} from '@mui/material'
import { useEffect, useReducer, useRef, useState } from 'react'
import { type TimerVariant, useMalevolentOrbSettings } from './hooks/useMalevolentOrbSettings'
import { useSubscription } from './lib/ws'
import { useWebSocket } from './lib/ws'

interface Node {
  x: number
  y: number
  vx: number
  vy: number
  hue: number  // 0..30 — deep red to orange
  flicker: number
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

interface VeinBurst {
  angle: number
  startedAt: number  // ms (performance.now)
}

const NODE_COUNT = 90
const LINK_DIST = 130
const LINK_DIST_SQ = LINK_DIST * LINK_DIST

type Mode = 'idle' | 'listening' | 'thinking' | 'speaking' | 'boot'

interface ModeProfile {
  irisHue: number       // 0=blood red, 30=amber
  irisIntensity: number // 0..1
  pupilTightness: number // 0=wide pupil, 1=narrow slit
  noiseAmount: number   // CRT noise intensity
  scanSpeed: number     // px/sec scanline drift
  glitchRate: number    // glitches/sec
  webSpeed: number      // particle drift speed
  webChaos: number      // random jitter
  scanlineDarkness: number
}

const PROFILES: Record<Mode, ModeProfile> = {
  idle:      { irisHue:  4, irisIntensity: 0.55, pupilTightness: 0.10, noiseAmount: 0.08, scanSpeed:  16, glitchRate: 0.4, webSpeed: 0.4, webChaos: 0.10, scanlineDarkness: 0.30 },
  listening: { irisHue:  8, irisIntensity: 0.85, pupilTightness: 0.55, noiseAmount: 0.16, scanSpeed:  60, glitchRate: 1.6, webSpeed: 0.6, webChaos: 0.20, scanlineDarkness: 0.45 },
  thinking:  { irisHue: 18, irisIntensity: 1.00, pupilTightness: 0.30, noiseAmount: 0.30, scanSpeed: 140, glitchRate: 4.0, webSpeed: 1.4, webChaos: 0.90, scanlineDarkness: 0.55 },
  speaking:  { irisHue:  0, irisIntensity: 1.00, pupilTightness: 0.75, noiseAmount: 0.22, scanSpeed:  90, glitchRate: 2.5, webSpeed: 0.9, webChaos: 0.30, scanlineDarkness: 0.50 },
  boot:      { irisHue: 25, irisIntensity: 0.40, pupilTightness: 0.05, noiseAmount: 0.40, scanSpeed: 220, glitchRate: 6.0, webSpeed: 0.3, webChaos: 0.05, scanlineDarkness: 0.65 },
}

/** Skynet-style malevolent eye/iris with particle web, scanlines, and glitches.
 *  Reacts to mode and to TTS / mic amplitude. Pure Canvas 2D. */
export function MalevolentOrbView() {
  const { send, isConnected } = useWebSocket()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)

  const targetVoice = useRef(0)
  const targetMic = useRef(0)
  const voiceSmooth = useRef(0)
  const micSmooth = useRef(0)
  const nodes = useRef<Node[]>([])
  const pupilOffset = useRef({ x: 0, y: 0 })  // where the eye is "looking"
  const pupilTarget = useRef({ x: 0, y: 0 })
  const lastGlitchAt = useRef(0)
  const glitchUntil = useRef(0)
  const [mode, setMode] = useState<Mode>('idle')
  const modeRef = useRef<Mode>('idle')
  useEffect(() => {
    modeRef.current = mode
  }, [mode])

  const [orbSettings, updateOrbSettings] = useMalevolentOrbSettings()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const settingsRef = useRef(orbSettings)
  useEffect(() => {
    settingsRef.current = orbSettings
  }, [orbSettings])

  // Active timers — fetched on mount + kept in sync via the `timer` WS event.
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
  // Per-variant "this just fired" animation state. We pick which ref to push
  // to based on the active variant at fire time so each visual gets its own
  // goodbye treatment. Old entries get GC'd inside each render branch.
  const burstsRef = useRef<VeinBurst[]>([])
  const carvedFiresRef = useRef<{ label: string; row: number; startedAt: number }[]>([])
  const ecgFiresRef = useRef<{ row: number; startedAt: number }[]>([])
  useSubscription<{ event: string; id: number; label?: string; seconds?: number; fires_at?: number }>(
    'timer',
    (d) => {
      if (d.event === 'set' && typeof d.fires_at === 'number' && typeof d.seconds === 'number') {
        dispatchTimer({ type: 'set', id: d.id, label: d.label || '', seconds: d.seconds, fires_at: d.fires_at })
      } else if (d.event === 'fire' || d.event === 'cancel') {
        if (d.event === 'fire') {
          const list = timersRef.current
          const sorted = [...list].sort((a, b) => a.fires_at - b.fires_at)
          const i = sorted.findIndex((t) => t.id === d.id)
          if (i >= 0) {
            const target = sorted[i]
            const startedAt = performance.now()
            const variant = settingsRef.current.timerVariant
            if (variant === 'veins') {
              const angle = -Math.PI / 2 + (i / sorted.length) * Math.PI * 2 + Math.PI / 8
              burstsRef.current.push({ angle, startedAt })
            } else if (variant === 'carved') {
              carvedFiresRef.current.push({ label: target.label, row: i, startedAt })
            } else if (variant === 'heartbeat') {
              ecgFiresRef.current.push({ row: i, startedAt })
            }
          }
        }
        dispatchTimer({ type: 'remove', id: d.id })
      }
    },
  )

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
    const onChange = () => setIsFullscreen(document.fullscreenElement === containerRef.current)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else containerRef.current?.requestFullscreen()
  }

  useEffect(() => {
    const arr: Node[] = []
    for (let i = 0; i < NODE_COUNT; i++) {
      arr.push({
        x: Math.random(),
        y: Math.random(),
        vx: (Math.random() - 0.5) * 0.05,
        vy: (Math.random() - 0.5) * 0.05,
        hue: Math.random() * 30,
        flicker: Math.random(),
      })
    }
    nodes.current = arr
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!
    let raf = 0
    let last = performance.now()

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const profile = PROFILES[modeRef.current]

      voiceSmooth.current += (targetVoice.current - voiceSmooth.current) * Math.min(1, dt * 14)
      targetVoice.current *= 0.92
      const voiceAmp = Math.min(1, voiceSmooth.current * 9)

      micSmooth.current += (targetMic.current - micSmooth.current) * Math.min(1, dt * 14)
      targetMic.current *= 0.92
      const micAmp = Math.min(1, micSmooth.current * 9)

      const dpr = window.devicePixelRatio || 1
      const cssW = canvas.clientWidth
      const cssH = canvas.clientHeight
      if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
        canvas.width = cssW * dpr
        canvas.height = cssH * dpr
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

      // Heavy trail — keeps the room dark and ominous.
      ctx.fillStyle = 'rgba(2, 0, 0, 0.55)'
      ctx.fillRect(0, 0, cssW, cssH)

      const cx = cssW / 2
      const cy = cssH / 2
      const eyeR = Math.min(cssW, cssH) * 0.32

      // ---------- Particle web ----------
      const ns = nodes.current
      for (const n of ns) {
        n.vx += (Math.random() - 0.5) * profile.webChaos * dt
        n.vy += (Math.random() - 0.5) * profile.webChaos * dt
        n.vx *= 0.96
        n.vy *= 0.96
        n.x += n.vx * profile.webSpeed * dt
        n.y += n.vy * profile.webSpeed * dt
        if (n.x < 0) { n.x = 0; n.vx *= -1 }
        if (n.x > 1) { n.x = 1; n.vx *= -1 }
        if (n.y < 0) { n.y = 0; n.vy *= -1 }
        if (n.y > 1) { n.y = 1; n.vy *= -1 }
        n.flicker = Math.max(0, n.flicker - dt * 2)
        if (Math.random() < 0.01) n.flicker = 1
      }

      // Lines first (under the nodes).
      ctx.lineWidth = 1
      for (let i = 0; i < ns.length; i++) {
        const a = ns[i]
        const ax = a.x * cssW
        const ay = a.y * cssH
        for (let j = i + 1; j < ns.length; j++) {
          const b = ns[j]
          const bx = b.x * cssW
          const by = b.y * cssH
          const dx = ax - bx
          const dy = ay - by
          const d2 = dx * dx + dy * dy
          if (d2 < LINK_DIST_SQ) {
            const alpha = (1 - d2 / LINK_DIST_SQ) * 0.35
            ctx.strokeStyle = `hsla(${profile.irisHue + 6}, 90%, 45%, ${alpha})`
            ctx.beginPath()
            ctx.moveTo(ax, ay)
            ctx.lineTo(bx, by)
            ctx.stroke()
          }
        }
      }
      // Nodes.
      for (const n of ns) {
        const x = n.x * cssW
        const y = n.y * cssH
        const r = 1.4 + n.flicker * 2.2
        ctx.fillStyle = `hsla(${profile.irisHue + n.hue}, 95%, ${50 + n.flicker * 30}%, ${0.6 + n.flicker * 0.4})`
        ctx.beginPath()
        ctx.arc(x, y, r, 0, Math.PI * 2)
        ctx.fill()
      }

      // ---------- Eye / iris ----------
      // Outer dark socket
      const socket = ctx.createRadialGradient(cx, cy, eyeR * 0.5, cx, cy, eyeR * 1.7)
      socket.addColorStop(0, 'rgba(0,0,0,0)')
      socket.addColorStop(1, 'rgba(0,0,0,0.85)')
      ctx.fillStyle = socket
      ctx.fillRect(0, 0, cssW, cssH)

      // Iris glow
      const irisIntensity = profile.irisIntensity * (0.7 + voiceAmp * 0.6)
      const irisHue = profile.irisHue
      const iris = ctx.createRadialGradient(cx, cy, 0, cx, cy, eyeR)
      iris.addColorStop(0, `hsla(${irisHue + 10}, 100%, 60%, ${0.55 * irisIntensity})`)
      iris.addColorStop(0.55, `hsla(${irisHue + 4}, 100%, 38%, ${0.7 * irisIntensity})`)
      iris.addColorStop(1, `hsla(${irisHue}, 100%, 18%, 0)`)
      ctx.fillStyle = iris
      ctx.beginPath()
      ctx.arc(cx, cy, eyeR, 0, Math.PI * 2)
      ctx.fill()

      // Iris striations — radial spokes that subtly rotate.
      ctx.save()
      ctx.translate(cx, cy)
      ctx.rotate(now * 0.0003)
      ctx.globalCompositeOperation = 'lighter'
      const spokes = 64
      for (let i = 0; i < spokes; i++) {
        const a = (i / spokes) * Math.PI * 2
        const len = eyeR * (0.55 + Math.sin(i * 7.3) * 0.15 + voiceAmp * 0.1)
        const alpha = 0.04 + (Math.abs(Math.sin(i * 12.7)) * 0.05)
        ctx.strokeStyle = `hsla(${irisHue + 12}, 100%, 55%, ${alpha * irisIntensity})`
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(Math.cos(a) * eyeR * 0.18, Math.sin(a) * eyeR * 0.18)
        ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len)
        ctx.stroke()
      }
      ctx.restore()
      ctx.globalCompositeOperation = 'source-over'

      // Pupil — tight slit that "looks at" pupilOffset. Mic shifts the target
      // so the eye snaps toward whoever is talking.
      pupilTarget.current.x = Math.cos(now * 0.0007) * 0.15 + (Math.random() < 0.005 ? Math.random() - 0.5 : 0) * 0.4
      pupilTarget.current.y = Math.sin(now * 0.0009) * 0.10 + micAmp * (Math.random() - 0.5) * 0.3
      pupilOffset.current.x += (pupilTarget.current.x - pupilOffset.current.x) * Math.min(1, dt * 4)
      pupilOffset.current.y += (pupilTarget.current.y - pupilOffset.current.y) * Math.min(1, dt * 4)
      const px = cx + pupilOffset.current.x * eyeR * 0.45
      const py = cy + pupilOffset.current.y * eyeR * 0.45
      const tightness = profile.pupilTightness * (0.7 + voiceAmp * 0.5)
      const pupilW = eyeR * (0.42 - tightness * 0.32)
      const pupilH = eyeR * (0.42 - tightness * 0.05)

      // Pupil halo
      const halo = ctx.createRadialGradient(px, py, 0, px, py, pupilW * 1.6)
      halo.addColorStop(0, `hsla(${irisHue + 20}, 100%, 70%, ${0.55 * irisIntensity})`)
      halo.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = halo
      ctx.beginPath()
      ctx.arc(px, py, pupilW * 1.6, 0, Math.PI * 2)
      ctx.fill()

      // Pupil itself — black ellipse.
      ctx.fillStyle = '#000'
      ctx.beginPath()
      ctx.ellipse(px, py, pupilW, pupilH, 0, 0, Math.PI * 2)
      ctx.fill()

      // Hot center
      ctx.fillStyle = `hsla(${irisHue + 25}, 100%, 80%, ${0.9 * irisIntensity})`
      ctx.beginPath()
      ctx.arc(px, py, Math.max(2, pupilW * 0.12), 0, Math.PI * 2)
      ctx.fill()

      // ---------- Timer veins ----------
      // Each timer is a pulsing red vein growing from the iris edge out toward
      // the canvas edge. The pulse rate scales with urgency (quadratic ramp
      // toward zero) — slow throb at full, racing tachycardia near zero. On
      // fire: the burst array gets a flash that fades over ~700ms.
      if (settingsRef.current.timerVariant === 'veins' && timersRef.current.length > 0) {
        const nowS = Date.now() / 1000
        const sorted = [...timersRef.current].sort((a, b) => a.fires_at - b.fires_at)
        const endR = Math.min(cssW, cssH) * 0.46
        for (let i = 0; i < sorted.length; i++) {
          const t = sorted[i]
          const total = Math.max(1, t.seconds)
          const remaining = Math.max(0, t.fires_at - nowS)
          const frac = Math.min(1, remaining / total)
          // Quadratic urgency ramp: pulse Hz goes 0.7 → 5 as frac goes 1 → 0.
          const urgency = (1 - frac) * (1 - frac)
          const pulseHz = 0.7 + (5.0 - 0.7) * urgency
          // Phase, offset per timer so multiple veins don't beat in lockstep.
          const phase = ((nowS + i * 0.27) * pulseHz) % 1
          // Sharp attack, exponential decay — the "thump" envelope.
          const beat = phase < 0.18 ? Math.pow(1 - phase / 0.18, 2.2) : 0

          // Each timer gets a stable angle around the iris. Small +π/8 offset
          // so the first vein isn't strictly at 12 o'clock (more organic).
          const angle = -Math.PI / 2 + (i / sorted.length) * Math.PI * 2 + Math.PI / 8
          const startR = eyeR * 0.55
          const sx = cx + Math.cos(angle) * startR
          const sy = cy + Math.sin(angle) * startR
          const ex = cx + Math.cos(angle) * endR
          const ey = cy + Math.sin(angle) * endR
          // Slow organic curl on the midpoint so the vein doesn't read as a stick.
          const curl = Math.sin(nowS * 0.8 + i * 1.9) * eyeR * 0.18
          const mx = (sx + ex) / 2 + Math.cos(angle + Math.PI / 2) * curl
          const my = (sy + ey) / 2 + Math.sin(angle + Math.PI / 2) * curl

          // Base vein — dark blood, thickens slightly as timer ages.
          const baseThick = 1.4 + (1 - frac) * 1.6
          ctx.strokeStyle = `hsla(0, 85%, ${14 + (1 - frac) * 10}%, ${0.55 + (1 - frac) * 0.25})`
          ctx.lineWidth = baseThick + beat * 1.2
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(sx, sy)
          ctx.quadraticCurveTo(mx, my, ex, ey)
          ctx.stroke()

          // Pulse glow during the beat — blends additively for a flare effect.
          if (beat > 0.05) {
            ctx.save()
            ctx.globalCompositeOperation = 'lighter'
            ctx.strokeStyle = `hsla(${beat * 12}, 100%, ${45 + beat * 25}%, ${beat * 0.65})`
            ctx.lineWidth = baseThick + 2 + beat * 5
            ctx.beginPath()
            ctx.moveTo(sx, sy)
            ctx.quadraticCurveTo(mx, my, ex, ey)
            ctx.stroke()
            ctx.restore()
          }

          // Countdown readout at the endpoint, monospace CRT font.
          const remM = Math.floor(remaining / 60)
          const remS = Math.floor(remaining % 60)
          const stamp = `${remM.toString().padStart(2, '0')}:${remS.toString().padStart(2, '0')}`
          const text = t.label ? `${stamp} · ${t.label}` : stamp
          const labelDist = 12
          const lx = ex + Math.cos(angle) * labelDist
          const ly = ey + Math.sin(angle) * labelDist
          ctx.save()
          ctx.font = '600 11px ui-monospace, "Courier New", monospace'
          ctx.textBaseline = 'middle'
          ctx.textAlign = Math.cos(angle) < 0 ? 'right' : 'left'
          // Subtle text glow during the beat — the readout pulses too.
          ctx.fillStyle = `hsla(0, 100%, ${55 + beat * 30}%, ${0.7 + (1 - frac) * 0.25})`
          ctx.fillText(text, lx + (Math.cos(angle) < 0 ? -3 : 3), ly)
          ctx.restore()
        }

        // ---------- Vein bursts (timer fired) ----------
        const BURST_MS = 700
        if (burstsRef.current.length > 0) {
          const nowMs = now
          ctx.save()
          ctx.globalCompositeOperation = 'lighter'
          burstsRef.current = burstsRef.current.filter((b) => {
            const age = (nowMs - b.startedAt) / BURST_MS
            if (age >= 1) return false
            const ex2 = cx + Math.cos(b.angle) * endR
            const ey2 = cy + Math.sin(b.angle) * endR
            const fade = 1 - age
            const r = 8 + age * 80
            const g = ctx.createRadialGradient(ex2, ey2, 0, ex2, ey2, r)
            g.addColorStop(0, `hsla(0, 100%, 70%, ${fade * 0.9})`)
            g.addColorStop(0.5, `hsla(0, 100%, 55%, ${fade * 0.4})`)
            g.addColorStop(1, 'hsla(0, 100%, 50%, 0)')
            ctx.fillStyle = g
            ctx.beginPath()
            ctx.arc(ex2, ey2, r, 0, Math.PI * 2)
            ctx.fill()
            return true
          })
          ctx.restore()
        }
      }

      // ---------- Timer carved ----------
      // Glitchy CRT countdown rows burned into the top-left corner. Each row
      // is one timer, drawn with monospaced low-aliased glyphs, RGB-split and
      // jittered more as urgency rises and during the existing glitch window.
      if (settingsRef.current.timerVariant === 'carved' && timersRef.current.length > 0) {
        const nowS = Date.now() / 1000
        const sorted = [...timersRef.current].sort((a, b) => a.fires_at - b.fires_at)
        const inGlitch = now < glitchUntil.current
        const CARVED_FONT_PX = 32
        const CARVED_ROW_H = 44
        const CARVED_X = 26
        const CARVED_Y0 = 36
        ctx.save()
        ctx.font = `800 ${CARVED_FONT_PX}px ui-monospace, "Courier New", monospace`
        ctx.textBaseline = 'top'
        ctx.textAlign = 'left'
        for (let i = 0; i < sorted.length; i++) {
          const t = sorted[i]
          const total = Math.max(1, t.seconds)
          const remaining = Math.max(0, t.fires_at - nowS)
          const frac = Math.min(1, remaining / total)
          const urgency = (1 - frac) * (1 - frac)
          const remM = Math.floor(remaining / 60)
          const remS = Math.floor(remaining % 60)
          const stamp = `${remM.toString().padStart(2, '0')}:${remS.toString().padStart(2, '0')}`
          const text = t.label ? `${stamp}  ${t.label.toUpperCase()}` : stamp
          const baseX = CARVED_X
          const baseY = CARVED_Y0 + i * CARVED_ROW_H
          const jitterX = (Math.random() - 0.5) * (inGlitch ? 8 : 1.5) * (0.5 + urgency)
          // RGB-split when glitching or when urgent — gives the "burned-in" feel.
          if (inGlitch || urgency > 0.4) {
            const split = inGlitch ? 5 : 2 + urgency * 3
            ctx.fillStyle = `rgba(255, 50, 30, ${0.55 + urgency * 0.3})`
            ctx.fillText(text, baseX + split + jitterX, baseY)
            ctx.fillStyle = `rgba(0, 200, 220, ${0.35 + urgency * 0.2})`
            ctx.fillText(text, baseX - split + jitterX, baseY)
          }
          ctx.fillStyle = `hsla(0, 100%, ${52 + urgency * 28}%, ${0.78 + urgency * 0.2})`
          ctx.fillText(text, baseX + jitterX, baseY)
        }
        ctx.restore()

        // Carved fire flash — brief bright "[FIRED]" stamped over the row,
        // glitched and fading out.
        const CARVED_FIRE_MS = 900
        if (carvedFiresRef.current.length > 0) {
          ctx.save()
          ctx.font = `800 ${CARVED_FONT_PX}px ui-monospace, "Courier New", monospace`
          ctx.textBaseline = 'top'
          carvedFiresRef.current = carvedFiresRef.current.filter((f) => {
            const ageMs = now - f.startedAt
            if (ageMs >= CARVED_FIRE_MS) return false
            const fade = 1 - ageMs / CARVED_FIRE_MS
            const baseY = CARVED_Y0 + f.row * CARVED_ROW_H
            const jitter = (Math.random() - 0.5) * 10
            const text = f.label ? `[FIRED] ${f.label.toUpperCase()}` : '[FIRED]'
            ctx.fillStyle = `rgba(255, 220, 220, ${fade})`
            ctx.fillText(text, CARVED_X + jitter + 4, baseY)
            ctx.fillStyle = `rgba(255, 40, 30, ${fade})`
            ctx.fillText(text, CARVED_X + jitter, baseY)
            return true
          })
          ctx.restore()
        }
      }

      // ---------- Timer heartbeat ----------
      // ECG-style waveform per timer, stacked along the bottom of the canvas.
      // Heart rate accelerates as the timer approaches zero; on fire we
      // flatline for 1s then snap to a violent spike that decays out.
      if (settingsRef.current.timerVariant === 'heartbeat' && timersRef.current.length > 0) {
        const nowS = Date.now() / 1000
        const sorted = [...timersRef.current].sort((a, b) => a.fires_at - b.fires_at)
        const rowHeight = 38
        const amp = 22
        const scrollSpeed = 110 // px/sec — how fast the trace flows right→left
        const baseBottom = cssH - 14

        ctx.save()
        ctx.lineCap = 'round'
        for (let i = 0; i < sorted.length; i++) {
          const t = sorted[i]
          const total = Math.max(1, t.seconds)
          const remaining = Math.max(0, t.fires_at - nowS)
          const frac = Math.min(1, remaining / total)
          const urgency = (1 - frac) * (1 - frac)
          const pulseHz = 0.7 + (5.0 - 0.7) * urgency
          const rowY = baseBottom - i * rowHeight

          // Sample the synthetic ECG waveform back across time.
          ctx.beginPath()
          const samples = Math.max(40, Math.floor(cssW / 2))
          for (let s = 0; s <= samples; s++) {
            const x = (s / samples) * cssW
            const tPast = nowS - (cssW - x) / scrollSpeed
            const beatInterval = 1 / pulseHz
            const beatPhase = (((tPast + i * 0.13) % beatInterval) / beatInterval + 1) % 1
            let value = 0
            if (beatPhase < 0.04) {
              value = Math.sin((beatPhase / 0.04) * Math.PI)
            } else if (beatPhase < 0.08) {
              value = -Math.sin(((beatPhase - 0.04) / 0.04) * Math.PI) * 0.3
            } else if (beatPhase > 0.18 && beatPhase < 0.28) {
              value = Math.sin(((beatPhase - 0.18) / 0.1) * Math.PI) * 0.18
            }
            const y = rowY - value * amp
            if (s === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
          }
          ctx.strokeStyle = `hsla(0, 95%, ${42 + urgency * 28}%, 0.85)`
          ctx.lineWidth = 1.5
          ctx.stroke()

          // Row label on the left.
          ctx.font = '600 11px ui-monospace, "Courier New", monospace'
          ctx.textBaseline = 'middle'
          ctx.textAlign = 'left'
          const remM = Math.floor(remaining / 60)
          const remS = Math.floor(remaining % 60)
          const stamp = `${remM.toString().padStart(2, '0')}:${remS.toString().padStart(2, '0')}`
          const text = t.label ? `${stamp} · ${t.label}` : stamp
          ctx.fillStyle = `hsla(0, 100%, ${58 + urgency * 25}%, 0.9)`
          ctx.fillText(text, 14, rowY - amp - 4)
        }
        ctx.restore()

        // Heartbeat fire flash — flatline for 1s, then violent spike that
        // fades over the next ~1.2s.
        const ECG_FIRE_MS = 2200
        if (ecgFiresRef.current.length > 0) {
          ctx.save()
          ecgFiresRef.current = ecgFiresRef.current.filter((f) => {
            const ageMs = now - f.startedAt
            if (ageMs >= ECG_FIRE_MS) return false
            const rowY = baseBottom - f.row * rowHeight
            // Flatline
            ctx.strokeStyle = `rgba(255, 40, 30, 0.7)`
            ctx.lineWidth = 1.5
            ctx.beginPath()
            ctx.moveTo(0, rowY)
            ctx.lineTo(cssW, rowY)
            ctx.stroke()
            // Spike after the 1s flatline
            if (ageMs > 1000) {
              const spikeAge = (ageMs - 1000) / (ECG_FIRE_MS - 1000)
              const fade = 1 - spikeAge
              const spikeX = cssW * 0.72
              ctx.save()
              ctx.globalCompositeOperation = 'lighter'
              ctx.strokeStyle = `hsla(0, 100%, 62%, ${fade})`
              ctx.lineWidth = 3
              ctx.beginPath()
              ctx.moveTo(spikeX - 40, rowY)
              ctx.lineTo(spikeX - 8, rowY - 50 * fade)
              ctx.lineTo(spikeX, rowY + 70 * fade)
              ctx.lineTo(spikeX + 8, rowY - 35 * fade)
              ctx.lineTo(spikeX + 40, rowY)
              ctx.stroke()
              ctx.restore()
            }
            return true
          })
          ctx.restore()
        }
      }

      // ---------- Scanlines ----------
      const scanOffset = (now * profile.scanSpeed * 0.001) % 4
      ctx.fillStyle = `rgba(0,0,0,${profile.scanlineDarkness})`
      for (let y = -scanOffset; y < cssH; y += 4) {
        ctx.fillRect(0, y, cssW, 1)
      }
      // Big rolling band
      const bandY = ((now * profile.scanSpeed * 0.6) % (cssH + 200)) - 100
      const band = ctx.createLinearGradient(0, bandY - 60, 0, bandY + 60)
      band.addColorStop(0, 'rgba(255,40,0,0)')
      band.addColorStop(0.5, `rgba(255,40,0,${0.06 + voiceAmp * 0.06})`)
      band.addColorStop(1, 'rgba(255,40,0,0)')
      ctx.fillStyle = band
      ctx.fillRect(0, bandY - 60, cssW, 120)

      // ---------- Glitches ----------
      const glitchInterval = 1 / Math.max(0.01, profile.glitchRate)
      if (now - lastGlitchAt.current > glitchInterval * 1000 * (0.5 + Math.random())) {
        lastGlitchAt.current = now
        glitchUntil.current = now + 60 + Math.random() * 80
      }
      if (now < glitchUntil.current) {
        // Horizontal slice tear
        const sliceY = Math.random() * cssH
        const sliceH = 6 + Math.random() * 30
        const shift = (Math.random() - 0.5) * 40
        const img = ctx.getImageData(0, sliceY, cssW, sliceH)
        ctx.clearRect(0, sliceY, cssW, sliceH)
        ctx.putImageData(img, shift, sliceY)
        // RGB-split flash
        ctx.fillStyle = `rgba(255,0,0,${0.06 + Math.random() * 0.08})`
        ctx.fillRect(0, sliceY, cssW, sliceH)
      }

      // ---------- Noise ----------
      if (profile.noiseAmount > 0) {
        const grains = Math.floor(cssW * cssH * profile.noiseAmount * 0.0008)
        ctx.fillStyle = `rgba(255,40,20,0.18)`
        for (let i = 0; i < grains; i++) {
          ctx.fillRect(Math.random() * cssW, Math.random() * cssH, 1, 1)
        }
      }

      // Vignette
      const vig = ctx.createRadialGradient(cx, cy, eyeR * 0.6, cx, cy, Math.hypot(cx, cy))
      vig.addColorStop(0, 'rgba(0,0,0,0)')
      vig.addColorStop(1, 'rgba(0,0,0,0.85)')
      ctx.fillStyle = vig
      ctx.fillRect(0, 0, cssW, cssH)

      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <Paper
      ref={containerRef}
      sx={{
        p: 0,
        bgcolor: '#000',
        borderRadius: isFullscreen ? 0 : 2,
        overflow: 'hidden',
        position: 'relative',
        height: isFullscreen ? '100vh' : 'auto',
        border: '1px solid #1a0000',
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
          // browser chrome resizes correctly. Matches v4 behaviour. On
          // mobile, subtract another 80px for the bottom audio dock.
          height: isFullscreen
            ? '100vh'
            : { xs: 'calc(100dvh - 200px)', md: 'calc(100dvh - 120px)' },
        }}
      />
      <Stack
        direction="row"
        spacing={2}
        sx={{
          position: 'absolute',
          top: 8,
          right: 12,
          color: '#ff4422',
          fontFamily: 'monospace',
          fontSize: 11,
          letterSpacing: '0.15em',
          userSelect: 'none',
          // Hidden until the user hovers the toolbar itself (it stays an
          // invisible hot-zone in the corner). Settings dialog open ⇒ pin.
          opacity: settingsOpen ? 1 : 0,
          transition: 'opacity 180ms ease',
          '&:hover': { opacity: 1 },
        }}
      >
        <Box onClick={() => setSettingsOpen(true)} sx={{ cursor: 'pointer' }}>
          [ CFG ]
        </Box>
        <Box onClick={toggleFullscreen} sx={{ cursor: 'pointer' }}>
          {isFullscreen ? '[ EXIT ]' : '[ FULL ]'}
        </Box>
      </Stack>
      <Dialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        maxWidth="xs"
        fullWidth
        slotProps={{
          paper: {
            sx: {
              bgcolor: '#0a0000',
              border: '1px solid #2a0000',
              color: '#ff4422',
              fontFamily: 'monospace',
              borderRadius: 1,
            },
          },
          backdrop: {
            sx: { bgcolor: 'rgba(10, 0, 0, 0.7)', backdropFilter: 'blur(2px)' },
          },
        }}
      >
        <DialogTitle
          sx={{
            fontFamily: 'monospace',
            fontSize: 12,
            letterSpacing: '0.25em',
            color: '#ff4422',
            borderBottom: '1px solid #2a0000',
            py: 1.5,
          }}
        >
          [ MALEVOLENT ORB ]
        </DialogTitle>
        <DialogContent sx={{ pt: 2, pb: 2 }}>
          <Stack spacing={2} sx={{ pt: 1 }}>
            <Box>
              <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <Typography
                  sx={{
                    fontFamily: 'monospace',
                    fontSize: 11,
                    letterSpacing: '0.2em',
                    color: '#ff4422',
                  }}
                >
                  [ TIMERS ]
                </Typography>
                <Select
                  size="small"
                  value={orbSettings.timerVariant}
                  onChange={(e) => updateOrbSettings({ timerVariant: e.target.value as TimerVariant })}
                  sx={{
                    minWidth: 160,
                    color: '#ff4422',
                    fontFamily: 'monospace',
                    fontSize: 11,
                    letterSpacing: '0.2em',
                    bgcolor: 'rgba(20, 0, 0, 0.4)',
                    '& .MuiOutlinedInput-notchedOutline': { borderColor: '#3a0000' },
                    '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: '#5a0000' },
                    '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: '#ff4422' },
                    '& .MuiSvgIcon-root': { color: '#ff4422' },
                  }}
                  MenuProps={{
                    slotProps: {
                      paper: {
                        sx: {
                          bgcolor: '#0a0000',
                          border: '1px solid #2a0000',
                          '& .MuiMenuItem-root': {
                            color: '#ff4422',
                            fontFamily: 'monospace',
                            fontSize: 11,
                            letterSpacing: '0.2em',
                            '&:hover': { bgcolor: 'rgba(255, 68, 34, 0.08)' },
                            '&.Mui-selected': { bgcolor: 'rgba(255, 68, 34, 0.14)' },
                            '&.Mui-selected:hover': { bgcolor: 'rgba(255, 68, 34, 0.2)' },
                          },
                        },
                      },
                    },
                  }}
                >
                  <MenuItem value="none">NONE</MenuItem>
                  <MenuItem value="veins">VEINS</MenuItem>
                  <MenuItem value="carved">CARVED</MenuItem>
                  <MenuItem value="heartbeat">HEARTBEAT</MenuItem>
                </Select>
              </Stack>
            </Box>
            <Typography
              sx={{
                fontFamily: 'monospace',
                fontSize: 10,
                color: '#7a2010',
                letterSpacing: '0.15em',
              }}
            >
              &gt; MORE PARAMETERS PENDING.
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions sx={{ borderTop: '1px solid #2a0000', px: 3, py: 1.5 }}>
          <Button
            onClick={() => setSettingsOpen(false)}
            sx={{
              color: '#ff4422',
              fontFamily: 'monospace',
              fontSize: 11,
              letterSpacing: '0.2em',
              borderRadius: 0.5,
              '&:hover': { bgcolor: 'rgba(255, 68, 34, 0.1)' },
            }}
          >
            [ CLOSE ]
          </Button>
        </DialogActions>
      </Dialog>
    </Paper>
  )
}
