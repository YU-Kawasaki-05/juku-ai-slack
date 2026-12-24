/** @file
 * 機能: SVG 文字列を PNG にする（@resvg/resvg-js・同梱の Noto Sans JP）
 * 入力: renderPlot が作った SVG 文字列
 * 出力: PNG の Buffer（幅 1200px・白背景）
 * 例外: resvg が SVG を読めなければ例外（呼び出し側で「描き直し」に回す）
 * 依存: @resvg/resvg-js（next.config.ts の serverExternalPackages）、assets/fonts（outputFileTracingIncludes）
 * セキュリティ: システムのフォントは読まない。外部画像の解決（resolveImage）は実装しない＝外を読みに行かない
 */
import path from 'node:path'

export const DIAGRAM_FONT_FAMILY = 'Noto Sans JP'
const PNG_WIDTH = 1200

export function diagramFontFiles(): string[] {
  const dir = path.join(process.cwd(), 'assets', 'fonts')
  return [path.join(dir, 'NotoSansJP-Regular.ttf'), path.join(dir, 'NotoSansJP-Bold.ttf')]
}

/**
 * resvg はネイティブの部品なので、ここで初めて読み込む。読み込みに失敗しても、
 * 例外は図の処理の中だけに留まり、文字の答えの処理（イベントのルート全体）は落ちない
 */
export async function renderSvgToPng(svg: string): Promise<Buffer> {
  const { Resvg } = await import('@resvg/resvg-js')
  const resvg = new Resvg(svg, {
    background: '#ffffff',
    fitTo: { mode: 'width', value: PNG_WIDTH },
    font: {
      fontFiles: diagramFontFiles(),
      loadSystemFonts: false,
      defaultFontFamily: DIAGRAM_FONT_FAMILY,
      sansSerifFamily: DIAGRAM_FONT_FAMILY,
    },
  })
  return resvg.render().asPng()
}
