// 目的の商品が決まったら、裏の AI がネットで見た目を調べておき、取った商品と照らし合わせる
// 2026-12-04 レオ「商品名を言った時点で、裏で調べて最終確認に間に合えばいい」
// 2026-12-22 レオ「実物の写真を撮ると下準備が必要で利点がなくなる。ネット検索だけで照合したい」→ 店で撮った写真は使わない
// 確かめた公式(2026-12-22):
//   ネット検索と写真の検索: https://developers.openai.com/api/docs/guides/tools-web-search.md(Image search results)
//   gpt-5.6-terra が web_search と写真の入力に対応: https://developers.openai.com/api/docs/models/gpt-5.6-terra.md
//   料金: 検索1回 $0.01 + 読んだ文字の分
import { PRODUCTS, fuzzyScore } from "./storeDb";

const URL_ = "https://api.openai.com/v1/responses";
const MODEL = "gpt-5.6-terra";
const SIMILAR_MIN = 0.4; // 名前の単語の重なり
const NEXT_MIN = 0.3; // 同じ段のすぐ隣にあるときは、ここまでゆるめて先に入れる(12/30。エバラの隣のトップバリュ すき焼のたれが入っていなかった)
const SIMILAR_MAX = 4;
const IMAGES_MAX = 2; // 照合のときに見せるネットの写真の数

// 間違えやすい商品: 同じ棚で名前が似ているもの(味・容量ちがいなど)を、店の DB から選ぶ
export function similarProducts(target) {
  const best = {};
  const here = PRODUCTS.filter((p) => p.name === target.name && p.shelf === target.shelf);
  for (const p of PRODUCTS) {
    if (p.shelf !== target.shelf || p.name === target.name) continue;
    const next = here.some((q) => q.row === p.row && Math.abs(q.pos - p.pos) === 1);
    const f = fuzzyScore(p.name, target.name);
    if (f < (next ? NEXT_MIN : SIMILAR_MIN)) continue;
    const s = f + (next ? 1 : 0);
    if (s > (best[p.name] || 0)) best[p.name] = s;
  }
  return Object.entries(best).sort((a, b) => b[1] - a[1]).slice(0, SIMILAR_MAX).map((x) => x[0]);
}

async function ask(key, body) {
  const t0 = Date.now();
  const res = await fetch(URL_, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: MODEL, store: false, ...body }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${j?.error?.message || ""}`.slice(0, 200));
  const out = j.output || [];
  const text = out.filter((o) => o.type === "message").flatMap((o) => o.content || []).filter((c) => c.type === "output_text").map((c) => c.text).join("");
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  let json = null;
  try { json = JSON.parse(text.slice(a, b + 1)); } catch (_) {}
  if (!json) throw new Error("答えを読めない");
  return { json, out, ms: Date.now() - t0 };
}

// ネットで見た目を調べる。送るのは商品名だけ(利用者の映像や会話は送らない)
// 返り値 { ms, look, tell, similar, images: [URL], sources: [URL] }
export async function lookUp(key, target) {
  const similar = similarProducts(target);
  const { json, out, ms } = await ask(key, {
    reasoning: { effort: "low" },
    max_tool_calls: 3,
    tools: [{
      type: "web_search",
      search_context_size: "low",
      search_content_types: ["image", "text"],
      image_settings: { max_results: 4, caption: true },
      user_location: { type: "approximate", country: "JP" },
    }],
    include: ["web_search_call.results", "web_search_call.action.sources"],
    input: `日本のスーパーで売っている商品の見た目を、ネットで検索して調べてください。商品の写真も検索してください。
目的の商品: ${target.name}
同じ棚にある似た商品: ${similar.length ? similar.join(" / ") : "なし"}

検索で確かめられたことだけを書く。推測で埋めない。分からないものは "" にする。
JSON だけで答えてください:
{"look":"目的の商品の、色・形・ふたや袋・目立つ文字(日本語の商品名と容量の表示)。120字以内","tell":"似た商品との見分け方。容量・味・大きさのちがいを中心に。120字以内"}`,
  });
  const calls = out.filter((o) => o.type === "web_search_call");
  const https = (u) => typeof u === "string" && u.startsWith("https://");
  const images = calls.flatMap((c) => c.results || []).filter((r) => r.type === "image_result")
    .map((r) => r.thumbnail_url || r.image_url).filter(https);
  const sources = calls.flatMap((c) => [...(c.action?.sources || []).map((s) => s.url), ...(c.results || []).map((r) => r.source_website_url)]).filter(https);
  const str = (x) => (typeof x === "string" ? x.slice(0, 200) : "");
  return { ms, look: str(json.look), tell: str(json.tell), similar, images: [...new Set(images)].slice(0, IMAGES_MAX), sources: [...new Set(sources)] };
}

// 手に取った商品が目的の商品かを見る。info は lookUp の結果(まだなら null。そのときは名前だけで見る)
// 返り値 { ms, holding, match: "yes" | "no" | "unsure", text, usedImages }
export async function checkPick(key, target, info, b64) {
  const similar = info?.similar || similarProducts(target);
  const run = (images) => ask(key, {
    reasoning: { effort: "none" },
    max_output_tokens: 300,
    input: [{
      role: "user",
      content: [
        { type: "input_text", text: `1枚目は、スーパーの棚の前でスマホのカメラが今映している写真です。${images.length ? "2枚目からは、ネットで見つけた目的の商品の写真です(別の容量や古い包装のことがあるので、参考まで)。" : ""}
目的の商品: ${target.name}
${info?.look ? `見た目: ${info.look}\n` : ""}${info?.tell ? `見分け方: ${info.tell}\n` : ""}間違えやすい商品: ${similar.length ? similar.join(" / ") : "なし"}

1枚目で、人の手がつかんでいる商品だけを見てください。棚に並んでいるだけの商品は見ない。
- holding: 手が商品をつかんでいれば true。指でさわっているだけ、手が映っていないときは false。
- text: つかんでいる商品の包装に読める文字(商品名・味・容量)。読めた文字だけ。
- match: 目的の商品なら "yes"、ちがう商品なら "no"、決められないなら "unsure"。容量や味ちがいの似た商品があるときは、それを見分ける手がかり(容量の文字、大きさ)が写真で確かめられたときだけ "yes"。
JSON だけで答えてください: {"holding":false,"text":"","match":"unsure"}` },
        { type: "input_image", image_url: `data:image/jpeg;base64,${b64}`, detail: "auto" },
        ...images.map((u) => ({ type: "input_image", image_url: u, detail: "auto" })),
      ],
    }],
  });
  let images = info?.images || [];
  let r;
  try {
    r = await run(images);
  } catch (e) {
    if (!images.length) throw e;
    // ネットの写真を開けないと全体がエラーになるので、文字の説明だけでやり直す。次からも使わない
    info.images = images = [];
    r = await run(images);
  }
  const m = r.json.match;
  return { ms: r.ms, holding: r.json.holding === true, match: m === "yes" || m === "no" ? m : "unsure", text: String(r.json.text || "").slice(0, 80), usedImages: images.length };
}
