/** @file
 * 検証: 図解の入口（設定が切・チャンネル外・答えが切れた・上限超え・モデル未設定では LLM を呼ばない／
 *   作れたら送って答えの行に注記／失敗しても例外を投げずに記録する）
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  logUsage: vi.fn(),
  logError: vi.fn(),
  saveMessage: vi.fn(),
  getMonthDiagramSpendUsd: vi.fn(),
  countThreadDiagramDraws: vi.fn(),
}))
vi.mock('@features/usage-logs', () => ({ logUsage: mocks.logUsage }))
vi.mock('@features/error-logs', () => ({ logError: mocks.logError }))
vi.mock('@features/slack-messages', () => ({ saveMessage: mocks.saveMessage }))
vi.mock('./diagramBudget', () => ({
  getMonthDiagramSpendUsd: mocks.getMonthDiagramSpendUsd,
  countThreadDiagramDraws: mocks.countThreadDiagramDraws,
}))

import { runAnswerDiagram, DIAGRAM_NOTE, DIAGRAM_FILE_TITLE, type RunAnswerDiagramInput, type RunAnswerDiagramDeps } from './runAnswerDiagram'
import type { DiagramConfig } from './config'
import type { DiagramOutcome } from './createDiagram'
import { SlackPostFailedError } from '@shared/lib/errors/AppError'

const db = {} as never
const NOW = 1_000_000

const config: DiagramConfig = {
  enabled: true,
  channelIds: null,
  mode: 'auto',
  budgetUsd: 10,
  decideModel: 'gpt-5.6-luna',
  drawModel: 'gpt-5.6-terra',
}

const input: RunAnswerDiagramInput = {
  teamId: 'T1',
  channelId: 'C1',
  threadTs: '100.1',
  messageTs: '100.2',
  personId: 'P1',
  question: '図にしたらどんな感じ？',
  answer: '重解は2通りあるよ。もっと詳しい解説がほしい？',
  answerTruncated: false,
  storedAnswerText: '重解は2通りあるよ。もっと詳しい解説がほしい？',
  answerMessageTs: '200.1',
  imageDataUrls: [],
  history: [],
  deadline: NOW + 240_000,
}

const spec = {
  caption: '図にすると <!channel> こんな感じ',
  altText: 'y=(x-1)^2 のグラフ',
  figure: { kind: 'plot' as const, xRange: [-1, 3] as [number, number], yRange: [-1, 4] as [number, number] },
}
const call = { step: 'decide' as const, attempt: 1, model: 'gpt-5.6-luna', usage: { inputTokens: 10, outputTokens: 5 }, hasStudentImage: false, latencyMs: 1 }

function deps(outcome: DiagramOutcome, extra: Partial<RunAnswerDiagramDeps> = {}) {
  const create = vi.fn(async () => outcome)
  const upload = vi.fn(async () => ({ fileId: 'F1' }))
  const removeThinking = vi.fn(async () => ({ ok: true }))
  return { create, upload, removeThinking, d: { config, now: () => NOW, create, upload, removeThinking, llm: {} as never, ...extra } }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getMonthDiagramSpendUsd.mockResolvedValue(0.5)
  mocks.countThreadDiagramDraws.mockResolvedValue(0)
})

describe('runAnswerDiagram: 呼ばない条件', () => {
  it.each<[string, Partial<RunAnswerDiagramInput>, Partial<DiagramConfig>]>([
    ['設定が切', {}, { enabled: false }],
    ['チャンネルの絞り込みの外', {}, { channelIds: ['C9'] }],
    ['答えが途中で切れた', { answerTruncated: true }, {}],
  ])('%s', async (_name, inputPatch, configPatch) => {
    const { create, upload, d } = deps({ status: 'skipped', reason: 'x', calls: [] })
    await runAnswerDiagram(db, { ...input, ...inputPatch }, { ...d, config: { ...config, ...configPatch } })
    expect(create).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('mode が request で、頼んでいない質問なら LLM を呼ばず、🤔 も外さない', async () => {
    const { create, upload, removeThinking, d } = deps({ status: 'skipped', reason: 'x', calls: [] })
    await runAnswerDiagram(db, { ...input, question: '交点ってどこ？' }, { ...d, config: { ...config, mode: 'request' } })
    expect(create).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(removeThinking).not.toHaveBeenCalled()
    expect(mocks.getMonthDiagramSpendUsd).not.toHaveBeenCalled()
    expect(mocks.logUsage).not.toHaveBeenCalled()
    expect(mocks.logError).not.toHaveBeenCalled()
  })

  it('mode が request でも、図を頼んだ質問なら呼ぶ', async () => {
    const { create, d } = deps({ status: 'skipped', reason: 'x', calls: [] })
    await runAnswerDiagram(db, input, { ...d, config: { ...config, mode: 'request' } })
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('月の上限に達していたら呼ばず、info を未解決1行で残す', async () => {
    mocks.getMonthDiagramSpendUsd.mockResolvedValue(10)
    const { create, d } = deps({ status: 'skipped', reason: 'x', calls: [] })
    await runAnswerDiagram(db, input, d)
    expect(create).not.toHaveBeenCalled()
    expect(mocks.logError).toHaveBeenCalledWith(db, expect.objectContaining({ code: 'DIAGRAM_BUDGET_EXCEEDED', dedupeWhileUnresolved: true }))
  })

  it('費用を読めなければ呼ばない（閉じる側）', async () => {
    mocks.getMonthDiagramSpendUsd.mockResolvedValue(null)
    const { create, d } = deps({ status: 'skipped', reason: 'x', calls: [] })
    await runAnswerDiagram(db, input, d)
    expect(create).not.toHaveBeenCalled()
  })

  it('スレッドの上限（4回）に達していたら呼ばない', async () => {
    mocks.countThreadDiagramDraws.mockResolvedValue(4)
    const { create, d } = deps({ status: 'skipped', reason: 'x', calls: [] })
    await runAnswerDiagram(db, input, d)
    expect(create).not.toHaveBeenCalled()
  })

  it('単価が未登録のモデルなら呼ばない（上限が効かなくなるため）', async () => {
    const { create, d } = deps({ status: 'skipped', reason: 'x', calls: [] })
    await runAnswerDiagram(db, input, { ...d, config: { ...config, drawModel: 'unknown-model' } })
    expect(create).not.toHaveBeenCalled()
    expect(mocks.logError).toHaveBeenCalledWith(db, expect.objectContaining({ code: 'DIAGRAM_CONFIG_INVALID' }))
  })

  it('描くモデル（Vision）が無ければ呼ばない', async () => {
    const { create, d } = deps({ status: 'skipped', reason: 'x', calls: [] })
    await runAnswerDiagram(db, input, { ...d, config: { ...config, drawModel: null } })
    expect(create).not.toHaveBeenCalled()
  })
})

describe('runAnswerDiagram: 作れたとき', () => {
  it('🤔 を外し、画像を送り、答えの行の先頭に注記を足す。利用は -diagram- の行で残す', async () => {
    const { create, upload, removeThinking, d } = deps({ status: 'created', png: Buffer.from('png'), spec, calls: [call] })
    await runAnswerDiagram(db, input, d)

    expect(removeThinking).toHaveBeenCalledWith({ channel: 'C1', timestamp: '100.2', name: 'thinking_face' })
    expect(create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ requested: true, answer: input.answer }),
      { decide: 'gpt-5.6-luna', draw: 'gpt-5.6-terra' },
      expect.objectContaining({ deadline: input.deadline }),
    )
    const up = upload.mock.calls[0] as unknown as [{ initialComment: string; threadTs: string; altText: string; title: string }]
    expect(up[0].threadTs).toBe('100.1')
    // 一言は initialComment に出すので、タイトルは別の固定の語（同じ文が2回並ばない）
    expect(up[0].title).toBe(DIAGRAM_FILE_TITLE)
    expect(up[0].initialComment).not.toContain(DIAGRAM_FILE_TITLE)
    expect(up[0].initialComment).not.toContain('<!channel>') // AI の一言は無害化する
    expect(up[0].initialComment).toContain(DIAGRAM_NOTE)
    expect(mocks.saveMessage).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ messageTs: '200.1', role: 'assistant', text: `［図も送った: y=(x-1)^2 のグラフ］\n${input.storedAnswerText}` }),
    )
    expect(mocks.logUsage).toHaveBeenCalledWith(db, expect.objectContaining({ messageTs: '100.2-diagram-decide-1', hasImage: false }))
  })

  it('投稿の時間が残っていなければ送らない', async () => {
    const { upload, d } = deps({ status: 'created', png: Buffer.from('png'), spec, calls: [call] })
    await runAnswerDiagram(db, { ...input, deadline: NOW + 10_000 }, d)
    expect(upload).not.toHaveBeenCalled()
    expect(mocks.saveMessage).not.toHaveBeenCalled()
  })
})

describe('runAnswerDiagram: 失敗しても例外を投げない', () => {
  it('作成の失敗は DIAGRAM_FAILED（warning）。それまでの利用は記録する', async () => {
    const { d } = deps({ status: 'failed', error: new Error('timeout'), calls: [call] })
    await expect(runAnswerDiagram(db, input, d)).resolves.toBeUndefined()
    expect(mocks.logUsage).toHaveBeenCalledTimes(1)
    expect(mocks.logError).toHaveBeenCalledWith(db, expect.objectContaining({ code: 'DIAGRAM_FAILED', severity: 'warning' }))
  })

  it('確かめ役で不合格なら送らず、DIAGRAM_REJECTED（info）', async () => {
    const { upload, d } = deps({ status: 'rejected', reason: 'check_failed', problems: ['形が違う'], calls: [call] })
    await runAnswerDiagram(db, input, d)
    expect(upload).not.toHaveBeenCalled()
    expect(mocks.logError).toHaveBeenCalledWith(db, expect.objectContaining({ code: 'DIAGRAM_REJECTED', severity: 'info' }))
  })

  it('答えの数字が合わない判定なら送らず、DIAGRAM_ANSWER_MISMATCH（warning）で残す', async () => {
    const { upload, d } = deps({ status: 'rejected', reason: 'answer_mismatch', problems: ['交点が違う'], calls: [call] })
    await runAnswerDiagram(db, input, d)
    expect(upload).not.toHaveBeenCalled()
    expect(mocks.logError).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        code: 'DIAGRAM_ANSWER_MISMATCH',
        severity: 'warning',
        internalMessage: '答えの数字が問題と合わない可能性（図は送らなかった）: 交点が違う',
      }),
    )
  })

  it('Slack の権限不足は、対処つき・未解決1行で残す', async () => {
    const upload = vi.fn(async () => {
      throw new SlackPostFailedError('files.getUploadURLExternal failed: missing_scope needed=files:write provided=chat:write')
    })
    const { d } = deps({ status: 'created', png: Buffer.from('png'), spec, calls: [call] }, { upload })
    await expect(runAnswerDiagram(db, input, d)).resolves.toBeUndefined()
    expect(mocks.logError).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ code: 'DIAGRAM_FAILED', dedupeWhileUnresolved: true, internalMessage: expect.stringContaining('files:write') }),
    )
    expect(mocks.saveMessage).not.toHaveBeenCalled()
  })
})
