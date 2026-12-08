// 修論本審査版: 店の商品 DB(2026-12-08)
// 元: speech-rec の meu_banco3_reo_saito.db(本番用、11/04〜)の棚1〜7、206件を data/products.json に書き出したもの
// 段(row)は上から1、2、…。列(pos)は棚を正面に見て左から1、2、…(speech-rec navigation_fixing.py と同じ数え方)
import PRODUCTS_JSON from "./data/products.json";

export const PRODUCTS = PRODUCTS_JSON.products;

// 棚の並び(speech-rec navigation_fixing.py の SHELF_LAYOUT と、そのコメントの実測から)
//   A列: 正面から見て左から 4・3・モニター・2・1
//   B列: そちらを正面に見て左から 7・6・5。A列と通路を挟んで向かい合う
//   向かい合わせ(12/8 レオに確認): 棚4の向かいは棚6と棚7の境目あたり、棚3の向かいは棚7の右半分(A列を正面に見た向きで)。
//   棚5は(A列を正面に見て)棚4よりさらに左。棚2・棚1の向かいに B列の棚はない
//   旧(12/8 まで): 「棚3・4は棚5・6のほぼ向かい」と書いていた(navigation_fixing.py のコメントの写し。今の部屋と違う)
//   棚2の正面から棚5の正面まで約2.8m(2026-07-10 メジャー実測、当時の棚番号は 2→9)
export const SHELF_LAYOUT = {
  4: { side: "A", idx: 0 },
  3: { side: "A", idx: 1 },
  2: { side: "A", idx: 2 },
  1: { side: "A", idx: 3 },
  7: { side: "B", idx: 0 },
  6: { side: "B", idx: 1 },
  5: { side: "B", idx: 2 },
};

export const LAYOUT_TEXT = `店の棚の並び(研究室の模擬スーパー):
- 通路の片側(A列)に、正面から見て左から 棚4・棚3・(モニター)・棚2・棚1 が並ぶ。
- 通路の反対側(B列)に、そちらを正面に見て左から 棚7・棚6・棚5 が並ぶ。利用者は A列と B列の間の通路にいる。
- A列を正面に見たとき: 振り返った背中側が B列。棚4の真後ろは棚6と棚7の境目あたり、棚3の真後ろは棚7。棚5は棚4よりさらに左の背中側。棚2・棚1の背中側には棚はない。
- 例: 棚1を正面に見ると、棚2は左。棚7を正面に見ると、棚6は右、その先に棚5。
- 棚2の正面から棚5の正面までは約2.8m。
- 段は上から1段目、2段目…と数える。列は棚を正面に見て左から1番目、2番目…と数える。`;

// 指示文に入れる商品一覧(1行1商品)
export function productListText() {
  return PRODUCTS.map((p) => `棚${p.shelf} 上から${p.row}段目 左から${p.pos}番目: ${p.name}`).join("\n");
}

export function findByExactName(name) {
  if (!name) return null;
  const n = name.trim();
  return PRODUCTS.find((p) => p.name === n) || PRODUCTS.find((p) => p.name.toLowerCase() === n.toLowerCase()) || null;
}

// 同じ棚で、左右・上下に隣り合う商品(取り違えを防ぐために伝える)
export function neighborsOf(item) {
  if (!item) return [];
  return PRODUCTS.filter(
    (p) => p.shelf === item.shelf && p !== item &&
      ((p.row === item.row && Math.abs(p.pos - item.pos) === 1) || (p.pos === item.pos && Math.abs(p.row - item.row) === 1)),
  );
}

// VLM が読んだ商品名の一覧から、多数決で「今どの棚の前か」を決める
// names: 読めた名前の配列(DB の名前そのものを答えさせる)。返り値 { shelf, votes, total } か null
export function voteShelf(names) {
  const count = {};
  let total = 0;
  for (const nm of names || []) {
    const p = findByExactName(nm);
    if (!p) continue;
    count[p.shelf] = (count[p.shelf] || 0) + 1;
    total += 1;
  }
  let best = null;
  for (const [s, c] of Object.entries(count)) {
    if (!best || c > best.votes) best = { shelf: Number(s), votes: c };
  }
  return best ? { ...best, total } : null;
}

// 映っている商品(DB の名前)から、目的の商品への向きを推す(12/8 夜 レオ「何段目と言われても分からない。
// 今どこの商品が見えているから、もう少し上だな、と推測して言ってほしい」)
// 目的と同じ棚の商品が2つ以上映っているときだけ。映っている商品の段・列の平均を画面の真ん中とみなす
// 返り値 { dRow, dPos, seen: [名前…] }(dRow が負なら上、dPos が正なら右)か null
export function hintToward(names, target) {
  if (!target) return null;
  const seen = [];
  for (const nm of names || []) {
    const p = findByExactName(nm);
    if (p && p.shelf === target.shelf && p.name !== target.name && !seen.includes(p)) seen.push(p);
  }
  if (seen.length < 2) return null;
  const avg = (k) => seen.reduce((a, p) => a + p[k], 0) / seen.length;
  return { dRow: target.row - avg("row"), dPos: target.pos - avg("pos"), seen: seen.map((p) => p.name) };
}

// 1歩で横に動ける商品の数(仮。12/9 に棚の前で確かめる)。12/8 夜 レオ「3個分右と言われても分からない。右へ1歩の方が分かる」
export const PRODUCTS_PER_STEP = 4;

// 向きを言葉にする(Live への知らせ用)。ほぼ真ん中なら ""
export function hintText(h) {
  if (!h) return "";
  const v = Math.round(Math.abs(h.dRow));
  const s = Math.round(Math.abs(h.dPos));
  const side = h.dPos > 0 ? "右" : "左";
  const parts = [];
  if (v >= 1) parts.push(`${v}段くらい${h.dRow < 0 ? "上" : "下"}`);
  // 旧(12/8): `${s}個分くらい右`
  if (s >= 1) parts.push(s < PRODUCTS_PER_STEP / 2 ? `少し${side}(半歩くらい)` : `${side}へ${Math.max(1, Math.round(s / PRODUCTS_PER_STEP))}歩くらい`);
  return parts.length ? parts.join("、") : "今映っている範囲の真ん中あたり";
}

// 今の棚から目的の棚への向き(利用者に伝えるためではなく、Live への知らせに添える)
export function shelfRelation(cur, target) {
  const a = SHELF_LAYOUT[cur];
  const b = SHELF_LAYOUT[target];
  if (!a || !b) return "";
  if (cur === target) return "目的の棚の前";
  if (a.side !== b.side) return "目的の棚は通路の反対側(振り返った側)";
  const d = b.idx - a.idx;
  return d > 0 ? `目的の棚は右へ${d}つ先` : `目的の棚は左へ${-d}つ先`;
}

// --- Y(中間審査の案内)で使う。speech-rec の shelf_id_utils.py / navigation_fixing.py と同じ作り(2026-12-08 夜) ---

// 商品名の正規化(アクセントを外す・小文字・記号を空白に)。shelf_id_utils.normalize_name と同じ
export function normalizeName(s) {
  return String(s || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// 2つの商品名の単語の重なり(F1、0〜1)。shelf_id_utils.fuzzy_score と同じ
export function fuzzyScore(a, b) {
  const ta = new Set(normalizeName(a).split(" ").filter(Boolean));
  const tb = new Set(normalizeName(b).split(" ").filter(Boolean));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  return (2 * inter) / (ta.size + tb.size);
}

const DISTINCT_NAMES = [...new Set(PRODUCTS.map((p) => p.name))];

// 近い順に k 件。[{ name, score }]
export function fuzzyTop(raw, k = 5) {
  return DISTINCT_NAMES.map((n) => ({ name: n, score: fuzzyScore(raw, n) }))
    .sort((x, y) => y.score - x.score)
    .slice(0, k);
}

// 一番近い名前。threshold 未満なら name は null。shelf_id_utils.fuzzy_match_product と同じ
export function fuzzyMatch(raw, threshold = 0.5) {
  let best = null;
  let bestScore = 0;
  for (const n of DISTINCT_NAMES) {
    const s = fuzzyScore(raw, n);
    if (s > bestScore) {
      best = n;
      bestScore = s;
    }
  }
  return { name: bestScore >= threshold ? best : null, score: bestScore };
}

// 同じ棚・同じ段で、その商品が置いてある列の一覧(最終確認で使う)
export function positionsOf(name, shelf, row) {
  return PRODUCTS.filter((p) => p.name === name && p.shelf === shelf && p.row === row).map((p) => p.pos);
}

// 画像認識に渡す商品リスト。navigation_fixing.get_detailed_shelf_context と同じ書き方・並び(棚の大きい順、段・列の小さい順)
export function shelfContextText() {
  const rows = [...PRODUCTS].sort((a, b) => b.shelf - a.shelf || a.row - b.row || a.pos - b.pos);
  return "【商品リスト】\n" + rows.map((p) => `- [Shelf: ${p.shelf}] [Row: ${p.row}] (Pos: ${p.pos}) : ${p.name}\n`).join("");
}
