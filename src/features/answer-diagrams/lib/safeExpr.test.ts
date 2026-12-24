/** @file
 * 検証: 図のグラフ用の式の評価器（正しい値・教科書の書き方・不正な式はすべて例外）
 */
import { describe, it, expect } from 'vitest'
import { compileExpr, ExprError, EXPR_MAX_LENGTH } from './safeExpr'

const at = (src: string, x: number, v: 'x' | 't' = 'x') => compileExpr(src, v)(x)

describe('compileExpr: 値', () => {
  it('四則と累乗と優先順位', () => {
    expect(at('x^2 - 2*x - 3', 3)).toBe(0)
    expect(at('x^2 - 2*x - 3', -1)).toBe(0)
    expect(at('1 + 2 * 3', 0)).toBe(7)
    expect(at('(1 + 2) * 3', 0)).toBe(9)
    expect(at('2^3^2', 0)).toBe(512) // 右結合
    expect(at('-x^2', 3)).toBe(-9) // -(x^2)
    expect(at('2^-1', 0)).toBe(0.5)
  })

  it('省略された掛け算', () => {
    expect(at('2x', 3)).toBe(6)
    expect(at('2x^2', 3)).toBe(18)
    expect(at('3(x+1)', 1)).toBe(6)
    expect(at('2sin(x)', Math.PI / 2)).toBeCloseTo(2)
    expect(at('x(x-1)', 3)).toBe(6)
  })

  it('関数と定数', () => {
    expect(at('sin(pi/6)', 0)).toBeCloseTo(0.5)
    expect(at('cos(π)', 0)).toBeCloseTo(-1)
    expect(at('sqrt(x)', 9)).toBe(3)
    expect(at('ln(e)', 0)).toBeCloseTo(1)
    expect(at('exp(0)', 0)).toBe(1)
    expect(at('log10(1000)', 0)).toBeCloseTo(3)
    expect(at('log2(8)', 0)).toBeCloseTo(3)
    expect(at('abs(x)', -2)).toBe(2)
    expect(at('atan(1)*4', 0)).toBeCloseTo(Math.PI)
  })

  it('教科書の記号をそろえる（− × ÷ ² √）', () => {
    expect(at('x² − 1', 3)).toBe(8)
    expect(at('2×x÷4', 2)).toBe(1)
    expect(at('√(x)', 16)).toBe(4)
  })

  it('媒介変数 t（tan と取り違えない）', () => {
    expect(at('cos(t)', 0, 't')).toBe(1)
    expect(at('2t', 3, 't')).toBe(6)
    expect(at('tan(t)', Math.PI / 4, 't')).toBeCloseTo(1)
  })

  it('定義域の外と無限は NaN', () => {
    expect(at('sqrt(x)', -1)).toBeNaN()
    expect(at('ln(x)', 0)).toBeNaN()
    expect(at('1/x', 0)).toBeNaN()
  })
})

describe('compileExpr: 不正な式は例外', () => {
  const bad = [
    '',
    '   ',
    'constructor',
    '__proto__',
    'x.constructor',
    'process.exit(1)',
    'alert(1)',
    'y + 1', // 変数は x だけ
    'sin x', // 関数にはかっこが要る
    '(x + 1',
    'x + 1)',
    '2 +',
    '1.2.3',
    '2e3', // 指数表記は受け付けない
    'x2',
    'x; 1',
    'x[0]',
    'x, 1',
    '"x"',
    '`x`',
  ]
  it.each(bad)('%s', (src) => {
    expect(() => compileExpr(src)).toThrow(ExprError)
  })

  it('長すぎる式', () => {
    expect(() => compileExpr('x+'.repeat(EXPR_MAX_LENGTH) + 'x')).toThrow(ExprError)
  })

  it('ふつうの入れ子（かっこ6重・関数の中のかっこ）は通る', () => {
    expect(compileExpr('sqrt(1-(x/(2*(1+(x-1)))))')(1)).toBeCloseTo(Math.sqrt(0.5))
    expect(compileExpr('((((((x))))))')(3)).toBe(3)
    expect(compileExpr('('.repeat(30) + 'x' + ')'.repeat(30))(2)).toBe(2)
  })

  it('入れ子が深すぎる式', () => {
    expect(() => compileExpr('('.repeat(60) + 'x' + ')'.repeat(60))).toThrow(ExprError)
  })

  it('文字列以外', () => {
    expect(() => compileExpr(undefined as unknown as string)).toThrow(ExprError)
  })
})
