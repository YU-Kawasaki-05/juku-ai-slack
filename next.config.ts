import type { NextConfig } from 'next'

// Server Action の CSRF 保護（Origin/Host 一致検査）。本番では追加 origin を許可しない。
// 開発時のみ localhost を許可する（プロキシ経由や別ポートからのアクセス用）。
const isProduction = process.env.NODE_ENV === 'production'

const nextConfig: NextConfig = {
  // 図解の画像を作る resvg はネイティブの部品なので、バンドルせず node_modules から読む
  serverExternalPackages: ['@resvg/resvg-js'],
  // 図解の日本語フォントを、図を作る関数（Slack のイベント）に含める
  outputFileTracingIncludes: {
    '/api/slack/events': ['./assets/fonts/*.ttf'],
  },
  ...(isProduction
    ? {}
    : {
        experimental: {
          serverActions: {
            allowedOrigins: ['localhost:3000', '127.0.0.1:3000'],
          },
        },
      }),
}

export default nextConfig
