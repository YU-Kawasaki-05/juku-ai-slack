/** @file
 * 検証: モード別プロンプト構築（伴走者フレーミング + モード戦略 + プロフィール + 履歴）
 * @verifies AC-05-01, AC-05-02, AC-05-03, DEC-25
 */
import { describe, it, expect } from 'vitest'
import { buildPrompt } from './buildPrompt'
import type { LlmMessage } from './llm/types'

describe('buildPrompt', () => {
  const base = { question: '二次方程式の解き方は？', profileText: null, history: [] as LlmMessage[] }

  it('全モード共通で伴走者フレーミングを含む（DEC-25）', () => {
    const { system } = buildPrompt({ ...base, mode: 'socratic' })
    expect(system).toContain('伴走者')
    expect(system).toContain('APIキー') // 内部情報を出さないルール
  })

  // T-0110: Slack は標準 Markdown / LaTeX を正しく表示できない。変換層（formatForSlack）と
  // プロンプトの両方で防ぐ設計なので、プロンプト側の指示が消えたら気づけるようにする。
  // この指示が無いと、変換層が取りこぼした記法がそのまま生徒の画面に出る。
  it('全モード共通で Slack 向けの出力形式を指示する（T-0110）', () => {
    for (const mode of ['direct', 'socratic', 'confirmation'] as const) {
      const { system } = buildPrompt({ ...base, mode })
      expect(system).toContain('見出し記法')
      expect(system).toContain('二重アスタリスク')
      expect(system).toContain('LaTeX')
    }
  })

  it('direct は詳しく答えるときのワークド例題（条件・行動・目的）を指示（AC-05-02）', () => {
    const { system } = buildPrompt({ ...base, mode: 'direct' })
    expect(system).toContain('条件・行動・目的')
    expect(system).toContain('ワークド例題')
    expect(system).toContain('direct')
  })

  it('direct はまず要点を短く答え、最後に1つだけ詳しい解説が要るか尋ね、頼まれたら詳しく答える', () => {
    const { system } = buildPrompt({ ...base, mode: 'direct' })
    const direct = system.slice(system.indexOf('【今回のモード: direct'))
    expect(direct).toContain('2〜4文程度で端的に')
    expect(direct).toContain('例題は出さない')
    expect(direct).toContain('もっと詳しい解説（例題つき）がほしい？')
    expect(direct).toContain('問いを1つだけ')
    expect(direct).toContain('「詳しく」「例題」「もっと」')
    expect(direct).toContain('最後の問いは不要')
    expect(direct).not.toContain('確認質問は不要')
  })

  it('全モード共通でコードブロックに言語名を付けないよう指示する', () => {
    for (const mode of ['direct', 'socratic', 'confirmation'] as const) {
      const { system } = buildPrompt({ ...base, mode })
      expect(system).toContain('言語名を付けない')
    }
  })

  it('全モード共通で、グラフや図形を文字や記号で描かないよう指示する', () => {
    for (const mode of ['direct', 'socratic', 'confirmation'] as const) {
      const { system } = buildPrompt({ mode, question: 'q', profileText: null, history: [] })
      expect(system).toContain('グラフ・図形・座標平面を、文字や記号')
      expect(system).toContain('「図つき」「画像で」の解説を申し出ず、「図は描けない」とも断らない')
      expect(system).toContain('形は言葉と式で説明する')
    }
  })

  it('socratic は確認質問1問・末尾終了を指示（AC-05-03）', () => {
    const { system } = buildPrompt({ ...base, mode: 'socratic' })
    expect(system).toContain('1問だけ')
    expect(system).toContain('socratic')
  })

  it('confirmation は確認質問のみ', () => {
    const { system } = buildPrompt({ ...base, mode: 'confirmation' })
    expect(system).toContain('confirmation')
  })

  it('profileText があれば system に含める（無ければ含めない）', () => {
    const withProfile = buildPrompt({ ...base, mode: 'direct', profileText: '苦手: 計算ミスが多い' })
    expect(withProfile.system).toContain('計算ミスが多い')
    const without = buildPrompt({ ...base, mode: 'direct' })
    expect(without.system).not.toContain('この生徒のメモ')
  })

  it('画像があれば user メッセージをテキスト+画像パーツにする（FR-06）', () => {
    const { messages } = buildPrompt({
      ...base,
      mode: 'direct',
      imageDataUrls: ['data:image/png;base64,AAA', 'data:image/png;base64,BBB'],
    })
    const last = messages.at(-1)!
    expect(Array.isArray(last.content)).toBe(true)
    const parts = last.content as Array<{ type: string; text?: string; dataUrl?: string }>
    expect(parts[0]).toEqual({ type: 'text', text: base.question })
    expect(parts.filter((p) => p.type === 'image')).toHaveLength(2)
  })

  it('画像なしなら user content は文字列', () => {
    const { messages } = buildPrompt({ ...base, mode: 'direct' })
    expect(typeof messages.at(-1)!.content).toBe('string')
  })

  it('threadSummary があれば system に含める（無ければ含めない）（FR-20）', () => {
    const withSummary = buildPrompt({
      ...base,
      mode: 'socratic',
      threadSummary: '前半は二次関数の平方完成を練習した',
    })
    expect(withSummary.system).toContain('これまでの要約')
    expect(withSummary.system).toContain('平方完成を練習した')
    const without = buildPrompt({ ...base, mode: 'socratic' })
    expect(without.system).not.toContain('これまでの要約')
  })

  it('履歴の後に現在の質問を user として積む', () => {
    const history: LlmMessage[] = [
      { role: 'user', content: '前の質問' },
      { role: 'assistant', content: '前の回答' },
    ]
    const { messages } = buildPrompt({ ...base, mode: 'direct', history })
    expect(messages).toHaveLength(3)
    expect(messages[2]).toEqual({ role: 'user', content: base.question })
  })
})
