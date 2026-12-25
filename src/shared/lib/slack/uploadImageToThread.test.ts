/** @file
 * 検証: 画像のスレッド投稿（3段の呼び出しの順番と中身・upload_url の宛先の確認・失敗時に先へ進まない）
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { uploadImageToThread, isAllowedUploadUrl } from './client'
import { SlackPostFailedError } from '@shared/lib/errors/AppError'

const realFetch = globalThis.fetch
beforeEach(() => {
  vi.stubEnv('SLACK_BOT_TOKEN', 'xoxb-test')
  vi.stubEnv('SLACK_API_BASE_URL', '')
})
afterEach(() => {
  globalThis.fetch = realFetch
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const json = (body: unknown) => ({
  ok: true,
  status: 200,
  headers: new Headers({ 'content-type': 'application/json; charset=utf-8' }),
  json: async () => body,
})

const params = {
  channel: 'C1',
  threadTs: '1700000000.000100',
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  filename: 'diagram.png',
  title: '図',
  altText: '説明\u0000です',
  initialComment: '図にするとこんな感じだよ',
}

type Call = [string, RequestInit]

function mockSequence(responses: unknown[]) {
  const fn = vi.fn(async () => responses.shift())
  globalThis.fetch = fn as unknown as typeof fetch
  return fn
}

describe('uploadImageToThread', () => {
  it('URL をもらう → 画像を上げる → スレッドに出す、の順で呼ぶ', async () => {
    const fn = mockSequence([
      json({ ok: true, upload_url: 'https://files.slack.com/upload/v1/abc', file_id: 'F123' }),
      { ok: true, status: 200, headers: new Headers() },
      json({ ok: true, files: [{ id: 'F123' }] }),
    ])
    await expect(uploadImageToThread(params)).resolves.toEqual({ fileId: 'F123' })

    const calls = fn.mock.calls as unknown as Call[]
    expect(calls).toHaveLength(3)
    const [u1, i1] = calls[0]
    expect(u1).toBe('https://slack.com/api/files.getUploadURLExternal')
    expect((i1.headers as Record<string, string>)['Content-Type']).toBe('application/x-www-form-urlencoded')
    const f1 = new URLSearchParams(i1.body as string)
    expect(f1.get('length')).toBe('4')
    expect(f1.get('alt_txt')).toBe('説明 です') // 制御文字は空白に

    const [u2, i2] = calls[1]
    expect(u2).toBe('https://files.slack.com/upload/v1/abc')
    expect((i2.headers as Record<string, string>).Authorization).toBeUndefined() // 鍵を送らない
    expect(i2.redirect).toBe('error')

    const [u3, i3] = calls[2]
    expect(u3).toBe('https://slack.com/api/files.completeUploadExternal')
    const f3 = new URLSearchParams(i3.body as string)
    expect(JSON.parse(f3.get('files') ?? '')).toEqual([{ id: 'F123', title: '図' }])
    expect(f3.get('channel_id')).toBe('C1')
    expect(f3.get('thread_ts')).toBe('1700000000.000100')
    expect(f3.get('initial_comment')).toBe('図にするとこんな感じだよ')
  })

  it('upload_url が Slack 以外なら画像を送らない', async () => {
    const fn = mockSequence([json({ ok: true, upload_url: 'https://evil.example.com/up', file_id: 'F1' })])
    await expect(uploadImageToThread(params)).rejects.toThrow(SlackPostFailedError)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('権限が無い（missing_scope）ときは、足りない権限名をエラーに残す', async () => {
    mockSequence([json({ ok: false, error: 'missing_scope', needed: 'files:write', provided: 'chat:write' })])
    await expect(uploadImageToThread(params)).rejects.toMatchObject({ cause: expect.stringMatching(/missing_scope needed=files:write/) })
  })

  it('画像の POST が失敗したらスレッドに出さない', async () => {
    const fn = mockSequence([
      json({ ok: true, upload_url: 'https://files.slack.com/upload/v1/abc', file_id: 'F1' }),
      { ok: false, status: 500, headers: new Headers() },
    ])
    await expect(uploadImageToThread(params)).rejects.toMatchObject({ cause: expect.stringMatching(/http_500/) })
    expect(fn).toHaveBeenCalledTimes(2)
  })

  it('complete の失敗は1回だけで再試行しない', async () => {
    const fn = mockSequence([
      json({ ok: true, upload_url: 'https://files.slack.com/upload/v1/abc', file_id: 'F1' }),
      { ok: true, status: 200, headers: new Headers() },
      json({ ok: false, error: 'not_in_channel' }),
    ])
    await expect(uploadImageToThread(params)).rejects.toMatchObject({ cause: expect.stringMatching(/not_in_channel/) })
    expect(fn).toHaveBeenCalledTimes(3)
  })
})

describe('isAllowedUploadUrl', () => {
  it.each([
    ['https://files.slack.com/upload/v1/x', true],
    ['http://files.slack.com/upload/v1/x', false],
    ['https://files.slack.com.evil.com/x', false],
    ['https://evilfiles.slack.com/x', false],
    ['https://user:pw@files.slack.com/x', false],
    ['https://files.slack.com:8443/x', false],
    ['http://localhost:9999/up', false], // モックでないときはループバックも不可
    ['not a url', false],
    [undefined, false],
  ])('%s → %s', (url, expected) => {
    expect(isAllowedUploadUrl(url)).toBe(expected)
  })

  it('モック（SLACK_API_BASE_URL がループバック）のときだけループバックを許す', () => {
    vi.stubEnv('SLACK_API_BASE_URL', 'http://127.0.0.1:4010/api')
    expect(isAllowedUploadUrl('http://127.0.0.1:4010/upload')).toBe(true)
    expect(isAllowedUploadUrl('https://evil.example.com/up')).toBe(false)
  })
})
