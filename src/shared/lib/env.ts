// クライアントバンドルへの誤取り込みをビルド時に検知する（シークレット集約ファイル）
import 'server-only'
import { z } from 'zod'

const envSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SLACK_BOT_TOKEN: z.string().min(1),
  SLACK_SIGNING_SECRET: z.string().min(1),
  SLACK_BOT_USER_ID: z.string().min(1),
  // 管理画面のエラー詳細から Slack スレッドを開くリンク用（任意。未設定ならリンク非表示）
  SLACK_WORKSPACE_URL: z.string().url().optional(),
  // 運用アラートの通知先チャンネル ID（DEC-15: kill_switch の停止・再開通知）。
  // 任意にしているのは、未設定で env のパースが落ちると Slack 連携ごと 500 になるため。
  // 未設定時は通知をスキップして console.warn のみ（切替操作自体は成功する）
  SLACK_ALERTS_CHANNEL_ID: z.string().min(1).optional(),
  // Slack Web API の向き先差し替え（受け入れテストのモックサーバー用）。
  // セキュリティ: Bot Token の流出経路にしないため、ループバック宛て以外は client.ts 側で拒否する。
  SLACK_API_BASE_URL: z.string().url().optional(),

  // LLM プロバイダ非依存設定（OpenAI 互換: OpenRouter / DeepSeek / OpenAI など）。
  // 実行時に LLM を呼ぶ箇所で存在チェックする（未確定でもビルド/他機能を壊さないため optional）
  LLM_API_KEY: z.string().min(1).optional(),
  LLM_BASE_URL: z.string().url().optional(),
  LLM_MODEL_DEFAULT: z.string().min(1).optional(),
  LLM_MODEL_COMPLEX: z.string().min(1).optional(),
  // Embedding（RAG）。プロバイダ非依存。未設定時は RAG をスキップ（チャンクなしで回答）
  EMBEDDING_API_KEY: z.string().min(1).optional(),
  EMBEDDING_BASE_URL: z.string().url().optional(),
  EMBEDDING_MODEL: z.string().min(1).optional(),
  // Anthropic 直アダプタを使う場合のみ
  ANTHROPIC_API_KEY: z.string().min(1).optional(),

  // 図解（answer-diagrams）。どれも任意の文字列として受け、解釈は readDiagramConfig が行う。
  // ここで型を厳しくすると、値の書き間違い1つで env のパースが落ち、Slack 連携ごと止まるため
  DIAGRAMS_ENABLED: z.string().optional(),
  DIAGRAMS_CHANNEL_IDS: z.string().optional(),
  DIAGRAM_MONTHLY_BUDGET_USD: z.string().optional(),
  DIAGRAM_MODE: z.string().optional(),
  LLM_MODEL_DIAGRAM: z.string().optional(),

  // 保護者メール送信（FR-08 想定）。現時点でコード上の利用箇所はゼロのため optional。
  // 必須にすると未設定環境で env のパースが落ち、Slack 連携ごと 500 になる
  RESEND_API_KEY: z.string().min(1).optional(),
  RESEND_FROM_EMAIL: z.string().email().optional(),
})

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  const missing = parsed.error.issues.map((i) => i.path.join('.')).join(', ')
  throw new Error(`Missing or invalid env vars: ${missing}`)
}

export const env = parsed.data
