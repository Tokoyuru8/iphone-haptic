// 棚の地図の座標と、距離・向きの目安(2026-12-22 レオ「地図に赤い点で、今どこら辺かを見せたい」「距離とカートの向きも」)
// 上から見た図。A列が上、B列が下。カートは右から左へ進む(A列を正面に見て左 = 前)
import { SHELF_LAYOUT, PRODUCTS } from "./storeDb";
import { START, SHELF_W, productX } from "./positionFilter";

export const AISLE_W = 2950; // 通路の幅(mm。11/12 実測、棚の前面から前面まで)
// B列の始まり(棚7の端)を A列の座標で表したもの。12/8 レオ「棚4の向かいは棚6と棚7の境目あたり、棚3の向かいは棚7の右半分」から決めた目安
const B_OFFSET = 3420;
export const MAP_LEN = B_OFFSET + START[5] + SHELF_W[5];
// 写真の幅に入る長さ → 棚までの距離。iPhone 16 の広角(35mm 換算 26mm)を縦向き 16:9 で使ったときの計算。メジャーではまだ合わせていない
const DIST_PER_VIEW = 1.28;
// カート(mm)。上から見て台形: 前の幅 300、後ろの幅 440、斜めの辺 600(12/22 レオの実測)→ 前後 √(600²-70²)=596
// スマホは右の持ち手に付いている。右端までは 50(12/24 に確認。旧: 440-350=90)。前の幅は 280 かもしれない(未計測なので 300 のまま)
export const CART = { depth: 596, front: 300, back: 440, right: 50 };
// 斜めの k → 角度。12/9 の写真で k=0.2 が約10度
const DEG = (k) => (Math.atan(Math.abs(k) * 0.88) * 180) / Math.PI;

// 通路の中の位置(mm) → 地図の横の位置(0 が左端、1 が右端)
export const mapX = (side, x) => 1 - (x + (side === "B" ? B_OFFSET : 0)) / MAP_LEN;
export const SHELVES = Object.keys(SHELF_LAYOUT).map((s) => ({
  shelf: Number(s), side: SHELF_LAYOUT[s].side, left: mapX(SHELF_LAYOUT[s].side, START[s] + SHELF_W[s]), width: SHELF_W[s] / MAP_LEN,
}));
export const MONITOR = { left: mapX("A", START[3]), width: (START[3] - START[2] - SHELF_W[2]) / MAP_LEN };

// 目的の商品の横の位置(mm)。同じ商品が並んでいれば、その真ん中
export function targetX(t) {
  const v = PRODUCTS.filter((p) => p.name === t.name && p.shelf === t.shelf).map(productX);
  return v.reduce((a, b) => a + b, 0) / v.length;
}
export const distanceMm = (view) => view * DIST_PER_VIEW;
// 上から見て時計回りが +。写真の左が近い(LEFT) = カメラもカートも時計回りに回っている。測れないときは null
export const headingDeg = (s) => (!s || s.k === null || s.side === "UNKNOWN" ? null : (s.k < 0 ? 1 : -1) * DEG(s.k));
