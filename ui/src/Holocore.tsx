import FullscreenIcon from '@mui/icons-material/Fullscreen'
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit'
import RestoreIcon from '@mui/icons-material/Restore'
import SettingsIcon from '@mui/icons-material/Settings'
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Slider,
  Stack,
  Typography,
} from '@mui/material'
import { type ChangeEvent, useEffect, useRef, useState } from 'react'
import { IconBtn } from './components/IconBtn'
import { type OrbMode, useHolocoreSettings } from './hooks/useHolocoreSettings'
import { useSubscription } from './lib/ws'
import { useWebSocket } from './lib/ws'

/** Hex (#rrggbb) → [r, g, b] in 0..1. Bad hex → black. */
function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return [0, 0, 0]
  const n = parseInt(m[1], 16)
  return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255]
}

type Mode = OrbMode

interface ModeProfile {
  chaos: number       // turbulence / noise advection multiplier
  expand: number      // outward push (+) or pull (-) of the core surface
  warpSpeed: number   // time scaling for the core morph
  glowBoost: number   // halo intensity bias
}

const MODE_PROFILES: Record<Mode, ModeProfile> = {
  idle:      { chaos: 0.0,  expand: 0.0,  warpSpeed: 0.6, glowBoost: 0.9 },
  listening: { chaos: 0.15, expand: -0.1, warpSpeed: 0.8, glowBoost: 1.05 },
  thinking:  { chaos: 0.95, expand: 0.0,  warpSpeed: 1.6, glowBoost: 1.2 },
  speaking:  { chaos: 0.1,  expand: 0.35, warpSpeed: 1.0, glowBoost: 1.4 },
  boot:      { chaos: 0.05, expand: 0.0,  warpSpeed: 0.5, glowBoost: 0.7 },
}

// Pass-through vertex shader for a fullscreen quad.
const VERTEX_SRC = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`

// Fragment shader — ray-marches a noise-displaced SDF "energy core" with rim
// lighting, two layered halos, and twinkling background stars. Reactive to
// mode (chaos/expand/glow) and the live voice/mic amplitudes.
const FRAGMENT_SRC = `
precision highp float;

uniform vec2 u_res;
uniform float u_time;
uniform float u_voice;
uniform float u_mic;
uniform vec3 u_base;
uniform float u_chaos;
uniform float u_expand;
uniform float u_warpSpeed;
uniform float u_glowBoost;
uniform float u_morphMult;
uniform float u_glowMult;
uniform float u_rotMult;
uniform float u_rotChaos;     // scales how much chaos accelerates rotation
uniform float u_surfaceFlow;  // always-on noise advection multiplier
uniform float u_modeWarp;     // mode + chaos contribution to noise advection
uniform float u_zoom;         // camera distance scaler

vec3 hash3(vec3 p) {
  p = vec3(
    dot(p, vec3(127.1, 311.7, 74.7)),
    dot(p, vec3(269.5, 183.3, 246.1)),
    dot(p, vec3(113.5, 271.9, 124.6))
  );
  return -1.0 + 2.0 * fract(sin(p) * 43758.5453123);
}

float gnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(
      mix(dot(hash3(i + vec3(0,0,0)), f - vec3(0,0,0)),
          dot(hash3(i + vec3(1,0,0)), f - vec3(1,0,0)), u.x),
      mix(dot(hash3(i + vec3(0,1,0)), f - vec3(0,1,0)),
          dot(hash3(i + vec3(1,1,0)), f - vec3(1,1,0)), u.x), u.y),
    mix(
      mix(dot(hash3(i + vec3(0,0,1)), f - vec3(0,0,1)),
          dot(hash3(i + vec3(1,0,1)), f - vec3(1,0,1)), u.x),
      mix(dot(hash3(i + vec3(0,1,1)), f - vec3(0,1,1)),
          dot(hash3(i + vec3(1,1,1)), f - vec3(1,1,1)), u.x), u.y),
    u.z);
}

float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    v += a * gnoise(p);
    p *= 2.07;
    a *= 0.5;
  }
  return v;
}

mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

float coreSdf(vec3 p) {
  // Compound rotation tied to time + mode chaos (user-controlled boost).
  float t = u_time * 0.15 * u_rotMult * (1.0 + u_chaos * u_rotChaos);
  p.xz = rot(t) * p.xz;
  p.yz = rot(t * 0.6) * p.yz;

  // Base radius shifts with mode 'expand' and live voice amplitude.
  float r = 0.9 + u_expand * 0.22 + u_voice * 0.18;

  // Domain warp time = two independent contributions:
  //   surfaceFlow × 0.3            — always-on baseline noise flow (the "drug")
  //   modeWarp    × (mode + chaos) — mode profile shift + chaos boost on top
  // u_warpSpeed is the smoothed per-mode profile value (0.5..1.6); subtracting
  // 0.5 makes "no mode contribution" = 0, scaled by modeWarp.
  float wt = u_time * (
    u_surfaceFlow * 0.3 +
    u_modeWarp * ((u_warpSpeed - 0.5) * 0.5 + u_chaos * 0.7)
  );
  float n = fbm(p * (1.4 + u_chaos * 0.5) + wt);
  float disp = n * u_morphMult * (0.22 + u_voice * 0.3 + u_chaos * 0.35);

  return length(p) - r - disp;
}

vec3 calcNormal(vec3 p) {
  vec2 e = vec2(0.0015, 0.0);
  return normalize(vec3(
    coreSdf(p + e.xyy) - coreSdf(p - e.xyy),
    coreSdf(p + e.yxy) - coreSdf(p - e.yxy),
    coreSdf(p + e.yyx) - coreSdf(p - e.yyx)
  ));
}

void main() {
  vec2 uv = (gl_FragCoord.xy * 2.0 - u_res) / u_res.y;

  // Camera — distance scaled by user zoom. Larger zoom = closer = bigger orb.
  vec3 ro = vec3(0.0, 0.0, 3.4 / max(0.05, u_zoom));
  vec3 rd = normalize(vec3(uv, -1.6));

  // Ray-march the SDF + record min distance for the halo.
  float t = 0.0;
  float minD = 1e9;
  bool hit = false;
  vec3 hitP = vec3(0.0);

  for (int i = 0; i < 96; i++) {
    vec3 p = ro + rd * t;
    float d = coreSdf(p);
    minD = min(minD, d);
    if (d < 0.0015) { hit = true; hitP = p; break; }
    t += d * 0.7;
    if (t > 8.0) break;
  }

  vec3 base = u_base;
  // Accent is the base colour pushed toward white for the rim highlight.
  vec3 accent = mix(base, vec3(1.0), 0.35);

  vec3 col = vec3(0.0);

  if (hit) {
    vec3 n = calcNormal(hitP);
    vec3 light = normalize(vec3(0.4, 0.7, 0.4));
    float diff = max(0.0, dot(n, light));
    float fres = pow(1.0 - max(0.0, dot(n, -rd)), 2.6);
    float inner = exp(-length(hitP) * 1.4);

    col  = base * (0.28 + 0.55 * diff);
    col += accent * fres * 1.7;
    col += vec3(1.0) * pow(fres, 12.0) * 0.55;
    col += base * inner * 0.45;
    col += base * u_voice * 0.55;
  }

  // Inner halo — tight glow around the core silhouette.
  float halo = exp(-minD * 3.2) * u_glowMult * u_glowBoost;
  col += base * halo * (0.55 + u_voice * 0.9);

  // Outer aura — softer, wider second halo using a slower falloff.
  float aura = exp(-minD * 1.15) * 0.28 * u_glowMult * u_glowBoost;
  col += accent * aura * (0.4 + u_voice * 0.5);

  // Mic-driven outward swirl — only visible if mic amp is non-trivial. Adds
  // a faint distance-modulated ripple so 'listening' has its own signature.
  float ripple = sin(length(uv) * 18.0 - u_time * 4.0) * 0.5 + 0.5;
  col += base * ripple * u_mic * 0.18 * (1.0 - clamp(halo, 0.0, 1.0));

  // Background stars — small twinkles outside the halo.
  vec2 stUv = uv * 1.4;
  float starN = fract(sin(dot(floor(stUv * 90.0), vec2(127.1, 311.7))) * 43758.5453);
  float star = step(0.9975, starN);
  float twinkle = 0.5 + 0.5 * sin(u_time * 2.0 + starN * 6.28);
  col += vec3(1.0) * star * twinkle * 0.55 * (1.0 - clamp(halo, 0.0, 1.0));

  // Vignette + tone map + gamma.
  float vig = 1.0 - dot(uv, uv) * 0.13;
  col *= vig;
  col = col / (col + vec3(1.0));
  col = pow(col, vec3(0.86));

  gl_FragColor = vec4(col, 1.0);
}
`

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type)
  if (!sh) return null
  gl.shaderSource(sh, src)
  gl.compileShader(sh)
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
     
    console.error('Shader compile failed:', gl.getShaderInfoLog(sh))
    gl.deleteShader(sh)
    return null
  }
  return sh
}

/** Stunning v6 visualizer — WebGL ray-marched morphing energy core that
 *  reacts to TTS / mic amplitude + the assistant's mode profile. */
export function HolocoreView() {
  const { send, isConnected } = useWebSocket()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [orbSettings, updateOrbSettings, resetOrbSettings] = useHolocoreSettings()
  const settingsRef = useRef(orbSettings)
  useEffect(() => {
    settingsRef.current = orbSettings
  }, [orbSettings])

  // Amplitude targets / smoothing (same pattern as the other orbs).
  const targetVoice = useRef(0)
  const targetMic = useRef(0)
  const voiceSmooth = useRef(0)
  const micSmooth = useRef(0)

  const [mode, setMode] = useState<Mode>('idle')
  const modeRef = useRef<Mode>('idle')
  useEffect(() => {
    modeRef.current = mode
  }, [mode])

  // Subscribe to amplitude + mode channels.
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
    const canvas = canvasRef.current
    if (!canvas) return
    const gl = canvas.getContext('webgl', { antialias: true, premultipliedAlpha: false })
    if (!gl) {
       
      console.warn('Holocore: WebGL not available on this browser/GPU.')
      return
    }

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX_SRC)
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SRC)
    if (!vs || !fs) return
    const program = gl.createProgram()
    if (!program) return
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
       
      console.error('Holocore link failed:', gl.getProgramInfoLog(program))
      return
    }
    gl.useProgram(program)

    // Fullscreen quad (two triangles).
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    )
    const aPos = gl.getAttribLocation(program, 'a_pos')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)

    const u_res = gl.getUniformLocation(program, 'u_res')
    const u_time = gl.getUniformLocation(program, 'u_time')
    const u_voice = gl.getUniformLocation(program, 'u_voice')
    const u_mic = gl.getUniformLocation(program, 'u_mic')
    const u_base = gl.getUniformLocation(program, 'u_base')
    const u_chaos = gl.getUniformLocation(program, 'u_chaos')
    const u_expand = gl.getUniformLocation(program, 'u_expand')
    const u_warpSpeed = gl.getUniformLocation(program, 'u_warpSpeed')
    const u_glowBoost = gl.getUniformLocation(program, 'u_glowBoost')
    const u_morphMult = gl.getUniformLocation(program, 'u_morphMult')
    const u_glowMult = gl.getUniformLocation(program, 'u_glowMult')
    const u_rotMult = gl.getUniformLocation(program, 'u_rotMult')
    const u_rotChaos = gl.getUniformLocation(program, 'u_rotChaos')
    const u_surfaceFlow = gl.getUniformLocation(program, 'u_surfaceFlow')
    const u_modeWarp = gl.getUniformLocation(program, 'u_modeWarp')
    const u_zoom = gl.getUniformLocation(program, 'u_zoom')

    let raf = 0
    const start = performance.now()
    let last = start
    // Smoothed mode profile params so transitions don't snap.
    const smoothed = { chaos: 0, expand: 0, warpSpeed: 0.6, glowBoost: 1.0 }

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now

      // Resize handling — DPR-aware. Clamp DPR a bit so 4090 + 4K doesn't
      // melt the GPU running 96 ray-march steps per pixel.
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const cssW = canvas.clientWidth
      const cssH = canvas.clientHeight
      const w = Math.max(1, Math.floor(cssW * dpr))
      const h = Math.max(1, Math.floor(cssH * dpr))
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
      }

      // Smooth amplitudes (same decay constants as the canvas orbs).
      voiceSmooth.current += (targetVoice.current - voiceSmooth.current) * Math.min(1, dt * 14)
      targetVoice.current *= 0.92
      const voiceAmp = Math.min(1, voiceSmooth.current * 9)

      micSmooth.current += (targetMic.current - micSmooth.current) * Math.min(1, dt * 14)
      targetMic.current *= 0.92
      const micAmp = Math.min(1, micSmooth.current * 9)

      const cfg = settingsRef.current

      // Smoothly interpolate the mode profile so chaos/expand changes fade.
      // Apply per-axis user multipliers BEFORE smoothing so the target itself
      // is already dampened — keeps the easing curve clean.
      const target = MODE_PROFILES[modeRef.current]
      let targetChaos = target.chaos
      let targetExpand = target.expand
      if (modeRef.current === 'thinking') targetChaos *= cfg.thinkingChaos
      if (modeRef.current === 'speaking') targetExpand *= cfg.speakingIntensity
      const k = Math.min(1, dt * 4.5 * cfg.transitionSpeed)
      smoothed.chaos += (targetChaos - smoothed.chaos) * k
      smoothed.expand += (targetExpand - smoothed.expand) * k
      smoothed.warpSpeed += (target.warpSpeed - smoothed.warpSpeed) * k
      smoothed.glowBoost += (target.glowBoost - smoothed.glowBoost) * k

      const [r, g, b] = hexToRgb(cfg.modeColors[modeRef.current])
      const reactiveVoice = Math.min(1.5, voiceAmp * cfg.voiceReactivity)
      const reactiveMic = Math.min(1.5, micAmp * cfg.voiceReactivity)

      gl.uniform2f(u_res, w, h)
      gl.uniform1f(u_time, (now - start) / 1000)
      gl.uniform1f(u_voice, reactiveVoice)
      gl.uniform1f(u_mic, reactiveMic)
      gl.uniform3f(u_base, r, g, b)
      gl.uniform1f(u_chaos, smoothed.chaos)
      gl.uniform1f(u_expand, smoothed.expand * (modeRef.current === 'speaking' ? reactiveVoice : 1.0))
      gl.uniform1f(u_warpSpeed, smoothed.warpSpeed)
      gl.uniform1f(u_glowBoost, smoothed.glowBoost)
      gl.uniform1f(u_morphMult, cfg.morphMultiplier)
      gl.uniform1f(u_glowMult, cfg.glowMultiplier)
      gl.uniform1f(u_rotMult, cfg.rotationSpeed)
      gl.uniform1f(u_rotChaos, cfg.rotationChaos)
      gl.uniform1f(u_surfaceFlow, cfg.surfaceFlow)
      gl.uniform1f(u_modeWarp, cfg.modeWarp)
      gl.uniform1f(u_zoom, cfg.zoom)

      gl.drawArrays(gl.TRIANGLES, 0, 6)
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      gl.deleteBuffer(buf)
      gl.deleteProgram(program)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
    }
  }, [])

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === containerRef.current)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // Mousewheel zoom — writes to the same persisted setting the slider drives,
  // so the slider stays in sync with whatever the wheel landed on.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const cur = settingsRef.current.zoom
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
      const next = Math.max(0.3, Math.min(5, cur * factor))
      updateOrbSettings({ zoom: next })
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [updateOrbSettings])

  const toggleFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen()
    else containerRef.current?.requestFullscreen()
  }

  return (
    <Paper
      ref={containerRef}
      sx={{
        p: 0,
        bgcolor: '#02030a',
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
          // On mobile, subtract 80px more for the bottom audio dock.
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
          bgcolor: 'rgba(2, 3, 10, 0.55)',
          backdropFilter: 'blur(6px)',
          borderRadius: 1,
          p: 0.25,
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
        <DialogTitle>Holocore settings</DialogTitle>
        <DialogContent>
          <Stack spacing={2.5} sx={{ pt: 1 }}>
            <CoreSlider
              label="Morph ×"
              value={orbSettings.morphMultiplier}
              min={0.2}
              max={10}
              step={0.05}
              onChange={(v) => updateOrbSettings({ morphMultiplier: v })}
            />
            <CoreSlider
              label="Surface flow"
              value={orbSettings.surfaceFlow}
              min={0}
              max={5}
              step={0.05}
              onChange={(v) => updateOrbSettings({ surfaceFlow: v })}
            />
            <CoreSlider
              label="Glow ×"
              value={orbSettings.glowMultiplier}
              min={0.2}
              max={3.0}
              step={0.05}
              onChange={(v) => updateOrbSettings({ glowMultiplier: v })}
            />
            <CoreSlider
              label="Rotation ×"
              value={orbSettings.rotationSpeed}
              min={0}
              max={3}
              step={0.05}
              onChange={(v) => updateOrbSettings({ rotationSpeed: v })}
            />
            <CoreSlider
              label="Zoom (or mousewheel)"
              value={orbSettings.zoom}
              min={0.3}
              max={5}
              step={0.05}
              onChange={(v) => updateOrbSettings({ zoom: v })}
            />
            <Box sx={{ pt: 0.5 }}>
              <Typography variant="overline" color="text.secondary" sx={{ letterSpacing: '0.1em' }}>
                Reactivity
              </Typography>
              <Stack spacing={1.5} sx={{ pt: 1 }}>
                <CoreSlider
                  label="Mode transition speed"
                  value={orbSettings.transitionSpeed}
                  min={0.2}
                  max={3.0}
                  step={0.05}
                  onChange={(v) => updateOrbSettings({ transitionSpeed: v })}
                />
                <CoreSlider
                  label="Voice reactivity"
                  value={orbSettings.voiceReactivity}
                  min={0}
                  max={2.5}
                  step={0.05}
                  onChange={(v) => updateOrbSettings({ voiceReactivity: v })}
                />
                <CoreSlider
                  label="Speaking intensity"
                  value={orbSettings.speakingIntensity}
                  min={0}
                  max={2.5}
                  step={0.05}
                  onChange={(v) => updateOrbSettings({ speakingIntensity: v })}
                />
                <CoreSlider
                  label="Thinking chaos"
                  value={orbSettings.thinkingChaos}
                  min={0}
                  max={2.0}
                  step={0.05}
                  onChange={(v) => updateOrbSettings({ thinkingChaos: v })}
                />
                <CoreSlider
                  label="Rotation chaos boost"
                  value={orbSettings.rotationChaos}
                  min={0}
                  max={3}
                  step={0.05}
                  onChange={(v) => updateOrbSettings({ rotationChaos: v })}
                />
                <CoreSlider
                  label="Mode warp drive"
                  value={orbSettings.modeWarp}
                  min={0}
                  max={2.5}
                  step={0.05}
                  onChange={(v) => updateOrbSettings({ modeWarp: v })}
                />
              </Stack>
            </Box>
            <Box sx={{ pt: 0.5 }}>
              <Typography variant="overline" color="text.secondary" sx={{ letterSpacing: '0.1em' }}>
                Mode colours
              </Typography>
              <Stack sx={{ gap: 0.5, pt: 0.5 }}>
                {(['idle', 'listening', 'thinking', 'speaking', 'boot'] as Mode[]).map((m) => (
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
          <Button onClick={resetOrbSettings} startIcon={<RestoreIcon />} color="inherit">
            Reset
          </Button>
          <Box sx={{ flexGrow: 1 }} />
          <Button onClick={() => setSettingsOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>
    </Paper>
  )
}

interface CoreSliderProps {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
}

function CoreSlider({ label, value, min, max, step, onChange }: CoreSliderProps) {
  return (
    <Box>
      <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <Typography variant="body2">{label}</Typography>
        <Typography variant="caption" color="text.secondary">
          {value}
        </Typography>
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
      <Typography variant="body2" sx={{ textTransform: 'capitalize' }}>
        {label}
      </Typography>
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
