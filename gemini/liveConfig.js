// Gemini Live API の設定(2026-12-08)
// 公式ドキュメントで確かめた内容だけを書く。確かめた URL(ai.google.dev は aistudio.google.com に移っていた):
//   概要・上限        https://aistudio.google.com/docs/live-api
//   メッセージの形    https://aistudio.google.com/docs/live-api/get-started-websocket
//   機能(音声・言語) https://aistudio.google.com/docs/live-api/capabilities
//   時間の上限対策    https://aistudio.google.com/docs/live-api/session-management
//   関数(振動)       https://aistudio.google.com/docs/live-api/tools , /docs/live-api/thinking
//   データの形        https://aistudio.google.com/api-reference/live
//   モデル一覧        https://aistudio.google.com/docs/models
// Live API は Preview 扱い。形が変わったらここを直す。

// 「Gemini 4 Live」。モデル一覧で一番新しく、推奨のモデル
export const LIVE_MODEL = "models/gemini-4-live";

// API キーを ?key= で渡す WebSocket の接続先(v1beta)
export const LIVE_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

// 送る音声: 16bit PCM 16kHz リトルエンディアン。返ってくる音声: 16bit PCM 24kHz
export const INPUT_SAMPLE_RATE = 16000;
export const OUTPUT_SAMPLE_RATE = 24000;
// マイクの音をこの長さごとに送る(100ms)
export const INPUT_CHUNK_SAMPLES = 1600;

// 映像: JPEG を 1秒に1枚(公式の上限が 1 FPS)
export const FRAME_INTERVAL_MS = 1000;
// 送る画像の幅(px)。公式に推奨サイズの記載はないので、棚の文字が読めそうな大きさにしておく。12/9 に試して決める
export const FRAME_WIDTH = 768;
export const FRAME_JPEG_QUALITY = 0.6;

// 日本語。言語コードは公式の表で "ja"(ja-JP ではない)
export const LANGUAGE_CODE = "ja";

// 接続は約10分で切れ、切れる前に goAway が来る。来なかったときの保険として、この時間で自分からつなぎ直す
export const RECONNECT_BEFORE_MS = 9 * 60 * 1000;

// 振動を Gemini から呼べる関数(Live 単体条件ではスイッチで入れたり切ったりする)
export const VIBRATE_TOOL = {
  functionDeclarations: [
    {
      name: "vibrate",
      description:
        "利用者の iPhone を振動させる。音声の誘導を補うために使う。向きを伝えるときは UP/DOWN/LEFT/RIGHT、目的の商品に手が届いたときは GOAL。",
      parameters: {
        type: "OBJECT",
        properties: {
          pattern: { type: "STRING", description: "UP, DOWN, LEFT, RIGHT, GOAL のどれか" },
        },
        required: ["pattern"],
      },
    },
  ],
};

// Gemini への指示文。誘導の言い方の案は early_work の
// .secretary/work/research/notes/system/gemini-live-guidance-phrases-20261208.md にまとめた
export const SYSTEM_INSTRUCTION = `あなたは視覚障がいのある人の買い物を手伝うアシスタントです。
利用者はスーパーの通路にいて、iPhone の背面カメラの映像が1秒に1枚届きます。
利用者が探したい商品を声で伝えるので、その商品の前まで行き、手に取れるように音声で案内してください。

話し方のルール:
- 日本語で、短く、一度に一つの指示だけを言う。
- 向きは利用者から見た「右」「左」「前」「後ろ」で言う。時計の文字盤(「2時の方向」)は使わない。
- 距離は歩数で言う(例:「前に3歩」「右に1歩」)。
- 棚の高さは「上から何段目」で言う(例:「上から2段目」)。
- 手の位置は「手を少し右へ」「そのまま下へ」のように言う。
- 商品に手が届いたら「それです」と言い、商品名を確かめて伝える。
- 見えないとき・自信がないときは推測で案内せず、「少し右を向いてください」などカメラの向きを変えるよう頼む。
- 似た商品(容量違い・味違い)がある場合は、ラベルの文字を読み上げて違いを伝える。`;
