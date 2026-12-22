// 位置推定(2026-12-22 レオ「位置推定の案で進めて」): 商品 DB を地図として、通路のどこにいるかを mm で追い続ける
// 分かっていること(12/8〜9 の記録): 「どの棚か」は写真1枚でもほぼ当たる。足りないのは、画像認識の答えが約2秒遅れること。
//   そのあいだにカートが進むので、「写真を撮ったときの位置」から「今の位置」を計算する。
// 方法: 等速度モデルのカルマンフィルタ。状態は [位置 x(mm), 速さ v(mm/s)]。測るたびに直し、今の時刻まで進めて読む。
// 座標: カートが前へ進む向きが +。A列は棚1 の右端、B列は棚7 の左端が 0。
import { PRODUCTS, SHELF_LAYOUT } from "./storeDb";

// 棚の横幅と、モニター部分の幅(mm。2026-11-12 実測 shelf-measure-20261112.md)
export const SHELF_W = { 1: 900, 2: 900, 3: 900, 4: 900, 5: 900, 6: 990, 7: 990 };
const MONITOR_W = 1260;
export const START = {
  1: 0, 2: 900, 3: 1800 + MONITOR_W, 4: 2700 + MONITOR_W, // A列(棚1 → 4 の順に通る)
  7: 0, 6: 990, 5: 1980, // B列(棚7 → 5 の順に通る)
};

const rowMax = {};
for (const p of PRODUCTS) {
  const k = `${p.shelf}-${p.row}`;
  rowMax[k] = Math.max(rowMax[k] || 0, p.pos);
}
// 商品の横の位置(mm)。DB は「左から何番目」だけなので、段の幅を等しく分けたものとみなす
export function productX(p) {
  const w = SHELF_W[p.shelf];
  const r = (p.pos - 0.5) / rowMax[`${p.shelf}-${p.row}`];
  // A列は正面から見て右 → 左へ進む。B列は左 → 右へ進む
  return START[p.shelf] + (SHELF_LAYOUT[p.shelf].side === "A" ? 1 - r : r) * w;
}
const byName = {};
for (const p of PRODUCTS) (byName[p.name] = byName[p.name] || []).push(p);

// 映っている商品の名前から、写真の真ん中の位置を出す。{ side, x, sd, n } か null
export function measure(names) {
  const xs = { A: [], B: [] };
  for (const n of new Set(names || [])) {
    const ps = byName[n];
    if (!ps) continue;
    xs[SHELF_LAYOUT[ps[0].shelf].side].push(ps.reduce((a, p) => a + productX(p), 0) / ps.length);
  }
  const side = xs.A.length >= xs.B.length ? "A" : "B";
  const v = xs[side].sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
  return { side, x: mid, sd: Math.max(120, 350 / Math.sqrt(v.length)), n: v.length };
}

// 位置(mm)がどの棚の前か。棚と棚のあいだ(モニター)は null
export function shelfAt(side, x) {
  for (const s of Object.keys(START)) {
    if (SHELF_LAYOUT[s].side === side && x >= START[s] && x < START[s] + SHELF_W[s]) return Number(s);
  }
  return null;
}

const ACCEL = 250; // 速さの変わりやすさ(mm/s²)。止まったり歩き出したりするので大きめ
const V0_SD = 300;
const V_MAX = 900; // カートを押す速さの上限の見込み
const GATE = 9; // これより外れた測定は1回目は信じない(3σ)
const PREDICT_MAX_S = 4; // 測れないまま先へ進めるのはここまで

export class PositionFilter {
  constructor() { this.s = null; this.pending = null; }

  // m: measure() の結果、t: 写真を撮った時刻(秒)
  update(m, t) {
    if (!m) return "none";
    if (!this.s || this.s.side !== m.side) {
      // 列が変わるのはスマホの向きを変えたとき。続けて2回見えたら移る
      if (this.s && !(this.pending && this.pending.side === m.side)) { this.pending = m; return "hold"; }
      this.init(m, t);
      return "init";
    }
    const s = this.s;
    const dt = Math.max(0, t - s.t);
    // 進める
    let x = s.x + s.v * dt;
    let v = s.v;
    const q = ACCEL * ACCEL;
    let pxx = s.pxx + 2 * dt * s.pxv + dt * dt * s.pvv + (q * dt ** 4) / 4;
    let pxv = s.pxv + dt * s.pvv + (q * dt ** 3) / 2;
    let pvv = s.pvv + q * dt * dt;
    const r = m.sd * m.sd;
    const e = m.x - x;
    if ((e * e) / (pxx + r) > GATE) {
      // 1回だけ飛んだ測定は捨てる。続けて同じ所なら、そちらが正しいとみなしてやり直す
      if (this.pending && Math.abs(this.pending.x - m.x) < 500) { this.init(m, t); return "jump"; }
      this.pending = m;
      return "hold";
    }
    const kx = pxx / (pxx + r);
    const kv = pxv / (pxx + r);
    x += kx * e;
    v = Math.max(-V_MAX, Math.min(V_MAX, v + kv * e));
    this.s = { side: m.side, t, x, v, pxx: (1 - kx) * pxx, pxv: (1 - kx) * pxv, pvv: pvv - kv * pxv };
    this.pending = null;
    return "ok";
  }

  init(m, t) {
    this.s = { side: m.side, t, x: m.x, v: 0, pxx: m.sd * m.sd, pxv: 0, pvv: V0_SD * V0_SD };
    this.pending = null;
  }

  // 今の時刻 t(秒)の位置。{ side, x, v, sd, shelf } か null
  at(t) {
    const s = this.s;
    if (!s) return null;
    const dt = Math.max(0, Math.min(PREDICT_MAX_S, t - s.t));
    const x = s.x + s.v * dt;
    const sd = Math.sqrt(s.pxx + 2 * dt * s.pxv + dt * dt * s.pvv + (ACCEL * ACCEL * dt ** 4) / 4);
    return { side: s.side, x, v: s.v, sd, shelf: shelfAt(s.side, x) };
  }
}
