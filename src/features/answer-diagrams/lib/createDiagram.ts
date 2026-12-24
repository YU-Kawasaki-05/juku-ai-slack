/** @file
 * 機能: 答えに添える図を作る（判断 → 描く → 描画 → 確かめる → だめなら指摘つきで1回だけ描き直す）
 * 入力: LlmClient, DiagramInput（質問・送った答え・直近の履歴・生徒の写真・図を頼んだかのヒント）, モデル, 締め切り
 * 出力: DiagramOutcome（created / skipped / rejected / failed）と、課金された呼び出しの一覧（calls）
 * 例外: 投げない（LLM の失敗も failed として返し、それまでの calls を失わない＝利用の記録に残せる）
 * 依存: prompts, renderPlot, renderPng, types
 * セキュリティ: 生徒の文と答えの文はタグで囲んでユーザーメッセージに入れる。AI の出力は zod と safeExpr で検査してから描く
 */
import type { LlmClient, LlmContentPart, LlmMessage, LlmUsage } from '@features/ai-answer'
import { diagramSpecSchema, type DiagramSpec } from '../types'
import { CHECK_SYSTEM, DECIDE_SYSTEM, DRAW_SYSTEM } from './prompts'
import { renderPlotSvg } from './renderPlot'
import { renderSvgToPng } from './renderPng'

export const DIAGRAM_MAX_TOKENS = { decide: 1_000, draw: 10_000, check: 3_000 } as const
const CALL_TIMEOUT_MAX_MS = 60_000
/** 1回の呼び出しに残す最低の時間。これより短ければ呼ばない */
const CALL_TIMEOUT_MIN_MS = 10_000
/** 投稿と記録のために残しておく時間 */
const RESERVE_MS = 30_000
/** 残りがこれを切ったら描き直さない */
const RETRY_MIN_REMAINING_MS = 90_000
const HISTORY_LIMIT = 6
const HISTORY_CHARS = 600

export interface DiagramInput {
  question: string
  answer: string
  history: LlmMessage[]
  imageDataUrls: string[]
  /** 生徒の文に「図」「グラフ」などがある（判断役へのヒントにだけ使う） */
  requested: boolean
}

export interface DiagramModels {
  decide: string
  draw: string
}

export interface DiagramCall {
  step: 'decide' | 'draw' | 'check'
  attempt: number
  model: string
  usage: LlmUsage
  /** 生徒の写真を渡したか（管理画面の「画像つき」の数に使う。確かめ役の PNG は数えない） */
  hasStudentImage: boolean
  latencyMs: number
}

export type DiagramOutcome =
  | { status: 'created'; png: Buffer; spec: DiagramSpec; calls: DiagramCall[] }
  | { status: 'skipped'; reason: string; calls: DiagramCall[] }
  /** 'answer_mismatch' は、確かめ役が「答えの数字が問題と合わない」と判定した（描き直さない） */
  | { status: 'rejected'; reason: 'deadline' | 'deadline_before_retry' | 'check_failed' | 'answer_mismatch'; problems: string[]; calls: DiagramCall[] }
  | { status: 'failed'; error: unknown; calls: DiagramCall[] }

export interface CreateDiagramOptions {
  /** この時刻（ms）までに投稿まで終える */
  deadline: number
  now?: () => number
  /** テスト用の差し替え口 */
  render?: (spec: DiagramSpec) => Promise<Buffer>
}

// 「意図が」「地図に」のような熟語を拾わないよう、直前が漢字の「図」は数えない
const REQUEST_WORDS = /(?<![\u4e00-\u9fff])図[でにをが]|グラフ|描いて|イラスト|(?<![\u4e00-\u9fff])絵[でに]/

/** 生徒の文に図を求める言葉があるか（ヒント。誤爆してもよいように判断役は飛ばさない） */
export function looksLikeDiagramRequest(question: string): boolean {
  return REQUEST_WORDS.test(question)
}

export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const body = fenced ? fenced[1] : text
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start === -1 || end === -1 || end < start) throw new Error('JSON が見つからない')
  return JSON.parse(body.slice(start, end + 1))
}

function historyText(history: LlmMessage[]): string {
  return history
    .slice(-HISTORY_LIMIT)
    .map((m) => {
      const text = typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '[画像]')).join(' ')
      return `${m.role === 'user' ? '生徒' : '先生役'}: ${text.slice(0, HISTORY_CHARS)}`
    })
    .join('\n')
}

function baseContext(input: DiagramInput): string {
  const hist = historyText(input.history)
  return [
    hist ? `【これまでの会話（古い順・抜粋）】\n<history>\n${hist}\n</history>` : '',
    `【生徒の質問】\n<question>\n${input.question || '（文なし。画像の問題について）'}\n</question>`,
    `【先生役がすでに送った答え】\n<answer>\n${input.answer}\n</answer>`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

export async function createDiagram(
  llm: LlmClient,
  input: DiagramInput,
  models: DiagramModels,
  opts: CreateDiagramOptions,
): Promise<DiagramOutcome> {
  const now = opts.now ?? Date.now
  const render = opts.render ?? (async (spec: DiagramSpec) => renderSvgToPng(renderPlotSvg(spec.figure)))
  const calls: DiagramCall[] = []

  const callTimeout = (): number | null => {
    const t = Math.min(CALL_TIMEOUT_MAX_MS, opts.deadline - now() - RESERVE_MS)
    return t >= CALL_TIMEOUT_MIN_MS ? t : null
  }

  const call = async (
    step: DiagramCall['step'],
    attempt: number,
    model: string,
    system: string,
    content: LlmContentPart[],
    maxTokens: number,
    hasStudentImage: boolean,
  ) => {
    const timeoutMs = callTimeout()
    if (timeoutMs === null) return null
    const startedAt = now()
    const result = await llm.generate({ system, messages: [{ role: 'user', content }], model, maxTokens, timeoutMs })
    calls.push({ step, attempt, model, usage: result.usage, hasStudentImage, latencyMs: now() - startedAt })
    return result
  }

  try {
    // 1. 判断（安いモデル・文字だけ）
    const decideText = `${baseContext(input)}\n\n【生徒が図や絵を頼んでいそうか（ヒント）】${input.requested ? 'はい' : 'いいえ'}\n\n指定の JSON だけを出力してください。`
    const decided = await call('decide', 1, models.decide, DECIDE_SYSTEM, [{ type: 'text', text: decideText }], DIAGRAM_MAX_TOKENS.decide, false)
    if (!decided) return { status: 'skipped', reason: 'deadline', calls }
    if (decided.truncated) return { status: 'skipped', reason: 'decide_truncated', calls }
    let what = ''
    try {
      const d = extractJson(decided.text) as { draw?: unknown; what?: unknown }
      if (d.draw !== true) return { status: 'skipped', reason: 'not_needed', calls }
      what = typeof d.what === 'string' ? d.what.slice(0, 300) : ''
    } catch {
      // JSON としては壊れていても、"draw": true とはっきり書いてあれば描く（中身は描く役に任せる）
      if (!/"draw"\s*:\s*true/.test(decided.text)) return { status: 'skipped', reason: 'decide_unparsable', calls }
    }

    // 2. 描く → 描画 → 確かめる（最大2回）
    const photos: LlmContentPart[] = input.imageDataUrls.map((dataUrl) => ({ type: 'image', dataUrl }))
    let feedback = ''
    let lastProblems: string[] = []
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (attempt === 2 && opts.deadline - now() < RETRY_MIN_REMAINING_MS) {
        return { status: 'rejected', reason: 'deadline_before_retry', problems: lastProblems, calls }
      }
      const drawText =
        `${baseContext(input)}\n\n【描く図の中身】\n${what || '答えの要点が一目で分かる図'}` +
        (feedback ? `\n\n【前の案への指摘（直すこと）】\n${feedback}` : '') +
        `\n\n指定の JSON だけを出力してください。`
      const drawn = await call(
        'draw',
        attempt,
        models.draw,
        DRAW_SYSTEM,
        [{ type: 'text', text: drawText }, ...photos],
        DIAGRAM_MAX_TOKENS.draw,
        photos.length > 0,
      )
      if (!drawn) return { status: 'rejected', reason: 'deadline', problems: lastProblems, calls }

      let spec: DiagramSpec
      let png: Buffer
      try {
        if (drawn.truncated) throw new Error('出力が途中で切れた。要素を減らし、短い JSON にする')
        spec = diagramSpecSchema.parse(extractJson(drawn.text))
        png = await render(spec)
      } catch (err) {
        lastProblems = [err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500)]
        feedback = `図の指定をそのまま描けなかった: ${lastProblems[0]}`
        continue
      }

      const checkText =
        `${baseContext(input)}\n\n【図の意図】${spec.altText}\n【添える一言】${spec.caption}\n\n` +
        `${photos.length > 0 ? '生徒の写真の問題と、' : ''}添付の最後の画像が描いた図です。送ってよいかを判定し、指定の JSON だけを出力してください。`
      const checked = await call(
        'check',
        attempt,
        models.draw,
        CHECK_SYSTEM,
        [{ type: 'text', text: checkText }, ...photos, { type: 'image', dataUrl: `data:image/png;base64,${png.toString('base64')}` }],
        DIAGRAM_MAX_TOKENS.check,
        photos.length > 0,
      )
      if (!checked) return { status: 'rejected', reason: 'deadline', problems: lastProblems, calls }
      try {
        if (checked.truncated) throw new Error('確かめ役の出力が切れた')
        const c = extractJson(checked.text) as { ok?: unknown; answerMismatch?: unknown; problems?: unknown }
        const problems = Array.isArray(c.problems) ? c.problems.map((p) => String(p).slice(0, 300)).slice(0, 5) : []
        // 答えの数字そのものが誤りの疑い。ok と同時に返ってきても送らない（描き直しても直らないので、すぐ止める）
        if (c.answerMismatch === true) {
          return { status: 'rejected', reason: 'answer_mismatch', problems: problems.length ? problems : ['答えの数字が問題と合わない'], calls }
        }
        if (c.ok === true) return { status: 'created', png, spec, calls }
        lastProblems = problems.length ? problems : ['理由なしで不合格']
      } catch (err) {
        lastProblems = [`確かめ役の答えを読めなかった: ${err instanceof Error ? err.message : String(err)}`]
      }
      feedback = lastProblems.join('\n')
    }
    return { status: 'rejected', reason: 'check_failed', problems: lastProblems, calls }
  } catch (error) {
    return { status: 'failed', error, calls }
  }
}
