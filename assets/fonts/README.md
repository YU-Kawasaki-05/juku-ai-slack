# フォント

図解（`src/features/answer-diagrams`）の画像に日本語のラベルを描くためのフォント。

- Noto Sans JP（Regular・Bold）。ライセンスは SIL Open Font License 1.1（`OFL.txt`）。
- 取得元: npm の `@expo-google-fonts/noto-sans-jp@0.4.4`（Google Fonts の静的インスタンス）から TTF だけを取り出した。
- Vercel の関数に含めるため、`next.config.ts` の `outputFileTracingIncludes` で指定している。
