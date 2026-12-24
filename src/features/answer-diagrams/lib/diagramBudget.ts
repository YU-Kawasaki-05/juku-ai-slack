/** @file
 * 機能: 図解の費用の上限と回数の上限を ai_usage_logs から数える
 * 入力: Supabase クライアント, 現在時刻 / チャンネルとスレッド
 * 出力: 今月（JST）の図の分の推定費用（USD）・スレッドで描いた回数。読めなければ null
 * 依存: ai_usage_logs（message_ts の接尾辞 `-diagram-` で図の行を見分ける。logUsage の命名規約）
 * 方針: 読めない・数え切れないときは「超えた」側に倒す（呼び出し側で描かない）
 */
import type { ServerDb } from '@shared/types/db'
import { jstMonthStartIso } from '@features/usage-logs'

/** PostgREST が1回で返す行数の上限。この大きさで頁を分けて全部読む */
const PAGE = 1000
/** 読む頁の上限（2万行）。これを超えたら数え切れないので「超えた」とみなす */
const MAX_PAGES = 20

export const DIAGRAM_USAGE_PATTERN = '%-diagram-%'

export async function getMonthDiagramSpendUsd(db: ServerDb, nowMs: number = Date.now()): Promise<number | null> {
  const since = jstMonthStartIso(new Date(nowMs))
  let sum = 0
  // 図が「入」だと答えのたびに判断の行が1行増えるので、1頁（1000行）では月の途中で足りなくなる。頁を分けて全部足す
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await db
      .from('ai_usage_logs')
      .select('estimated_cost')
      .like('message_ts', DIAGRAM_USAGE_PATTERN)
      .gte('created_at', since)
      .order('id', { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1)
    if (error || !data) return null
    sum += data.reduce((s, row) => s + Number(row.estimated_cost ?? 0), 0)
    if (data.length < PAGE) return sum
  }
  return Number.POSITIVE_INFINITY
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
