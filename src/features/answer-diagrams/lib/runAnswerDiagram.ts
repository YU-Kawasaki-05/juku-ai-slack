/** @file
 * 機能: 答えを送ったあとに、図を作って同じスレッドへ送る（ジョブから呼ぶ入口）
 * 入力: Supabase クライアント, RunAnswerDiagramInput（送った答え・その保存行・生徒の写真・締め切りなど）
 * 出力: なし
 * 例外: 投げない（図の失敗で、送り済みの答え・ジョブの状態を壊さない。失敗は ai_error_logs に残す）
 * 依存: createDiagram, diagramBudget, config, Slack（uploadImageToThread・removeReaction）, usage-logs, slack-messages
 * 副作用: LLM 呼び出し（利用を ai_usage_logs に `<質問ts>-diagram-<役>-<回>` で記録）・Slack への画像投稿・答えの保存行の先頭に図の注記
 * セキュリティ: 添える一言は AI の出力なので escapeSlackText を通す。person_id は payload（binding 由来）のものだけを使う
 */
import type { ServerDb } from '@shared/types/db'
import { env } from '@shared/lib/env'
import { THINKING_REACTION, findModelPrice } from '@shared/lib/constants'
import { removeReaction, uploadImageToThread } from '@shared/lib/slack/client'
import { escapeSlackText } from '@shared/lib/slack/escapeSlackText'
import { logUsage } from '@features/usage-logs'
import { logError } from '@features/error-logs'
import { saveMessage } from '@features/slack-messages'
import { calculateCost, getLlmClient, type LlmClient, type LlmMessage } from '@features/ai-answer'
import { createDiagram, looksLikeDiagramRequest, type DiagramOutcome } from './createDiagram'
import { countThreadDiagramDraws, getMonthDiagramSpendUsd } from './diagramBudget'
import { readDiagramConfig, type DiagramConfig } from './config'

/** 1スレッドで描く役を呼ぶ回数の上限（1人が月の予算を使い切らないように） */
export const DIAGRAM_MAX_DRAWS_PER_THREAD = 4
/** 投稿に残す時間。これを切ったら投稿しない */
const POST_RESERVE_MS = 30_000
/** Slack のファイルのタイトル。一言（caption）と同じ文にしない（同じ文が2回並ぶため・12/25 のテスト用チャンネルで確認） */
export const DIAGRAM_FILE_TITLE = 'marubo の図'
export const DIAGRAM_NOTE = '（図はイメージです。数字や式が違ったら、本文のほうを優先してね）'

export interface RunAnswerDiagramInput {
  teamId: string
  channelId: string
  threadTs: string
  /** 生徒の質問の ts（利用の記録のキー） */
  messageTs: string
  personId: string
  question: string
  /** LLM が返した答えの本文（注記を足す前のもの） */
  answer: string
  answerTruncated: boolean
  /** slack_messages に保存した答えの本文と、その行の message_ts */
  storedAnswerText: string
  answerMessageTs: string
  /** 回答に使った生徒の写真（data URL） */
  imageDataUrls: string[]
  history: LlmMessage[]
  /** この時刻（ms）までに終える */
  deadline: number
}

export interface RunAnswerDiagramDeps {
  config?: DiagramConfig
  llm?: LlmClient
  now?: () => number
  upload?: typeof uploadImageToThread
  removeThinking?: typeof removeReaction
  create?: typeof createDiagram
}

function describeError(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause
    return `${err.name}: ${err.message}${cause ? ` (${String(cause).slice(0, 300)})` : ''}`
  }
  return String(err).slice(0, 300)
}

async function logCalls(db: ServerDb, input: RunAnswerDiagramInput, outcome: DiagramOutcome): Promise<void> {
  for (const c of outcome.calls) {
    await logUsage(db, {
      personId: input.personId,
      channelId: input.channelId,
      threadTs: input.threadTs,
      messageTs: `${input.messageTs}-diagram-${c.step}-${c.attempt}`,
      model: c.model,
      usage: c.usage,
      estimatedCost: calculateCost(c.model, c.usage),
      hasImage: c.hasStudentImage,
      latencyMs: c.latencyMs,
    })
  }
}

export async function runAnswerDiagram(
  db: ServerDb,
  input: RunAnswerDiagramInput,
  deps: RunAnswerDiagramDeps = {},
): Promise<void> {
  const now = deps.now ?? Date.now
  try {
    const config = deps.config ?? readDiagramConfig(env)
    if (!config.enabled) return
    if (config.channelIds && !config.channelIds.includes(input.channelId)) return
    if (config.mode === 'request' && !looksLikeDiagramRequest(input.question)) return
    // 途中で切れた答えには図を添えない（切れた内容に合わせて描くと誤りになる）
    if (input.answerTruncated || !input.answer.trim()) return

    const { decideModel, drawModel } = config
    if (!decideModel || !drawModel || !findModelPrice(decideModel) || !findModelPrice(drawModel)) {
      // モデルが無い・単価が未登録だと、上限が効かない（費用が 0 で数えられる）ので描かない
      await logError(db, {
        code: 'DIAGRAM_CONFIG_INVALID',
        severity: 'warning',
        channelId: input.channelId,
        internalMessage: `図解のモデルの設定が不足または単価が未登録のため描かない（decide=${decideModel ?? 'なし'} draw=${drawModel ?? 'なし'}）。対処: LLM_MODEL_DIAGRAM か LLM_MODEL_COMPLEX に、constants.ts の MODEL_PRICING に載っているモデルを設定する`,
        dedupeWhileUnresolved: true,
      })
      return
    }

    const [spent, draws] = await Promise.all([
      getMonthDiagramSpendUsd(db, now()),
      countThreadDiagramDraws(db, input.channelId, input.threadTs),
    ])
    if (spent === null || spent >= config.budgetUsd) {
      if (spent !== null) {
        await logError(db, {
          code: 'DIAGRAM_BUDGET_EXCEEDED',
          severity: 'info',
          internalMessage: `今月の図解の推定費用 $${spent === Number.POSITIVE_INFINITY ? '1000行以上' : spent.toFixed(4)} が上限 $${config.budgetUsd} に達したため、今月は描かない`,
          dedupeWhileUnresolved: true,
        })
      }
      return
    }
    if (draws === null || draws >= DIAGRAM_MAX_DRAWS_PER_THREAD) return

    // 答えはもう送ってある。図を考えている間、🤔 が残って「まだ考え中」に見えないよう先に外す
    await (deps.removeThinking ?? removeReaction)({ channel: input.channelId, timestamp: input.messageTs, name: THINKING_REACTION })

    const outcome = await (deps.create ?? createDiagram)(
      deps.llm ?? getLlmClient(),
      {
        question: input.question,
        answer: input.answer,
        history: input.history,
        imageDataUrls: input.imageDataUrls,
        requested: looksLikeDiagramRequest(input.question),
      },
      { decide: decideModel, draw: drawModel },
      { deadline: input.deadline, now },
    )
    await logCalls(db, input, outcome)

    if (outcome.status === 'failed') {
      await logError(db, {
        code: 'DIAGRAM_FAILED',
        severity: 'warning',
        personId: input.personId,
        channelId: input.channelId,
        threadTs: input.threadTs,
        messageTs: input.messageTs,
        internalMessage: `図の作成に失敗（答えは送信済み）: ${describeError(outcome.error)}`,
        rawError: outcome.error,
      })
      return
    }
    if (outcome.status === 'rejected') {
      // 精度を後で測るために残す（生徒には何も送らない）
      const mismatch = outcome.reason === 'answer_mismatch'
      await logError(db, {
        code: mismatch ? 'DIAGRAM_ANSWER_MISMATCH' : 'DIAGRAM_REJECTED',
        severity: mismatch ? 'warning' : 'info',
        personId: input.personId,
        channelId: input.channelId,
        threadTs: input.threadTs,
        messageTs: input.messageTs,
        internalMessage: mismatch
          ? `答えの数字が問題と合わない可能性（図は送らなかった）: ${outcome.problems.join(' / ').slice(0, 500)}`
          : `図を送らなかった（${outcome.reason}）: ${outcome.problems.join(' / ').slice(0, 500)}`,
      })
      return
    }
    if (outcome.status === 'skipped') return

    if (input.deadline - now() < POST_RESERVE_MS) return
    await (deps.upload ?? uploadImageToThread)({
      channel: input.channelId,
      threadTs: input.threadTs,
      png: outcome.png,
      filename: 'marubo-diagram.png',
      // 一言（caption）は initialComment に出すので、タイトルに同じ文を入れると Slack で2回並ぶ。タイトルは固定の短い語にする
      title: DIAGRAM_FILE_TITLE,
      altText: outcome.spec.altText,
      initialComment: `${escapeSlackText(outcome.spec.caption)}\n${DIAGRAM_NOTE}`,
    })

    // 次の会話で「さっきの図」が分かるよう、答えの保存行の先頭に図の注記を足す。
    // 末尾に足すと「答えが問いで終わる」性質（direct モードの判定・評価役の入力）が崩れるので先頭に置く
    try {
      await saveMessage(db, {
        teamId: input.teamId,
        channelId: input.channelId,
        threadTs: input.threadTs,
        messageTs: input.answerMessageTs,
        personId: input.personId,
        role: 'assistant',
        text: `［図も送った: ${outcome.spec.altText}］\n${input.storedAnswerText}`,
      })
    } catch (e) {
      console.error('[runAnswerDiagram] failed to annotate the answer row:', e)
    }
  } catch (err) {
    try {
      const missingScope = describeError(err).includes('missing_scope')
      await logError(db, {
        code: 'DIAGRAM_FAILED',
        severity: 'warning',
        personId: input.personId,
        channelId: input.channelId,
        threadTs: input.threadTs,
        messageTs: input.messageTs,
        internalMessage:
          `図の送信に失敗（答えは送信済み）: ${describeError(err)}` +
          (missingScope ? '。対処: Slack アプリに files:write の権限を足して入れ直す' : ''),
        rawError: err,
        // 権限不足は直すまで毎回起きるので、未解決の1行にまとめる
        dedupeWhileUnresolved: missingScope,
      })
    } catch (logErr) {
      console.error('[runAnswerDiagram] failed to log diagram failure', logErr)
    }
  }
}
