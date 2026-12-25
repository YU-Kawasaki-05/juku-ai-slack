/** @file
 * 検証: 回答の最終失敗の #alerts 通知（対象のコード・未設定・間引き・投稿失敗・本文に個人情報を載せない）
 * @verifies DEC-26
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const envMock = vi.hoisted(() => ({
  env: { SLACK_ALERTS_CHANNEL_ID: 'C_ALERTS' as string | undefined },
}))
vi.mock('@shared/lib/env', () => ({ env: envMock.env }))

const slackMocks = vi.hoisted(() => ({ postMessage: vi.fn() }))
vi.mock('@shared/lib/slack/client', () => ({ postMessage: slackMocks.postMessage }))

import {
  ALERTABLE_FAILURE_CODES,
  FAILURE_ALERT_QUIET_MIN,
  FAILURE_ALERTED_MARK,
  buildAnswerFailureAlertText,
  isAlertableFailure,
  notifyAnswerFailure,
} from './notifyAnswerFailure'
import { createMockDb } from '@/test/mocks/supabaseMock'

const NOW = new Date('2026-11-30T03:00:00.000Z') // 日本時間 12:00

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  envMock.env.SLACK_ALERTS_CHANNEL_ID = 'C_ALERTS'
  slackMocks.postMessage.mockResolvedValue({ ts: '1' })
})

describe('isAlertableFailure', () => {
  it.each(ALERTABLE_FAILURE_CODES)('%s は通知する', (code) => {
    expect(isAlertableFailure(code)).toBe(true)
  })

  it.each([
    // 意図した停止・生徒側の事情・投稿できない状態は知らせない
    'AI_PAUSED',
    'RATE_LIMITED',
    'TOKEN_BUDGET_EXCEEDED',
    'SLACK_POST_FAILED',
    'JOB_TIMEOUT',
    'LOW_CONFIDENCE_SKIP',
    'CHANNEL_NOT_BOUND',
  ])('%s は通知しない', (code) => {
    expect(isAlertableFailure(code)).toBe(false)
  })
})

describe('notifyAnswerFailure', () => {
  it('初めての失敗なら #alerts に投稿して notified=true', async () => {
    const db = createMockDb({ maybeSingle: { data: null, error: null } })

    const result = await notifyAnswerFailure(db, { code: 'AI_QUOTA_EXCEEDED', now: NOW })

    expect(result).toEqual({ notified: true })
    expect(slackMocks.postMessage).toHaveBeenCalledOnce()
    expect(slackMocks.postMessage).toHaveBeenCalledWith({
      channel: 'C_ALERTS',
      text: buildAnswerFailureAlertText('AI_QUOTA_EXCEEDED', NOW),
    })
  })

  it('間引きの照会は「同じコード・直近60分・通知済みの印つき」で数える', async () => {
    const db = createMockDb({ maybeSingle: { data: null, error: null } })

    await notifyAnswerFailure(db, { code: 'AI_TIMEOUT', now: NOW })

    expect(db.__calls.from).toEqual(['ai_error_logs'])
    expect(db.__calls.eq).toContainEqual(['error_code', 'AI_TIMEOUT'])
    const since = new Date(NOW.getTime() - FAILURE_ALERT_QUIET_MIN * 60_000).toISOString()
    expect(db.__calls.gt).toContainEqual(['created_at', since])
    expect(db.__calls.like).toContainEqual(['internal_message', `${FAILURE_ALERTED_MARK}%`])
  })

  it('直近に通知済みなら送らない（throttled）', async () => {
    const db = createMockDb({ maybeSingle: { data: { id: 'log1' }, error: null } })

    const result = await notifyAnswerFailure(db, { code: 'AI_QUOTA_EXCEEDED', now: NOW })

    expect(result).toEqual({ notified: false, reason: 'throttled' })
    expect(slackMocks.postMessage).not.toHaveBeenCalled()
  })

  it('間引きの照会がエラーを返したら通知する側に倒す（知らせ損ねるより重複を許す）', async () => {
    const db = createMockDb({ maybeSingle: { data: null, error: { message: 'db down' } } })

    const result = await notifyAnswerFailure(db, { code: 'AI_RESPONSE_FAILED', now: NOW })

    expect(result).toEqual({ notified: true })
    expect(slackMocks.postMessage).toHaveBeenCalledOnce()
  })

  it('間引きの照会自体が throw しても通知する', async () => {
    const db = createMockDb()
    ;(db.from as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new Error('boom')
    })

    const result = await notifyAnswerFailure(db, { code: 'UNKNOWN_ERROR', now: NOW })

    expect(result).toEqual({ notified: true })
  })

  it('対象外のコードは照会も投稿もしない（not_alertable）', async () => {
    const db = createMockDb()

    const result = await notifyAnswerFailure(db, { code: 'TOKEN_BUDGET_EXCEEDED', now: NOW })

    expect(result).toEqual({ notified: false, reason: 'not_alertable' })
    expect(db.__calls.from).toEqual([])
    expect(slackMocks.postMessage).not.toHaveBeenCalled()
  })

  it('SLACK_ALERTS_CHANNEL_ID が未設定なら照会も投稿もしない（no_channel）', async () => {
    envMock.env.SLACK_ALERTS_CHANNEL_ID = undefined
    const db = createMockDb()

    const result = await notifyAnswerFailure(db, { code: 'AI_QUOTA_EXCEEDED', now: NOW })

    expect(result).toEqual({ notified: false, reason: 'no_channel' })
    expect(db.__calls.from).toEqual([])
    expect(slackMocks.postMessage).not.toHaveBeenCalled()
  })

  it('投稿に失敗しても投げず post_failed を返す（ジョブ処理を妨げない・印を付けさせない）', async () => {
    slackMocks.postMessage.mockRejectedValue(new Error('chat.postMessage failed: not_in_channel'))
    const db = createMockDb({ maybeSingle: { data: null, error: null } })

    await expect(notifyAnswerFailure(db, { code: 'AI_RATE_LIMITED', now: NOW })).resolves.toEqual({
      notified: false,
      reason: 'post_failed',
    })
  })
})

describe('buildAnswerFailureAlertText', () => {
  it('残高切れは原因を名指しし、足せば直ることを書く', () => {
    const text = buildAnswerFailureAlertText('AI_QUOTA_EXCEEDED', NOW)
    expect(text).toContain('残高切れ')
    expect(text).toContain('Billing')
    expect(text).toContain('足せば')
    expect(text).toContain('エラーコード: AI_QUOTA_EXCEEDED')
  })

  it('時刻は日本時間で出す', () => {
    const text = buildAnswerFailureAlertText('AI_TIMEOUT', NOW)
    expect(text).toContain('12:00')
  })

  it.each(ALERTABLE_FAILURE_CODES)('%s の本文に見立て・対処・間引きの説明がある', (code) => {
    const text = buildAnswerFailureAlertText(code, NOW)
    expect(text).toMatch(/^:rotating_light: マルボが生徒の質問に答えられませんでした（.+）/)
    expect(text).toContain('見立て: ')
    expect(text).toContain('対処: ')
    expect(text).toContain(`${FAILURE_ALERT_QUIET_MIN}分は繰り返し知らせません`)
  })

  it('本文は固定の文面とコードと時刻だけで組み立てる（生徒名・質問・チャンネルを受け取る口が無い）', () => {
    // 引数がコードと時刻だけであること自体が、個人情報を載せない保証になる
    expect(buildAnswerFailureAlertText.length).toBe(2)
    expect(notifyAnswerFailure.length).toBe(2)
  })
})
