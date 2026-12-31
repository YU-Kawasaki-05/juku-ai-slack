/** @file
 * 機能: 座標平面の図の指定（PlotFigure）から SVG の文字列を作る純粋関数
 * 入力: 検証済みの PlotFigure
 * 出力: SVG 文字列（白背景・Noto Sans JP 前提）
 * 例外: 式が不正なら ExprError（呼び出し側で「描き直し」に回す）
 * 依存: safeExpr
 * 方針: 曲線の座標は式から計算する（AI に座標を手計算させない）。文字はすべてエスケープする
 */
import type { DiagramColor, PlotFigure } from '../types'
import { computeBoxplot } from './boxplot'
import { compileExpr } from './safeExpr'

const WIDTH = 800
const MARGIN = { left: 56, right: 28, top: 24, bottom: 44 }
const TITLE_SPACE = 64
const SAMPLES = 600
const BOX_HEIGHT = 30
const BOX_CAP = 18

const COLOR_HEX: Record<DiagramColor, string> = {
  black: '#222222',
  blue: '#1f6feb',
  red: '#d1242f',
  green: '#1a7f37',
  orange: '#e16f24',
  gray: '#6e7781',
}
const CURVE_CYCLE: DiagramColor[] = ['blue', 'red', 'green', 'orange']

export function escapeXml(s: string): string {
  return s
    // XML に入れられない制御文字を落とす（改行とタブは空白に）
    .replace(/[\t\n\r]/g, ' ')
    .replace(/[\u0000-\u001f\u007f\ufffe\uffff]/g, '')
    // 対になっていないサロゲート（XML に入れられない）
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 1・2・5 の系列で、目盛りがおよそ target 本になる間隔 */
function niceStep(span: number, target = 8): number {
  const raw = span / target
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const n = raw / mag
  const nice = n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10
  return nice * mag
}

function formatNumber(v: number, step: number): string {
  const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9))
  const s = v.toFixed(Math.min(decimals, 6))
  return s === '-0' ? '0' : s.replace('-', '−')
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

/** k·π/d を「π/2」「3π/4」「−π」のように書く */
function formatPi(k: number, d: number): string {
  if (k === 0) return '0'
  const g = gcd(Math.abs(k), d)
  const num = k / g
  const den = d / g
  const sign = num < 0 ? '−' : ''
  const a = Math.abs(num)
  const head = a === 1 ? 'π' : `${a}π`
  return den === 1 ? `${sign}${head}` : `${sign}${head}/${den}`
}

interface Tick {
  value: number
  label: string
}

function numberTicks(min: number, max: number): Tick[] {
  const step = niceStep(max - min)
  const ticks: Tick[] = []
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) {
    const value = Math.abs(v) < step * 1e-9 ? 0 : v
    ticks.push({ value, label: formatNumber(value, step) })
    if (ticks.length > 40) break
  }
  return ticks
}

function piTicks(min: number, max: number): Tick[] {
  const span = max - min
  // 目盛りが8本以下になる、いちばん細かい分母を選ぶ（π/6 → π/4 → π/3 → π/2 → π）
  const d = [6, 4, 3, 2, 1].find((den) => span / (Math.PI / den) <= 8) ?? 1
  const step = Math.PI / d
  const ticks: Tick[] = []
  for (let k = Math.ceil(min / step - 1e-9); k * step <= max + 1e-9; k++) {
    ticks.push({ value: k * step, label: formatPi(k, d) })
    if (ticks.length > 40) break
  }
  return ticks
}

interface Frame {
  width: number
  height: number
  left: number
  top: number
  pw: number
  ph: number
  sx: (x: number) => number
  sy: (y: number) => number
}

function makeFrame(fig: PlotFigure): Frame {
  const [x0, x1] = fig.xRange
  const [y0, y1] = fig.yRange
  const top = MARGIN.top + (fig.title ? TITLE_SPACE : 0)
  let pw = WIDTH - MARGIN.left - MARGIN.right
  let ph: number
  if (fig.aspect === 'equal') {
    ph = (pw * (y1 - y0)) / (x1 - x0)
    const maxPh = 760
    const minPh = 220
    if (ph > maxPh) {
      pw = (pw * maxPh) / ph
      ph = maxPh
    } else if (ph < minPh) {
      ph = minPh // 横長すぎる図は縦を最低限だけ確保（等倍はくずれるが読めることを優先）
    }
  } else {
    ph = 480
  }
  const left = MARGIN.left + (WIDTH - MARGIN.left - MARGIN.right - pw) / 2
  return {
    width: WIDTH,
    height: Math.round(top + ph + MARGIN.bottom),
    left,
    top,
    pw,
    ph,
    sx: (x) => left + ((x - x0) / (x1 - x0)) * pw,
    sy: (y) => top + ((y1 - y) / (y1 - y0)) * ph,
  }
}

function n(v: number): string {
  return (Math.round(v * 100) / 100).toString()
}

/** 曲線を折れ線のまとまりにする。NaN・漸近線の飛びで線を切る */
function curvePaths(points: Array<[number, number]>, f: Frame): string[] {
  const paths: string[] = []
  let current: string[] = []
  let prev: [number, number] | null = null
  const lo = f.top - f.ph * 2
  const hi = f.top + f.ph * 3
  const flush = () => {
    if (current.length >= 2) paths.push(`M ${current.join(' L ')}`)
    current = []
  }
  for (const [x, y] of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      flush()
      prev = null
      continue
    }
    const px = f.sx(x)
    const py = Math.min(hi, Math.max(lo, f.sy(y)))
    if (prev) {
      const outside = (v: number) => v < f.top || v > f.top + f.ph
      if (Math.abs(py - prev[1]) > f.ph * 0.6 && (outside(py) || outside(prev[1]))) {
        flush()
      }
    }
    current.push(`${n(px)} ${n(py)}`)
    prev = [px, py]
  }
  flush()
  return paths
}

/** 文字の幅のおおよそ（全角は1文字、半角は0.6文字） */
function textWidth(text: string, size: number): number {
  let w = 0
  for (const ch of text) w += /[\u0000-\u00ff]/.test(ch) ? 0.6 : 1
  return w * size
}

/** 右に置くと図の外にはみ出すラベルは、点の左側に置き直す */
function placeRight(x: number, text: string, size: number, gap = 9): { x: number; anchor: string } {
  return x + gap + textWidth(text, size) > WIDTH - 6 ? { x: x - gap, anchor: 'end' } : { x: x + gap, anchor: 'start' }
}

function haloText(x: number, y: number, text: string, opts: { color?: string; size?: number; anchor?: string } = {}): string {
  const size = opts.size ?? 18
  const anchor = opts.anchor ?? 'start'
  const fill = opts.color ?? COLOR_HEX.black
  const t = escapeXml(text)
  // 白い縁取りを先に描いて、線や格子の上でも読めるようにする
  return (
    `<text x="${n(x)}" y="${n(y)}" font-size="${size}" text-anchor="${anchor}" fill="#ffffff" stroke="#ffffff" stroke-width="5" stroke-linejoin="round">${t}</text>` +
    `<text x="${n(x)}" y="${n(y)}" font-size="${size}" text-anchor="${anchor}" fill="${fill}">${t}</text>`
  )
}

export function renderPlotSvg(fig: PlotFigure): string {
  const f = makeFrame(fig)
  const [x0, x1] = fig.xRange
  const [y0, y1] = fig.yRange
  const out: string[] = []
  const right = f.left + f.pw
  const bottom = f.top + f.ph

  // 置いた文字の箱。先に置く文字（題・軸・目盛り・texts）は動かさず、後から置く文字が重なったらずらす
  type Box = { x1: number; x2: number; y1: number; y2: number }
  const placed: Box[] = []
  const overlaps = (b: Box) => placed.some((q) => b.x1 < q.x2 && q.x1 < b.x2 && b.y1 < q.y2 && q.y1 < b.y2)
  // 図の外に出る位置は、重なりよけの候補にしない（文字が切れるため）
  const inCanvas = (b: Box) => b.x1 >= 2 && b.x2 <= f.width - 2 && b.y1 >= 2 && b.y2 <= f.height - 2
  /** 候補の箱から、図の中で重ならない最初のもの → 図の中の最初のもの → 最初のもの、の順に選ぶ（添字を返す） */
  const pickIndex = (bs: Box[]): number => {
    const free = bs.findIndex((b) => inCanvas(b) && !overlaps(b))
    if (free >= 0) return free
    const inside = bs.findIndex(inCanvas)
    return inside >= 0 ? inside : 0
  }
  const boxOf = (x: number, y: number, text: string, size: number, anchor: string): Box => {
    const w = textWidth(text, size)
    const l = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x
    return { x1: l, x2: l + w, y1: y - size, y2: y + 3 }
  }
  /** 位置が決まっている文字を置く */
  const fixedText = (x: number, y: number, text: string, opts: { color?: string; size?: number; anchor?: string }): string => {
    placed.push(boxOf(x, y, text, opts.size ?? 18, opts.anchor ?? 'start'))
    return haloText(x, y, text, opts)
  }
  /** 候補の位置を順に試し、最初に重ならない位置に置く。全部重なるなら最初の候補 */
  const movableText = (cands: Array<{ x: number; y: number; anchor: string }>, text: string, size: number, color: string): string => {
    const bs = cands.map((c) => boxOf(c.x, c.y, text, size, c.anchor))
    const i = pickIndex(bs)
    placed.push(bs[i])
    const pick = cands[i]
    return haloText(pick.x, pick.y, text, { size, anchor: pick.anchor, color })
  }

  out.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${f.width}" height="${f.height}" viewBox="0 0 ${f.width} ${f.height}" font-family="Noto Sans JP">`,
  )
  out.push(`<rect x="0" y="0" width="${f.width}" height="${f.height}" fill="#ffffff"/>`)
  out.push('<defs>')
  out.push(`<clipPath id="plot-area"><rect x="${n(f.left)}" y="${n(f.top)}" width="${n(f.pw)}" height="${n(f.ph)}"/></clipPath>`)
  for (const [name, hex] of Object.entries(COLOR_HEX)) {
    out.push(
      `<marker id="arrow-${name}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M 0 0 L 10 5 L 0 10 z" fill="${hex}"/></marker>`,
    )
  }
  out.push('</defs>')

  if (fig.title) {
    out.push(fixedText(f.width / 2, MARGIN.top + 22, fig.title, { size: 22, anchor: 'middle' }))
  }

  // 格子と目盛り（軸なしの図は既定で方眼も描かない）
  const showAxes = fig.axes !== false
  const onlyX = fig.axes === 'x'
  // ticks:false は軸の量に値が無い概念グラフ用。座標 (数, 数) や等号のあるラベル、等倍の図（図形・単位円）では目盛りが要るので、AI が false にしても残す。「25℃」のような値だけのラベルでは戻さない
  const coordOrEq = /[=＝]|[(（][^()（）]*[0-9０-９√][^()（）]*[,，、][^()（）]*[0-9０-９√][^()（）]*[)）]/
  const needsTicks = [
    fig.title,
    ...(fig.points ?? []).map((p) => p.label),
    ...(fig.texts ?? []).map((t) => t.text),
    ...(fig.functions ?? []).map((g) => g.label),
    ...(fig.segments ?? []).map((g) => g.label),
    ...(fig.arcs ?? []).map((g) => g.label),
  ].some((l) => l !== undefined && coordOrEq.test(l))
  const showTicks = fig.ticks !== false || fig.aspect === 'equal' || needsTicks
  const showGrid = fig.grid ?? (showAxes && !onlyX && showTicks)
  const xTicks = fig.xTicks === 'pi' ? piTicks(x0, x1) : numberTicks(x0, x1)
  const yTicks = numberTicks(y0, y1)
  const axisY = y0 <= 0 && 0 <= y1 ? f.sy(0) : bottom
  const axisX = x0 <= 0 && 0 <= x1 ? f.sx(0) : f.left
  if (showGrid) {
    out.push('<g stroke="#e3e6ea" stroke-width="1">')
    for (const t of xTicks) out.push(`<line x1="${n(f.sx(t.value))}" y1="${n(f.top)}" x2="${n(f.sx(t.value))}" y2="${n(bottom)}"/>`)
    if (!onlyX) for (const t of yTicks) out.push(`<line x1="${n(f.left)}" y1="${n(f.sy(t.value))}" x2="${n(right)}" y2="${n(f.sy(t.value))}"/>`)
    out.push('</g>')
  }
  if (showAxes) drawAxes()
  const textItems = (fig.texts ?? []).map((t) => {
    const x = f.sx(t.x)
    const anchor = x + textWidth(t.text, 17) > WIDTH - 6 ? 'end' : 'start'
    const px = anchor === 'end' ? WIDTH - 6 : x
    return fixedText(px, f.sy(t.y), t.text, { size: 17, anchor, color: COLOR_HEX[t.color ?? 'black'] })
  })

  function drawAxes(): void {
  // 軸（矢印つき）
  out.push(
    `<line x1="${n(f.left)}" y1="${n(axisY)}" x2="${n(right + 14)}" y2="${n(axisY)}" stroke="#222222" stroke-width="2" marker-end="url(#arrow-black)"/>`,
  )
  if (!onlyX) {
    out.push(
      `<line x1="${n(axisX)}" y1="${n(bottom)}" x2="${n(axisX)}" y2="${n(f.top - 10)}" stroke="#222222" stroke-width="2" marker-end="url(#arrow-black)"/>`,
    )
  }
  // 軸の名前は、矢印の先の左上に右寄せで置く（長い名前でも図の右端で切れない）
  out.push(fixedText(right + 14, axisY - 10, fig.xLabel || 'x', { size: 18, anchor: 'end' }))
  if (!onlyX) out.push(fixedText(axisX + 8, f.top - 4, fig.yLabel || 'y', { size: 18 }))

  const originShown = showTicks && !onlyX && x0 <= 0 && 0 <= x1 && y0 <= 0 && 0 <= y1
  for (const t of showTicks ? xTicks : []) {
    if (originShown && t.value === 0) continue
    out.push(fixedText(f.sx(t.value), axisY + 22, t.label, { size: 15, anchor: 'middle', color: '#444444' }))
  }
  for (const t of onlyX || !showTicks ? [] : yTicks) {
    if (originShown && t.value === 0) continue
    out.push(fixedText(axisX - 8, f.sy(t.value) + 5, t.label, { size: 15, anchor: 'end', color: '#444444' }))
  }
  if (originShown) out.push(fixedText(axisX - 8, axisY + 20, 'O', { size: 16, anchor: 'end' }))
  }

  // 曲線
  const curveLabels: string[] = []
  const arcLabels: string[] = []
  let cycle = 0
  const curveStyle = (c: DiagramColor | undefined, dashed: boolean | undefined) => {
    const hex = COLOR_HEX[c ?? CURVE_CYCLE[cycle++ % CURVE_CYCLE.length]]
    return { hex, attrs: `fill="none" stroke="${hex}" stroke-width="3" stroke-linejoin="round"${dashed ? ' stroke-dasharray="10 7"' : ''}` }
  }
  const labelAtEnd = (pts: Array<[number, number]>, text: string, hex: string) => {
    // 表示範囲に入っている最後の点の近くにラベルを置く
    for (let i = pts.length - 1; i >= 0; i--) {
      const [x, y] = pts[i]
      if (Number.isFinite(y) && x >= x0 && x <= x1 && y >= y0 && y <= y1) {
        const px = Math.min(f.sx(x), right - 10)
        const cy = f.sy(y)
        curveLabels.push(
          movableText([-10, 26, -34, 50].map((dy) => ({ x: px, y: cy + dy, anchor: 'end' })), text, 18, hex),
        )
        return
      }
    }
  }

  out.push('<g clip-path="url(#plot-area)">')
  for (const pg of fig.polygons ?? []) {
    const hex = COLOR_HEX[pg.color ?? 'black']
    const pts = pg.points.map(([x, y]) => `${n(f.sx(x))},${n(f.sy(y))}`).join(' ')
    out.push(
      `<polygon points="${pts}" fill="${pg.fill ? hex : 'none'}" fill-opacity="${pg.fill ? 0.15 : 1}" stroke="${hex}" stroke-width="2.5" stroke-linejoin="round"${pg.dashed ? ' stroke-dasharray="8 6"' : ''}/>`,
    )
  }
  for (const c of fig.circles ?? []) {
    const hex = COLOR_HEX[c.color ?? 'black']
    // 等倍でない図でも、座標の上での円として描く（横と縦の倍率が違えば楕円になる）
    const rx = Math.abs(f.sx(c.center[0] + c.r) - f.sx(c.center[0]))
    const ry = Math.abs(f.sy(c.center[1] + c.r) - f.sy(c.center[1]))
    out.push(
      `<ellipse cx="${n(f.sx(c.center[0]))}" cy="${n(f.sy(c.center[1]))}" rx="${n(rx)}" ry="${n(ry)}" fill="${c.fill ? hex : 'none'}" fill-opacity="${c.fill ? 0.15 : 1}" stroke="${hex}" stroke-width="2.5"${c.dashed ? ' stroke-dasharray="8 6"' : ''}/>`,
    )
  }
  for (const fn of fig.functions ?? []) {
    const g = compileExpr(fn.expr, 'x')
    const [a, b] = fn.domain ? [Math.max(fn.domain[0], x0), Math.min(fn.domain[1], x1)] : [x0, x1]
    if (a >= b) continue
    const pts: Array<[number, number]> = []
    for (let i = 0; i <= SAMPLES; i++) {
      const x = a + ((b - a) * i) / SAMPLES
      pts.push([x, g(x)])
    }
    const { hex, attrs } = curveStyle(fn.color, fn.dashed)
    for (const d of curvePaths(pts, f)) out.push(`<path d="${d}" ${attrs}/>`)
    if (fn.label) labelAtEnd(pts, fn.label, hex)
  }
  for (const pc of fig.parametric ?? []) {
    const gx = compileExpr(pc.x, 't')
    const gy = compileExpr(pc.y, 't')
    const [a, b] = pc.tRange
    const pts: Array<[number, number]> = []
    for (let i = 0; i <= SAMPLES; i++) {
      const t = a + ((b - a) * i) / SAMPLES
      pts.push([gx(t), gy(t)])
    }
    const { hex, attrs } = curveStyle(pc.color, pc.dashed)
    for (const d of curvePaths(pts, f)) out.push(`<path d="${d}" ${attrs}/>`)
    if (pc.label) labelAtEnd(pts, pc.label, hex)
  }

  // 線分
  for (const s of fig.segments ?? []) {
    const c = s.color ?? 'black'
    const hex = COLOR_HEX[c]
    out.push(
      `<line x1="${n(f.sx(s.from[0]))}" y1="${n(f.sy(s.from[1]))}" x2="${n(f.sx(s.to[0]))}" y2="${n(f.sy(s.to[1]))}" stroke="${hex}" stroke-width="2.5"${s.dashed ? ' stroke-dasharray="8 6"' : ''}${s.arrow ? ` marker-end="url(#arrow-${c})"` : ''}/>`,
    )
  }
  for (const a of fig.arcs ?? []) {
    const hex = COLOR_HEX[a.color ?? 'red']
    const pts: Array<[number, number]> = []
    const steps = 48
    for (let i = 0; i <= steps; i++) {
      const deg = a.from + ((a.to - a.from) * i) / steps
      const rad = (deg * Math.PI) / 180
      pts.push([a.center[0] + a.r * Math.cos(rad), a.center[1] + a.r * Math.sin(rad)])
    }
    for (const d of curvePaths(pts, f)) out.push(`<path d="${d}" fill="none" stroke="${hex}" stroke-width="2"/>`)
    if (a.label) {
      const mid = (((a.from + a.to) / 2) * Math.PI) / 180
      const size = 17
      const w = textWidth(a.label, size)
      // 弧の外側へ半径を広げ、それでも重なるなら左右にもずらす
      const cands: Array<{ x: number; y: number; anchor: string }> = []
      for (const k of [1.6, 2, 2.4, 2.8]) {
        const lx = f.sx(a.center[0] + a.r * k * Math.cos(mid))
        const ly = f.sy(a.center[1] + a.r * k * Math.sin(mid)) + 6
        for (const dx of [0, w / 2 + 6, -(w / 2 + 6)]) cands.push({ x: lx + dx, y: ly, anchor: 'middle' })
      }
      arcLabels.push(movableText(cands, a.label, size, hex))
    }
  }
  const boxes = (fig.boxplots ?? []).map((b) => {
    const st = b.data ? computeBoxplot(b.data) : { ...b.stats!, outliers: b.outliers ?? [] }
    return { b, st }
  })
  for (const { b, st } of boxes) {
    const hex = COLOR_HEX.blue
    const cy = f.sy(b.y)
    const h = BOX_HEIGHT / 2
    const c = BOX_CAP / 2
    const [xmin, xq1, xmed, xq3, xmax] = [st.min, st.q1, st.median, st.q3, st.max].map((v) => n(f.sx(v)))
    out.push(`<g stroke="${hex}" stroke-width="2.5" stroke-linecap="round">`)
    out.push(`<line x1="${xmin}" y1="${n(cy)}" x2="${xq1}" y2="${n(cy)}"/><line x1="${xq3}" y1="${n(cy)}" x2="${xmax}" y2="${n(cy)}"/>`)
    out.push(`<line x1="${xmin}" y1="${n(cy - c)}" x2="${xmin}" y2="${n(cy + c)}"/><line x1="${xmax}" y1="${n(cy - c)}" x2="${xmax}" y2="${n(cy + c)}"/>`)
    out.push(`<rect x="${xq1}" y="${n(cy - h)}" width="${n(Math.max(f.sx(st.q3) - f.sx(st.q1), 0))}" height="${BOX_HEIGHT}" fill="${hex}" fill-opacity="0.15"/>`)
    out.push(`<line x1="${xmed}" y1="${n(cy - h)}" x2="${xmed}" y2="${n(cy + h)}" stroke-width="3.5"/>`)
    out.push('</g>')
    // 同じ値の外れ値は1つの点にまとめる（点とラベルが重ならないように）
    for (const o of new Set(st.outliers)) {
      out.push(`<circle cx="${n(f.sx(o))}" cy="${n(cy)}" r="5" fill="#ffffff" stroke="${hex}" stroke-width="2.5"/>`)
    }
  }
  out.push('</g>')
  out.push(...curveLabels)
  out.push(...arcLabels)

  for (const s of fig.segments ?? []) {
    if (!s.label) continue
    const mx = (f.sx(s.from[0]) + f.sx(s.to[0])) / 2
    const my = (f.sy(s.from[1]) + f.sy(s.to[1])) / 2
    const at = placeRight(mx, s.label, 17, 8)
    out.push(movableText([-8, 24, -32, 48].map((dy) => ({ x: at.x, y: my + dy, anchor: at.anchor })), s.label, 17, COLOR_HEX[s.color ?? 'black']))
  }

  // 点（ラベルは、先に置いたラベルと重なるなら、点の下・さらに上下へずらす）
  for (const p of fig.points ?? []) {
    if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue
    const hex = COLOR_HEX[p.color ?? 'black']
    const cx = f.sx(p.x)
    const cy = f.sy(p.y)
    out.push(`<circle cx="${n(cx)}" cy="${n(cy)}" r="5.5" fill="${p.hollow ? '#ffffff' : hex}" stroke="${hex}" stroke-width="2.5"/>`)
    if (p.label) {
      const size = 17
      const at = placeRight(cx, p.label, size)
      const w = textWidth(p.label, size)
      const left = at.anchor === 'end' ? at.x - w : at.x
      const dys = [-9, 24, -33, 48]
      const bs = dys.map((dy) => ({ x1: left, x2: left + w, y1: cy + dy - size, y2: cy + dy + 3 }))
      const i = pickIndex(bs)
      placed.push(bs[i])
      out.push(haloText(at.x, cy + dys[i], p.label, { size, anchor: at.anchor, color: hex }))
    }
  }

  // 箱ひげ図のラベル（外れ値の値は点の上、重なるなら下へ。題は箱の上）
  for (const { b, st } of boxes) {
    const cy = f.sy(b.y)
    const counts = new Map<number, number>()
    for (const o of st.outliers) counts.set(o, (counts.get(o) ?? 0) + 1)
    for (const [o, k] of counts) {
      if (o < x0 || o > x1) continue
      const text = String(Number(o.toFixed(4))).replace('-', '−') + (k > 1 ? `（${k}個）` : '')
      const size = 15
      const w = textWidth(text, size)
      const cx = f.sx(o)
      const dys = [-14, 26, -34, 46]
      const bs = dys.map((dy) => ({ x1: cx - w / 2, x2: cx + w / 2, y1: cy + dy - size, y2: cy + dy + 3 }))
      const i = pickIndex(bs)
      placed.push(bs[i])
      out.push(haloText(cx, cy + dys[i], text, { size, anchor: 'middle', color: COLOR_HEX.blue }))
    }
    if (b.label) {
      const size = 17
      const w = textWidth(b.label, size)
      const mid = Math.min(Math.max(f.sx((st.min + st.max) / 2), w / 2 + 6), WIDTH - w / 2 - 6)
      const baseline = cy - BOX_HEIGHT / 2 - 8
      placed.push({ x1: mid - w / 2, x2: mid + w / 2, y1: baseline - size, y2: baseline + 3 })
      out.push(haloText(mid, baseline, b.label, { size, anchor: 'middle', color: COLOR_HEX.blue }))
    }
  }

  // 文字
  out.push(...textItems)

  out.push('</svg>')
  return out.join('')
}
