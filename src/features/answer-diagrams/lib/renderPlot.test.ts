/** @file
 * 検証: 座標平面の図の SVG（曲線が式から描かれる・漸近線で切れる・文字はエスケープ・NaN が出ない）と PNG 化
 * @vitest-environment node
 */
import { describe, it, expect } from 'vitest'
import { renderPlotSvg } from './renderPlot'
import { renderSvgToPng } from './renderPng'
import { plotFigureSchema, type PlotFigure } from '../types'
import { ExprError } from './safeExpr'

const fig = (f: unknown): PlotFigure => plotFigureSchema.parse(f)

describe('renderPlotSvg', () => {
  it('箱ひげ図: 同じ値の外れ値は1つの点にまとめ、個数をラベルに付ける', () => {
    const svg = renderPlotSvg(fig({ kind: 'plot', xRange: [0, 32], yRange: [0, 2], axes: 'x', boxplots: [{ y: 1, data: [1, 2, 3, 4, 5, 6, 7, 8, 30, 30] }] }))
    const dots = svg.match(/<circle [^>]*r="5" fill="#ffffff"/g) ?? []
    expect(dots).toHaveLength(1)
    expect(svg).toContain('30（2個）')
    expect(svg).not.toContain('NaN')
  })

  it('箱ひげ図: data から箱と外れ値（値のラベルつき）を描く', () => {
    const svg = renderPlotSvg(
      fig({
        xRange: [0, 50],
        yRange: [0, 2],
        axes: 'x',
        boxplots: [{ y: 1, data: [1, 2, 3, 4, 5, 6, 7, 8, 9, 30], label: 'A組' }],
      }),
    )
    expect(svg).toContain('<rect x=') // 箱
    expect(svg).toContain('r="5" fill="#ffffff"') // 外れ値の点
    expect(svg).toContain('>30<') // 外れ値の値
    expect(svg).toContain('A組')
    expect(svg).not.toContain('NaN')
  })

  it('箱ひげ図: stats の値はそのまま描く（外れ値なし）', () => {
    const svg = renderPlotSvg(
      fig({ xRange: [0, 10], yRange: [0, 2], axes: 'x', boxplots: [{ y: 1, stats: { min: 1, q1: 3, median: 5, q3: 7, max: 9 } }] }),
    )
    expect(svg).toContain('<rect x=')
    expect(svg).not.toContain('r="5" fill="#ffffff"')
  })

  it('2次関数・点・ラベル・題が出る', () => {
    const svg = renderPlotSvg(
      fig({
        kind: 'plot',
        title: '交点',
        xRange: [-3, 5],
        yRange: [-5, 6],
        functions: [{ expr: 'x^2-2x-3', label: 'y = x² − 2x − 3' }],
        points: [{ x: 3, y: 0, label: '(3, 0)', color: 'red' }],
      }),
    )
    expect(svg).toContain('<path d="M ')
    expect(svg).toContain('(3, 0)')
    expect(svg).toContain('交点')
    expect(svg).toContain('>O<') // 原点
    expect(svg).not.toContain('NaN')
  })

  it('tan は漸近線で線が切れる（1本の path にならない）', () => {
    const svg = renderPlotSvg(fig({ kind: 'plot', xRange: [-4.5, 4.5], yRange: [-4, 4], xTicks: 'pi', functions: [{ expr: 'tan(x)' }] }))
    const paths = svg.match(/<path d="M [^"]+" fill="none"/g) ?? []
    expect(paths.length).toBeGreaterThanOrEqual(3)
    expect(svg).toContain('>π/2<')
    expect(svg).toContain('>−π<')
  })

  it('単位円（媒介変数・等倍）', () => {
    const svg = renderPlotSvg(
      fig({ kind: 'plot', xRange: [-1.5, 1.5], yRange: [-1.5, 1.5], aspect: 'equal', parametric: [{ x: 'cos(t)', y: 'sin(t)', tRange: [0, 6.3] }] }),
    )
    expect(svg).toContain('<path d="M ')
    expect(svg).not.toContain('NaN')
  })

  it('ラベルの記号はエスケープされる', () => {
    const svg = renderPlotSvg(
      fig({ kind: 'plot', xRange: [0, 1], yRange: [0, 1], texts: [{ x: 0.5, y: 0.5, text: '<script>a & b</script>' }] }),
    )
    expect(svg).not.toContain('<script>')
    expect(svg).toContain('&lt;script&gt;a &amp; b&lt;/script&gt;')
  })

  it('定義域の外（sqrt の負）でも NaN の座標を出さない', () => {
    const svg = renderPlotSvg(fig({ kind: 'plot', xRange: [-4, 4], yRange: [-1, 3], functions: [{ expr: 'sqrt(x)' }] }))
    expect(svg).not.toContain('NaN')
  })

  it('不正な式は ExprError', () => {
    expect(() => renderPlotSvg(fig({ kind: 'plot', xRange: [0, 1], yRange: [0, 1], functions: [{ expr: 'process.exit()' }] }))).toThrow(ExprError)
  })

  it('軸なしの図形（多角形・円・角の印・矢印）', () => {
    const svg = renderPlotSvg(
      fig({
        kind: 'plot',
        axes: false,
        aspect: 'equal',
        xRange: [-1, 7],
        yRange: [-1, 5],
        polygons: [{ points: [[0, 0], [6, 0], [6, 3.464]] }],
        circles: [{ center: [3, 1.5], r: 1, color: 'blue', fill: true }],
        arcs: [{ center: [0, 0], r: 1, from: 0, to: 30, label: '30°' }],
        segments: [{ from: [3, 1.732], to: [3, -0.5], arrow: true, color: 'red', label: 'mg' }],
      }),
    )
    expect(svg).toContain('<polygon')
    expect(svg).toContain('<ellipse')
    expect(svg).toContain('30°')
    expect(svg).toContain('marker-end="url(#arrow-red)"')
    expect(svg).not.toContain('>O<') // 軸なしなので原点の O も無い
    expect(svg).not.toContain('NaN')
  })

  it("横の軸だけ（axes: 'x'）は縦の軸・目盛り・原点を描かない", () => {
    const svg = renderPlotSvg(fig({ kind: 'plot', axes: 'x', xRange: [60, 110], yRange: [0, 3] }))
    expect(svg).toContain('>x<')
    expect(svg).not.toContain('>y<')
    expect(svg).not.toContain('>2.5<')
  })

  it('ticks: false は目盛りの数と原点の O を描かず、軸・軸の名前は残す', () => {
    const base = { kind: 'plot', xLabel: '温度', yLabel: '圧力', xRange: [0, 10], yRange: [0, 10] }
    const on = renderPlotSvg(fig(base))
    expect(on).toContain('>5<')
    expect(on).toContain('>O<')
    const off = renderPlotSvg(fig({ ...base, ticks: false }))
    expect(off).not.toMatch(/>\d+(\.\d+)?</)
    expect(off).not.toContain('>O<')
    expect(off).toContain('>温度<')
    expect(off).toContain('>圧力<')
    expect(off).toContain('marker-end="url(#arrow-black)"')
  })

  it('ticks: false でも、座標・等号のあるラベルと aspect equal の図は目盛りを残す。「25℃」だけなら戻さない', () => {
    const base = { kind: 'plot', xRange: [0, 10], yRange: [0, 10], ticks: false }
    expect(renderPlotSvg(fig({ ...base, points: [{ x: 1, y: 1, label: '(1, 2)' }] }))).toContain('>5<')
    expect(renderPlotSvg(fig({ ...base, points: [{ x: 1, y: 1, label: '（１，２）' }] }))).toContain('>5<')
    expect(renderPlotSvg(fig({ ...base, points: [{ x: 1, y: 1, label: '(√3, 0)' }] }))).toContain('>5<')
    expect(renderPlotSvg(fig({ ...base, functions: [{ expr: 'x', label: 'y = 2x' }] }))).toContain('>5<')
    expect(renderPlotSvg(fig({ ...base, title: 'v ＝ 2 + 3t' }))).toContain('>5<')
    expect(renderPlotSvg(fig({ ...base, texts: [{ x: 1, y: 1, text: 'x = 1' }] }))).toContain('>5<')
    expect(renderPlotSvg(fig({ ...base, segments: [{ from: [0, 0], to: [1, 1], label: 'v=3' }] }))).toContain('>5<')
    expect(renderPlotSvg(fig({ ...base, arcs: [{ center: [0, 0], r: 1, from: 0, to: 30, label: 'θ=30°' }] }))).toContain('>5<')
    expect(renderPlotSvg(fig({ ...base, aspect: 'equal' }))).toContain('>5<')
    const off = renderPlotSvg(
      fig({ ...base, title: '25℃の蒸気圧', points: [{ x: 1, y: 1, label: '25℃' }, { x: 2, y: 2, label: '平衡' }], texts: [{ x: 2, y: 2, text: '気体' }], functions: [{ expr: 'x', label: '蒸気圧曲線' }] }),
    )
    expect(off).not.toContain('>5<')
  })

  it('ticks を省くと従来どおり描く（同じ SVG）', () => {
    const base = { kind: 'plot', xRange: [-3, 3], yRange: [-2, 5], functions: [{ expr: 'x^2' }] }
    expect(renderPlotSvg(fig({ ...base, ticks: true }))).toBe(renderPlotSvg(fig(base)))
  })

  it('右端の点のラベルは左側に置き直す（図の外に切れない）', () => {
    const svg = renderPlotSvg(fig({ kind: 'plot', xRange: [60, 110], yRange: [0, 3], points: [{ x: 108, y: 1.5, label: '外れ値 106' }] }))
    expect(svg).toMatch(/text-anchor="end" fill="#222222">外れ値 106</)
  })

  it('長い軸の名前は右寄せで、図の右端からはみ出さない', () => {
    const svg = renderPlotSvg(fig({ kind: 'plot', xLabel: '温度 t［℃］', xRange: [0, 100], yRange: [0, 1] }))
    expect(svg).toMatch(/text-anchor="end" fill="#222222">温度 t［℃］</)
  })

  it('近い点のラベルは重ならないよう上下にずらす', () => {
    const svg = renderPlotSvg(fig({ kind: 'plot', xRange: [100, 110], yRange: [0, 2], points: [{ x: 105, y: 1, label: '105' }, { x: 105.3, y: 1, label: '106' }] }))
    const ys = [...svg.matchAll(/y="([\d.]+)" font-size="17"[^>]*fill="#222222">(105|106)</g)].map((m) => Number(m[1]))
    expect(ys).toHaveLength(2)
    expect(ys[0]).not.toBe(ys[1])
  })

  it('制御文字・XML に入れられない文字は落とす', () => {
    const svg = renderPlotSvg(fig({ kind: 'plot', xRange: [0, 1], yRange: [0, 1], texts: [{ x: 0.5, y: 0.5, text: 'a\u0000b\u0007c\uffffd\ud800e' }] }))
    expect(svg).toContain('>abcde<')
  })

  it('XML に入れられない文字を含むラベルでも PNG にできる', async () => {
    const svg = renderPlotSvg(fig({ kind: 'plot', xRange: [0, 1], yRange: [0, 1], title: 'x\uffff\ufffey' }))
    await expect(renderSvgToPng(svg)).resolves.toBeInstanceOf(Buffer)
  })
})

describe('plotFigureSchema', () => {
  it('空のラベル・題・軸の名前は「無し」として通す（それだけで図を捨てない）', () => {
    const r = plotFigureSchema.safeParse({
      kind: 'plot', title: '', xLabel: ' ', xRange: [0, 1], yRange: [0, 1],
      points: [{ x: 0.5, y: 0.5, label: '' }], segments: [{ from: [0, 0], to: [1, 1], label: '  ' }],
    })
    expect(r.success).toBe(true)
    if (r.success) {
      expect(r.data.title).toBeUndefined()
      expect(r.data.points?.[0].label).toBeUndefined()
    }
  })

  it('ticks は真偽値だけ通し、省略もできる', () => {
    expect(plotFigureSchema.safeParse({ kind: 'plot', xRange: [0, 1], yRange: [0, 1] }).success).toBe(true)
    expect(plotFigureSchema.safeParse({ kind: 'plot', xRange: [0, 1], yRange: [0, 1], ticks: false }).success).toBe(true)
    expect(plotFigureSchema.safeParse({ kind: 'plot', xRange: [0, 1], yRange: [0, 1], ticks: 'no' }).success).toBe(false)
  })

  it('範囲が逆・曲線が多すぎるものは通さない', () => {
    expect(plotFigureSchema.safeParse({ kind: 'plot', xRange: [1, 0], yRange: [0, 1] }).success).toBe(false)
    const many = Array.from({ length: 9 }, () => ({ expr: 'x' }))
    expect(plotFigureSchema.safeParse({ kind: 'plot', xRange: [0, 1], yRange: [0, 1], functions: many }).success).toBe(false)
  })
})

/** SVG の本体の文字（白い縁取りでない方）の箱を、x・y・text-anchor・font-size から計算する */
function textBoxes(svg: string): Array<{ text: string; x1: number; x2: number; y1: number; y2: number }> {
  const out: Array<{ text: string; x1: number; x2: number; y1: number; y2: number }> = []
  for (const m of svg.matchAll(/<text x="([-\d.]+)" y="([-\d.]+)" font-size="(\d+)" text-anchor="(\w+)" fill="(#\w+)"[^>]*>([^<]*)<\/text>/g)) {
    if (m[5] === '#ffffff') continue
    const [x, y, size, anchor, text] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4], m[6]]
    let w = 0
    for (const ch of text) w += /[\u0000-ÿ]/.test(ch) ? 0.6 : 1
    w *= size
    const l = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x
    out.push({ text, x1: l, x2: l + w, y1: y - size, y2: y + 3 })
  }
  return out
}
const hit = (a: { x1: number; x2: number; y1: number; y2: number }, b: { x1: number; x2: number; y1: number; y2: number }) =>
  a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2

describe('文字どうしの重なり', () => {
  it('曲線の名前と点のラベルが重ならない（5π/6 と sin＝1/2）', () => {
    const svg = renderPlotSvg(
      fig({
        kind: 'plot', xRange: [-0.5, 7], yRange: [-1.3, 1.3], xTicks: 'pi',
        functions: [{ expr: '0.5', domain: [0, Math.PI], dashed: true, label: 'sin＝1/2' }],
        points: [{ x: 2.618, y: 0.5, label: '5π/6' }],
      }),
    )
    const boxes = textBoxes(svg)
    const a = boxes.find((b) => b.text === 'sin＝1/2')!
    const b = boxes.find((b) => b.text === '5π/6')!
    expect(hit(a, b)).toBe(false)
  })

  it('角の弧のラベルが軸の目盛りの数字と重ならない（α＝13π/12 と 0.6）', () => {
    const svg = renderPlotSvg(
      fig({
        kind: 'plot', xRange: [-1.3, 1.3], yRange: [-1.3, 1.3], aspect: 'equal',
        arcs: [{ center: [0, 0], r: 0.42, from: 0, to: 195, label: 'α＝13π/12' }],
      }),
    )
    const boxes = textBoxes(svg)
    const arc = boxes.find((b) => b.text === 'α＝13π/12')!
    for (const o of boxes) if (o !== arc) expect(hit(arc, o), o.text).toBe(false)
  })

  it('重なりをよけて動かした文字も、図の枠の外には出さない', () => {
    const svg = renderPlotSvg(
      fig({
        kind: 'plot', xRange: [0, 1], yRange: [0, 1],
        functions: [{ expr: 'x', label: 'aaaa' }, { expr: 'x', label: 'bbbb' }, { expr: 'x', label: 'cccc' }],
      }),
    )
    const h = Number(svg.match(/<svg [^>]*height="(\d+)"/)![1])
    for (const b of textBoxes(svg)) {
      expect(b.y1, b.text).toBeGreaterThanOrEqual(0)
      expect(b.y2, b.text).toBeLessThanOrEqual(h)
      expect(b.x1, b.text).toBeGreaterThanOrEqual(0)
      expect(b.x2, b.text).toBeLessThanOrEqual(800)
    }
  })
})

describe('renderSvgToPng', () => {
  it('日本語を含む図が PNG になる', async () => {
    const svg = renderPlotSvg(fig({ kind: 'plot', title: '重解の図', xRange: [-1, 3], yRange: [-1, 4], functions: [{ expr: '(x-1)^2' }] }))
    const png = await renderSvgToPng(svg)
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    expect(png.length).toBeGreaterThan(5_000)
  })
})
