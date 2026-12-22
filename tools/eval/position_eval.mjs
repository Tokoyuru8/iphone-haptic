// 位置推定を、残っている記録で測る(2026-12-22)。 使い方: npx esbuild tools/eval/position_eval.mjs --bundle --platform=node --outfile=pe.cjs のあと node pe.cjs <phone-logs>
// 正解: 答えが返った瞬間の本当の位置は、前後の写真の位置を直線でつないだもの(手で付けた正解ではない。目安)
import fs from "fs";
import path from "path";
import { measure, PositionFilter, shelfAt } from "../../thesis/positionFilter";
import { fuzzyMatch } from "../../thesis/storeDb";
const root = process.argv[2];
const runs = {};
for (const day of fs.readdirSync(root).filter((d) => /^\d{8}$/.test(d))) for (const r of fs.readdirSync(path.join(root, day))) {
  const f = path.join(root, day, r, "log.tsv");
  if (runs[r] || !fs.existsSync(f)) continue;
  const obs = [];
  for (const l of fs.readFileSync(f, "utf8").split("\n")) {
    const [t, k, x] = l.split("\t");
    let m;
    if (k === "locate" && (m = x.match(/t=([\d.]+) (\d+)ms.*products=(.*)$/))) obs.push({ t: +m[1], a: +m[1] + m[2] / 1000, names: m[3].split("|"), src: "locate" });
    else if (k === "y_log" && (m = x.match(/^\[モード1\]\[.*?\] (.*?) \(([\d.]+)s\)/))) { const n = fuzzyMatch(m[1]).name; obs.push({ t: +t - m[2], a: +t, names: n ? [n] : [], src: "y" }); }
  }
  const src = obs.some((o) => o.src === "y") ? "y" : "locate";
  const o2 = obs.filter((o) => o.src === src).map((o) => ({ ...o, m: measure(o.names) })).filter((o) => o.m).sort((a, b) => a.t - b.t);
  if (o2.length >= 4) runs[r] = o2;
}
const all = [];
for (const [r, obs] of Object.entries(runs)) {
  const f = new PositionFilter();
  let last = null;
  obs.forEach((o) => {
    f.update(o.m, o.t);
    last = o;
    const i = obs.findIndex((q) => q.t > o.a);
    if (i < 1) return;
    const p = obs[i - 1], q = obs[i];
    if (p.m.side !== q.m.side || p.m.side !== o.m.side || q.t - p.t > 6) return;
    const truth = p.m.x + ((q.m.x - p.m.x) * (o.a - p.t)) / (q.t - p.t);
    const e = f.at(o.a);
    if (!e || e.side !== o.m.side) return;
    all.push({ r, t: o.t, delay: o.a - o.t, raw: Math.abs(last.m.x - truth), fil: Math.abs(e.x - truth), speed: Math.abs(q.m.x - p.m.x) / (q.t - p.t), rs: shelfAt(o.m.side, last.m.x) === shelfAt(o.m.side, truth), fs: e.shelf === shelfAt(o.m.side, truth) });
  });
}
const stat = (a, k) => { const v = a.map((x) => x[k]).sort((x, y) => x - y); return `平均 ${Math.round(v.reduce((p, c) => p + c, 0) / v.length)} 中央 ${Math.round(v[v.length >> 1])} 90% ${Math.round(v[Math.floor(v.length * 0.9)])}`; };
const show = (n, a) => a.length && console.log(`${n}: ${a.length}件 遅れ平均 ${(a.reduce((p, c) => p + c.delay, 0) / a.length).toFixed(1)}秒\n  写真1枚  ${stat(a, "raw")} mm / 棚の一致 ${a.filter((x) => x.rs).length}\n  フィルタ ${stat(a, "fil")} mm / 棚の一致 ${a.filter((x) => x.fs).length}`);
console.log("記録", Object.keys(runs).length, "本");
show("全部", all);
show("動いているとき(150mm/s 以上)", all.filter((x) => x.speed >= 150));
show("止まっているとき", all.filter((x) => x.speed < 150));

if (process.argv[3]) for (const x of all.filter((x) => x.speed >= 150)) console.log(x.r.slice(-15), x.t.toFixed(1), "遅れ", x.delay.toFixed(1), "速さ", Math.round(x.speed), "写真", Math.round(x.raw), "フィルタ", Math.round(x.fil));
