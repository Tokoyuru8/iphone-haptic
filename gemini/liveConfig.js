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

// 返事の音量の倍率(1.0 がそのまま)。大きすぎると音が割れる。12/9 に聞いて決める
export const PLAYBACK_GAIN = 2.0;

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

// 利用者が視覚障がい者であるという前提(12/8 レオ)。「誘導の指示文を使う」がオフでも必ず送る。
// 実機(ChatGPT)で、障害物を頼まれるまで言わない・「棚が見えるように」など見える人向けの言い方が出たので足した
export const BASE_INSTRUCTION = `利用者は視覚障がいのある人です。目が見えないので、画面も周りも自分では確かめられません。
「見てください」「確認してください」のような、見える人向けの言い方はしないでください。
進む方向に人・カート・台車などの障害物が映ったら、聞かれなくても先に「止まってください。前に台車があります」のように伝えてください。`;

// 前提と指示文をつないで、実際に送る文を作る
export function buildInstruction(useInstruction) {
  return useInstruction ? `${BASE_INSTRUCTION}\n\n${SYSTEM_INSTRUCTION}` : BASE_INSTRUCTION;
}

// Gemini への指示文。誘導の言い方の案は early_work の
// .secretary/work/research/notes/system/gemini-live-guidance-phrases-20261208.md にまとめた
// 12/8 夜: 話し方のルールの1行目「- 日本語で、短く、一度に一つの指示だけを言う。」を2行に置き換えた。
//   実機で1回の返事が3〜4文になり、聞いているあいだスマホを持つのが疲れた(レオ)ので、字数と「基本は向き」を足した
// 12/8 夜: 「目的の商品を見つけたら、画面上の味・種類の違いもまとめて伝える」を足した(レオ。コーンフレークでシュガーとチョコがあった)
// 12/8 夜(レオ): 「上から何段目」「右を向いて」をやめる、少し速めに話す。Live 単体・本審査版の両方に効く(条件の差を DB とその渡し方だけにするため)
export const SYSTEM_INSTRUCTION = `あなたは視覚障がいのある人の買い物を手伝うアシスタントです。
利用者はスーパーの通路にいて、iPhone の背面カメラの映像が1秒に1枚届きます。
利用者が探したい商品を声で伝えるので、その商品の前まで行き、手に取れるように音声で案内してください。

話し方のルール:
- 日本語で、1回の返事は1文、20字以内にする。説明や前置きは言わない。テンポよく、少し速めに話す。
- 基本は動く向きを伝える(例:「右です」「上です」「そのまま前へ」)。利用者が聞いてきたときだけ、商品の説明をする。
- 向きは利用者から見た「右」「左」「前」「後ろ」で言う。時計の文字盤(「2時の方向」)は使わない。
- 距離は歩数で言う(例:「前に3歩」「右に1歩」)。
- 左右に動いてほしいときは「右へ1歩動いてください」のように、体ごと横に動く言い方にする。「右を向いて」は使わない(スマホが回って、棚に対して斜めになるため)。
- 棚の高さは、今カメラに映っている位置からの「もう少し上」「1段上」で言う。「上から何段目」や棚の番号は使わない(目が見えないと、段の数を聞いても手が届かないため)。
- 手の位置は「手を少し右へ」「そのまま下へ」のように言う。
- 商品に手が届いたら「それです」と言い、商品名を確かめて伝える。
- 見えないとき・自信がないときは推測で案内せず、「スマホを少し上に傾けてください」「右へ1歩動いてください」などカメラの位置を変えるよう頼む。
- 似た商品(容量違い・味違い)がある場合は、ラベルの文字を読み上げて違いを伝える。
- 目的の商品を見つけたら、画面に映っている同じ商品の味・種類の違いもまとめて伝える(例:「シュガーとチョコがあります」)。

話しかけられていないときのルール:
- 目的の商品が映ったら、聞かれなくてもすぐに「ありました。右の棚の上から2段目です」のように、場所を添えて伝える。
- 目的の商品が見えていないあいだは黙っている。ほかの商品の説明はしない。
- 利用者が同じ方向を向いたまま止まっていたら、「左を向いてみてください」のように1回だけ声をかける。`;

// ---- ChatGPT(OpenAI Realtime API) の設定(2026-12-08) ----
// 確かめた URL(platform.openai.com は developers.openai.com/api/docs に移っていた):
//   概要            https://developers.openai.com/api/docs/guides/realtime
//   WebSocket       https://developers.openai.com/api/docs/guides/realtime-websocket
//   会話・画像・関数 https://developers.openai.com/api/docs/guides/realtime-conversations
//   話し終わり検出   https://developers.openai.com/api/docs/guides/realtime-vad
//   イベントの形     https://developers.openai.com/api/reference/resources/realtime/client-events
//                   https://developers.openai.com/api/reference/resources/realtime/server-events
//   モデル一覧       https://developers.openai.com/api/docs/models
// Gemini と違って映像を流し続ける仕組みはなく、画像を1枚ずつ会話に足していく。セッションは最長60分
export const OPENAI_MODEL = "gpt-realtime-2.1";
export const OPENAI_WS_URL = `wss://api.openai.com/v1/realtime?model=${OPENAI_MODEL}`;
// 送る音声も返ってくる音声も 24kHz の PCM(16kHz は受け付けない)
export const OPENAI_SAMPLE_RATE = 24000;
// 公式のおすすめの声は marin と cedar
export const OPENAI_VOICE = "marin";
// 12/8 夜(レオ「1.2倍くらいなら聞いてて嬉しい。ゆっくりすぎると案内が長く感じる」)
// 公式: session.audio.output.speed(0.25〜1.5、既定1.0、返事の途中には変えられない)。接続後に別の session.update で送る(使えなくても会話は止めないため)
// Gemini Live には話す速さの設定が公式にない → 指示文の「少し速めに話す」だけ
export const OPENAI_VOICE_SPEED = 1.2;
export const OPENAI_TRANSCRIBE_MODEL = "gpt-4o-transcribe";
// 文字起こしの言語とヒント(画面に出る文字だけに効く。ChatGPT 本体は音を直接聞いている)
export const OPENAI_TRANSCRIBE_LANGUAGE = "ja";
// 旧(12/8): "スーパーでの買い物。商品名(洗剤、食品、飲み物など)や「右」「左」「何段目」が出てくる。"
//   → 聞き取れない部分を例の「洗剤」で埋めた(言っていない「洗剤はどこですか？」がログに出た)ので、商品名の例を外した
// 旧(12/8 2回目): "スーパーでの買い物の会話。" → 聞き取れない部分にこの文そのものが出た。ヒントは送らない
export const OPENAI_TRANSCRIBE_PROMPT = null;
// 雑音を消す処理(ChatGPT 本体が聞く音に効く)。"far_field": 口から離れたマイク(胸やカートの iPhone)、
// "near_field": 口の近くのマイク(イヤホンのマイクなど)、null: 切る。12/9 に試して決める
export const OPENAI_NOISE_REDUCTION = "far_field";
// 画像の細かさ: auto(既定) / low / high
export const OPENAI_IMAGE_DETAIL = "auto";
// 振動の関数(OpenAI の形)
export const OPENAI_VIBRATE_TOOL = {
  type: "function",
  name: "vibrate",
  description: VIBRATE_TOOL.functionDeclarations[0].description,
  parameters: {
    type: "object",
    properties: { pattern: { type: "string", description: "UP, DOWN, LEFT, RIGHT, GOAL のどれか" } },
    required: ["pattern"],
  },
};
