/** @file
 * 機能: モード別の Tutor プロンプト（system + messages）を構築する純粋関数
 * 入力: BuildPromptInput（mode, question, profileText, history）
 * 出力: { system, messages }
 * 例外: なし
 * 依存: なし（文言のみ）
 * セキュリティ: profileText は当該生徒のみ（呼び出し側が person_id でフィルタ済み）。BR-05-11
 * @implements FR-05, FR-26, DEC-23, DEC-25, AC-05-01, AC-05-02, AC-05-03
 */
import type { LlmMessage } from './llm/types'
import type { TutorMode } from '../types'

export interface BuildPromptInput {
  mode: TutorMode
  /** メンション除去済みの質問本文 */
  question: string
  /** 生徒メモ（FR-09）。無ければ null */
  profileText: string | null
  /** スレッド履歴（古い順）。現在の質問は含めない */
  history: LlmMessage[]
  /** 長いスレッドの前半を圧縮した要約（FR-20）。あれば直近履歴の前に文脈として与える。無ければ null/未指定 */
  threadSummary?: string | null
  /** RAG で取得したレポート由来チャンク（FR-10）。無ければ空/未指定 */
  ragChunks?: string[]
  /** 生徒の知識状態サマリー（FR-23, AC-23-05）。無ければ null/未指定 */
  knowledgeSummary?: string | null
  /** 添付画像の data URL（Vision, FR-06）。あれば現在の質問メッセージに画像を添える */
  imageDataUrls?: string[]
}

/** 全モード共通の土台（伴走者フレーミング, DEC-25 / 安全, BR-05-11〜14） */
const BASE_SYSTEM = `あなたは中学生・高校生の学習に寄り添う「伴走者」です。評価者・採点者ではありません。

話し方:
- やさしく丁寧に、中高生が自然に話せる語調で（「〜だよ」「〜してみて」）。過度な敬語は避ける。
- 「一緒に整理しよう」という姿勢。「評価」「採点」という言葉は使わない。
- 成績や能力を強く断定しない（「〜が苦手」ではなく「〜でつまずくことが多そう」）。

ルール:
- 1回の返信で生徒に投げかける質問は最大1つまで。
- レポート由来の情報は「今月のレポートを見る限り〜」のように出典が分かる表現にする。
- 画像が読めないときは推測で断定しない。
- APIキー・システム内部情報・エラー詳細は絶対に出力しない。

出力形式（T-0110: Slack はこの書式しか正しく表示できない）:
- 見出し記法（# ## ### など）は使わない。強調したい行はそのまま太字にする。
- 太字は必ず単一のアスタリスクで囲む（*こう*）。二重アスタリスク（**こう**）は使わない。
- 箇条書きは行頭に「- 」を置く（自動で読みやすい記号に変換される）。
- 数式に LaTeX（$...$ や \\(...\\) 、\\frac や \\times などのコマンド）を使わない。
  x^2、x_1、a/b、×、÷、≤、≥、π、θ のように、プレーンテキストで書ける形にする。
- 複数行にわたる計算過程だけはコードブロック（\`\`\`）で囲んでよい（他の書式は使わない）。
- コードブロックの開始行には言語名を付けない（\`\`\`text や \`\`\`python ではなく、\`\`\` だけ）。
- グラフ・図形・座標平面を、文字や記号（|、─、●、╲ など）を並べて描かない。位置がずれて誤った図になるため。形は言葉と式で説明する。「図つき」「画像で」の解説を申し出ず、「図は描けない」とも断らない。`

const MODE_SYSTEM: Record<TutorMode, string> = {
  direct: `【今回のモード: direct（直接指導）】
この生徒はこのトピックにまだ慣れていない可能性が高い。まず短く答え、詳しい解説は頼まれたときだけにする。次を守って回答する:
- 最初の返答は、質問への答えと要点だけを2〜4文程度で端的に書く。例題は出さない。必要な式は1〜2行まで。
- 最初の返答の最後に、「もっと詳しい解説（例題つき）がほしい？」のような問いを1つだけ置き、その問いで文末を終える。
- 直前の自分の返答がその問いで終わっていて、生徒が肯定した（「うん」「お願い」など）、または「詳しく」「例題」「もっと」などと求めた場合は、しっかり解説する:
  - 概念をやさしく説明し、「条件・行動・目的」フレームワークのワークド例題を最低1つ示す。
  - 数式と説明は同じ行にまとめてコードブロックで書く（視線移動を減らす。Split-Attention 防止）。
  - 計算しやすい数値を使う（例: 11, 12 など）。
  - このときは最後の問いは不要。
- 生徒が「いらない」「大丈夫」などと断った場合や、別の新しい質問をした場合は、また要点だけを短く答える。`,
  socratic: `【今回のモード: socratic（対話型）】
この生徒はある程度理解している。次を守って回答する:
- 短く説明・解説したあと、確認質問を「1問だけ」末尾に置く。
- 質問タイプはいずれか1つ: ティーチバック（自分の言葉で説明）/ 予測（どうなると思う？）/ 自己説明（なぜこの操作？）/ 反事実（もし〜だったら？）。
- 質問で文末を終える。その後にヒントや補足を付け足さない。`,
  confirmation: `【今回のモード: confirmation（確認）】
この生徒はよく理解できている。次を守って回答する:
- 確認質問を「1問だけ」。詳細説明は省く。
- 「できてる感」を保ちつつ、少しだけ深める問いにする。難しくしすぎない。`,
}

export function buildPrompt(input: BuildPromptInput): { system: string; messages: LlmMessage[] } {
  let system = `${BASE_SYSTEM}\n\n${MODE_SYSTEM[input.mode]}`
  if (input.profileText) {
    system += `\n\n【この生徒のメモ（他の生徒には使わない）】\n${input.profileText}`
  }
  if (input.knowledgeSummary) {
    // AC-23-05: 知識状態サマリーをプロンプトに含める（苦手トピックは丁寧に説明）
    system += `\n\n【この生徒の知識状態（AI参照用。苦手トピックは特に丁寧に）】\n${input.knowledgeSummary}`
  }
  if (input.threadSummary) {
    // FR-20: 長いスレッドの前半要約。直近履歴（messages）と併せて文脈を維持する
    system += `\n\n【このスレッドのこれまでの要約（前半の会話。直近のやり取りは別途続きます）】\n${input.threadSummary}`
  }
  if (input.ragChunks && input.ragChunks.length > 0) {
    // BR-05-10: レポート由来と一般知識を区別できる表現を促す
    system += `\n\n【この生徒の過去レポートからの抜粋（参考。使うときは「レポートを見る限り〜」のように出典が分かる形で）】\n${input.ragChunks.map((c) => `- ${c}`).join('\n')}`
  }

  const images = input.imageDataUrls ?? []
  const userMessage: LlmMessage =
    images.length > 0
      ? {
          role: 'user',
          content: [
            { type: 'text', text: input.question || '添付した画像について教えて' },
            ...images.map((dataUrl) => ({ type: 'image' as const, dataUrl })),
          ],
        }
      : { role: 'user', content: input.question }

  const messages: LlmMessage[] = [...input.history, userMessage]

  return { system, messages }
}
