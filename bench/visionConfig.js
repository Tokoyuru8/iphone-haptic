// 自動で測る画面の設定(2026-12-08)
// 棚の前に iPhone を置いて「開始」を押すと、決まった間隔で写真を撮り、
// 同じ写真を gpt-5.6-terra と Gemini の画像認識の両方に送って、答えと秒数を記録する。
// 目的: 新しい版(スマホ1台)で、案内の画像認識にどちらを使うか決める(12/9)
//
// 確かめた公式 URL(2026-12-08):
//   OpenAI 料金        https://developers.openai.com/api/docs/pricing
//                      gpt-5.6-terra: 入力 $2.00 / 出力 $12.00(100万トークンあたり)
//   OpenAI 画像の数え方 https://developers.openai.com/api/docs/guides/images-vision(32px 四方で1区画、terra は ×1.2)
//   Gemini モデル一覧   https://aistudio.google.com/docs/models(ai.google.dev から移っていた)
//                      gemini-3.5-flash-lite: 「3.5 で一番速く安い」、考える深さの既定は minimal
//   Gemini 料金        https://aistudio.google.com/docs/pricing  3.5 Flash-Lite: 入力 $0.30 / 出力 $2.50
//   Gemini generateContent https://aistudio.google.com/api-reference/generate-content/generate-content
//                      公式では「古い API だが使える」扱い(新しいのは Interactions API)。
//                      答えの文字が candidates[].content.parts[].text にあることが公式の例で確かめられたのでこちらを使う
// 目安: 1回あたり terra 約0.5円、Flash-Lite 約0.1円(800px の写真＋指示文、答え約200トークンで計算)

export const OPENAI_VISION_MODEL = "gpt-5.6-terra"; // 中間審査の本番と同じ(speech-rec navigation_fixing.py)
export const OPENAI_VISION_URL = "https://api.openai.com/v1/chat/completions";
export const OPENAI_REASONING_EFFORT = "none"; // 本番と同じ(10/29 に平均2.29秒で採用)

// 12/8 夜: Gemini は2つ比べる(レオ「Live が Gemini 4 なのに 3.5 だけなのはおかしい」)
//   gemini-4-hydrogen: Gemini 4 の中で安い方。考える深さは low が一番浅い(minimal・なしは Gemini 4 では使えない)
//                      料金 入力 $1.50 / 出力 $7.50
//   gemini-3.5-flash-lite: 3.5 で一番速く安い。minimal まで浅くできる
export const GEMINI_VISION_MODELS = [
  { model: "gemini-4-hydrogen", thinkingLevel: "LOW" },
  { model: "gemini-3.5-flash-lite", thinkingLevel: "MINIMAL" }, // 速さ優先(本番の reasoning_effort none に合わせる)
];
export function geminiUrl(model) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

// 送る写真(本番は幅800px の WebP。iPhone では JPEG にする)
export const BENCH_WIDTH = 800;
export const BENCH_JPEG_QUALITY = 0.8;

// 選べる間隔と回数
export const INTERVAL_CHOICES_S = [2, 5];
export const SHOTS_CHOICES = [12, 24];

// 両方のモデルに同じ文を送る
export function buildBenchPrompt(targetName) {
  const target = targetName?.trim() ? `目的の商品:『${targetName.trim()}』` : "目的の商品: なし(答えなくてよい)";
  return `これはスーパーの棚を、買い物カートに付けた iPhone の背面カメラ(または手に持った iPhone)で撮った写真です。
${target}

次のことを答えてください。
1. products: 写真に映っている商品を、読める範囲で全部。name は商品名(読めた文字)、x と y は商品の中心の位置(写真の左上が0、右下が1)。
2. target_found: 目的の商品が映っていれば true。
3. target_box: 目的の商品が映っていれば、その商品の枠 [左, 上, 右, 下](写真の左上が0、右下が1)。映っていなければ null。
4. text_readable: 棚の商品の文字が、商品名を特定できるくらい読めるなら true。遠すぎる・ぼやけて読めないなら false。
5. nearer_side: カメラが棚に対して斜めかどうか。棚の左側の方がカメラに近ければ "LEFT"、右側の方が近ければ "RIGHT"、ほぼ正面なら "STRAIGHT"。

JSON だけで答えてください:
{"products":[{"name":"...","x":0.5,"y":0.5}],"target_found":false,"target_box":null,"text_readable":true,"nearer_side":"STRAIGHT"}`;
}
