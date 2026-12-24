/** @file
 * 機能: 図解の設定（環境変数）を読む。どんな値でも例外を投げない
 * 入力: 環境変数の値（文字列か undefined）
 * 出力: DiagramConfig
 * 方針: 既定は「切」。DIAGRAMS_ENABLED が 'true' のときだけ動く（'1' や 'yes' では動かない＝書き間違いで勝手に入らない）
 */

export const DEFAULT_DIAGRAM_MONTHLY_BUDGET_USD = 10

export interface DiagramEnv {
  DIAGRAMS_ENABLED?: string
  DIAGRAMS_CHANNEL_IDS?: string
  DIAGRAM_MONTHLY_BUDGET_USD?: string
  DIAGRAM_MODE?: string
  LLM_MODEL_DIAGRAM?: string
  LLM_MODEL_COMPLEX?: string
  LLM_MODEL_DEFAULT?: string
}

export interface DiagramConfig {
  enabled: boolean
  /** null は全チャンネル。配列ならそのチャンネルだけ */
  channelIds: string[] | null
  budgetUsd: number
  /** 'auto' は必要なときに自動で描く。'request' は生徒が図を頼んだときだけ描く */
  mode: 'auto' | 'request'
  /** 判断役（安いモデル・文字だけ） */
  decideModel: string | null
  /** 描く役と確かめ役（画像を読むので Vision のモデル）。無ければ描かない */
  drawModel: string | null
}

export function readDiagramConfig(e: DiagramEnv): DiagramConfig {
  const ids = (e.DIAGRAMS_CHANNEL_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const budget = Number.parseFloat(e.DIAGRAM_MONTHLY_BUDGET_USD ?? '')
  const pick = (v: string | undefined) => (v && v.trim() ? v.trim() : null)
  return {
    enabled: (e.DIAGRAMS_ENABLED ?? '').trim() === 'true',
    channelIds: ids.length > 0 ? ids : null,
    mode: (e.DIAGRAM_MODE ?? '').trim() === 'request' ? 'request' : 'auto',
    budgetUsd: Number.isFinite(budget) && budget >= 0 ? budget : DEFAULT_DIAGRAM_MONTHLY_BUDGET_USD,
    decideModel: pick(e.LLM_MODEL_DEFAULT),
    drawModel: pick(e.LLM_MODEL_DIAGRAM) ?? pick(e.LLM_MODEL_COMPLEX),
  }
}
