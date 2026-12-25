/** @file
 * 検証: 図を作る流れ（判断で不要・合格・描き直し・2回不合格・壊れた JSON・締め切り・LLM の失敗）
 * @vitest-environment node
 */
import { describe, it, expect, vi } from 'vitest'
import type { LlmClient, LlmGenerateParams, LlmResult } from '@features/ai-answer'
import { createDiagram, looksLikeDiagramRequest, type DiagramInput } from './createDiagram'

const usage = { inputTokens: 100, outputTokens: 50 }
const reply = (text: string, truncated = false): LlmResult => ({ text, usage, model: 'm', truncated })

const SPEC = JSON.stringify({
  caption: '図にするとこんな感じだよ',
  altText: 'y=x^2-1 のグラフと x 軸の交点',
  figure: { kind: 'plot', xRange: [-3, 3], yRange: [-2, 4], functions: [{ expr: 'x^2-1' }] },
})

const input: DiagramInput = {
  question: '交点ってどこ？',
  answer: 'x = ±1 だよ',
  history: [],
  imageDataUrls: [],
  requested: false,
}
const models = { decide: 'cheap', draw: 'strong' }
const fakePng = Buffer.from('png')

function llmFrom(replies: Array<LlmResult | Error>) {
  const calls: LlmGenerateParams[] = []
  const llm: LlmClient = {
    generate: vi.fn(async (p: LlmGenerateParams) => {
      calls.push(p)
      const r = replies.shift()
      if (!r) throw new Error('想定より多く呼ばれた')
      if (r instanceof Error) throw r
      return r
    }),
  }
  return { llm, calls }
}

const opts = (extra: Partial<Parameters<typeof createDiagram>[3]> = {}) => ({
  deadline: Date.now() + 240_000,
  render: async () => fakePng,
  ...extra,
})

describe('createDiagram', () => {
  it('判断で不要なら描かない（呼び出しは判断の1回だけ）', async () => {
    const { llm, calls } = llmFrom([reply('{"draw": false, "what": ""}')])
    const out = await createDiagram(llm, input, models, opts())
    expect(out.status).toBe('skipped')
    expect(calls).toHaveLength(1)
    expect(calls[0].model).toBe('cheap')
    expect(out.calls).toHaveLength(1)
  })

  it('描く → 確かめる合格で created。確かめ役には PNG を画像で渡す', async () => {
    const { llm, calls } = llmFrom([reply('{"draw": true, "what": "交点"}'), reply('```json\n' + SPEC + '\n```'), reply('{"ok": true, "problems": []}')])
    const out = await createDiagram(llm, input, models, opts())
    expect(out.status).toBe('created')
    expect(calls.map((c) => c.model)).toEqual(['cheap', 'strong', 'strong'])
    const checkContent = calls[2].messages[0].content
    expect(Array.isArray(checkContent) && checkContent.some((p) => p.type === 'image' && p.dataUrl.startsWith('data:image/png;base64,'))).toBe(true)
    expect(calls.every((c) => c.temperature === undefined)).toBe(true)
    expect(calls.every((c) => typeof c.timeoutMs === 'number' && c.timeoutMs <= 60_000)).toBe(true)
  })

  it('1回目が不合格なら、指摘を渡して描き直す', async () => {
    const { llm, calls } = llmFrom([
      reply('{"draw": true, "what": "交点"}'),
      reply(SPEC),
      reply('{"ok": false, "problems": ["交点のラベルが重なっている"]}'),
      reply(SPEC),
      reply('{"ok": true, "problems": []}'),
    ])
    const out = await createDiagram(llm, input, models, opts())
    expect(out.status).toBe('created')
    const redraw = calls[3].messages[0].content
    expect(JSON.stringify(redraw)).toContain('交点のラベルが重なっている')
    expect(out.calls.map((c) => `${c.step}-${c.attempt}`)).toEqual(['decide-1', 'draw-1', 'check-1', 'draw-2', 'check-2'])
  })

  it('2回とも不合格なら送らない（rejected）', async () => {
    const { llm } = llmFrom([
      reply('{"draw": true, "what": "x"}'),
      reply(SPEC),
      reply('{"ok": false, "problems": ["形が違う"]}'),
      reply(SPEC),
      reply('{"ok": false, "problems": ["まだ違う"]}'),
    ])
    const out = await createDiagram(llm, input, models, opts())
    expect(out.status).toBe('rejected')
    if (out.status === 'rejected') expect(out.problems).toEqual(['まだ違う'])
  })

  it('壊れた JSON・不正な式は描き直しに回る', async () => {
    const badExpr = JSON.stringify({ caption: 'c', altText: 'a', figure: { xRange: [0, 1], yRange: [0, 1], functions: [{ expr: 'process.exit()' }] } })
    const { llm, calls } = llmFrom([reply('{"draw": true, "what": "x"}'), reply(badExpr), reply(SPEC), reply('{"ok": true}')])
    const out = await createDiagram(llm, input, models, { deadline: Date.now() + 240_000 })
    expect(out.status).toBe('created') // 2回目は本物の描画（renderPlot → resvg）を通る
    expect(JSON.stringify(calls[2].messages[0].content)).toContain('描けなかった')
  })

  it('出力が切れた描画は失敗として描き直す', async () => {
    const { llm } = llmFrom([reply('{"draw": true, "what": "x"}'), reply('{"caption": "c', true), reply(SPEC), reply('{"ok": true}')])
    const out = await createDiagram(llm, input, models, opts())
    expect(out.status).toBe('created')
  })

  it('判断役の JSON が壊れていても "draw": true と書いてあれば描く', async () => {
    const { llm } = llmFrom([reply('描きます {"draw": true, "what": "交点" ここで切れた'), reply(SPEC), reply('{"ok": true}')])
    const out = await createDiagram(llm, input, models, opts())
    expect(out.status).toBe('created')
  })

  it('判断役の答えが読めず draw も無ければ描かない', async () => {
    const { llm } = llmFrom([reply('よく分かりません')])
    const out = await createDiagram(llm, input, models, opts())
    expect(out.status).toBe('skipped')
  })

  it('締め切りが近ければ呼ばない', async () => {
    const { llm, calls } = llmFrom([])
    const out = await createDiagram(llm, input, models, opts({ deadline: Date.now() + 20_000 }))
    expect(out.status).toBe('skipped')
    expect(calls).toHaveLength(0)
  })

  it('描き直す時間が無ければ1回目で止める', async () => {
    let t = 0
    const now = () => t
    const { llm } = llmFrom([reply('{"draw": true, "what": "x"}'), reply(SPEC), reply('{"ok": false, "problems": ["違う"]}')])
    const out = await createDiagram(llm, input, models, { deadline: 100_000, now: () => { t += 5_000; return now() }, render: async () => fakePng })
    expect(out.status).toBe('rejected')
    if (out.status === 'rejected') expect(out.reason).toBe('deadline_before_retry')
  })

  it('LLM が失敗しても例外を投げず、それまでの呼び出しを返す', async () => {
    const { llm } = llmFrom([reply('{"draw": true, "what": "x"}'), new Error('timeout')])
    const out = await createDiagram(llm, input, models, opts())
    expect(out.status).toBe('failed')
    expect(out.calls).toHaveLength(1)
  })

  it('生徒の写真は描く役と確かめ役に渡し、判断役には渡さない', async () => {
    const { llm, calls } = llmFrom([reply('{"draw": true, "what": "x"}'), reply(SPEC), reply('{"ok": true}')])
    const out = await createDiagram(llm, { ...input, imageDataUrls: ['data:image/jpeg;base64,AAAA'] }, models, opts())
    expect(JSON.stringify(calls[0].messages)).not.toContain('data:image/jpeg')
    expect(JSON.stringify(calls[1].messages)).toContain('data:image/jpeg')
    expect(out.calls.map((c) => c.hasStudentImage)).toEqual([false, true, true])
  })

  it('写真は確かめ役にも渡る（写真の次に描いた図の PNG が最後に来る）', async () => {
    const { llm, calls } = llmFrom([reply('{"draw": true, "what": "x"}'), reply(SPEC), reply('{"ok": true}')])
    await createDiagram(llm, { ...input, imageDataUrls: ['data:image/jpeg;base64,AAAA'] }, models, opts())
    const parts = calls[2].messages[0].content
    expect(Array.isArray(parts)).toBe(true)
    const images = (parts as Array<{ type: string; dataUrl?: string }>).filter((p) => p.type === 'image').map((p) => p.dataUrl)
    expect(images[0]).toBe('data:image/jpeg;base64,AAAA')
    expect(images[images.length - 1]).toMatch(/^data:image\/png;base64,/)
  })

  it('ok: true と answerMismatch: true が同時に返っても送らない', async () => {
    const { llm } = llmFrom([
      reply('{"draw": true, "what": "x"}'),
      reply(SPEC),
      reply('{"ok": true, "answerMismatch": true, "problems": []}'),
    ])
    const out = await createDiagram(llm, input, models, opts())
    expect(out.status).toBe('rejected')
    if (out.status === 'rejected') {
      expect(out.reason).toBe('answer_mismatch')
      expect(out.problems.length).toBeGreaterThan(0)
    }
  })

  it('answerMismatch: true なら描き直さず、すぐ answer_mismatch で止める（呼び出しは3回）', async () => {
    const { llm, calls } = llmFrom([
      reply('{"draw": true, "what": "x"}'),
      reply(SPEC),
      reply('{"ok": false, "answerMismatch": true, "problems": ["交点は x=±1 ではなく x=±2"]}'),
    ])
    const out = await createDiagram(llm, input, models, opts())
    expect(calls).toHaveLength(3)
    expect(out.status).toBe('rejected')
    if (out.status === 'rejected') {
      expect(out.reason).toBe('answer_mismatch')
      expect(out.problems).toEqual(['交点は x=±1 ではなく x=±2'])
    }
    expect(out.calls.map((c) => c.step)).toEqual(['decide', 'draw', 'check'])
  })

  it.each([['answerMismatch が無い', '{"ok": false, "problems": ["形が違う"]}'], ['answerMismatch が false', '{"ok": false, "answerMismatch": false, "problems": ["形が違う"]}']])(
    '%s不合格なら今までどおり描き直す',
    async (_n, checkReply) => {
      const { llm, calls } = llmFrom([reply('{"draw": true, "what": "x"}'), reply(SPEC), reply(checkReply), reply(SPEC), reply('{"ok": true}')])
      const out = await createDiagram(llm, input, models, opts())
      expect(out.status).toBe('created')
      expect(calls).toHaveLength(5)
    },
  )
})

describe('looksLikeDiagramRequest', () => {
  it.each([
    ['図にしたらどんな感じ？', true],
    ['グラフで見たい', true],
    ['描いて', true],
    ['意図が分からない', false],
    ['地図記号', false],
    ['図書館で勉強', false],
  ])('%s → %s', (q, expected) => {
    expect(looksLikeDiagramRequest(q)).toBe(expected)
  })
})
