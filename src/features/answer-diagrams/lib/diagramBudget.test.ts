/** @file
 * 検証: 図解の今月の費用（JST の月初から・図の行だけ・頁を分けて全部足す・2万行を超えたら超えた扱い・読めなければ null）とスレッドの回数
 */
import { describe, it, expect } from 'vitest'
import { getMonthDiagramSpendUsd, countThreadDiagramDraws } from './diagramBudget'

function fakeDb(result: { data?: unknown[] | null; count?: number | null; error?: unknown; pages?: unknown[][] }) {
  const calls: Array<[string, unknown[]]> = []
  const chain: Record<string, unknown> = {}
  let page = 0
  for (const m of ['select', 'like', 'gte', 'eq', 'range', 'order']) {
    chain[m] = (...args: unknown[]) => {
      calls.push([m, args])
      return chain
    }
  }
  chain.then = (onF: (r: unknown) => unknown) =>
    onF({ data: result.pages ? (result.pages[page++] ?? []) : (result.data ?? null), count: result.count ?? null, error: result.error ?? null })
  const db = { from: (t: string) => (calls.push(['from', [t]]), chain) } as never
  return { db, calls }
}

describe('getMonthDiagramSpendUsd', () => {
  it('JST の月初から、図の行の費用を足す', async () => {
    const { db, calls } = fakeDb({ data: [{ estimated_cost: 0.01 }, { estimated_cost: '0.02' }] })
    // 2026-12-31T16:00Z は JST で 2027-01-01 01:00 → 月初は 2026-12-31T15:00Z
    const spent = await getMonthDiagramSpendUsd(db, Date.parse('2026-12-31T16:00:00Z'))
    expect(spent).toBeCloseTo(0.03)
    expect(calls).toContainEqual(['from', ['ai_usage_logs']])
    expect(calls).toContainEqual(['like', ['message_ts', '%-diagram-%']])
    expect(calls).toContainEqual(['gte', ['created_at', '2026-12-31T15:00:00.000Z']])
  })

  it('1000 行を超えても頁を分けて全部足す（月の途中で止まらない）', async () => {
    const full = Array.from({ length: 1000 }, () => ({ estimated_cost: 0.001 }))
    const { db, calls } = fakeDb({ pages: [full, full, [{ estimated_cost: 0.5 }]] })
    expect(await getMonthDiagramSpendUsd(db)).toBeCloseTo(2.5)
    expect(calls.filter(([m]) => m === 'range').map(([, a]) => a)).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
  })

  it('2万行を超えて数え切れないときは超えたとみなす', async () => {
    const full = Array.from({ length: 1000 }, () => ({ estimated_cost: 0 }))
    const { db } = fakeDb({ pages: Array.from({ length: 20 }, () => full) })
    expect(await getMonthDiagramSpendUsd(db)).toBe(Number.POSITIVE_INFINITY)
  })

  it('読めなければ null', async () => {
    const { db } = fakeDb({ error: { message: 'x' } })
    expect(await getMonthDiagramSpendUsd(db)).toBeNull()
  })
})

describe('countThreadDiagramDraws', () => {
  it('このスレッドの1回目の描画の行を数える', async () => {
    const { db, calls } = fakeDb({ count: 2 })
    expect(await countThreadDiagramDraws(db, 'C1', '100.1')).toBe(2)
    expect(calls).toContainEqual(['eq', ['slack_channel_id', 'C1']])
    expect(calls).toContainEqual(['eq', ['thread_ts', '100.1']])
    expect(calls).toContainEqual(['like', ['message_ts', '%-diagram-draw-1']])
  })

  it('読めなければ null', async () => {
    const { db } = fakeDb({ error: { message: 'x' } })
    expect(await countThreadDiagramDraws(db, 'C1', '1')).toBeNull()
  })
})
