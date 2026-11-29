/** @file
 * 機能: 生徒の質問に答えられなかった（ジョブが最終的に失敗した）ことを Slack #alerts に知らせる（DEC-26）
 * 入力: Supabase クライアント（Service Role）, エラーコード, 基準時刻
 * 出力: NotifyAnswerFailureResult（通知したか・しなかった理由）
 * 例外: 投げない。通知はジョブ処理を妨げない（照会・投稿の失敗は console のみ）
 * 依存: ai_error_logs（間引きの照会）, Slack client, env.SLACK_ALERTS_CHANNEL_ID
 * 副作用: #alerts への投稿
 * セキュリティ: 本文に生徒名・質問・チャンネル・プロバイダの生のエラー文は載せない
 *   （生のエラー文には組織 ID などが入りうる。詳細は管理画面のエラー一覧で見る）
 * @implements DEC-26
 *
 * 間引き: 同じコードで「通知済み」の印つきのエラーログが直近 FAILURE_ALERT_QUIET_MIN 分にあれば送らない。
 *   印は呼び出し側（processJob）が、通知できたときだけ internal_message の先頭に付ける。
 *   印で数えるのは、他の経路が同じコードを書いても抑止されないようにするためと、
 *   投稿に失敗したのに以後の通知が止まらないようにするため。
 *   同時に失敗したジョブが同時に「通知済みなし」と見て重複して送ることはありうる（生徒十数人の規模では許容）。
 */
import type { ServerDb } from '@shared/types/db'
import { env } from '@shared/lib/env'
import { postMessage } from '@shared/lib/slack/client'

/** 通知する失敗のコード。生徒側の事情（長すぎる質問・回数制限）や意図した停止（AI_PAUSED）は含めない */
export const ALERTABLE_FAILURE_CODES = [
  'AI_QUOTA_EXCEEDED',
  'AI_RATE_LIMITED',
  'AI_TIMEOUT',
  'AI_RESPONSE_FAILED',
  'UNKNOWN_ERROR',
] as const

export type AlertableFailureCode = (typeof ALERTABLE_FAILURE_CODES)[number]

/** 同じコードの通知を繰り返さない時間（分） */
export const FAILURE_ALERT_QUIET_MIN = 60

/** 通知できた失敗のエラーログの internal_message に付ける印（間引きの照会はこの印で数える） */
export const FAILURE_ALERTED_MARK = '[#alerts 通知済み] '

export type NotifySkipReason = 'not_alertable' | 'no_channel' | 'throttled' | 'post_failed'

export interface NotifyAnswerFailureResult {
  notified: boolean
  reason?: NotifySkipReason
}

export function isAlertableFailure(code: string): code is AlertableFailureCode {
  return (ALERTABLE_FAILURE_CODES as readonly string[]).includes(code)
}

interface FailureGuide {
  /** 見出しに入れる原因の名前 */
  title: string
  /** 何が起きていそうか */
  diagnosis: string
  /** 運用者がまずやること */
  action: string
}

const GUIDES: Record<AlertableFailureCode, FailureGuide> = {
  AI_QUOTA_EXCEEDED: {
    title: 'AI の残高切れ・利用上限',
    diagnosis:
      'AI の利用料の残高が尽きたか、月の上限に達した可能性が高いです。足すまで、すべての質問に答えられません。',
    action:
      'AI の管理画面（OpenAI なら platform.openai.com の Billing）で、残高と月の上限（Usage limits）を確かめて足してください。足せば次の質問から自動で直ります。',
  },
  AI_RATE_LIMITED: {
    title: 'AI 側の混雑（回数の制限）',
    diagnosis: '短い時間に呼び出しが集中したか、AI 側が混んでいます。多くは数分で自然に直ります。',
    action: '続くようなら、AI の管理画面で回数の上限（Rate limits）を確かめてください。',
  },
  AI_TIMEOUT: {
    title: 'AI の応答の時間切れ',
    diagnosis: 'AI の応答が時間内に返りませんでした。AI 側の一時的な遅れのことが多いです。',
    action: '続くようなら、AI 側の障害情報（OpenAI なら status.openai.com）を確かめてください。',
  },
  AI_RESPONSE_FAILED: {
    title: 'AI の呼び出しの失敗',
    diagnosis: 'AI の鍵（API キー）やモデル名の設定の不備か、AI 側の障害の可能性があります。',
    action:
      '管理画面の「エラー」で詳細を確かめてください。鍵を差し替えた直後なら、Vercel の環境変数を確かめてください。',
  },
  UNKNOWN_ERROR: {
    title: '想定外のエラー',
    diagnosis: 'プログラムの不具合か、データベースの一時的な障害の可能性があります。',
    action: '管理画面の「エラー」で詳細を確かめ、開発の担当に知らせてください。',
  },
}

const jstFormatter = new Intl.DateTimeFormat('ja-JP', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Tokyo',
})

/** #alerts の本文。運用者が Slack だけを見て「何が起きて・まず何をするか」を決められるようにする */
export function buildAnswerFailureAlertText(code: AlertableFailureCode, at: Date): string {
  const guide = GUIDES[code]
  return [
    `:rotating_light: マルボが生徒の質問に答えられませんでした（${guide.title}）`,
    `見立て: ${guide.diagnosis}`,
    `対処: ${guide.action}`,
    `時刻: ${jstFormatter.format(at)}`,
    `エラーコード: ${code}`,
    `生徒には「時間を置いてもう一度送ってね」の定型文を返しています。同じ原因の失敗は、この通知から${FAILURE_ALERT_QUIET_MIN}分は繰り返し知らせません。詳しくは管理画面の「エラー」で見られます。`,
  ].join('\n')
}

/** 直近に同じコードで通知済みか。照会に失敗したら false（知らせ損ねるより重複を許す） */
async function wasRecentlyAlerted(db: ServerDb, code: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - FAILURE_ALERT_QUIET_MIN * 60_000).toISOString()
  try {
    const { data, error } = await db
      .from('ai_error_logs')
      .select('id')
      .eq('error_code', code)
      .gt('created_at', since)
      .like('internal_message', `${FAILURE_ALERTED_MARK}%`)
      .limit(1)
      .maybeSingle()
    if (error) {
      console.warn('[failureAlerts] throttle query failed:', (error as { message?: string }).message)
      return false
    }
    return data !== null
  } catch (err) {
    console.warn('[failureAlerts] throttle query threw:', err instanceof Error ? err.message : String(err))
    return false
  }
}

/**
 * 回答の最終失敗を #alerts に知らせる。
 * 呼び出し側は、結果が notified=true のときだけエラーログの internal_message に FAILURE_ALERTED_MARK を付ける。
 */
export async function notifyAnswerFailure(
  db: ServerDb,
  params: { code: string; now?: Date },
): Promise<NotifyAnswerFailureResult> {
  const { code } = params
  if (!isAlertableFailure(code)) return { notified: false, reason: 'not_alertable' }

  const channel = env.SLACK_ALERTS_CHANNEL_ID
  if (!channel) {
    console.warn('[failureAlerts] SLACK_ALERTS_CHANNEL_ID が未設定のため、回答の失敗を #alerts に知らせませんでした')
    return { notified: false, reason: 'no_channel' }
  }

  const now = params.now ?? new Date()
  if (await wasRecentlyAlerted(db, code, now)) return { notified: false, reason: 'throttled' }

  try {
    await postMessage({ channel, text: buildAnswerFailureAlertText(code, now) })
    return { notified: true }
  } catch (err) {
    console.error('[failureAlerts] failed to notify #alerts:', err instanceof Error ? err.message : String(err))
    return { notified: false, reason: 'post_failed' }
  }
}
