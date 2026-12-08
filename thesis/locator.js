// 修論本審査版 Z: 商品を目印にした位置推定とカートの斜め検知(2026-12-08)
// Live に送っている写真を数枚に1枚、画像認識(自動で測る画面と同じモデル)にも送り、
// 映っている商品を DB の名前で答えさせる → 多数決で「今どの棚の前か」を決める
// 速さ・正確さでどのモデルを使うかは 12/9 に自動で測る画面で決める。それまでは画面で選ぶ
import { askOpenAI, askGemini } from "../bench/visionClients";
import { OPENAI_VISION_MODELS, GEMINI_VISION_MODELS, SLANT_QUESTION, slantFromGaps } from "../bench/visionConfig";
import { PRODUCTS, voteShelf } from "./storeDb";

export const LOCATOR_MODELS = [
  // 旧(12/8): { id: "openai", label: "gpt-5.6-terra" } の1つだけ
  ...OPENAI_VISION_MODELS.map((o) => ({ id: o.model, label: o.model, keyProvider: "openai", effort: o.reasoningEffort })),
  ...GEMINI_VISION_MODELS.map((g) => ({ id: g.model, label: g.model, keyProvider: "gemini", thinkingLevel: g.thinkingLevel })),
];

const NAME_LIST = [...new Set(PRODUCTS.map((p) => p.name))].join("\n");

function buildLocatePrompt(targetName) {
  const target = targetName ? `目的の商品:『${targetName}』` : "目的の商品: まだ決まっていない";
  return `これはスーパーの棚を、買い物カートに付けた iPhone(または手に持った iPhone)の背面カメラで撮った写真です。
${target}

1. products: 写真に映っている商品のうち、下の一覧にあるものを、一覧の名前そのまま(1文字も変えずに)全部。自信がないものは入れない。
2. target_found: 目的の商品が映っていれば true。
3. target_box: 目的の商品の枠 [左, 上, 右, 下](写真の左上が0、右下が1)。映っていなければ null。
4. gap_left, gap_right: ${SLANT_QUESTION}

JSON だけで答えてください:
{"products":["..."],"target_found":false,"target_box":null,"gap_left":0.3,"gap_right":0.3}

一覧:
${NAME_LIST}`;
}

// 1枚を調べる。{ ok, ms, products, vote, targetFound, targetBox, nearerSide, error }
export async function locate(modelId, keys, targetName, base64Jpeg) {
  const m = LOCATOR_MODELS.find((x) => x.id === modelId) || LOCATOR_MODELS[0];
  const key = keys[m.keyProvider];
  if (!key) return { ok: false, ms: 0, error: `${m.keyProvider} のキーがない` };
  const prompt = buildLocatePrompt(targetName);
  const r = m.keyProvider === "openai"
    ? await askOpenAI(key, prompt, base64Jpeg, m.id, m.effort)
    : await askGemini(key, m.id, m.thinkingLevel, prompt, base64Jpeg);
  if (!r.ok) return { ok: false, ms: r.ms, error: r.error };
  const j = r.json || {};
  const products = Array.isArray(j.products) ? j.products.filter((x) => typeof x === "string") : [];
  const box = Array.isArray(j.target_box) && j.target_box.length === 4 ? j.target_box.map(Number) : null;
  return {
    ok: true,
    ms: r.ms,
    products,
    vote: voteShelf(products),
    targetFound: j.target_found === true,
    targetBox: box,
    // 旧(12/8): nearerSide: j.nearer_side(モデルに左右を直接聞いていた)
    ...(() => {
      const s = slantFromGaps(j.gap_left, j.gap_right);
      return { nearerSide: s.side, slantRatio: s.ratio, gaps: [j.gap_left ?? null, j.gap_right ?? null] };
    })(),
  };
}

// 枠の真ん中が画面のどこか(Live への知らせに添える)
export function boxWhere(box) {
  if (!box) return "";
  const cx = (box[0] + box[2]) / 2;
  const cy = (box[1] + box[3]) / 2;
  const h = cx < 0.33 ? "左" : cx > 0.67 ? "右" : "真ん中";
  const v = cy < 0.33 ? "上" : cy > 0.67 ? "下" : "";
  return v ? `画面の${h}${v === "上" ? "上" : "下"}` : `画面の${h}`;
}
