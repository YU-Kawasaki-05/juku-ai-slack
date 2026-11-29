/** @file
 * 検証: processJob の最終失敗が、既定の通知関数（注入なし）を通って実際に #alerts へ投稿されること
 *       （processJob.test.ts は通知関数を差し替えるので、本番の接続はここで見る）
 * @verifies DEC-26
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@shared/lib/env', async (importOriginal) => {
  const actual = (await importOriginal()) as { env: Record<string, unknown> }
  return { env: { ...actual.env, SLACK_ALERTS_CHANNEL_ID: 'C_ALERTS' } }
})

const slackMocks = vi.hoisted(() => ({ postMessage: vi.fn(), addReaction: vi.fn(), removeReaction: vi.fn() }))
vi.mock('@shared/lib/slack/client', () => ({
  postMessage: slackMocks.postMessage,
  addReaction: slackMocks.addReaction,
  removeReaction: slackMocks.removeReaction,
}))

const killSwitch = vi.hoisted(() => ({ isAIEnabled: vi.fn() }))
vi.mock('@features/kill-switch', () => ({ isAIEnabled: killSwitch.isAIEnabled }))

import { processJob } from './processJob'
import { createMockDb } from '@/test/mocks/supabaseMock'
import { AiQuotaExceededError } from '@shared/lib/errors/AppError'
import { getUserFacingMessage } from '@shared/lib/errors/userMessages'
import { FAILURE_ALERTED_MARK } from '@features/failure-alerts'

const payload = {
  teamId: 'T1',
  channelId: 'C1',
  messageTs: '100.1',
  threadTs: '100.1',
  userId: 'U1',
  text: 'hi',
  personId: '00000000-0000-0000-0000-000000000001',
  reportId: null,
  eventId: 'Ev1',
}

beforeEach(() => {
  vi.clearAllMocks()
  slackMocks.postMessage.mockResolvedValue({ ts: 'x' })
  killSwitch.isAIEnabled.mockResolvedValue(true)
})

describe('processJob → #alerts（既定の接続）', () => {
  it('残高切れの最終失敗で、#alerts と生徒のスレッドの両方に投稿し、ログに通知済みの印を付ける', async () => {
    const db = createMockDb({
      maybeSingle: [
        { data: { id: 'job1', payload, max_attempts: 1, status: 'processing' }, error: null }, // claim
        { data: null, error: null }, // 間引きの照会: 直近の通知なし
      ],
    })
    const execute = vi.fn(async () => {
      throw new AiQuotaExceededError()
    })

    const result = await processJob(db, 'job1', {
      execute: execute as never,
      sleep: async () => {},
      clock: () => '2026-11-30T03:00:00.000Z',
      addReactionFn: (async () => ({ ok: true })) as never,
      removeReactionFn: (async () => ({ ok: true })) as never,
    })

    expect(result).toEqual({ status: 'failed', attempts: 1 })
    const alertPosts = slackMocks.postMessage.mock.calls.filter(([p]) => p.channel === 'C_ALERTS')
    expect(alertPosts).toHaveLength(1)
    expect(alertPosts[0][0].text).toContain('エラーコード: AI_QUOTA_EXCEEDED')
    expect(slackMocks.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: 'C1', text: getUserFacingMessage('AI_QUOTA_EXCEEDED') }),
    )
    const log = (db.__calls.insert as Array<Record<string, unknown>>).find(
      (r) => r.error_code === 'AI_QUOTA_EXCEEDED',
    )
    expect(String(log?.internal_message).startsWith(FAILURE_ALERTED_MARK)).toBe(true)
  })
})
