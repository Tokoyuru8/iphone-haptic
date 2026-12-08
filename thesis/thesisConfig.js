// 修論本審査版の設定(2026-12-08)
// 考え方(early_work .secretary/work/research/syuron/修論/new-version-and-comparison-20261208.md の「最新の方針」):
//   X: Live に商品 DB を渡すだけ。Live が DB を見ながら自分で判断して案内する
//   Z: X ＋ アプリが裏で「今どの棚の前か(商品を目印にした位置推定)」「目的の棚に着いた」「カートが斜め」
//      「持った商品が違う」などのきっかけを文字で Live に送る
// 指示文の共通部分(視覚障がいの前提・話し方のルール)は Live 単体のタブと同じものを使う(条件の差を DB とその渡し方だけにするため)
import { BASE_INSTRUCTION, SYSTEM_INSTRUCTION } from "../gemini/liveConfig";
import { LAYOUT_TEXT, productListText } from "./storeDb";

export const STAGES = {
  X: { label: "X: DB を渡すだけ" },
  Z: { label: "Z: きっかけも送る" },
  // 12/8 夜 レオ: 中間審査の案内(決まった言い方＋振動)をスマホに移し、目的の商品が映ってからだけ Live。thesis/yGuide.js
  Y: { label: "Y: 中間審査の案内＋映ってから Live" },
};
// 位置推定(②)と select_product を使う段階
export const USES_LOCATOR = (stage) => stage === "Z" || stage === "Y";

// 開始してから「お探しの商品はありますか？」と聞かせるまで(レオ: 約5秒)
export const ASK_TARGET_AFTER_MS = 5000;
export const ASK_TARGET_TEXT = "[システム] 案内を始めます。利用者に「お探しの商品はありますか？」と聞いてください。";

// Z: 位置推定に写真を使う間隔(Live に送る1秒1枚のうち、何枚に1枚を使うか)
export const LOCATE_EVERY_N_FRAMES = 3;

// 商品を決める関数(Z だけで渡す。決まった商品をアプリが知って、位置推定と知らせに使う)
const SELECT_DESC =
  "利用者が探す商品が1つに決まったら呼ぶ。name には商品一覧の名前をそのまま(1文字も変えずに)入れる。候補が複数あるときは、先に利用者に聞いて1つに絞ってから呼ぶ。";
export const SELECT_TOOL_GEMINI = {
  name: "select_product",
  description: SELECT_DESC,
  parameters: {
    type: "OBJECT",
    properties: { name: { type: "STRING", description: "商品一覧の名前そのまま" } },
    required: ["name"],
  },
};
export const SELECT_TOOL_OPENAI = {
  type: "function",
  name: "select_product",
  description: SELECT_DESC,
  parameters: {
    type: "object",
    properties: { name: { type: "string", description: "商品一覧の名前そのまま" } },
    required: ["name"],
  },
};

const DB_RULES = `店の商品データベース:
次の一覧は、この店のどの棚の、上から何段目・左から何番目に、どの商品があるかの一覧です。
- 利用者が商品を頼んだら、この一覧から探す。似た名前(味・容量違い)が複数あるときは、利用者に聞いて1つに絞る。
- 映っている商品を一覧と照らし合わせて、今どの棚の前にいるかを判断し、目的の棚まで案内する。
- 一覧にない商品は「この店の一覧にはありません」と伝える。
- 棚の番号・何段目・左から何番目は、利用者に言わない(12/8 レオ: 目が見えないと、どれが棚1か分からない。何段目か分かっても手が届かない)。
  代わりに、今カメラに映っている商品と一覧の位置を比べて、今の向き・手の位置からの動きに言い換える(例:「もう少し上です」「右へ1歩動いてください」「左の棚です」「そのまま前へ」)。「右を向いて」は使わない。

${LAYOUT_TEXT}

商品一覧:
${productListText()}`;

const Z_RULES = `アプリからの知らせ:
- 「[システム]」で始まる文は、利用者の言葉ではなく、アプリ(位置推定と確認の仕組み)からの知らせです。読み上げずに、内容に沿って利用者を案内してください。
- 知らせの位置情報は、映像からの自分の判断より優先してください。
- 知らせの棚の番号・段・列は案内のための情報です。利用者には番号で言わず、向き(上・下・右・左・前・振り返る)に言い換えて伝えてください。
- 探す商品が1つに決まったら、必ず select_product を呼んでください。`;

export function buildThesisInstruction(stage) {
  const parts = [BASE_INSTRUCTION, SYSTEM_INSTRUCTION, DB_RULES];
  if (stage === "Z" || stage === "Y") parts.push(Z_RULES);
  return parts.join("\n\n");
}

// 実験者がボタンで送るきっかけ(Z。自動の位置推定ができるまでの代わりにも使う)
export const MANUAL_EVENTS = [
  { label: "棚に着いた", text: (t) => t
    ? `[システム] 利用者は目的の棚(棚${t.shelf})の前に着きました。目的の商品は上から${t.row}段目、左から${t.pos}番目のはずです。`
    : "[システム] 利用者は目的の棚の前に着きました。" },
  { label: "商品が映った", text: () => "[システム] 目的の商品がカメラに映っています。手元の案内を始めてください。" },
  { label: "斜め(右が近い)", text: () => "[システム] カートが棚に対して斜めです。棚の右側の方がカメラに近いです。カートを棚とまっすぐになるよう直すように伝えてください。" },
  { label: "斜め(左が近い)", text: () => "[システム] カートが棚に対して斜めです。棚の左側の方がカメラに近いです。カートを棚とまっすぐになるよう直すように伝えてください。" },
  { label: "違う商品", text: () => "[システム] 利用者が持っている商品は、目的の商品ではありません。" },
];
