/** @file
 * 機能: データから箱ひげ図の数（五数要約と外れ値）を計算する。日本の高校数学 I の定義に合わせる
 * 入力: 有限の数の配列（2個以上）
 * 出力: BoxplotStats（min・q1・median・q3・max は、ひげの端と箱の位置）
 * 例外: 空・非有限の数を含むときは Error（スキーマで先に弾く前提）
 * 方針: 四分位数は中央値で前半・後半に分け（奇数個なら中央値を除く）それぞれの中央値。
 *   外れ値は Q1 − 1.5×IQR 以下、または Q3 + 1.5×IQR 以上（境界を含む）。ひげの端は外れ値を除いた最小・最大
 */

export interface BoxplotStats {
  min: number
  q1: number
  median: number
  q3: number
  max: number
  outliers: number[]
  lowerFence: number
  upperFence: number
}

function medianOf(sorted: number[]): number {
  const m = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2
}

export function computeBoxplot(data: number[]): BoxplotStats {
  if (data.length === 0 || data.some((v) => !Number.isFinite(v))) throw new Error('箱ひげ図のデータは有限の数が1個以上必要')
  const sorted = [...data].sort((a, b) => a - b)
  const half = sorted.length >> 1
  const lower = sorted.slice(0, half)
  const upper = sorted.slice(sorted.length - half)
  const median = medianOf(sorted)
  // 1個だけのときは前半・後半が空なので、四分位数も中央値に置く
  const q1 = lower.length > 0 ? medianOf(lower) : median
  const q3 = upper.length > 0 ? medianOf(upper) : median
  const iqr = q3 - q1
  const lowerFence = q1 - 1.5 * iqr
  const upperFence = q3 + 1.5 * iqr
  const isOutlier = (v: number) => v <= lowerFence || v >= upperFence
  const outliers = sorted.filter(isOutlier)
  const inside = sorted.filter((v) => !isOutlier(v))
  // 四分位範囲が 0 だと全部が境界上の外れ値になりうる。そのときはひげを中央値の位置に置く
  const min = inside.length > 0 ? inside[0] : median
  const max = inside.length > 0 ? inside[inside.length - 1] : median
  return { min, q1, median, q3, max, outliers, lowerFence, upperFence }
}
