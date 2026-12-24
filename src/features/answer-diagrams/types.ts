/** @file
 * 機能: AI が書く「図の指定」（DiagramSpec）の形と上限。zod で検証してから描く
 * 方針: AI に書かせるのは座標と数字と短いラベルだけ。SVG はすべて renderPlot が作る（AI の SVG は受け付けない）
 * 入力/出力: なし（型とスキーマのみ）
 * セキュリティ: AI の出力は信頼しない。数・文字数・要素数に上限を置き、式は safeExpr でさらに検査する
 */
import { z } from 'zod'

export const DIAGRAM_COLORS = ['black', 'blue', 'red', 'green', 'orange', 'gray'] as const
export type DiagramColor = (typeof DIAGRAM_COLORS)[number]

const MAX_LABEL = 80
const finite = z.number().finite()
const coord = finite.refine((v) => Math.abs(v) <= 1e6, '座標が大きすぎる')
const range = z
  .tuple([coord, coord])
  .refine(([a, b]) => a < b && b - a >= 1e-6, '範囲は小さい方から大きい方へ・幅は 1e-6 以上')
const label = z.string().trim().min(1).max(MAX_LABEL)
/** 任意のラベル。AI がよく出す空文字・空白だけは「無し」として扱う（それだけで図全体を捨てない） */
const optLabel = z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), label.optional())
const color = z.enum(DIAGRAM_COLORS)
const expr = z.string().trim().min(1).max(200)

const functionSchema = z.object({
  expr,
  domain: range.optional(),
  label: optLabel,
  color: color.optional(),
  dashed: z.boolean().optional(),
})

const parametricSchema = z.object({
  x: expr,
  y: expr,
  tRange: range,
  label: optLabel,
  color: color.optional(),
  dashed: z.boolean().optional(),
})

const pointSchema = z.object({
  x: coord,
  y: coord,
  label: optLabel,
  color: color.optional(),
  hollow: z.boolean().optional(),
})

const segmentSchema = z.object({
  from: z.tuple([coord, coord]),
  to: z.tuple([coord, coord]),
  label: optLabel,
  color: color.optional(),
  dashed: z.boolean().optional(),
  arrow: z.boolean().optional(),
})

const circleSchema = z.object({
  center: z.tuple([coord, coord]),
  r: coord.refine((v) => v > 0, '半径は正'),
  color: color.optional(),
  dashed: z.boolean().optional(),
  /** 薄く塗る（ベン図など） */
  fill: z.boolean().optional(),
})

const polygonSchema = z.object({
  points: z.array(z.tuple([coord, coord])).min(3).max(20),
  color: color.optional(),
  dashed: z.boolean().optional(),
  fill: z.boolean().optional(),
})

/** 角の印（中心のまわりの円弧）。角度は度・x 軸の正の向きから反時計回り */
const arcSchema = z.object({
  center: z.tuple([coord, coord]),
  r: coord.refine((v) => v > 0, '半径は正'),
  from: finite.refine((v) => Math.abs(v) <= 720, '角度は ±720 度まで'),
  to: finite.refine((v) => Math.abs(v) <= 720, '角度は ±720 度まで'),
  label: optLabel,
  color: color.optional(),
})

const textSchema = z.object({
  x: coord,
  y: coord,
  text: label,
  color: color.optional(),
})

export const plotFigureSchema = z
  .object({
    kind: z.literal('plot').optional(),
    title: optLabel,
    xRange: range,
    yRange: range,
    xLabel: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(20).optional()),
    yLabel: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), z.string().trim().max(20).optional()),
    aspect: z.enum(['auto', 'equal']).optional(),
    /** 'pi' は x 軸の目盛りを π/6・π/4・π/2 などの倍数で書く（三角関数のグラフ用） */
    xTicks: z.enum(['auto', 'pi']).optional(),
    functions: z.array(functionSchema).max(8).optional(),
    parametric: z.array(parametricSchema).max(8).optional(),
    points: z.array(pointSchema).max(30).optional(),
    segments: z.array(segmentSchema).max(30).optional(),
    circles: z.array(circleSchema).max(10).optional(),
    polygons: z.array(polygonSchema).max(10).optional(),
    arcs: z.array(arcSchema).max(10).optional(),
    texts: z.array(textSchema).max(30).optional(),
    /** false で軸・目盛り・原点を描かない（図形・力の図・樹形図など）。'x' は横の軸だけ（数直線・箱ひげ図） */
    axes: z.union([z.boolean(), z.literal('x')]).optional(),
    /** false で方眼を描かない */
    grid: z.boolean().optional(),
  })
  .refine(
    (f) => (f.functions?.length ?? 0) + (f.parametric?.length ?? 0) <= 8,
    '曲線は合わせて8本まで',
  )

export const diagramSpecSchema = z.object({
  caption: z.string().trim().min(1).max(MAX_LABEL),
  altText: z.string().trim().min(1).max(300),
  figure: plotFigureSchema,
})

export type PlotFigure = z.infer<typeof plotFigureSchema>
export type DiagramSpec = z.infer<typeof diagramSpecSchema>
