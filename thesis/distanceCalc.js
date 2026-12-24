// 「距離を試す」の計算(2026-12-24)。ARKit の値(m)を受け取り、cm と度にして返す
const norm2 = (x, z) => { const l = Math.hypot(x, z); return l > 0.01 ? [x / l, z / l] : null; };

export function median(a) {
  const s = a.filter(Number.isFinite).sort((x, y) => x - y);
  if (!s.length) return null;
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

// 0 にする場所と向き。上から見た水平の向きだけを使う(ARKit の y は上)
export function makeOrigin(e) {
  const f = norm2(e.fwd[0], e.fwd[2]);
  return f && { pos: e.pos, f };
}

// 0 の所から: side = カメラから見て右へ動いた長さ(cm)、ahead = 前へ(cm)、turn = 右へ回った角度
export function motionFrom(o, e) {
  const g = o && norm2(e.fwd[0], e.fwd[2]);
  if (!g) return { side: null, ahead: null, turn: null };
  const dx = e.pos[0] - o.pos[0];
  const dz = e.pos[2] - o.pos[2];
  const [fx, fz] = o.f; // 右 = 前 × 上 = (-fz, fx)
  return {
    side: 100 * (-dx * fz + dz * fx),
    ahead: 100 * (dx * fx + dz * fz),
    turn: (Math.atan2(-g[0] * fz + g[1] * fx, g[0] * fx + g[1] * fz) * 180) / Math.PI,
  };
}

// 2秒間の値の真ん中と、手前の奥行きのばらつき(最大 - 最小)
export function summarize(ups) {
  const u = ups.filter((x) => x.state === "normal");
  const r1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
  const m = (k, s = 1) => { const v = median(u.map((x) => x[k])); return v == null ? null : r1(v * s); };
  const d = u.map((x) => x.p20).filter(Number.isFinite);
  return {
    count: u.length, n: m("n"),
    p10: m("p10", 100), p20: m("p20", 100), p50: m("p50", 100), p80: m("p80", 100),
    ray: m("ray", 100), plane: m("plane", 100), planeDeg: m("planeDeg"),
    side: m("side"), ahead: m("ahead"), turn: m("turn"),
    spread: d.length ? r1((Math.max(...d) - Math.min(...d)) * 100) : null,
  };
}

// 商品の大きさから出す奥行き(cm)。枠が写真の端で切れていたら出さない
export function widthDepth(fRatio, widthCm, b) {
  if (!(fRatio > 0) || !(widthCm > 0) || !b) return null;
  const w = b[2] - b[0];
  if (!(w > 0.02) || b[0] <= 0.02 || b[2] >= 0.98) return null;
  return Math.round((10 * fRatio * widthCm) / w) / 10;
}
