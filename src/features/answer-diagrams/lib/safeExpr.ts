/** @file
 * 機能: 図のグラフ用に、1変数の式の文字列を安全に評価する小さな評価器
 * 入力: 式の文字列（AI が書いたもの＝信頼しない）、変数名（'x' または 't'）
 * 出力: compileExpr → (value) => number（定義域の外は NaN）
 * 例外: 文法の外・長すぎ・深すぎは ExprError
 * 依存: なし（mathjs は使わない。プロパティ参照も eval も無いので、式からコードは動かない）
 */

export class ExprError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ExprError'
  }
}

export const EXPR_MAX_LENGTH = 200
const EXPR_MAX_DEPTH = 32
const EXPR_MAX_TOKENS = 200

type FnName =
  | 'sin' | 'cos' | 'tan' | 'asin' | 'acos' | 'atan'
  | 'sqrt' | 'abs' | 'exp' | 'ln' | 'log10' | 'log2' | 'floor' | 'ceil'

const FUNCTIONS: Record<FnName, (v: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sqrt: Math.sqrt,
  abs: Math.abs,
  exp: Math.exp,
  ln: Math.log,
  log10: Math.log10,
  log2: Math.log2,
  floor: Math.floor,
  ceil: Math.ceil,
}

// 長い名前から先に照合する（"asin" を "a"+"sin" に割らない・"exp" を "e"+... に割らない）
const NAMES = [...Object.keys(FUNCTIONS), 'pi'].sort((a, b) => b.length - a.length)

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'var' }
  | { kind: 'const'; value: number }
  | { kind: 'fn'; name: FnName }
  | { kind: 'op'; op: '+' | '-' | '*' | '/' | '^' }
  | { kind: 'lparen' }
  | { kind: 'rparen' }

type Node =
  | { t: 'num'; v: number }
  | { t: 'var' }
  | { t: 'neg'; a: Node }
  | { t: 'bin'; op: '+' | '-' | '*' | '/' | '^'; a: Node; b: Node }
  | { t: 'call'; fn: FnName; a: Node }

const SUPERSCRIPTS: Record<string, string> = { '²': '^2', '³': '^3' }

/** 教科書の書き方を ASCII にそろえる（− × ÷ · ² ³ √） */
function normalize(src: string): string {
  return src
    .replace(/[−–]/g, '-')
    .replace(/[×·]/g, '*')
    .replace(/÷/g, '/')
    .replace(/[²³]/g, (c) => SUPERSCRIPTS[c])
    .replace(/√/g, 'sqrt')
}

function tokenize(src: string, variable: string): Token[] {
  const s = normalize(src)
  const tokens: Token[] = []
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (c === ' ' || c === '\t') {
      i++
      continue
    }
    if (/[0-9.]/.test(c)) {
      // 指数表記（2e3）は受け付けない（定数 e と紛れるため）
      const m = /^(?:\d+\.?\d*|\.\d+)/.exec(s.slice(i))
      if (!m) throw new ExprError(`数の書き方が不正: ${s.slice(i, i + 10)}`)
      const value = Number(m[0])
      if (!Number.isFinite(value)) throw new ExprError('数が大きすぎる')
      // "1.2.3"・"2e3"・"x2" のように、数が数・文字・閉じかっこの直後に来る書き方は、黙って掛け算にしない
      const prevKind = tokens[tokens.length - 1]?.kind
      if (prevKind === 'num' || prevKind === 'var' || prevKind === 'const' || prevKind === 'rparen') {
        throw new ExprError(`数の書き方が不正: ${m[0]}`)
      }
      tokens.push({ kind: 'num', value })
      i += m[0].length
    } else if (c === 'π') {
      tokens.push({ kind: 'const', value: Math.PI })
      i++
    } else if (/[a-zA-Z]/.test(c)) {
      const rest = s.slice(i)
      const name = NAMES.find((n) => rest.startsWith(n))
      if (name === 'pi') {
        tokens.push({ kind: 'const', value: Math.PI })
        i += 2
      } else if (name) {
        tokens.push({ kind: 'fn', name: name as FnName })
        i += name.length
      } else if (c === variable) {
        tokens.push({ kind: 'var' })
        i++
      } else if (c === 'e') {
        tokens.push({ kind: 'const', value: Math.E })
        i++
      } else {
        throw new ExprError(`使えない名前: ${rest.slice(0, 10)}`)
      }
    } else if (c === '+' || c === '-' || c === '*' || c === '/' || c === '^') {
      tokens.push({ kind: 'op', op: c })
      i++
    } else if (c === '(') {
      tokens.push({ kind: 'lparen' })
      i++
    } else if (c === ')') {
      tokens.push({ kind: 'rparen' })
      i++
    } else {
      throw new ExprError(`使えない文字: ${c}`)
    }
    if (tokens.length > EXPR_MAX_TOKENS) throw new ExprError('式が長すぎる')
  }
  return tokens
}

class Parser {
  private pos = 0
  constructor(private readonly tokens: Token[]) {}

  parse(): Node {
    const node = this.expr(0)
    if (this.pos !== this.tokens.length) throw new ExprError('式の終わりに余分なものがある')
    return node
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos]
  }

  private guard(depth: number): void {
    if (depth > EXPR_MAX_DEPTH) throw new ExprError('式の入れ子が深すぎる')
  }

  private expr(depth: number): Node {
    this.guard(depth)
    let node = this.term(depth + 1)
    for (let t = this.peek(); t?.kind === 'op' && (t.op === '+' || t.op === '-'); t = this.peek()) {
      this.pos++
      node = { t: 'bin', op: t.op, a: node, b: this.term(depth + 1) }
    }
    return node
  }

  private startsPrimary(t: Token | undefined): boolean {
    return !!t && (t.kind === 'num' || t.kind === 'var' || t.kind === 'const' || t.kind === 'fn' || t.kind === 'lparen')
  }

  private term(depth: number): Node {
    this.guard(depth)
    let node = this.unary(depth + 1)
    for (;;) {
      const t = this.peek()
      if (t?.kind === 'op' && (t.op === '*' || t.op === '/')) {
        this.pos++
        node = { t: 'bin', op: t.op, a: node, b: this.unary(depth + 1) }
      } else if (this.startsPrimary(t)) {
        // 省略された掛け算（2x・3(x+1)・2sin(x)）
        node = { t: 'bin', op: '*', a: node, b: this.power(depth + 1) }
      } else {
        return node
      }
    }
  }

  private unary(depth: number): Node {
    this.guard(depth)
    const t = this.peek()
    if (t?.kind === 'op' && (t.op === '-' || t.op === '+')) {
      this.pos++
      const a = this.unary(depth + 1)
      return t.op === '-' ? { t: 'neg', a } : a
    }
    return this.power(depth + 1)
  }

  private power(depth: number): Node {
    this.guard(depth)
    const base = this.primary(depth + 1)
    const t = this.peek()
    if (t?.kind === 'op' && t.op === '^') {
      this.pos++
      // 右結合。指数の側は単項マイナスを許す（2^-1）
      return { t: 'bin', op: '^', a: base, b: this.unary(depth + 1) }
    }
    return base
  }

  private primary(depth: number): Node {
    this.guard(depth)
    const t = this.peek()
    if (!t) throw new ExprError('式が途中で終わっている')
    this.pos++
    switch (t.kind) {
      case 'num':
        return { t: 'num', v: t.value }
      case 'const':
        return { t: 'num', v: t.value }
      case 'var':
        return { t: 'var' }
      case 'fn': {
        if (this.peek()?.kind !== 'lparen') throw new ExprError(`${t.name} のあとには ( が要る`)
        this.pos++
        const a = this.expr(depth + 1)
        if (this.peek()?.kind !== 'rparen') throw new ExprError(') が足りない')
        this.pos++
        return { t: 'call', fn: t.name, a }
      }
      case 'lparen': {
        const a = this.expr(depth + 1)
        if (this.peek()?.kind !== 'rparen') throw new ExprError(') が足りない')
        this.pos++
        return a
      }
      default:
        throw new ExprError('式の書き方が不正')
    }
  }
}

function evaluate(node: Node, value: number): number {
  switch (node.t) {
    case 'num':
      return node.v
    case 'var':
      return value
    case 'neg':
      return -evaluate(node.a, value)
    case 'call':
      return FUNCTIONS[node.fn](evaluate(node.a, value))
    case 'bin': {
      const a = evaluate(node.a, value)
      const b = evaluate(node.b, value)
      switch (node.op) {
        case '+':
          return a + b
        case '-':
          return a - b
        case '*':
          return a * b
        case '/':
          return a / b
        case '^':
          return Math.pow(a, b)
      }
    }
  }
}

/** 式を一度だけ解析し、値を何度でも計算できる関数を返す。定義域の外は NaN（無限も NaN にそろえる） */
export function compileExpr(src: string, variable: 'x' | 't' = 'x'): (value: number) => number {
  if (typeof src !== 'string' || src.trim().length === 0) throw new ExprError('式が空')
  if (src.length > EXPR_MAX_LENGTH) throw new ExprError('式が長すぎる')
  const ast = new Parser(tokenize(src, variable)).parse()
  return (value: number) => {
    const y = evaluate(ast, value)
    return Number.isFinite(y) ? y : NaN
  }
}
