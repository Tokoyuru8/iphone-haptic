// 「記録だけ」で撮った映像で、位置推定の精度を出す(2026-12-22)。正解は「棚Nの真ん中」のボタンを押した瞬間
// 1. 画像 AI に写真を見せて答えを judge.json に残す(judge.json があれば送らない。キーは環境変数 OPENAI_API_KEY だけ。ファイルにも画面にも出さない)
// 2. 本番と同じように遅れて答えが届いたものとして3つの方法を比べる
// 使い方: esbuild でまとめて node record_eval.cjs <run のフォルダ>...
import fs from "fs";
import path from "path";
import { judgeFrame } from "../../thesis/liveAssist";
import { PRODUCTS } from "../../thesis/storeDb";
import { PositionTracker, fixFrom } from "../../thesis/positionTracker";
import { START, SHELF_W, shelfAt } from "../../thesis/positionFilter";
const MODEL = "gpt-5.6-terra";
const all = {};
for (const dir of process.argv.slice(2)) {
  const log = fs.readFileSync(path.join(dir, "log.tsv"), "utf8").split("\n").map((l) => l.replace(/\r$/, "").split("\t"));
  const marks = log.filter((l) => l[1] === "mark").map((l) => ({ t: +l[0], n: l[2].match(/^棚(\d)の真ん中$/) })).filter((m) => m.n)
    .map((m) => ({ t: m.t, shelf: +m.n[1], x: START[m.n[1]] + SHELF_W[m.n[1]] / 2 }));
  const moves = log.filter((l) => l[1] === "motion").flatMap((l) => l[2].split(" ").map((x) => x.split(",").map(Number)));
  const cache = path.join(dir, "judge.json");
  let ans = fs.existsSync(cache) ? JSON.parse(fs.readFileSync(cache, "utf8")) : null;
  if (!ans) {
    const key = (process.env.OPENAI_API_KEY || "").trim().replace(/^["']|["']$/g, "");
    if (!key) { console.log(`${path.basename(dir)}: OPENAI_API_KEY がこのウィンドウにない`); continue; }
    const fr = fs.readdirSync(path.join(dir, "frames")).map((f) => [f, f.match(/^t(\d+\.\d+)\.jpg$/)]).filter((x) => x[1]).map((x) => ({ f: x[0], t: +x[1][1] })).sort((a, b) => a.t - b.t);
    // 本番と同じ間隔に近づけて2秒に1枚。4枚ずつ同時に送る
    const pick = []; for (const x of fr) if (!pick.length || x.t - pick[pick.length - 1].t >= 1.8) pick.push(x);
    ans = [];
    for (let i = 0; i < pick.length; i += 4) {
      const got = await Promise.all(pick.slice(i, i + 4).map(async (x) => ({ t: x.t, r: await judgeFrame(MODEL, { openai: key }, PRODUCTS[0], fs.readFileSync(path.join(dir, "frames", x.f)).toString("base64")) })));
      got.forEach((g) => (g.r.ok ? ans.push({ t: g.t, ms: g.r.ms, items: g.r.items }) : console.log(`t=${g.t} 失敗 ${g.r.error}`)));
    }
    if (ans.length) fs.writeFileSync(cache, JSON.stringify(ans));
  }
  ans.sort((a, b) => a.t - b.t);
  const rows = { 写真だけ: [], 動きを足す: [], "動き+映った場所": [] };
  for (const name of Object.keys(rows)) for (const m of marks) {
    const k = new PositionTracker();
    if (name !== "写真だけ") moves.filter((v) => v[1] <= m.t + 0.05).forEach((v) => k.addMotion(v[0], v[1], { dx: v[2], score: v[4], second: v[5] }));
    let last = null;
    // 押した瞬間までに届いていた答えだけ使う
    for (const a of ans.filter((a) => a.t + a.ms / 1000 <= m.t)) {
      const items = name === "動き+映った場所" ? a.items : a.items.map((i) => ({ ...i, x: null }));
      const f = fixFrom(items, 500);
      if (f) last = f;
      k.addFix(items, a.t);
    }
    const p = name === "写真だけ" ? last && { x: last.x, shelf: shelfAt(last.side, last.x) } : k.at(m.t);
    rows[name].push(p ? { e: Math.abs(p.x - m.x), ok: p.shelf === m.shelf } : { e: null, ok: false });
  }
  const ok = moves.filter((v) => v[4] >= 0.5).length;
  console.log(`\n${path.basename(dir)}: 印 ${marks.length}、答え ${ans.length}(中央 ${ans.length ? ans.map((a) => a.ms).sort((a, b) => a - b)[ans.length >> 1] : "-"}ms)、動きが測れた ${ok}/${moves.length}`);
  for (const [n, v] of Object.entries(rows)) { show(n, v); (all[n] = all[n] || []).push(...v); }
}
function show(n, v) {
  const e = v.filter((x) => x.e !== null).map((x) => x.e).sort((a, b) => a - b);
  console.log(`  ${n}: ずれ 平均 ${e.length ? Math.round(e.reduce((a, b) => a + b, 0) / e.length / 10) : "-"}cm 中央 ${e.length ? Math.round(e[e.length >> 1] / 10) : "-"}cm / 棚の正解 ${v.filter((x) => x.ok).length}/${v.length}(答えなし ${v.length - e.length})`);
}
console.log("\n== 全部の合計");
for (const [n, v] of Object.entries(all)) show(n, v);
