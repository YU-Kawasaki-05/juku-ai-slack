/** @file
 * 機能: 図解の費用の上限と回数の上限を ai_usage_logs から数える
 * 入力: Supabase クライアント, 現在時刻 / チャンネルとスレッド
 * 出力: 今月（JST）の図の分の推定費用（USD）・スレッドで描いた回数。読めなければ null
 * 依存: ai_usage_logs（message_ts の接尾辞 `-diagram-` で図の行を見分ける。logUsage の命名規約）
 * 方針: 読めない・数え切れないときは「超えた」側に倒す（呼び出し側で描かない）
 */
import type { ServerDb } from '@shared/types/db'
import { jstMonthStartIso } from '@features/usage-logs'

/** PostgREST が1回で返す行数の上限。ちょうどこの数なら、まだ先があるとみなす */
const PAGE = 1000

export const DIAGRAM_USAGE_PATTERN = '%-diagram-%'

export async function getMonthDiagramSpendUsd(db: ServerDb, nowMs: number = Date.now()): Promise<number | null> {
  const { data, error } = await db
    .from('ai_usage_logs')
    .select('estimated_cost')
    .like('message_ts', DIAGRAM_USAGE_PATTERN)
    .gte('created_at', jstMonthStartIso(new Date(nowMs)))
    .range(0, PAGE - 1)
  if (error || !data) return null
  if (data.length >= PAGE) return Number.POSITIVE_INFINITY
  return data.reduce((sum, row) => sum + Number(row.estimated_cost ?? 0), 0)
}

/** このスレッドで描く役を呼んだ回数（1回目の描画の行の数） */
export async function countThreadDiagramDraws(db: ServerDb, channelId: string, threadTs: string): Promise<number | null> {
  const { count, error } = await db
    .from('ai_usage_logs')
    .select('id', { count: 'exact', head: true })
    .eq('slack_channel_id', channelId)
    .eq('thread_ts', threadTs)
    .like('message_ts', '%-diagram-draw-1')
  if (error || typeof count !== 'number') return null
  return count
}
