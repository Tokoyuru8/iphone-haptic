// 位置推定(2026-12-22 夕方): 商品とデータベースの照合 + 映像の動き + 商品が写真のどこに映ったか
// positionFilter.js(一定の速さで進むとみなす)は止まっているときに悪くなったので、速さは仮定せず、映像の動きで進める
// 座標は positionFilter.js と同じ(mm。カートが前へ進む向きが +)
import { SHELF_LAYOUT, findByExactName } from "./storeDb";
import { productX, shelfAt } from "./positionFilter";
import { motionOk } from "../gemini/motionPage";

const VIEW_W0 = 500; // 写真の幅に入る棚の長さ(mm)の初めの値。12/8 の記録で合わせた。棚までの距離で変わる
const VIEW_MIN = 200;
const VIEW_MAX = 1500;
// 12/22 夜: 今日の9本では、大きく動いたときの実際のずれが見積もりの約半分だった(0.35 / 300 のとき)。大げさなせいで
// モニターの前を通ったあと「止まって」が出なかったので小さくした。前の値: MOVE_ERR 0.35、LOST_SD 300
const MOVE_ERR = 0.2; // 動いた量の不確かさの割合(写真の幅に入る長さが分からないため)
const LOST_SD = 200; // 動きが測れなかったあいだ、1秒に増やす不確かさ(mm)
const DRIFT_SD = 20; // 測れているあいだも増やす分(mm/秒)
const GATE = 9; // 3σ

const median = (v) => { const s = [...v].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
// 映っている物が右へ動いたら(+)、A列では前へ、B列では後ろへ進んだことになる
const dirOf = (side) => (side === "A" ? 1 : -1);

// items: [{ name, x }] x は写真の中の横の位置(0 が左端、1 が右端)。分からなければ null
// 返り値 { side, x, sd, view, n } か null
export function fixFrom(items, view) {
  const all = [];
  const seen = new Set();
  for (const it of items || []) {
    const p = findByExactName(it.name);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    const cx = Number(it.x);
    all.push({ side: SHELF_LAYOUT[p.shelf].side, px: productX(p), cx: it.x !== null && it.x !== undefined && cx >= 0 && cx <= 1 ? cx : null });
  }
  if (!all.length) return null;
  const side = all.filter((a) => a.side === "A").length * 2 >= all.length ? "A" : "B";
  const v = all.filter((a) => a.side === side);
  const d = dirOf(side);
  // 2つ以上の商品の間隔から、写真の幅に入る長さを出す
  const slopes = [];
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) {
    if (v[i].cx === null || v[j].cx === null || Math.abs(v[i].cx - v[j].cx) < 0.2) continue;
    slopes.push((-d * (v[i].px - v[j].px)) / (v[i].cx - v[j].cx));
  }
  const w = slopes.length ? median(slopes) : null;
  const own = w !== null && w >= VIEW_MIN && w <= VIEW_MAX ? w : null;
  const W = own ?? view;
  const x = median(v.map((a) => a.px + (a.cx === null ? 0 : d * (a.cx - 0.5) * W)));
  const placed = v.some((a) => a.cx !== null);
  return { side, x, sd: Math.max(placed ? 80 : 120, (placed ? 200 : 350) / Math.sqrt(v.length)), view: own, n: v.length };
}

export class PositionTracker {
  constructor() { this.moves = []; this.s = null; this.pending = null; this.view = VIEW_W0; }

  // 映像の動き。t0 → t1(秒)のあいだに画面の中身が横へ m.dx(画面の幅に対する割合)動いた
  addMotion(t0, t1, m) {
    this.moves.push({ t0, t1, dx: motionOk(m) ? m.dx : null });
    while (this.moves.length && this.moves[0].t1 < t1 - 60) this.moves.shift();
  }

  // a → b のあいだの動き。lost: 測れなかった秒数
  travel(a, b) {
    let dx = 0;
    let known = 0;
    for (const m of this.moves) {
      const o = Math.min(b, m.t1) - Math.max(a, m.t0);
      if (o <= 0 || m.dx === null) continue;
      dx += (m.dx * o) / (m.t1 - m.t0);
      known += o;
    }
    return { dx, lost: Math.max(0, b - a - known) };
  }

  predict(t) {
    const s = this.s;
    const { dx, lost } = this.travel(s.t, t);
    const go = dirOf(s.side) * dx * this.view;
    return { side: s.side, x: s.x + go, p: s.p + (MOVE_ERR * go) ** 2 + (LOST_SD * lost) ** 2 + DRIFT_SD ** 2 * Math.max(0, t - s.t) };
  }

  // 画像認識の答えが返ったとき。t は答えが返った時刻ではなく、写真を撮った時刻
  addFix(items, t) {
    const m = fixFrom(items, this.view);
    if (!m) return "none";
    if (this.s && t <= this.s.t) return "old";
    if (m.view) this.view += 0.3 * (m.view - this.view);
    const start = () => { this.s = { side: m.side, t, x: m.x, p: m.sd ** 2 }; this.pending = null; };
    if (!this.s) { start(); return "init"; }
    const q = this.predict(t);
    const e = m.x - q.x;
    if (m.side !== this.s.side || (e * e) / (q.p + m.sd ** 2) > GATE) {
      // 1回だけ飛んだ答えは信じない。続けて同じ所なら、そちらへ移る
      if (this.pending && this.pending.side === m.side && Math.abs(this.pending.x - m.x) < 500) { start(); return "jump"; }
      this.pending = m;
      return "hold";
    }
    const k = q.p / (q.p + m.sd ** 2);
    this.s = { side: m.side, t, x: q.x + k * e, p: (1 - k) * q.p };
    this.pending = null;
    return "ok";
  }

  // 時刻 t の位置。{ side, x, sd, shelf } か null
  at(t) {
    if (!this.s) return null;
    const q = this.predict(Math.max(t, this.s.t));
    return { side: q.side, x: q.x, sd: Math.sqrt(q.p), shelf: shelfAt(q.side, q.x) };
  }
}
