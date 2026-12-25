/** @file
 * 検証: 図解の設定の読み方（既定は切・どんな値でも例外を投げない）
 */
import { describe, it, expect } from 'vitest'
import { readDiagramConfig, DEFAULT_DIAGRAM_MONTHLY_BUDGET_USD } from './config'

describe('readDiagramConfig', () => {
  it('何も無ければ切・全チャンネル・上限は既定', () => {
    expect(readDiagramConfig({})).toEqual({
      enabled: false,
      channelIds: null,
      mode: 'auto',
      budgetUsd: DEFAULT_DIAGRAM_MONTHLY_BUDGET_USD,
      decideModel: null,
      drawModel: null,
    })
  })

  it.each([
    ['true', true],
    [' true ', true],
    ['false', false],
    ['1', false],
    ['yes', false],
    ['TRUE', false],
    ['', false],
  ])('DIAGRAMS_ENABLED=%j → %s', (v, expected) => {
    expect(readDiagramConfig({ DIAGRAMS_ENABLED: v }).enabled).toBe(expected)
  })

  it.each([
    ['request', 'request'],
    [' request ', 'request'],
    ['auto', 'auto'],
    ['REQUEST', 'auto'],
    ['always', 'auto'],
    ['', 'auto'],
    [undefined, 'auto'],
  ])('DIAGRAM_MODE=%j → %s（request 以外は auto）', (v, expected) => {
    expect(readDiagramConfig({ DIAGRAM_MODE: v }).mode).toBe(expected)
  })

  it('チャンネルは空要素と空白を除く。空なら全チャンネル', () => {
    expect(readDiagramConfig({ DIAGRAMS_CHANNEL_IDS: ' C1, ,C2 ,' }).channelIds).toEqual(['C1', 'C2'])
    expect(readDiagramConfig({ DIAGRAMS_CHANNEL_IDS: ' , ' }).channelIds).toBeNull()
  })

  it('上限は数にできなければ既定。負の数も既定', () => {
    expect(readDiagramConfig({ DIAGRAM_MONTHLY_BUDGET_USD: '3.5' }).budgetUsd).toBe(3.5)
    expect(readDiagramConfig({ DIAGRAM_MONTHLY_BUDGET_USD: 'abc' }).budgetUsd).toBe(DEFAULT_DIAGRAM_MONTHLY_BUDGET_USD)
    expect(readDiagramConfig({ DIAGRAM_MONTHLY_BUDGET_USD: '-1' }).budgetUsd).toBe(DEFAULT_DIAGRAM_MONTHLY_BUDGET_USD)
    expect(readDiagramConfig({ DIAGRAM_MONTHLY_BUDGET_USD: '0' }).budgetUsd).toBe(0)
  })

  it('描くモデルは LLM_MODEL_DIAGRAM、無ければ LLM_MODEL_COMPLEX（DEFAULT には落とさない）', () => {
    expect(readDiagramConfig({ LLM_MODEL_DIAGRAM: 'a', LLM_MODEL_COMPLEX: 'b' }).drawModel).toBe('a')
    expect(readDiagramConfig({ LLM_MODEL_COMPLEX: 'b', LLM_MODEL_DEFAULT: 'c' }).drawModel).toBe('b')
    expect(readDiagramConfig({ LLM_MODEL_DEFAULT: 'c' }).drawModel).toBeNull()
    expect(readDiagramConfig({ LLM_MODEL_DEFAULT: 'c' }).decideModel).toBe('c')
  })
})
