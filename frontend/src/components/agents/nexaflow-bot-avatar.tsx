"use client"

import {
  useEffect,
  useId,
  useRef,
  type ComponentPropsWithoutRef,
  type PointerEvent,
} from "react"

import { embedForeground } from "@/lib/embed-color"
import { cn } from "@/lib/utils"

/**
 * Symmetrical, upright, G1-continuous NexaFlow cloud-bubble silhouette (240x240, center x = 120).
 * Preserves the NexaFlow twin-cloud crown and lower speech tail with mirror-balanced cheeks.
 */
export const NEXAFLOW_BOT_BODY_PATH =
  "M120 45" +
  "C124 45 128 43.8 134 41.2" +
  "C150 34.5 174 39.5 190 58" +
  "C206 77 210 107 203 139" +
  "C196 169 174 185 142 186" +
  "C132 186.4 127 191.5 121 197" +
  "C115 202.5 107 200.5 106.5 193" +
  "C106 188.5 103 186.4 98 186" +
  "C66 185 44 169 37 139" +
  "C30 107 34 77 50 58" +
  "C66 39.5 90 34.5 106 41.2" +
  "C112 43.8 116 45 120 45Z"

const SPARK_PATH =
  "M0 -13 C1.6 -4.5 4.5 -1.6 13 0 C4.5 1.6 1.6 4.5 0 13 C-1.6 4.5 -4.5 1.6 -13 0 C-4.5 -1.6 -1.6 -4.5 0 -13 Z"

export type NexaFlowBotState =
  | "idle"
  | "listening"
  | "thinking"
  | "working"
  | "speaking"
  | "done"
  | "sleeping"

export type NexaFlowBotColorPreset =
  "auto" | "ink" | "white" | "violet" | "cobalt" | "emerald" | "coral"

export type NexaFlowBotColor = NexaFlowBotColorPreset | `#${string}`

export interface NexaFlowBotAvatarProps extends Omit<
  ComponentPropsWithoutRef<"svg">,
  "color"
> {
  /** Agent expression state. Defaults to "idle". */
  state?: NexaFlowBotState
  /** Color preset or 6-digit hex. "auto" adapts to light (ink) and dark (pure white) themes. */
  color?: NexaFlowBotColor
  /** Pixel size for width/height and small-size optical stroke compensation. Defaults to 48. */
  size?: number
  /** Enable ambient and state animations (respects prefers-reduced-motion). Defaults to true. */
  animated?: boolean
  /** Enable pointer gaze tracking, hover lift, and click wink interaction. Defaults to false. */
  interactive?: boolean
  /** Show soft floating ground shadow beneath the avatar (best at sizes >= 64). Defaults to false. */
  shadow?: boolean
  /** Accessible label. Omit for decorative avatars (sets aria-hidden="true"). */
  label?: string
}

interface ResolvedPalette {
  body: string
  eye: string
  accent: string
  bodyClassName?: string
  eyeClassName?: string
  accentClassName?: string
  whiteShadowClassName?: string
}

const PRESET_COLORS: Record<
  Exclude<NexaFlowBotColorPreset, "auto" | "white">,
  { body: string; eye: string; accent: string }
> = {
  ink: { body: "#111216", eye: "#ffffff", accent: "#111216" },
  violet: { body: "#6d5efc", eye: "#ffffff", accent: "#6d5efc" },
  cobalt: { body: "#2563eb", eye: "#ffffff", accent: "#2563eb" },
  emerald: { body: "#0fa974", eye: "#ffffff", accent: "#0fa974" },
  coral: { body: "#f97316", eye: "#ffffff", accent: "#f97316" },
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

export function resolveBotPalette(
  color: NexaFlowBotColor,
  smallBoost: number
): ResolvedPalette {
  if (color === "auto") {
    return {
      body: "currentColor",
      eye: "var(--background, #ffffff)",
      accent: "currentColor",
      bodyClassName: "text-[#111216] dark:text-white",
      eyeClassName: "text-white dark:text-[#101115]",
      accentClassName: "text-[#111216] dark:text-white",
    }
  }
  if (color === "white") {
    return {
      body: "#ffffff",
      eye: "#111216",
      accent: "currentColor",
      accentClassName: "text-[#111216] dark:text-white",
      whiteShadowClassName:
        smallBoost > 0.4
          ? "[filter:drop-shadow(0_1px_3px_rgba(17,17,20,0.16))_drop-shadow(0_2px_5px_rgba(17,17,20,0.08))] dark:[filter:none]"
          : "[filter:drop-shadow(0_2px_6px_rgba(17,17,20,0.08))_drop-shadow(0_12px_26px_rgba(17,17,20,0.11))] dark:[filter:none]",
    }
  }
  if (color in PRESET_COLORS) {
    return PRESET_COLORS[
      color as Exclude<NexaFlowBotColorPreset, "auto" | "white">
    ]
  }
  if (HEX_COLOR_RE.test(color)) {
    const eye = embedForeground(color) === "#000000" ? "#111216" : "#ffffff"
    return { body: color, eye, accent: color }
  }
  return PRESET_COLORS.ink
}

function smallBoostForSize(size: number): number {
  if (size <= 22) return 1.0
  if (size <= 30) return 0.7
  if (size <= 42) return 0.4
  if (size <= 58) return 0.1
  return 0
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function smoothstep(x: number): number {
  const c = Math.max(0, Math.min(1, x))
  return c * c * (3 - 2 * c)
}

function wavePoint(
  u: number,
  t: number,
  cx: number,
  cy: number
): [number, number] {
  const voiceEnv = 0.88 + Math.sin(t * 6.8) * 0.16 + Math.sin(t * 11.1) * 0.08
  const phase = t * 5.0
  const x = cx - 44 + u * 88
  const base = Math.sin((u - 0.5) * Math.PI * 1.85) * -14.5 * voiceEnv
  const ripple =
    Math.sin(u * Math.PI * 3.2 - phase) * 3.4 * Math.sin(u * Math.PI)
  return [x, cy + base + ripple]
}

function pointsToPath(pts: [number, number][]): string {
  if (pts.length === 0) return ""
  let d = `M${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`
  for (let i = 1; i < pts.length; i++) {
    d += `L${pts[i][0].toFixed(2)} ${pts[i][1].toFixed(2)}`
  }
  return d
}

interface BotFrame {
  bodyTransform: string
  shadowRx: string
  shadowRy: string
  s1D: string
  s1W: string
  s2D: string
  s2W: string
  f1D: string
  f2D: string
  dots: Array<{ cx: string; cy: string; r: string }>
  spark: { visible: boolean; opacity: string; transform: string }
  listenArcs: { visible: boolean; a1: string; a2: string; dy: string }
  sleepDots: {
    visible: boolean
    d1: { cx: string; cy: string; r: string; opacity: string }
    d2: { cx: string; cy: string; r: string; opacity: string }
  }
}

interface FrameInput {
  botState: NexaFlowBotState
  t: number
  gazeX: number
  gazeY: number
  blinkAmt: number
  hoverAmt: number
  speakMorph: number
  pokeProgress: number
  boost: number
  animated: boolean
}

function computeBotFrame(input: FrameInput): BotFrame {
  const {
    botState,
    t,
    gazeX,
    gazeY,
    blinkAmt,
    hoverAmt,
    speakMorph,
    pokeProgress,
    boost,
    animated,
  } = input

  // Upright balanced body physics (no crooked passive lean in idle)
  let bobY = animated ? Math.sin(t * 2.05) * 3.2 : 0
  let scaleX = animated ? 1 + Math.sin(t * 2.05 - 0.6) * 0.011 : 1
  let scaleY = animated ? 1 - Math.sin(t * 2.05 - 0.6) * 0.011 : 1
  let rotDeg = gazeX * 0.6

  if (botState === "done") {
    bobY = animated ? -4 - Math.sin(t * 3.2) * 3.0 : -3
    rotDeg = animated ? -3.2 + Math.sin(t * 3.2) * 1.1 : -2.6
    scaleX = 1.02
    scaleY = 0.99
  } else if (botState === "sleeping") {
    bobY = animated ? Math.sin(t * 0.9) * 1.8 : 0
    rotDeg = 0
    scaleX = animated ? 1.018 + Math.sin(t * 0.9) * 0.01 : 1.018
    scaleY = animated ? 0.98 - Math.sin(t * 0.9) * 0.01 : 0.98
  } else if (botState === "listening") {
    bobY = animated ? Math.sin(t * 2.8) * 2.2 : 0
    rotDeg = gazeX * 0.5
    scaleX = 1.02
    scaleY = 1.02
  } else if (botState === "working") {
    bobY = animated ? Math.sin(t * 2.4) * 1.4 : 0
    rotDeg = 0
  }

  if (hoverAmt > 0.001) {
    scaleX *= 1 + hoverAmt * 0.025
    scaleY *= 1 + hoverAmt * 0.03
    bobY -= hoverAmt * 3
  }

  let pokeWink = 0
  if (pokeProgress > 0 && pokeProgress < 1) {
    const damp = Math.exp(-pokeProgress * 5.2)
    const osc = Math.sin(pokeProgress * Math.PI * 3.4)
    scaleX *= 1 + damp * osc * 0.13
    scaleY *= 1 - damp * osc * 0.13
    bobY -= Math.sin(pokeProgress * Math.PI) * 8 * damp
    pokeWink = pokeProgress < 0.72 ? 1 : 0
  }

  const bodyTransform = `translate(120 ${(120 + bobY).toFixed(2)}) rotate(${rotDeg.toFixed(2)}) scale(${scaleX.toFixed(4)} ${scaleY.toFixed(4)}) translate(-120 -120)`
  const shScale = 1 + Math.max(-10, Math.min(10, bobY)) * 0.014
  const shadowRx = (55 * shScale).toFixed(2)
  const shadowRy = (8.5 * shScale).toFixed(2)

  const frame: BotFrame = {
    bodyTransform,
    shadowRx,
    shadowRy,
    s1D: "",
    s1W: "0",
    s2D: "",
    s2W: "0",
    f1D: "",
    f2D: "",
    dots: [
      { cx: "0", cy: "0", r: "0" },
      { cx: "0", cy: "0", r: "0" },
      { cx: "0", cy: "0", r: "0" },
    ],
    spark: {
      visible: false,
      opacity: "0",
      transform: "translate(206 50) scale(0)",
    },
    listenArcs: { visible: false, a1: "0", a2: "0", dy: "0" },
    sleepDots: {
      visible: false,
      d1: { cx: "194", cy: "60", r: "0", opacity: "0" },
      d2: { cx: "204", cy: "46", r: "0", opacity: "0" },
    },
  }

  // Outer brand accents (hidden on tiny sizes <= 36px to keep small icons razor sharp)
  if (boost < 0.5) {
    if (botState === "done" || pokeWink > 0.5) {
      const sp =
        botState === "done"
          ? animated
            ? 0.85 + Math.sin(t * 4.5) * 0.16
            : 0.95
          : Math.sin(Math.min(1, pokeProgress / 0.72) * Math.PI)
      const spRot =
        botState === "done"
          ? animated
            ? Math.sin(t * 2.5) * 12
            : 6
          : pokeProgress * 30
      frame.spark = {
        visible: true,
        opacity: (sp * 0.92).toFixed(2),
        transform: `translate(206 ${(50 + bobY * 0.6).toFixed(1)}) rotate(${spRot.toFixed(1)}) scale(${(sp * 0.95).toFixed(2)})`,
      }
    } else if (botState === "listening") {
      const a1 = animated ? 0.28 + 0.42 * (0.5 + 0.5 * Math.sin(t * 5.2)) : 0.62
      const a2 = animated
        ? 0.2 + 0.38 * (0.5 + 0.5 * Math.sin(t * 5.2 - 1.1))
        : 0.38
      frame.listenArcs = {
        visible: true,
        a1: a1.toFixed(2),
        a2: a2.toFixed(2),
        dy: (bobY * 0.5).toFixed(1),
      }
    } else if (botState === "sleeping") {
      const p1 = animated ? (t * 0.42) % 1 : 0.32
      const p2 = animated ? (t * 0.42 + 0.5) % 1 : 0.76
      const calcDot = (p: number, dx: number, rBase: number) => ({
        cx: (194 + dx + Math.sin(p * Math.PI * 2) * 4).toFixed(1),
        cy: (68 - p * 34).toFixed(1),
        r: (rBase * (0.65 + 0.45 * p)).toFixed(1),
        opacity: (Math.sin(p * Math.PI) * 0.65).toFixed(2),
      })
      frame.sleepDots = {
        visible: true,
        d1: calcDot(p1, 0, 5.2),
        d2: calcDot(p2, 10, 3.8),
      }
    }
  }

  // Face coordinates with 3D spherical parallax (no crooked eye-pair rotation)
  const m = smoothstep(speakMorph)
  const gx = gazeX * 17
  const gy = gazeY * 10
  const cx = 120 + gx * lerp(1, 0.42, m)
  const cy = 117 + gy * lerp(1, 0.42, m)
  const sphereCompress = 1 - 0.09 * gazeX * gazeX
  const spacing = (47 + boost * 4) * sphereCompress
  const rightWScale = 1 - Math.max(0, gazeX) * 0.15
  const leftWScale = 1 - Math.max(0, -gazeX) * 0.15
  const rightHScale = 1 - Math.max(0, gazeX) * 0.05
  const leftHScale = 1 - Math.max(0, -gazeX) * 0.05
  const baseEyeW = 19.5 + boost * 2.5
  const baseEyeH = 37 + boost * 2

  // 1. THINKING: Three fluid NexaFlow nodes undulating along an S-curve
  if (botState === "thinking" && m < 0.15) {
    const dotR = 9.2 + boost * 1.6
    const nodes = [
      { u: 0.14, phase: 0 },
      { u: 0.5, phase: 1.05 },
      { u: 0.86, phase: 2.1 },
    ]
    frame.dots = nodes.map((n) => {
      const x = 120 + (n.u - 0.5) * 74
      const waveY = animated ? Math.sin(t * 4.4 - n.phase) * 9.5 : 0
      const sCurveBias = Math.sin((n.u - 0.5) * Math.PI * 1.6) * -5.5
      const scalePulse = animated
        ? 0.84 + 0.24 * (0.5 + 0.5 * Math.sin(t * 4.4 - n.phase))
        : 1
      return {
        cx: x.toFixed(2),
        cy: (117 + waveY + sCurveBias).toFixed(2),
        r: (dotR * scalePulse).toFixed(2),
      }
    })
    return frame
  }

  // 2. WORKING: Concentrated flat-top half-lidded eyes scanning smoothly left-to-right
  if (botState === "working" && m < 0.15) {
    const scanX = animated ? Math.sin(t * 2.5) * 16 : 0
    const scanY = animated ? Math.sin(t * 5.0) * 1.6 : 0
    const ew = 22 + boost * 3
    const eh = 23 + boost * 2
    const gap = 48
    const yTop = 109 + scanY
    const makeFocusEye = (ex: number) => {
      const hw = ew / 2
      const rTop = 3.2
      return (
        `M${(ex - hw + rTop).toFixed(1)} ${yTop.toFixed(1)}` +
        `L${(ex + hw - rTop).toFixed(1)} ${yTop.toFixed(1)}` +
        `Q${(ex + hw).toFixed(1)} ${yTop.toFixed(1)} ${(ex + hw).toFixed(1)} ${(yTop + rTop).toFixed(1)}` +
        `C${(ex + hw).toFixed(1)} ${(yTop + eh).toFixed(1)} ${(ex - hw).toFixed(1)} ${(yTop + eh).toFixed(1)} ${(ex - hw).toFixed(1)} ${(yTop + rTop).toFixed(1)}` +
        `Q${(ex - hw).toFixed(1)} ${yTop.toFixed(1)} ${(ex - hw + rTop).toFixed(1)} ${yTop.toFixed(1)}Z`
      )
    }
    frame.f1D = makeFocusEye(120 + scanX - gap / 2)
    frame.f2D = makeFocusEye(120 + scanX + gap / 2)
    return frame
  }

  // 3. DONE / JOY (or click wink): Bright left eye + playful crisp curved right wink
  if ((botState === "done" || pokeWink > 0.5) && m < 0.15) {
    const lx = 120 - 24
    const rx = 120 + 24
    const y = 116
    const lw = baseEyeW * 1.04
    const lh = 31 + boost * 2
    const seg = Math.max(0.1, (lh - lw) / 2)
    frame.s1D = `M${lx} ${(y - seg).toFixed(2)} L${lx} ${(y + seg).toFixed(2)}`
    frame.s1W = lw.toFixed(2)

    const wkW = 9.5 + boost * 1.6
    frame.s2D = `M${(rx + 12).toFixed(1)} ${(y - 9).toFixed(1)} Q${(rx - 10).toFixed(1)} ${y.toFixed(1)} ${(rx + 12).toFixed(1)} ${(y + 9).toFixed(1)}`
    frame.s2W = wkW.toFixed(2)
    return frame
  }

  // 4. SLEEPING: Minimal calm horizontal resting slits
  if (botState === "sleeping" && m < 0.15) {
    const y = 121
    const halfLen = 10.5 + boost * 1.5
    const gap = 47
    const sw = 8.2 + boost * 1.5
    frame.s1D = `M${(120 - gap / 2 - halfLen).toFixed(1)} ${y} L${(120 - gap / 2 + halfLen).toFixed(1)} ${y}`
    frame.s2D = `M${(120 + gap / 2 - halfLen).toFixed(1)} ${y} L${(120 + gap / 2 + halfLen).toFixed(1)} ${y}`
    frame.s1W = sw.toFixed(2)
    frame.s2W = sw.toFixed(2)
    return frame
  }

  // 5. LISTENING: Twin alternating audio-pulse capsules
  if (botState === "listening" && m < 0.15) {
    const h1 = animated ? 28 + Math.sin(t * 5.8) * 11 : 34
    const h2 = animated ? 28 + Math.sin(t * 5.8 + 1.45) * 11 : 22
    const w1 = (18.5 + boost * 2.5) * leftWScale
    const w2 = (18.5 + boost * 2.5) * rightWScale
    const seg1 = Math.max(0.1, (h1 - w1) / 2)
    const seg2 = Math.max(0.1, (h2 - w2) / 2)
    const lx = cx - spacing / 2
    const rx = cx + spacing / 2
    frame.s1D = `M${lx.toFixed(2)} ${(cy - seg1).toFixed(2)} L${lx.toFixed(2)} ${(cy + seg1).toFixed(2)}`
    frame.s2D = `M${rx.toFixed(2)} ${(cy - seg2).toFixed(2)} L${rx.toFixed(2)} ${(cy + seg2).toFixed(2)}`
    frame.s1W = w1.toFixed(2)
    frame.s2W = w2.toFixed(2)
    return frame
  }

  // 6. IDLE <-> SPEAKING: Seamless pure-SVG geometric morph between eyes and NexaFlow S-wave
  const N = 16
  const hoverMul = botState === "idle" ? 1 + hoverAmt * 0.05 : 1
  const buildStroke = (isRight: boolean) => {
    const wScale = isRight ? rightWScale : leftWScale
    const hScale = isRight ? rightHScale : leftHScale
    const b = blinkAmt * (1 - m)
    const pillW = baseEyeW * hoverMul * wScale * (1 + b * 0.14)
    const totalH = Math.max(
      pillW * 0.25,
      baseEyeH * hoverMul * hScale * (1 - b * 0.88)
    )
    const segHalf = Math.max(0.1, (totalH - pillW) / 2)
    const eyeX = cx + (isRight ? spacing / 2 : -spacing / 2)

    const pts: [number, number][] = []
    for (let i = 0; i <= N; i++) {
      const frac = i / N
      const ex = eyeX
      const ey = cy - segHalf + frac * (segHalf * 2)
      const u = isRight ? lerp(0.49, 1.0, frac) : lerp(0.0, 0.51, frac)
      const [wx, wy] = wavePoint(u, animated ? t : 0.4, cx, cy)
      pts.push([lerp(ex, wx, m), lerp(ey, wy, m)])
    }
    return {
      d: pointsToPath(pts),
      w: lerp(pillW, 12 + boost * 1.8, m).toFixed(2),
    }
  }

  const left = buildStroke(false)
  const right = buildStroke(true)
  frame.s1D = left.d
  frame.s1W = left.w
  frame.s2D = right.d
  frame.s2W = right.w
  return frame
}

export function NexaFlowBotAvatar({
  state = "idle",
  color = "auto",
  size = 48,
  animated = true,
  interactive = false,
  shadow = false,
  label,
  className,
  onPointerEnter,
  onPointerLeave,
  onPointerMove,
  onPointerDown,
  ...svgProps
}: NexaFlowBotAvatarProps) {
  const shadowGradId = useId()
  const boost = smallBoostForSize(size)
  const palette = resolveBotPalette(color, boost)

  const svgRef = useRef<SVGSVGElement | null>(null)
  const bodyGRef = useRef<SVGGElement | null>(null)
  const shadowRef = useRef<SVGEllipseElement | null>(null)
  const s1Ref = useRef<SVGPathElement | null>(null)
  const s2Ref = useRef<SVGPathElement | null>(null)
  const f1Ref = useRef<SVGPathElement | null>(null)
  const f2Ref = useRef<SVGPathElement | null>(null)
  const d1Ref = useRef<SVGCircleElement | null>(null)
  const d2Ref = useRef<SVGCircleElement | null>(null)
  const d3Ref = useRef<SVGCircleElement | null>(null)
  const sparkRef = useRef<SVGPathElement | null>(null)
  const listenGroupRef = useRef<SVGGElement | null>(null)
  const listenArc1Ref = useRef<SVGPathElement | null>(null)
  const listenArc2Ref = useRef<SVGPathElement | null>(null)
  const sleepGroupRef = useRef<SVGGElement | null>(null)
  const sleepDot1Ref = useRef<SVGCircleElement | null>(null)
  const sleepDot2Ref = useRef<SVGCircleElement | null>(null)

  const motionRef = useRef({
    botState: state,
    boost,
    gazeX: 0,
    gazeY: 0,
    gazeVx: 0,
    gazeVy: 0,
    targetX: 0,
    targetY: 0,
    hover: 0,
    isHovered: false,
    pokeTime: -99999,
    blink: 0,
    nextBlink: 2400,
    doubleBlinkQueued: false,
    speakMorph: state === "speaking" ? 1 : 0,
  })

  const applyFrameToDom = (frame: BotFrame) => {
    bodyGRef.current?.setAttribute("transform", frame.bodyTransform)
    if (shadowRef.current) {
      shadowRef.current.setAttribute("rx", frame.shadowRx)
      shadowRef.current.setAttribute("ry", frame.shadowRy)
    }
    if (s1Ref.current) {
      s1Ref.current.setAttribute("d", frame.s1D)
      s1Ref.current.setAttribute("stroke-width", frame.s1W)
    }
    if (s2Ref.current) {
      s2Ref.current.setAttribute("d", frame.s2D)
      s2Ref.current.setAttribute("stroke-width", frame.s2W)
    }
    f1Ref.current?.setAttribute("d", frame.f1D)
    f2Ref.current?.setAttribute("d", frame.f2D)

    const dotEls = [d1Ref.current, d2Ref.current, d3Ref.current]
    for (let i = 0; i < 3; i++) {
      const el = dotEls[i]
      const dot = frame.dots[i]
      if (el && dot) {
        el.setAttribute("cx", dot.cx)
        el.setAttribute("cy", dot.cy)
        el.setAttribute("r", dot.r)
      }
    }

    if (sparkRef.current) {
      sparkRef.current.setAttribute(
        "opacity",
        frame.spark.visible ? frame.spark.opacity : "0"
      )
      sparkRef.current.setAttribute("transform", frame.spark.transform)
    }

    if (
      listenGroupRef.current &&
      listenArc1Ref.current &&
      listenArc2Ref.current
    ) {
      listenGroupRef.current.setAttribute(
        "opacity",
        frame.listenArcs.visible ? "1" : "0"
      )
      listenGroupRef.current.setAttribute(
        "transform",
        `translate(0 ${frame.listenArcs.dy})`
      )
      listenArc1Ref.current.setAttribute("opacity", frame.listenArcs.a1)
      listenArc2Ref.current.setAttribute("opacity", frame.listenArcs.a2)
    }

    if (sleepGroupRef.current && sleepDot1Ref.current && sleepDot2Ref.current) {
      sleepGroupRef.current.setAttribute(
        "opacity",
        frame.sleepDots.visible ? "1" : "0"
      )
      sleepDot1Ref.current.setAttribute("cx", frame.sleepDots.d1.cx)
      sleepDot1Ref.current.setAttribute("cy", frame.sleepDots.d1.cy)
      sleepDot1Ref.current.setAttribute("r", frame.sleepDots.d1.r)
      sleepDot1Ref.current.setAttribute("opacity", frame.sleepDots.d1.opacity)
      sleepDot2Ref.current.setAttribute("cx", frame.sleepDots.d2.cx)
      sleepDot2Ref.current.setAttribute("cy", frame.sleepDots.d2.cy)
      sleepDot2Ref.current.setAttribute("r", frame.sleepDots.d2.r)
      sleepDot2Ref.current.setAttribute("opacity", frame.sleepDots.d2.opacity)
    }
  }

  // Keep motion target synced without restarting the animation loop on state changes
  useEffect(() => {
    motionRef.current.botState = state
    motionRef.current.boost = boost

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches

    if (!animated || prefersReducedMotion) {
      motionRef.current.speakMorph = state === "speaking" ? 1 : 0
      applyFrameToDom(
        computeBotFrame({
          botState: state,
          t: 0,
          gazeX: 0,
          gazeY: 0,
          blinkAmt: 0,
          hoverAmt: 0,
          speakMorph: state === "speaking" ? 1 : 0,
          pokeProgress: 0,
          boost,
          animated: false,
        })
      )
    }
  }, [state, boost, animated])

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches

    if (!animated || prefersReducedMotion) {
      return
    }

    let rafId = 0
    let isVisible = true
    let lastNow = performance.now()
    motionRef.current.nextBlink = lastNow + 2200 + Math.random() * 1800

    const tick = (now: number) => {
      if (!isVisible || (typeof document !== "undefined" && document.hidden)) {
        rafId = 0
        return
      }
      const m = motionRef.current
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000))
      lastNow = now
      const t = now / 1000

      // Spring-damped gaze tracking
      m.gazeVx += ((m.targetX - m.gazeX) * 85 - m.gazeVx * 15) * dt
      m.gazeVy += ((m.targetY - m.gazeY) * 85 - m.gazeVy * 15) * dt
      m.gazeX += m.gazeVx * dt
      m.gazeY += m.gazeVy * dt

      m.hover += ((m.isHovered ? 1 : 0) - m.hover) * Math.min(1, dt * 10)

      // Smooth geometric eyes <-> S-wave morph
      const speakTarget = m.botState === "speaking" ? 1 : 0
      const morphStep = dt * 3.2
      if (m.speakMorph < speakTarget) {
        m.speakMorph = Math.min(1, m.speakMorph + morphStep)
      } else if (m.speakMorph > speakTarget) {
        m.speakMorph = Math.max(0, m.speakMorph - morphStep)
      }

      // Natural single + occasional double blink
      if (now >= m.nextBlink) {
        const bdt = now - m.nextBlink
        if (bdt < 165) {
          m.blink = Math.sin((bdt / 165) * Math.PI)
        } else {
          m.blink = 0
          if (!m.doubleBlinkQueued && Math.random() < 0.24) {
            m.doubleBlinkQueued = true
            m.nextBlink = now + 110
          } else {
            m.doubleBlinkQueued = false
            m.nextBlink = now + 2400 + Math.random() * 2900
          }
        }
      }

      const pokeElapsed = now - m.pokeTime
      const pokeProgress =
        pokeElapsed >= 0 && pokeElapsed < 720 ? pokeElapsed / 720 : 0

      applyFrameToDom(
        computeBotFrame({
          botState: m.botState,
          t,
          gazeX: m.gazeX,
          gazeY: m.gazeY,
          blinkAmt: m.blink,
          hoverAmt: m.hover,
          speakMorph: m.speakMorph,
          pokeProgress,
          boost: m.boost,
          animated: true,
        })
      )

      rafId = requestAnimationFrame(tick)
    }

    const startLoop = () => {
      if (rafId === 0 && isVisible && !document.hidden) {
        lastNow = performance.now()
        rafId = requestAnimationFrame(tick)
      }
    }

    const stopLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    let observer: IntersectionObserver | undefined
    if (typeof IntersectionObserver !== "undefined" && svgRef.current) {
      observer = new IntersectionObserver(
        (entries) => {
          isVisible = entries[0]?.isIntersecting ?? true
          if (isVisible) startLoop()
          else stopLoop()
        },
        { threshold: 0 }
      )
      observer.observe(svgRef.current)
    }

    const onVisibilityChange = () => {
      if (document.hidden) stopLoop()
      else startLoop()
    }
    document.addEventListener("visibilitychange", onVisibilityChange)

    startLoop()

    return () => {
      stopLoop()
      observer?.disconnect()
      document.removeEventListener("visibilitychange", onVisibilityChange)
    }
  }, [animated])

  const initialFrame = computeBotFrame({
    botState: state,
    t: 0,
    gazeX: 0,
    gazeY: 0,
    blinkAmt: 0,
    hoverAmt: 0,
    speakMorph: state === "speaking" ? 1 : 0,
    pokeProgress: 0,
    boost,
    animated: false,
  })

  const handlePointerEnter = (event: PointerEvent<SVGSVGElement>) => {
    if (interactive) motionRef.current.isHovered = true
    onPointerEnter?.(event)
  }

  const handlePointerLeave = (event: PointerEvent<SVGSVGElement>) => {
    if (interactive) {
      motionRef.current.isHovered = false
      motionRef.current.targetX = 0
      motionRef.current.targetY = 0
    }
    onPointerLeave?.(event)
  }

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (interactive) {
      const rect = event.currentTarget.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1
        const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1
        motionRef.current.targetX = Math.max(-1, Math.min(1, nx))
        motionRef.current.targetY = Math.max(-1, Math.min(1, ny))
      }
    }
    onPointerMove?.(event)
  }

  const handlePointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (interactive) {
      motionRef.current.pokeTime = performance.now()
    }
    onPointerDown?.(event)
  }

  const viewBoxHeight = shadow ? 248 : 240
  const svgHeight = shadow ? Math.round((size * 248) / 240) : size

  return (
    <svg
      ref={svgRef}
      data-slot="nexaflow-bot-avatar"
      data-state={state}
      viewBox={`0 0 240 ${viewBoxHeight}`}
      width={size}
      height={svgHeight}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      className={cn(
        "shrink-0 overflow-visible select-none",
        interactive && "cursor-pointer",
        className
      )}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onPointerMove={handlePointerMove}
      onPointerDown={handlePointerDown}
      {...svgProps}
    >
      {shadow && (
        <>
          <defs>
            <radialGradient id={shadowGradId} cx="50%" cy="50%" r="50%">
              <stop
                offset="0%"
                stopColor="#000000"
                className="[stop-opacity:0.14] dark:[stop-opacity:0.48]"
              />
              <stop offset="100%" stopColor="#000000" stopOpacity="0" />
            </radialGradient>
          </defs>
          <ellipse
            ref={shadowRef}
            cx="120"
            cy="226"
            rx={initialFrame.shadowRx}
            ry={initialFrame.shadowRy}
            fill={`url(#${shadowGradId})`}
          />
        </>
      )}

      {/* Outer subtle brand accents (spark / listening waves / calm breath dots) */}
      <g data-slot="nexaflow-bot-fx" className={palette.accentClassName}>
        <path
          ref={sparkRef}
          d={SPARK_PATH}
          fill={palette.accent}
          opacity={
            initialFrame.spark.visible ? initialFrame.spark.opacity : "0"
          }
          transform={initialFrame.spark.transform}
        />
        <g
          ref={listenGroupRef}
          opacity={initialFrame.listenArcs.visible ? "1" : "0"}
          transform={`translate(0 ${initialFrame.listenArcs.dy})`}
        >
          <path
            ref={listenArc1Ref}
            d="M210 88 A 28 28 0 0 1 214 122"
            fill="none"
            stroke={palette.accent}
            strokeWidth="4.5"
            strokeLinecap="round"
            opacity={initialFrame.listenArcs.a1}
          />
          <path
            ref={listenArc2Ref}
            d="M222 80 A 40 40 0 0 1 226 130"
            fill="none"
            stroke={palette.accent}
            strokeWidth="4"
            strokeLinecap="round"
            opacity={initialFrame.listenArcs.a2}
          />
        </g>
        <g
          ref={sleepGroupRef}
          opacity={initialFrame.sleepDots.visible ? "1" : "0"}
        >
          <circle
            ref={sleepDot1Ref}
            cx={initialFrame.sleepDots.d1.cx}
            cy={initialFrame.sleepDots.d1.cy}
            r={initialFrame.sleepDots.d1.r}
            fill={palette.accent}
            opacity={initialFrame.sleepDots.d1.opacity}
          />
          <circle
            ref={sleepDot2Ref}
            cx={initialFrame.sleepDots.d2.cx}
            cy={initialFrame.sleepDots.d2.cy}
            r={initialFrame.sleepDots.d2.r}
            fill={palette.accent}
            opacity={initialFrame.sleepDots.d2.opacity}
          />
        </g>
      </g>

      {/* Main animated mascot body + pure-vector face */}
      <g ref={bodyGRef} transform={initialFrame.bodyTransform}>
        <path
          data-slot="nexaflow-bot-body"
          d={NEXAFLOW_BOT_BODY_PATH}
          fill={palette.body}
          className={cn(palette.bodyClassName, palette.whiteShadowClassName)}
        />
        <g data-slot="nexaflow-bot-face" className={palette.eyeClassName}>
          <path
            ref={s1Ref}
            d={initialFrame.s1D}
            fill="none"
            stroke={palette.eyeClassName ? "currentColor" : palette.eye}
            strokeWidth={initialFrame.s1W}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            ref={s2Ref}
            d={initialFrame.s2D}
            fill="none"
            stroke={palette.eyeClassName ? "currentColor" : palette.eye}
            strokeWidth={initialFrame.s2W}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            ref={f1Ref}
            d={initialFrame.f1D}
            fill={palette.eyeClassName ? "currentColor" : palette.eye}
          />
          <path
            ref={f2Ref}
            d={initialFrame.f2D}
            fill={palette.eyeClassName ? "currentColor" : palette.eye}
          />
          <circle
            ref={d1Ref}
            cx={initialFrame.dots[0].cx}
            cy={initialFrame.dots[0].cy}
            r={initialFrame.dots[0].r}
            fill={palette.eyeClassName ? "currentColor" : palette.eye}
          />
          <circle
            ref={d2Ref}
            cx={initialFrame.dots[1].cx}
            cy={initialFrame.dots[1].cy}
            r={initialFrame.dots[1].r}
            fill={palette.eyeClassName ? "currentColor" : palette.eye}
          />
          <circle
            ref={d3Ref}
            cx={initialFrame.dots[2].cx}
            cy={initialFrame.dots[2].cy}
            r={initialFrame.dots[2].r}
            fill={palette.eyeClassName ? "currentColor" : palette.eye}
          />
        </g>
      </g>
    </svg>
  )
}
