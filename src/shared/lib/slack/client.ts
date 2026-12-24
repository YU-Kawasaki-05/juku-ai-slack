/** @file
 * 機能: Slack Web API クライアント（chat.postMessage / reactions.add / reactions.remove）
 * 入力: 各メソッドの引数（channel, text, thread_ts, timestamp, name）
 * 出力: Slack API のパース済みレスポンス
 * 例外: postMessage は失敗時 SlackPostFailedError。reactions 系は結果を返すのみ（呼び出し側で握りつぶす）
 *   HTTP 層の失敗（タイムアウト・5xx・非 JSON 応答）も { ok:false, error } に正規化する
 * 依存: 環境変数 SLACK_BOT_TOKEN、fetch（10 秒タイムアウト）
 * 副作用: Slack へのメッセージ送信・リアクション付与
 * セキュリティ: Bot Token はサーバー環境変数のみ。クライアントに露出しない
 * @implements FR-05, FR-01, AC-01-06
 */
import { SlackPostFailedError } from '@shared/lib/errors/AppError'

const SLACK_API_BASE_DEFAULT = 'https://slack.com/api'

/** Web API 1 回あたりのタイムアウト（ミリ秒）。無限ハングで実行時間を食い潰さない */
const SLACK_API_TIMEOUT_MS = 10_000

/**
 * 受け入れテストのモックサーバーへ向けるための差し替え口。
 *
 * セキュリティ: 差し替え先はループバック（localhost / 127.0.0.1 / ::1）に限定する。
 * ここを任意ホストに向けられると `Authorization: Bearer <SLACK_BOT_TOKEN>` を
 * 外部へ送り出す経路になるため、env が汚染された場合の被害を封じ込める。
 */
function resolveSlackApiBase(): string {
  const override = process.env.SLACK_API_BASE_URL
  if (!override) return SLACK_API_BASE_DEFAULT
  let host: string
  try {
    host = new URL(override).hostname
  } catch {
    console.warn('[slack] SLACK_API_BASE_URL が URL として不正なため無視します')
    return SLACK_API_BASE_DEFAULT
  }
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]') {
    console.warn('[slack] SLACK_API_BASE_URL はループバック宛てのみ許可されます。無視します')
    return SLACK_API_BASE_DEFAULT
  }
  return override.replace(/\/$/, '')
}

interface SlackApiResponse {
  ok: boolean
  error?: string
  ts?: string
  [key: string]: unknown
}

function getBotToken(): string {
  const token = process.env.SLACK_BOT_TOKEN
  if (!token) {
    throw new SlackPostFailedError('SLACK_BOT_TOKEN is not set')
  }
  return token
}

/**
 * Slack Web API を呼ぶ。HTTP 層の失敗（タイムアウト・5xx・HTML 応答・JSON 破損）も
 * `{ ok: false, error }` に正規化して返す。呼び出し側は Slack API のエラーと同じ扱いでよい
 * （postMessage → SlackPostFailedError、reactions → サイレント無視）。
 */
async function callSlack(method: string, payload: Record<string, unknown>): Promise<SlackApiResponse> {
  return requestSlack(method, JSON.stringify(payload), 'application/json; charset=utf-8')
}

/** files.getUploadURLExternal / completeUploadExternal は form-urlencoded で送る */
async function callSlackForm(method: string, fields: Record<string, string>): Promise<SlackApiResponse> {
  return requestSlack(method, new URLSearchParams(fields).toString(), 'application/x-www-form-urlencoded')
}

async function requestSlack(method: string, body: string, requestContentType: string): Promise<SlackApiResponse> {
  let res: Response
  try {
    res = await fetch(`${resolveSlackApiBase()}/${method}`, {
      method: 'POST',
      headers: {
        'Content-Type': requestContentType,
        Authorization: `Bearer ${getBotToken()}`,
      },
      body,
      signal: AbortSignal.timeout(SLACK_API_TIMEOUT_MS),
    })
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    const timedOut = name === 'TimeoutError' || name === 'AbortError'
    return { ok: false, error: timedOut ? `http_timeout(${SLACK_API_TIMEOUT_MS}ms)` : 'http_request_failed' }
  }

  if (res.status === 429) {
    // 実リトライはジョブ側の責務。ここでは調査できるよう Retry-After を残す
    console.warn(`[slack] ${method} rate limited (429). retry-after=${res.headers.get('retry-after') ?? 'unknown'}`)
    return { ok: false, error: 'ratelimited' }
  }
  if (!res.ok) {
    return { ok: false, error: `http_${res.status}` }
  }
  // 障害時の Slack は 200 でも HTML を返すことがある。JSON でなければパースを試みない
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('application/json')) {
    return { ok: false, error: `unexpected_content_type(${contentType || 'none'})` }
  }
  try {
    return (await res.json()) as SlackApiResponse
  } catch {
    return { ok: false, error: 'invalid_json_response' }
  }
}

export interface PostMessageParams {
  channel: string
  text: string
  /** スレッド返信にする場合の親 ts */
  threadTs?: string
}

/** スレッドにメッセージを投稿する。失敗時は SlackPostFailedError を投げる */
export async function postMessage(params: PostMessageParams): Promise<{ ts: string }> {
  const body: Record<string, unknown> = { channel: params.channel, text: params.text }
  if (params.threadTs) body.thread_ts = params.threadTs

  const result = await callSlack('chat.postMessage', body)
  if (!result.ok) {
    throw new SlackPostFailedError(`chat.postMessage failed: ${result.error ?? 'unknown'}`)
  }
  return { ts: result.ts ?? '' }
}

export interface ReactionParams {
  channel: string
  /** リアクション対象メッセージの ts */
  timestamp: string
  /** リアクション名（コロンなし。例: thinking_face） */
  name: string
}

/** 想定内でノイズにしかならないリアクションエラー（状態がすでに目的どおり） */
const IGNORABLE_REACTION_ERRORS = new Set(['already_reacted', 'no_reaction'])

/**
 * リアクションの失敗はサイレント無視だが、missing_scope / invalid_auth のような
 * 構成ミスまで不可視になると原因追跡ができないためログには残す。
 */
function warnReactionFailure(method: string, result: SlackApiResponse): SlackApiResponse {
  const error = result.error ?? 'unknown'
  if (!result.ok && !IGNORABLE_REACTION_ERRORS.has(error)) {
    console.warn(`[slack] ${method} failed: ${error}`)
  }
  return result
}

/**
 * リアクションを付与する。失敗しても例外を投げず結果を返す（BR-01-06: サイレント無視）。
 * すでに付いている（already_reacted）等の API エラーも呼び出し側の処理を妨げない。
 */
export async function addReaction(params: ReactionParams): Promise<SlackApiResponse> {
  const result = await callSlack('reactions.add', {
    channel: params.channel,
    timestamp: params.timestamp,
    name: params.name,
  })
  return warnReactionFailure('reactions.add', result)
}

/** リアクションを削除する。失敗しても例外を投げず結果を返す（AI 回答後の 🤔 除去） */
export async function removeReaction(params: ReactionParams): Promise<SlackApiResponse> {
  const result = await callSlack('reactions.remove', {
    channel: params.channel,
    timestamp: params.timestamp,
    name: params.name,
  })
  return warnReactionFailure('reactions.remove', result)
}

/** 画像の本体を上げる POST のタイムアウト（ミリ秒）。API 呼び出しより大きいデータを送るので長め */
const SLACK_UPLOAD_TIMEOUT_MS = 20_000

/**
 * getUploadURLExternal が返した upload_url を、送ってよい宛先か確かめる。
 * PNG を送る先なので、https・ホストが files.slack.com と完全一致・認証情報やポートの無いものだけを許す。
 * 受け入れテストのモック（SLACK_API_BASE_URL がループバックに向いているとき）だけ、ループバックも許す。
 */
export function isAllowedUploadUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return false
  }
  if (url.username || url.password) return false
  if (url.protocol === 'https:' && url.hostname === 'files.slack.com' && url.port === '') return true
  const mocked = resolveSlackApiBase() !== SLACK_API_BASE_DEFAULT
  const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname)
  return mocked && loopback && (url.protocol === 'http:' || url.protocol === 'https:')
}

function describeSlackError(method: string, result: SlackApiResponse): string {
  const extra = result.error === 'missing_scope' ? ` needed=${String(result.needed ?? '?')} provided=${String(result.provided ?? '?')}` : ''
  return `${method} failed: ${result.error ?? 'unknown'}${extra}`
}

export interface UploadImageParams {
  channel: string
  /** 親メッセージ（スレッドの最初）の ts */
  threadTs: string
  png: Buffer
  filename: string
  title: string
  /** 画像の説明（読み上げ用）。1000 字まで */
  altText: string
  /** 画像と一緒にスレッドへ出す一言（escapeSlackText 済みのもの） */
  initialComment: string
}

/**
 * PNG をスレッドに投稿する（files.getUploadURLExternal → upload_url へ POST → files.completeUploadExternal）。
 * 失敗は SlackPostFailedError。complete は再試行しない（応答を失っても投稿済みのことがあり、二重投稿になるため）。
 * 必要な権限: files:write
 */
export async function uploadImageToThread(params: UploadImageParams): Promise<{ fileId: string }> {
  const altText = params.altText.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 1000)
  const got = await callSlackForm('files.getUploadURLExternal', {
    filename: params.filename,
    length: String(params.png.length),
    alt_txt: altText,
  })
  if (!got.ok) throw new SlackPostFailedError(describeSlackError('files.getUploadURLExternal', got))
  const uploadUrl = got.upload_url
  const fileId = typeof got.file_id === 'string' ? got.file_id : ''
  if (!isAllowedUploadUrl(uploadUrl) || !fileId) {
    throw new SlackPostFailedError('files.getUploadURLExternal returned an unexpected upload_url or file_id')
  }

  let res: Response
  try {
    res = await fetch(uploadUrl as string, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(params.png),
      redirect: 'error',
      signal: AbortSignal.timeout(SLACK_UPLOAD_TIMEOUT_MS),
    })
  } catch (err) {
    throw new SlackPostFailedError(`upload POST failed: ${err instanceof Error ? err.name : 'unknown'}`)
  }
  if (res.status !== 200) throw new SlackPostFailedError(`upload POST failed: http_${res.status}`)

  const done = await callSlackForm('files.completeUploadExternal', {
    files: JSON.stringify([{ id: fileId, title: params.title }]),
    channel_id: params.channel,
    thread_ts: params.threadTs,
    initial_comment: params.initialComment,
  })
  if (!done.ok) throw new SlackPostFailedError(describeSlackError('files.completeUploadExternal', done))
  return { fileId }
}
