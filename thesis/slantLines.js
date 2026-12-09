// 斜め検知(12/9 研究室 → 夜): AI を使わず、棚板の長い横線の「寄り合い方」でカートが棚に対して斜めかを決める
// 比べた結果は phone-logs/20261209/slant-compare/slant-compare-results.md(PC)。
//   AI に「どっちが近いか」を聞く方法は 37〜85%、棚板の間隔を測らせる前の方法は 4〜38%。
//   この方法は同じ写真で 98%、カートに付けたまっすぐの写真で誤報なし。PC の Python 版(OpenCV の LSD)を JS に移した
// 考え方: 棚板の縁は水平。斜めから見ると、どの線も左か右の同じ点へ寄り合う。
//   線の傾き s と、画面中央での高さ y(写真の高さで割る)の関係 s = k*y + c の k を出す
//   k<0 → 右で寄り合う → 右が遠い → LEFT(写真の左が近い) / k>0 → RIGHT / |k| が小さい → STRAIGHT
//   スマホ全体の回転は c に入るので k に効かない。棚の段の高さは使わない(どの店でも使える)
import jpeg from "jpeg-js";

export const SLANT_K = 0.2; // 12/9 レオの目: k=0.15 は「斜めと言うほどでもない」、0.35 は「斜め」。約10度
export const SLANT_WIDTH = 320; // この幅に縮めた写真で計算する
const MIN_LEN = 0.15; // 線の長さ(写真の幅に対する割合)
const MAX_ANGLE = 45; // 度。これより急な線は使わない
const MIN_LINES = 6; // 4 だと棚に30cm まで近い写真(段が1つ)で誤報が出た
const MIN_SPREAD = 0.3; // 線が写真の上下にこれだけ広がっていないと決めない
const MAX_ROLL = 15; // 度。写真全体がこれより回っていたら決めない
const SLANT_BLUR_MIN = 650; // ぶれの下限(320px のラプラシアンの分散)。12/9 の写真でひどくぶれた写真が 26〜612、手持ちで少しぶれた写真が 900〜

function b64ToBytes(b64) {
  const bin = globalThis.atob ? globalThis.atob(b64) : Buffer.from(b64, "base64").toString("binary");
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// JPEG(base64) → 灰色の画素。幅が SLANT_WIDTH より大きければ平均で縮める
export function grayFromJpegBase64(b64, width = SLANT_WIDTH) {
  const img = jpeg.decode(b64ToBytes(b64), { useTArray: true, formatAsRGBA: true });
  const { width: W0, height: H0, data } = img;
  const f = Math.max(1, W0 / width);
  const W = Math.round(W0 / f);
  const H = Math.round(H0 / f);
  const g = new Float32Array(W * H);
  const cnt = new Float32Array(W * H);
  for (let y = 0; y < H0; y++) {
    const yy = Math.min(H - 1, Math.floor(y / f));
    for (let x = 0; x < W0; x++) {
      const xx = Math.min(W - 1, Math.floor(x / f));
      const i = (y * W0 + x) * 4;
      const j = yy * W + xx;
      g[j] += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      cnt[j] += 1;
    }
  }
  for (let j = 0; j < g.length; j++) g[j] /= cnt[j] || 1;
  return { g, W, H };
}

// 灰色の画素 → { k, nLines, spread, roll, sharp, side }
export function slantFromGray({ g, W, H }, th = SLANT_K) {
  // 1. 横向きの縁(縦方向の明るさの変化)を探す
  const gx = new Float32Array(W * H);
  const gy = new Float32Array(W * H);
  let lapSum = 0, lapSq = 0, lapN = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const a = g[i - W - 1], b = g[i - W], c = g[i - W + 1];
      const d = g[i - 1], e = g[i], f = g[i + 1];
      const p = g[i + W - 1], q = g[i + W], r = g[i + W + 1];
      gx[i] = (c + 2 * f + r) - (a + 2 * d + p);
      gy[i] = (p + 2 * q + r) - (a + 2 * b + c);
      const lap = b + d + f + q - 4 * e;
      lapSum += lap; lapSq += lap * lap; lapN++;
    }
  }
  const sharp = lapN ? lapSq / lapN - (lapSum / lapN) ** 2 : 0; // ぶれの目安(小さいほどぶれ)
  const EDGE = 60;
  const edge = new Uint8Array(W * H);
  const slopeAt = new Float32Array(W * H);
  const tanMax = Math.tan((MAX_ANGLE * Math.PI) / 180);
  for (let y = 2; y < H - 2; y++) {
    for (let x = 2; x < W - 2; x++) {
      const i = y * W + x;
      const ay = Math.abs(gy[i]);
      if (ay < EDGE || ay < Math.abs(gx[i])) continue;
      // 縦方向に細くする(上下より強いところだけ)
      if (ay < Math.abs(gy[i - W]) || ay < Math.abs(gy[i + W])) continue;
      const s = -gx[i] / gy[i];
      if (Math.abs(s) > tanMax) continue;
      edge[i] = gy[i] > 0 ? 1 : 2; // 明→暗 と 暗→明 を分ける
      slopeAt[i] = s;
    }
  }
  // 2. 縁の点から直線を投票で探す(角度 0.5度刻み、画面中央での高さ 1px 刻み)
  const NA = Math.round((2 * MAX_ANGLE) / 0.5) + 1;
  const tans = new Float32Array(NA);
  for (let a = 0; a < NA; a++) tans[a] = Math.tan(((-MAX_ANGLE + a * 0.5) * Math.PI) / 180);
  const YOFF = H; // 中央での高さは -H〜2H まで
  const NY = 3 * H;
  const acc = new Uint16Array(NA * NY);
  const cx = W / 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!edge[i]) continue;
      const deg = (Math.atan(slopeAt[i]) * 180) / Math.PI;
      const a0 = Math.max(0, Math.round((deg - 4 + MAX_ANGLE) / 0.5));
      const a1 = Math.min(NA - 1, Math.round((deg + 4 + MAX_ANGLE) / 0.5));
      for (let a = a0; a <= a1; a++) {
        const yc = Math.round(y - tans[a] * (x - cx)) + YOFF;
        if (yc >= 0 && yc < NY) acc[a * NY + yc]++;
      }
    }
  }
  // 3. 票の多い直線を取り出し、実際に続いている長さを測る(途中の切れ目は3px まで)
  const minLen = MIN_LEN * W;
  const cand = [];
  for (let a = 0; a < NA; a++) {
    for (let yc = 0; yc < NY; yc++) {
      const v = acc[a * NY + yc];
      if (v < minLen * 0.8) continue;
      let peak = true;
      for (let da = -3; da <= 3 && peak; da++) {
        for (let dy = -3; dy <= 3; dy++) {
          const aa = a + da, yy = yc + dy;
          if ((da || dy) && aa >= 0 && aa < NA && yy >= 0 && yy < NY) {
            const w = acc[aa * NY + yy];
            if (w > v || (w === v && (da < 0 || (da === 0 && dy < 0)))) { peak = false; break; }
          }
        }
      }
      if (peak) cand.push([v, a, yc - YOFF]);
    }
  }
  cand.sort((p, q) => q[0] - p[0]);
  const lines = [];
  for (const [, a, ycen] of cand.slice(0, 60)) {
    const s = tans[a];
    let best = 0, run = 0, gap = 0;
    for (let x = 0; x < W; x++) {
      const y = Math.round(ycen + s * (x - cx));
      let hit = false;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy >= 0 && yy < H && edge[yy * W + x]) { hit = true; break; }
      }
      if (hit) { run += 1 + gap; gap = 0; if (run > best) best = run; }
      else if (run > 0 && gap < 3) gap++;
      else { run = 0; gap = 0; }
    }
    const len = best * Math.sqrt(1 + s * s);
    if (len >= minLen) lines.push({ s, y: ycen / H, len });
  }
  // 4. s = k*y + c を長さの重みで当てはめる
  const out = { k: null, nLines: lines.length, spread: 0, roll: 0, sharp: Math.round(sharp), side: "UNKNOWN" };
  if (lines.length) {
    let sw = 0, sr = 0;
    for (const l of lines) { sw += l.len; sr += l.len * (Math.atan(l.s) * 180 / Math.PI); }
    out.roll = sr / sw;
  }
  if (lines.length >= 3) {
    let sw = 0, sy = 0, ss = 0, syy = 0, sys = 0, ymin = 1e9, ymax = -1e9;
    for (const { s, y, len: w } of lines) {
      sw += w; sy += w * y; ss += w * s; syy += w * y * y; sys += w * y * s;
      ymin = Math.min(ymin, y); ymax = Math.max(ymax, y);
    }
    const den = sw * syy - sy * sy;
    if (den > 1e-9) out.k = (sw * sys - sy * ss) / den;
    out.spread = ymax - ymin;
  }
  if (out.k === null || lines.length < MIN_LINES || out.spread < MIN_SPREAD) return out;
  if (Math.abs(out.roll) > MAX_ROLL || out.sharp < SLANT_BLUR_MIN) return out;
  out.side = out.k < -th ? "LEFT" : out.k > th ? "RIGHT" : "STRAIGHT";
  return out;
}

export function slantFromJpegBase64(b64, th = SLANT_K) {
  const t0 = Date.now();
  const r = slantFromGray(grayFromJpegBase64(b64), th);
  r.ms = Date.now() - t0;
  return r;
}
