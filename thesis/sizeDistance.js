// 商品の写る大きさから、スマホのカメラから商品までの奥行きを出す(2026-12-27 レオ「作っていいよ」)
// 奥行き = 焦点の長さ × 本当の長さ ÷ 写っている長さ。寸法は先にネットで調べて data/sizes.json に入れてある
// 並べ方で「写真の横幅」がどの辺になるかは変わる(レオの指摘)ので、枠の縦横の比で、立っているか・寝ているかを先に決める。
// 立っていれば高さで測る。高さは、正面・側面・少し横向きのどれでも変わらない
import SIZES_JSON from "./data/sizes.json";

export const SIZES = SIZES_JSON.sizes;
const F = 1.28; // 焦点の長さ ÷ 写真の幅。GPT-Live の画面の縦向き 9:16(shelfMap.js の DIST_PER_VIEW と同じ)
const ASPECT = 16 / 9; // 写真の高さ ÷ 幅
const EDGE = 0.02; // 枠がこれより端に近ければ、切れているとみなす
const TOL = 1.15; // 縦横の比のずれをどこまで許すか
const MIN_BOX = 0.03; // これより小さい枠は粗いので使わない

// 返り値 { cm, pose, why }。使えないときは cm が null で、why に理由
export function sizeDistance(size, box, { f = F, aspect = ASPECT } = {}) {
  const no = (why) => ({ cm: null, pose: "", why });
  if (!size) return no("寸法なし");
  if (!Array.isArray(box) || box.length !== 4 || !box.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) return no("枠なし");
  const [l, t, r, b] = box;
  const bw = r - l;
  const bh = (b - t) * aspect; // 縦も、写真の幅を1とした長さにそろえる
  if (!(bw > MIN_BOX) || !(bh > MIN_BOX)) return no("小さい");
  if (t <= EDGE || b >= 1 - EDGE) return no("上下が切れている");
  const { w, d, h } = size;
  const cm = (real, seen) => Math.round((f * real) / seen) / 10; // mm → cm
  const a = bw / bh;
  // 左右だけ切れているときは、立っているとみなして高さで測る(12/24 の割りばしは、近づいてからずっと左右が切れていた)
  if (l <= EDGE || r >= 1 - EDGE) {
    return a * h <= Math.hypot(w, d) * 1.05 ? { cm: cm(h, bh), pose: "立?", why: "" } : no("左右が切れていて、向きが決まらない");
  }
  // 立っている: 見える幅は、向きによって「短い方の辺」から「正面と側面が両方見えた幅」まで変わる
  const seenW = a * h;
  if (seenW >= Math.min(w, d) / TOL && seenW <= Math.hypot(w, d) * 1.05) return { cm: cm(h, bh), pose: "立", why: "" };
  // 寝ている: [見える横, 見える縦]
  const lying = [[w, d], [h, d], [h, w], [d, w]]
    .map(([x, y]) => ({ y, off: Math.abs(Math.log(a / (x / y))) }))
    .filter((c) => c.off <= Math.log(TOL))
    .sort((p, q) => p.off - q.off);
  if (!lying.length) return no("縦横の比が合わない");
  const cms = lying.map((c) => cm(c.y, bh));
  if (Math.max(...cms) > Math.min(...cms) * TOL) return no("向きが決まらない");
  return { cm: cms[0], pose: "寝", why: "" };
}

// 手が届くか(cm)。スマホを外して手に持ったとき、12/9 の写真で 20〜30cm = 1〜2段(届く)、50cm = 3段(届かない)だったのでその間。
// 仮の値。1月にメジャーと手で確かめて決める
export const REACH_CM = 40;
export const FAR_CM = 50;
// "near" | "far" | ""(間なので決めない)
export const reachOf = (cm) => (cm <= REACH_CM ? "near" : cm >= FAR_CM ? "far" : "");
