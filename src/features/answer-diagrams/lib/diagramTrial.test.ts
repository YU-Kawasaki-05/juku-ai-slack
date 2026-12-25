/** @file
 * 図の精度の試し（本物の LLM を呼ぶ。普段のテストでは動かない）。
 * 実行: DIAGRAM_TRIAL_DIR=<cases.json のあるフォルダ> DIAGRAM_TRIAL_ENV_FILE=<.env.local のパス> pnpm vitest run src/features/answer-diagrams/lib/diagramTrial.test.ts
 * 入力: <DIAGRAM_TRIAL_DIR>/cases.json（[{ id, q, a, hist: [[role, text], ...] }]。生徒の名前は入れない）
 * 出力: <DIAGRAM_TRIAL_DIR>/results-<tag>.json と、作れた図の <tag>-<id>.png
 * 任意: TRIAL_DRAW_MODEL（描く役のモデルを差し替えて比べる）・TRIAL_TAG（出力の名前の頭）
 * 費用: 1問あたり数セント（判断・描く・確かめるの合計）
 * @vitest-environment node
 */
import { it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = process.env.DIAGRAM_TRIAL_DIR

it.skipIf(!DIR)(
  'diagram trial',
  async () => {
    const dir = DIR as string
    // テストの準備（src/test/setup.ts）が入れた仮の設定を、本物の設定で上書きする（loadEnvFile は上書きしないので parseEnv で入れる）
    if (process.env.DIAGRAM_TRIAL_ENV_FILE) {
      const { parseEnv } = await import('node:util')
      const real = parseEnv(fs.readFileSync(process.env.DIAGRAM_TRIAL_ENV_FILE, 'utf8'))
      for (const [k, v] of Object.entries(real)) if (k.startsWith('LLM_')) process.env[k] = v
    }
    const { createOpenAiCompatibleClient } = await import('@features/ai-answer/lib/llm/openaiCompatibleClient')
    const { calculateCost } = await import('@features/ai-answer/lib/calculateCost')
    const { createDiagram, looksLikeDiagramRequest } = await import('./createDiagram')

    const llm = createOpenAiCompatibleClient({
      apiKey: process.env.LLM_API_KEY ?? '',
      baseURL: process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1',
    })
    const decide = process.env.LLM_MODEL_DEFAULT ?? ''
    const draw = process.env.TRIAL_DRAW_MODEL || process.env.LLM_MODEL_DIAGRAM || process.env.LLM_MODEL_COMPLEX || ''
    const tag = process.env.TRIAL_TAG || 'a'
    console.warn(`鍵あり=${Boolean(process.env.LLM_API_KEY)} 宛先=${new URL(process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1').host} 判断=${decide} 描く=${draw}`)
    const cases = JSON.parse(fs.readFileSync(path.join(dir, 'cases.json'), 'utf8')) as Array<{
      id: number
      q: string
      a: string
      hist: Array<[string, string]>
    }>

    const results: unknown[] = []
    for (const c of cases) {
      const t0 = Date.now()
      const out = await createDiagram(
        llm,
        {
          question: c.q,
          answer: c.a,
          history: c.hist.map(([role, text]) => ({ role: role === 'user' ? 'user' : 'assistant', content: text })),
          imageDataUrls: [],
          requested: looksLikeDiagramRequest(c.q),
        },
        { decide, draw },
        { deadline: Date.now() + 240_000 },
      )
      let png: string | null = null
      if (out.status === 'created') {
        png = `${tag}-${c.id}.png`
        fs.writeFileSync(path.join(dir, png), out.png)
      }
      results.push({
        id: c.id,
        status: out.status,
        ms: Date.now() - t0,
        cost: out.calls.reduce((s, k) => s + calculateCost(k.model, k.usage), 0),
        reason: 'reason' in out ? out.reason : undefined,
        problems: 'problems' in out ? out.problems : undefined,
        // 鍵の一部が文言に入ることがあるので、文言は残さず、種類と状態コードだけを残す
        error:
          out.status === 'failed'
            ? (() => {
                const cause = (out.error as { cause?: { status?: number; code?: string; type?: string; name?: string } })?.cause
                return `${(out.error as Error)?.name} status=${cause?.status ?? '?'} code=${cause?.code ?? '?'} type=${cause?.type ?? '?'} name=${cause?.name ?? '?'}`
              })()
            : undefined,
        calls: out.calls.map((k) => ({ step: k.step, attempt: k.attempt, model: k.model, in: k.usage.inputTokens, out: k.usage.outputTokens, ms: k.latencyMs })),
        spec: out.status === 'created' ? out.spec : undefined,
        png,
      })
      fs.writeFileSync(path.join(dir, `results-${tag}.json`), JSON.stringify({ decide, draw, results }, null, 1))
      console.warn(`${c.id} ${out.status} ${Date.now() - t0}ms`)
    }
  },
  3_600_000,
)
