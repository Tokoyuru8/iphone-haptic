// 映像の動き(2026-12-22 位置推定): 前の画面と今の画面を少しずつずらして重ね、一番合うずれを探す
// Web 画面の中で動かすので文字列で持つ(Hermes では関数を toString しても中身が取れない)
// motionPyr(灰色の画素, 幅, 高さ) → 小さくした絵の組。motionShift(前, 今) → { dx, dy, score, second }
//   dx, dy: 映っている物が動いた量(画面の幅に対する割合。右・下が +)。score: 合い具合(1が満点)。second: 離れた場所での2番目
export const MOTION_WIDTH = 160;
export const MOTION_JS = `
function motionPyr(g, w, h) {
  function half(a, w, h) {
    var W = w >> 1, H = h >> 1, o = new Float32Array(W * H);
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      var i = 2 * y * w + 2 * x;
      o[y * W + x] = (a[i] + a[i + 1] + a[i + w] + a[i + w + 1]) / 4;
    }
    return [o, W, H];
  }
  // 明るさの違いの影響を消す: まわりの平均を引く
  function flat(a, w, h) {
    var r = Math.max(2, w >> 4), s = new Float64Array((w + 1) * (h + 1)), o = new Float32Array(w * h), x, y;
    for (y = 0; y < h; y++) { var t = 0; for (x = 0; x < w; x++) { t += a[y * w + x]; s[(y + 1) * (w + 1) + x + 1] = s[y * (w + 1) + x + 1] + t; } }
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      o[y * w + x] = a[y * w + x] - (s[y1 * (w + 1) + x1] - s[y0 * (w + 1) + x1] - s[y1 * (w + 1) + x0] + s[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    }
    return { g: o, w: w, h: h };
  }
  var b = half(g, w, h), c = half(b[0], b[1], b[2]);
  return [flat(g, w, h), flat(b[0], b[1], b[2]), flat(c[0], c[1], c[2])];
}
function motionNcc(p, q, dx, dy) {
  var w = p.w, h = p.h, x0 = Math.max(0, dx), x1 = Math.min(w, w + dx), y0 = Math.max(0, dy), y1 = Math.min(h, h + dy), a = 0, b = 0, c = 0;
  for (var y = y0; y < y1; y++) for (var x = x0; x < x1; x++) {
    var u = p.g[(y - dy) * w + x - dx], v = q.g[y * w + x];
    a += u * v; b += u * u; c += v * v;
  }
  return a / Math.sqrt(b * c + 1e-6);
}
function motionShift(P, Q) {
  var p = P[2], q = Q[2], RX = Math.round(p.w * 0.45), RY = Math.round(p.h * 0.12), all = [], best = [-2, 0, 0], x, y, s;
  for (y = -RY; y <= RY; y++) for (x = -RX; x <= RX; x++) { s = motionNcc(p, q, x, y); all.push([s, x, y]); if (s > best[0]) best = [s, x, y]; }
  var second = -1;
  all.forEach(function (o) { if (Math.abs(o[1] - best[1]) > 4 && o[0] > second) second = o[0]; });
  for (var l = 1; l >= 0; l--) {
    var bx = best[1] * 2, by = best[2] * 2; best = [-2, bx, by];
    for (y = by - 2; y <= by + 2; y++) for (x = bx - 2; x <= bx + 2; x++) { s = motionNcc(P[l], Q[l], x, y); if (s > best[0]) best = [s, x, y]; }
  }
  return { dx: best[1] / P[0].w, dy: best[2] / P[0].w, score: best[0], second: second };
}
`;
// 動きとして使ってよいか。12/8〜9 の記録(約1秒おき 503組)で特徴点の照合(SIFT)と比べて決めた:
// 0.5 以上なら 377組で使えて、画面の幅の5%を超える外れは0。0.35 だと 417組で外れ5
export const MOTION_MIN_SCORE = 0.5;
export const motionOk = (m) => m.score >= MOTION_MIN_SCORE;
