// 位置推定(thesis/positionTracker.js)を記録で比べる(2026-12-22)
// 記録の写真は撮った順に答えが並ぶ。i 番目までの答えで、次の写真を撮った瞬間の位置を当て、次の答えと比べる(遅れ約3秒と同じ場面)
// 使い方: node tracker_eval.cjs obs.json motion.json...   obs.json は修論フォルダの position-check-20261222/dump.mjs で作る
import fs from "fs";
import { PositionTracker } from "../../thesis/positionTracker";
import { shelfAt } from "../../thesis/positionFilter";
const obs = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const mot = Object.assign({}, ...process.argv.slice(3).map((f) => JSON.parse(fs.readFileSync(f, "utf8"))));
const rows = [];
for (const [r, ms] of Object.entries(mot)) {
  if (!obs[r]) continue;
  const k = new PositionTracker();
  ms.forEach((m) => k.addMotion(m.a, m.b, m));
  let last = null;
  for (const o of obs[r].obs) {
    if (last && o.t - last.t <= 4 && o.side === last.side) {
      const p = k.at(o.t);
      const go = Math.abs(k.travel(last.t, o.t).dx * k.view);
      rows.push({ go, lost: k.travel(last.t, o.t).lost, raw: Math.abs(last.x - o.x), trk: Math.abs(p.x - o.x), rs: shelfAt(last.side, last.x) === shelfAt(o.side, o.x), ts: p.shelf === shelfAt(o.side, o.x) });
    }
    k.addFix(o.names.map((n) => ({ name: n, x: null })), o.t);
    last = o;
  }
}
const avg = (a, k) => Math.round(a.reduce((p, c) => p + c[k], 0) / a.length);
const show = (n, a) => a.length && console.log(`${n} ${a.length}回: 前の答えのまま ${avg(a, "raw")}mm 棚${a.filter((x) => x.rs).length} → 新しい計算 ${avg(a, "trk")}mm 棚${a.filter((x) => x.ts).length}`);
show("全部", rows);
show("映像で15cm以上動いた", rows.filter((x) => x.go >= 150));
show("ほとんど止まっている", rows.filter((x) => x.go < 150 && x.lost < 0.5));
show("動きが測れない時間があった", rows.filter((x) => x.lost >= 0.5));
