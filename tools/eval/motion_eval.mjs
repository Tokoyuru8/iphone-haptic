// 映像の動き(gemini/motionPage.js)を、記録した写真で動かして書き出す(2026-12-22)
// 使い方: esbuild でまとめて node motion_eval.cjs <run のフォルダ>... > motion.json   出力: { run: [{ a, b, dx, dy, score, second }] }
import fs from "fs";
import path from "path";
import jpeg from "jpeg-js";
import { MOTION_JS, MOTION_WIDTH } from "../../gemini/motionPage";
const { pyr, shift } = new Function(MOTION_JS + "return { pyr: motionPyr, shift: motionShift };")();
const load = (f) => {
  const im = jpeg.decode(fs.readFileSync(f), { useTArray: true });
  const w = MOTION_WIDTH, h = Math.round((im.height * w) / im.width) & ~3, g = new Float32Array(w * h), n = new Float32Array(w * h);
  for (let y = 0; y < im.height; y++) for (let x = 0; x < im.width; x++) {
    const i = Math.min(h - 1, Math.floor((y * h) / im.height)) * w + Math.floor((x * w) / im.width), k = 4 * (y * im.width + x);
    g[i] += 0.3 * im.data[k] + 0.59 * im.data[k + 1] + 0.11 * im.data[k + 2]; n[i]++;
  }
  for (let i = 0; i < g.length; i++) g[i] /= n[i] || 1;
  return pyr(g, w, h);
};
const out = {};
let ms = 0, k = 0;
for (const d of process.argv.slice(2)) {
  const fr = fs.readdirSync(path.join(d, "frames")).map((f) => [f, f.match(/^t(\d+\.\d+)\.jpg$/), f.match(/^f(\d+)\.jpg$/)]).filter((x) => x[1] || x[2]);
  const fine = fr.some((x) => x[2]);
  const list = fr.filter((x) => (fine ? x[2] : x[1])).map((x) => ({ f: x[0], t: fine ? +x[2][1] / 1000 : +x[1][1] })).sort((a, b) => a.t - b.t);
  let prev = null;
  out[path.basename(d)] = [];
  for (const c of list) {
    const p = load(path.join(d, "frames", c.f));
    if (prev) { const t0 = performance.now(); const m = shift(prev.p, p); ms += performance.now() - t0; k++; out[path.basename(d)].push({ a: prev.t, b: c.t, ...m }); }
    prev = { t: c.t, p };
  }
}
console.error(`1組 ${(ms / k).toFixed(1)}ms、${k}組`);
console.log(JSON.stringify(out));
