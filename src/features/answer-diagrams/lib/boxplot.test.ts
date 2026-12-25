/** @file
 * 検証: 箱ひげ図の計算（高校数学 I の定義: 中央値で前半・後半に分け、奇数個は中央値を除く／外れ値は境界を含む）
 */
import { describe, it, expect } from 'vitest'
import { computeBoxplot } from './boxplot'
import { plotFigureSchema } from '../types'

describe('computeBoxplot', () => {
  it('奇数個: 中央値を除いて前半・後半に分ける', () => {
    const r = computeBoxplot([7, 1, 3, 5, 9, 2, 8]) // 1 2 3 | 5 | 7 8 9
    expect([r.min, r.q1, r.median, r.q3, r.max]).toEqual([1, 2, 5, 8, 9])
    expect(r.outliers).toEqual([])
  })

  it('偶数個: 半分ずつに分ける', () => {
    const r = computeBoxplot([1, 2, 3, 4, 5, 6, 7, 8]) // 1 2 3 4 | 5 6 7 8
    expect([r.q1, r.median, r.q3]).toEqual([2.5, 4.5, 6.5])
  })

  it('外れ値を除いた最小・最大がひげの端になる', () => {
    const r = computeBoxplot([1, 2, 3, 4, 5, 6, 7, 8, 9, 30]) // q1=3 q3=8 IQR=5 → 上の境界 15.5
    expect(r.q1).toBe(3)
    expect(r.q3).toBe(8)
    expect(r.upperFence).toBe(15.5)
    expect(r.outliers).toEqual([30])
    expect(r.max).toBe(9)
    expect(r.min).toBe(1)
  })

  it('境界と等しい値は外れ値に含める', () => {
    // q1=2 q3=6 IQR=4 → 境界 -4 と 12。12 と -4 はちょうど境界
    const r = computeBoxplot([-4, 1, 2, 3, 4, 5, 6, 7, 12]) // 下: -4 1 2 3 / 上: 5 6 7 12 → q1=1.5, q3=6.5
    expect(r.q1).toBe(1.5)
    expect(r.q3).toBe(6.5)
    const r2 = computeBoxplot([-3, 1, 2, 3, 4, 5, 6, 7, 11]) // q1=1.5 q3=6.5 IQR=5 → 境界 -6 と 14
    expect(r2.outliers).toEqual([])
    const r3 = computeBoxplot([0, 2, 2, 3, 4, 5, 6, 6, 8]) // 下 0 2 2 3 → q1=2, 上 5 6 6 8 → q3=6, IQR=4 → 境界 -4, 12
    expect(r3.lowerFence).toBe(-4)
    const r4 = computeBoxplot([-4, 2, 2, 3, 4, 5, 6, 6, 12]) // q1=2 q3=6 境界ちょうど
    expect(r4.outliers).toEqual([-4, 12])
    expect([r4.min, r4.max]).toEqual([2, 6])
  })

  it('外れ値が無ければ、ひげの端は最小値と最大値', () => {
    const r = computeBoxplot([10, 12, 13, 15, 18, 20])
    expect(r.outliers).toEqual([])
    expect([r.min, r.max]).toEqual([10, 20])
  })

  it('空・非有限の数は例外', () => {
    expect(() => computeBoxplot([])).toThrow()
    expect(() => computeBoxplot([1, Number.NaN])).toThrow()
  })
})

describe('boxplots のスキーマ', () => {
  const base = { xRange: [0, 50], yRange: [0, 3], axes: 'x' }
  const parse = (boxplots: unknown) => plotFigureSchema.safeParse({ ...base, boxplots })
  const stats = { min: 1, q1: 2, median: 3, q3: 4, max: 5 }

  it('data だけ・stats だけは通る', () => {
    expect(parse([{ y: 1, data: [1, 2, 3] }]).success).toBe(true)
    expect(parse([{ y: 1, stats, outliers: [30] }]).success).toBe(true)
  })

  it('data と stats の両方・どちらも無いは不可', () => {
    expect(parse([{ y: 1, data: [1, 2, 3], stats }]).success).toBe(false)
    expect(parse([{ y: 1 }]).success).toBe(false)
  })

  it('stats の順序違反は不可', () => {
    expect(parse([{ y: 1, stats: { ...stats, q1: 4, q3: 2 } }]).success).toBe(false)
  })

  it('data は2〜500個の有限の数。outliers は stats のときだけ', () => {
    expect(parse([{ y: 1, data: [1] }]).success).toBe(false)
    expect(parse([{ y: 1, data: Array.from({ length: 501 }, (_, i) => i) }]).success).toBe(false)
    expect(parse([{ y: 1, data: [1, 2, 3], outliers: [9] }]).success).toBe(false)
  })

  it('箱は4個まで', () => {
    const one = { y: 1, data: [1, 2, 3] }
    expect(parse([one, one, one, one]).success).toBe(true)
    expect(parse([one, one, one, one, one]).success).toBe(false)
  })
})
