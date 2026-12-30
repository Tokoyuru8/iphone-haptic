// GPT-Live に「アプリの判断」を渡す部分(2026-12-22 レオ「近さの線引きとか到着の枠できてない」)
// 話すのは Live、位置・近さ・到着・斜めを決めるのはアプリ。線引きの意味は Y(thesis/yNav.js)と同じ
import { askOpenAI, askGemini } from "../bench/visionClients";
import { NEAR_QUESTION, OPENAI_VISION_URL } from "../bench/visionConfig";
import { LOCATOR_MODELS } from "./locator";
import { fixFrom } from "./positionTracker";
import { targetX } from "./shelfMap";
import { SIZES, reachOf, sizeDistance } from "./sizeDistance";
import { PRODUCTS, SHELF_LAYOUT, findByExactName, voteShelf } from "./storeDb";

const NAMES = [...new Set(PRODUCTS.map((p) => p.name))];

// 会話から、目的の商品を1つ決める。決められなければ null
export async function resolveTarget(openaiKey, talk) {
  const prompt =
    "視覚障がいのある利用者(U)と、買い物を案内する AI(A)の会話です(音声の文字起こしなので、聞き違いがあり得ます)。\n" +
    `${talk.join("\n")}\n\n店の商品一覧:\n${NAMES.map((n) => `- ${n}`).join("\n")}\n\n` +
    "利用者が今探している商品を、一覧から1つ選んでください。味・種類・容量が会話と食い違う商品は選ばない。" +
    "利用者がまだ1つに決めていないとき(メーカーや容量が残っているとき)や、一覧にないときは null。\n" +
    'JSON だけで答えてください: {"name": "一覧の名前そのまま" または null}';
  const res = await fetch(OPENAI_VISION_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${openaiKey}` },
    body: JSON.stringify({
      model: "gpt-5.6-terra", // Y の商品名の照合(yResolveSpoken)と同じ
      reasoning_effort: "none",
      response_format: { type: "json_object" },
      messages: [{ role: "user", content: prompt }],
      max_completion_tokens: 200,
    }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${body?.error?.message || ""}`.slice(0, 200));
  return findByExactName(JSON.parse(body?.choices?.[0]?.message?.content || "{}")?.name);
}

function judgePrompt(target) {
  return `これはスーパーの棚を iPhone の背面カメラで撮った写真です。
目的の商品:『${target.name}』

1. products: 写真に映っている商品のうち、下の一覧にあるものを、写真の真ん中に近い順に8個まで。name は一覧の名前そのまま(1文字も変えない)。x はその商品の中心の横の位置(写真の左端が0、右端が1)。自信がないものは入れない。容量・味まで見分けられないものも入れない。
2. target_found: 目的の商品が映っていれば true。
3. target_box: 目的の商品の枠 [左, 上, 右, 下](写真の左上が0、右下が1)。映っていなければ null。
4. ${NEAR_QUESTION}

JSON だけで答えてください:
{"products":[{"name":"...","x":0.42}],"target_found":false,"target_box":null,"rows_visible":3,"items_across":5}

一覧:
${NAMES.join("\n")}`;
}

// 写真1枚を調べる。{ ok, ms, products, shelf, box, rows, error }
export async function judgeFrame(modelId, keys, target, b64) {
  const m = LOCATOR_MODELS.find((x) => x.id === modelId) || LOCATOR_MODELS[0];
  const key = keys[m.keyProvider];
  if (!key) return { ok: false, ms: 0, error: `${m.keyProvider} のキーがない` };
  const prompt = judgePrompt(target);
  const r = m.keyProvider === "openai"
    ? await askOpenAI(key, prompt, b64, m.id, m.effort)
    : await askGemini(key, m.id, m.thinkingLevel, prompt, b64);
  if (!r.ok) return { ok: false, ms: r.ms, error: r.error };
  const j = r.json || {};
  // 12/22 夕方: 位置推定のため、商品ごとに横の位置も答えさせる(名前だけで返ってきても読める)
  const items = (Array.isArray(j.products) ? j.products : [])
    .map((p) => (typeof p === "string" ? { name: p, x: null } : { name: p?.name, x: typeof p?.x === "number" ? p.x : null }))
    .filter((p) => typeof p.name === "string");
  const products = items.map((p) => p.name);
  const b = j.target_found === true && Array.isArray(j.target_box) && j.target_box.length === 4 ? j.target_box.map(Number) : null;
  const rows = Number(j.rows_visible);
  return {
    ok: true, ms: r.ms, products, items,
    shelf: voteShelf(products)?.shelf ?? null,
    box: b && b.every(Number.isFinite) ? b : null,
    rows: Number.isFinite(rows) && rows > 0 ? rows : null,
  };
}

// カートが進む順で、今の棚から目的の棚への動き(指示文のモード1の決まりと同じ)
function moveText(cur, tgt) {
  const a = SHELF_LAYOUT[cur];
  const b = SHELF_LAYOUT[tgt];
  if (!a || !b) return "";
  if (a.side !== b.side) {
    if (a.side === "B") return "スマホを右に向けてもらってください";
    return a.idx > SHELF_LAYOUT[3].idx
      ? "まだ前へ進みます。棚3の前に来たら、スマホを左に向けてもらってください"
      : "スマホを左に向けて、前に進んでもらってください";
  }
  const forward = a.side === "A" ? b.idx < a.idx : b.idx > a.idx;
  return forward ? "前へ進んでもらってください" : "後ろに下がってもらってください";
}

const NOTE = "[システム] アプリの位置推定: ";
// 振動の間隔(ミリ秒)。Y の LEVEL_TO_GAP_MS + 300 と同じ 1.5秒 / 0.7秒 / 0.3秒
const VIB_MS = { far: 1500, mid: 700, near: 300 };
const NEAR_REPEAT_MS = 6000;
const SLANT_REPEAT_MS = 15000;
const SLANT_RETRY_MS = 10000; // 言っても直らないとき、もう1回だけ言うまで(12/30)
const PICK_REPEAT_MS = 6000;
// 位置推定を案内に使うときの線引き(12/22 夜 レオ「位置推定の結果を組み込んで」)。今日の8本で、ずれの平均は15cm
const POS_SD_MAX = 300; // 不確かさ(mm)がこれより大きければ使わず、写真の棚だけで決める(前のやり方)
const POS_SD_ROUGH = 1000; // ここまでは「近づいたらゆっくり」にだけ使う(12/22 18:14 に行きすぎたため)
const ROUGH_MM = 1800; // 12/22 19:57 の2回目でも行きすぎた(歩く速さ約45cm/秒 × 知らせてから声が出て止まるまで3秒あまり)。前の値 1000
const SAY_S = 1.2; // 知らせてから声が出るまで(秒)。その間に進む分だけ早く「止まって」を出す
const LEAD_MAX = 600;
const AT_MM = 300; // 目的の商品の前とみなす
const LEFT_MM = 500; // 着いたあと、これだけ離れたら言い直す
const CLOSE_MM = 800; // 「あと少し」
// 「止まって」の振動(12/24 レオ)。声の知らせ(AT_MM + 速さ×1.2秒 で送る)は、声が出て聞こえるまでに時間がかかる。
// 振動はすぐ伝わるので、感じてから止まるまで(STOP_S)に進む分だけ手前で始め、カートが止まるまで続ける
const STOP_MM = 100;
const STOP_S = 0.8;
const STOP_MOVE = 150; // 目的の商品へ、これより速く(mm/秒)近づいているときだけ始める
const STOP_STILL = 60; // これより遅ければ止まったとみなす
const STOP_MAX_MS = 3000;
const POS_GAP_MS = 3000;
const POS_KEEP_MS = 6000; // 位置が少しのあいだ不確かになっても、前のやり方の知らせを混ぜない(8本の試しで矛盾が出たため)
// 12/22 夜 レオ「何mとかいらない、方向だけでいい」→ 長さは言わない
// const lenText = (mm) => (mm < 950 ? `約${Math.max(10, Math.round(mm / 100) * 10)}センチ` : `約${Math.round(mm / 500) / 2}メートル`);

// スマホを外したあと、目的の商品が映っていないときに、商品 DB の並びからスマホを動かす向きを出す(12/22 夜)
// 12/22 20:03 の X が、映っていないのに「手をもう少し左へ」と言ったため。外した瞬間は映像の上下の動きで見つける
// (1秒の合計が画面の幅の 0.15 倍。同じ日の3回で、手がカメラの前を通る写真と一致。カートに付けたままの8本ではほぼ出ない)
const OFF_DY = 0.15;
const PHONE_REPEAT_MS = 5000;
// 手を出してよい近さ(12/23 レオ)。スマホを外したあと、映っている棚の段がこれ以下なら届くとみなす
// 12/9 の写真: 20〜30cm で1〜2段、50cm で3段、1m で4〜5段。カートで着いたかどうか(nearRows=3)とは別に見る
const REACH_ROWS = 2;
const REACH_REPEAT_MS = 6000;
const PHONE_X = 0.4; // 写真の真ん中から、写真の幅のこれだけ離れていたら左右を言う
// 返り値 "左上" "右" など。決められなければ ""
export function phoneDir(items, target) {
  const shelfSide = SHELF_LAYOUT[target.shelf].side;
  const seen = (items || []).map((i) => findByExactName(i.name)).filter((p) => p && p.shelf === target.shelf);
  if (new Set(seen).size < 2) return ""; // 1個だけの答えでは決めない
  const f = fixFrom(items, 500);
  if (!f || f.side !== shelfSide) return "";
  // A列は前へ進む向きが画面の左、B列は右
  const dx = ((shelfSide === "A" ? -1 : 1) * (targetX(target) - f.x)) / (f.view ?? 500);
  const rows = seen.map((p) => p.row);
  const v = target.row < Math.min(...rows) ? "上" : target.row > Math.max(...rows) ? "下" : "";
  return `${dx < -PHONE_X ? "左" : dx > PHONE_X ? "右" : ""}${v}`;
}

// 1試行ぶんの判断。each は [{ type: "instructions" | "thinking", text }] を返す
export class LiveAssist {
  constructor({ nearRows, arriveBox, usePos = false, useSize = false }) {
    this.usePos = usePos;
    this.useSize = useSize; // 商品の写る大きさから出した距離で「届く・まだ遠い」を決める(12/27)
    this.nearRows = nearRows || null;
    this.arriveBox = arriveBox || null;
    this.setTarget(null);
    // prev: 前の結果、said: 直してもらっている向き、n: その向きを続けて言った回数、last: 最後に言った向き、wait: 「まっすぐになった」を伝えるのを待っている
    this.slant = { prev: "", said: "", n: 0, last: "", saidAt: 0, wait: false };
  }

  setTarget(t) {
    this.target = t;
    this.shelf = null; // 最後に確かめた棚
    this.saidShelf = null;
    this.cand = { shelf: null, n: 0 };
    this.farSaidAt = 0;
    this.near = false;
    this.arrived = false;
    this.pick = { last: "", saidAt: 0, done: false, holding: false };
    this.reach = { state: "", last: "", saidAt: 0 };
    this.phone = { off: 0, dys: [], found: false, miss: "", dir: "", saidAt: 0 };
    this.halt = { on: false, done: false, at: 0 };
    this.pos = { x: t ? targetX(t) : 0, rem: null, at: false, key: "", dir: "", saidAt: 0, okAt: 0, rough: false };
  }

  // 位置推定の「今の位置」(positionTracker.at)。映像の動きが届くたびに呼ぶ。同じ列にいるとき、目的の商品の方向を知らせる
  onPosition(p, now) {
    const t = this.target;
    const s = this.pos;
    s.rem = null;
    if (!this.usePos || !t || this.near || this.arrived || !p || p.sd > POS_SD_ROUGH || p.side !== SHELF_LAYOUT[t.shelf].side) return [];
    const rem = s.x - p.x; // + なら、まだ前にある
    if (p.sd > POS_SD_MAX) {
      s.okAt = now;
      if (s.at || s.rough || rem < 0 || rem > ROUGH_MM) return []; // 前にあるときだけ
      s.rough = true;
      s.saidAt = now;
      return [{ type: "instructions", text: `${NOTE}目的の商品が近づいています。ゆっくり進むよう、短く伝えてください。` }];
    }
    s.rough = false;
    s.rem = rem;
    s.okAt = now;
    if (p.shelf !== null) this.shelf = p.shelf;
    const d = Math.abs(rem);
    // 歩く速さ(mm/秒、前が +)。直近1秒あまりの動きから
    s.hist = [...(s.hist || []), { now, x: p.x }].filter((h) => now - h.now <= 1500);
    const dt = (now - s.hist[0].now) / 1000;
    const v = dt >= 0.6 ? (p.x - s.hist[0].x) / dt : 0;
    s.v = v;
    const lead = rem > 0 ? Math.min(LEAD_MAX, Math.max(0, v) * SAY_S) : 0;
    if (s.at && (d <= LEFT_MM || (rem > 0 && v > 50))) return [];
    if (d <= AT_MM + lead) {
      s.at = true;
      s.key = "at";
      s.saidAt = now;
      return [{ type: "instructions", text: `${NOTE}目的の商品のちょうど前に来ました。今すぐ止まるよう、短く伝えてください。` }];
    }
    const passed = s.at;
    s.at = false;
    const dir = rem > 0 ? "前" : "後ろ";
    const key = `${dir}${d <= CLOSE_MM ? "close" : d <= 2000 ? "mid" : "far"}`;
    if (key === s.key || (now - s.saidAt < POS_GAP_MS && !passed)) return [];
    const turned = dir !== s.dir;
    s.key = key;
    s.dir = dir;
    s.saidAt = now;
    const go = dir === "前" ? "前へ進んで" : "後ろに下がって";
    if (d <= CLOSE_MM) return [{ type: "instructions", text: `${NOTE}${passed && rem < 0 ? "目的の商品の前から離れました。" : ""}目的の商品は、すぐ${dir}です。ゆっくり${go}もらってください。` }];
    return [{ type: turned ? "instructions" : "thinking", text: `${NOTE}目的の商品は、${dir}の方です。${go}もらってください。` }];
  }

  // 「止まって」の振動を今鳴らすか。onPosition のすぐあとに呼ぶ(位置がはっきりしているときだけ rem が入っている)
  stopBuzz(now) {
    const h = this.halt;
    const { rem, v = 0 } = this.pos;
    if (rem === null) { h.on = false; return false; }
    const d = Math.abs(rem);
    const toward = rem > 0 ? v : -v;
    if (h.on) {
      if (Math.abs(v) < STOP_STILL || now - h.at > STOP_MAX_MS) { h.on = false; h.done = true; }
    } else if (h.done) {
      if (d > LEFT_MM) h.done = false; // 離れたら、次に近づいたときにまた鳴らす
    } else if (toward > STOP_MOVE && d <= STOP_MM + toward * STOP_S) {
      h.on = true;
      h.at = now;
    }
    return h.on;
  }

  // 取った商品の照合(thesis/productLook.js の checkPick の結果)。2回続けて同じ答えなら知らせる
  onPick(r, now) {
    const p = this.pick;
    if (!this.target || p.done) return [];
    p.holding = !!r.holding; // つかんでいるあいだは、場所の写真をはさまずに続けて見る(GptLiveScreen の judge)
    const cur = r.holding ? r.match : "";
    const again = cur && cur === p.last;
    p.last = cur;
    if (!again || now - p.saidAt < PICK_REPEAT_MS) return [];
    p.saidAt = now;
    const read = r.text ? `読めた文字は「${r.text}」です。` : "";
    if (cur === "yes") {
      p.done = true;
      return [{ type: "instructions", text: `${NOTE}手に取った商品は、目的の商品で合っています。${read}合っていることを短く伝えてください。` }];
    }
    if (cur === "no") return [{ type: "instructions", text: `${NOTE}手に取った商品は、目的の商品とちがいます。${read}ちがうことを伝えて、棚に戻してもらい、目的の商品の方へ案内してください。` }];
    return [{ type: "instructions", text: `${NOTE}手に取った商品が目的の商品か、まだ決められません。文字の書いてある面をカメラに向けてもらってください。` }];
  }

  // 映像の上下の動き(画面の幅に対する割合)。棚の前に着いたあと、スマホをホルダーから外した瞬間を見つける
  onMotion(dy, now) {
    const h = this.phone;
    if (!this.near || h.off || !Number.isFinite(dy)) return;
    h.dys = [...h.dys, { now, d: Math.abs(dy) }].filter((q) => now - q.now < 1000);
    if (h.dys.reduce((a, q) => a + q.d, 0) >= OFF_DY) h.off = now;
  }

  // r.at は写真を撮った時刻。外したあとの写真だけを見る
  onPhone(r, now) {
    const h = this.phone;
    if (!this.usePos || !this.target || !r.ok || !h.off || !(r.at >= h.off)) return [];
    if (r.box) { h.found = true; h.miss = ""; h.dir = ""; return []; } // 映っている → 手の案内(Live)
    const dir = phoneDir(r.items, this.target);
    // 一度映ったあとは、手や体で隠れただけのことがあるので、2回続けて同じ向きのときだけ
    const ok = dir && (!h.found || dir === h.miss);
    h.miss = dir;
    if (!ok || (dir === h.dir && now - h.saidAt < PHONE_REPEAT_MS)) return [];
    h.dir = dir;
    h.saidAt = now;
    return [{ type: "instructions", text: `${NOTE}目的の商品は、まだカメラに映っていません。商品の並びからすると、映っている所より${dir}にあります。スマホを${dir.length > 1 ? `${dir[0]}と${dir[1]}` : dir}に動かしてもらうよう、短く伝えてください。` }];
  }

  // 写真1枚から "near"(手が届く) / "far" / ""(決められない)。商品の大きさの距離が出ればそれで、出なければ段の数で決める(12/27)
  // 距離が 40〜50cm の間は、すでに決まっていればそのまま、まだなら段の数を使う
  // 返り値 { cur, by, cm, pose, why }。③でも②でも計算して記録には残す。使うのは useSize のときだけ
  judgeReach(r) {
    const z = sizeDistance(SIZES[this.target?.name], r.box);
    const byRows = r.rows === null ? "" : r.rows <= REACH_ROWS ? "near" : "far";
    if (!this.useSize || z.cm === null) return { ...z, cur: byRows, by: "段" };
    const bySize = reachOf(z.cm);
    if (bySize) return { ...z, cur: bySize, by: "大きさ" };
    return this.reach.state ? { ...z, cur: this.reach.state, by: "前のまま" } : { ...z, cur: byRows, by: "段" };
  }

  // スマホを外したあと、目的の商品が映っているあいだ、手が届く近さかを見続ける(12/23)
  // 遠い: 手を出す前なら1回で、「届く」と知らせたあとは2回続けて遠いときだけ知らせる(手で隠れて段を数えまちがえることがあるため)
  onReach(r, now) {
    const h = this.reach;
    if (!this.target || !this.nearRows || !r.ok || !this.phone.off || !(r.at >= this.phone.off) || !r.box) return [];
    // 旧(12/27 まで): const cur = r.rows <= REACH_ROWS ? "near" : "far";
    const { cur } = this.judgeReach(r);
    if (!cur) return [];
    const again = cur === h.last;
    h.last = cur;
    if (cur === "near") {
      if (h.state === "near") return [];
      h.state = "near";
      h.saidAt = now;
      return [{ type: "instructions", text: `${NOTE}目的の商品が映っていて、手が届く近さです。まだ棚に触れていなければ、空いている手をゆっくり前に出して、棚に触れてもらうよう、短く伝えてください。` }];
    }
    if ((h.state === "near" && !again) || (h.state === "far" && now - h.saidAt < REACH_REPEAT_MS)) return [];
    h.state = "far";
    h.saidAt = now;
    return [{ type: "instructions", text: `${NOTE}目的の商品は映っていますが、棚がまだ遠くて手が届きません。もう棚に触れているのでなければ、手を伸ばす案内はしないで、半歩、棚に近づくよう短く伝えてください。` }];
  }

  onFrame(r, now) {
    const t = this.target;
    const out = [];
    if (!t || !r.ok || this.arrived) return out;
    const live = now - this.pos.okAt < POS_KEEP_MS; // 位置推定が使えている
    // 棚は2回続けて同じなら決まり(Y と同じ)
    if (r.shelf !== null) {
      this.cand = r.shelf === this.cand.shelf ? { shelf: r.shelf, n: this.cand.n + 1 } : { shelf: r.shelf, n: 1 };
      if (this.cand.n >= 2 && !live) this.shelf = r.shelf; // 位置推定が使えているときは、そちらの棚を使う
    }
    const size = r.box ? Math.max(Math.abs(r.box[2] - r.box[0]), Math.abs(r.box[3] - r.box[1])) : null;
    // 12/23: 12/22 の Y は2回とも、3段見えている(約50cm)のに、袋の横幅が3割を超えて「到着」になった。手が届く近さのときだけにする
    // 旧: if (this.arriveBox && size !== null && size >= this.arriveBox) {
    // 旧(12/27 まで): const tooFar = this.nearRows && r.rows !== null && r.rows > REACH_ROWS;
    const tooFar = this.nearRows && this.judgeReach(r).cur === "far";
    if (this.arriveBox && size !== null && size >= this.arriveBox && !tooFar) {
      this.arrived = true;
      this.reach = { state: "near", last: "near", saidAt: now }; // 到着の知らせに「棚に触れて」が入っている
      this.near = true;
      out.push({ type: "instructions", text: `${NOTE}到着しました。目的の商品が、カメラの${boxWhere(r.box)}に大きく映っています。スマホはそのまま持っていてもらい、まだ棚に触れていなければ、空いている手をゆっくり前に出して棚に触れてもらってから、取るところを案内してください。` });
      return out;
    }
    if (this.shelf === null) return out;
    if (live && !this.pos.at) return out; // 残りの距離は onPosition が知らせる
    if (this.shelf !== t.shelf && !live) {
      if (this.shelf !== this.saidShelf) {
        this.saidShelf = this.shelf;
        this.near = false;
        out.push({ type: "thinking", text: `${NOTE}利用者は今、棚${this.shelf}の前です(目的は棚${t.shelf})。${moveText(this.shelf, t.shelf)}。棚の番号は言わないでください。` });
      }
      return out;
    }
    if (this.saidShelf !== t.shelf) this.saidShelf = t.shelf;
    if (this.near) return out;
    if (this.nearRows && r.rows !== null && r.rows > this.nearRows) {
      if (now - this.farSaidAt > NEAR_REPEAT_MS) {
        this.farSaidAt = now;
        out.push({ type: "instructions", text: `${NOTE}目的の棚の方を向いていますが、まだ遠くて手が届きません。手を伸ばす案内はまだしないで、棚に近づくよう短く伝えてください。` });
      }
    } else if (!this.nearRows || r.rows !== null) {
      this.near = true;
      out.push({ type: "instructions", text: `${NOTE}目的の棚の前に着きました。止まってもらい、スマホを手に持って棚に向けてもらってください。目的の商品が映るまではスマホを動かす向き、映ったら空いている手の動きを案内してください。` });
    }
    return out;
  }

  // 斜め(thesis/slantLines.js の結果)。2回続けて同じ向きなら知らせる。直す向きの決め方は Y と同じ
  // side: "LEFT" | "RIGHT"(約17度以上) / "MID"(約10〜17度。まっすぐとは言わない) / "STRAIGHT"(約10度より小さい) / "UNKNOWN"
  // 12/30 レオ「なおそう」: 目が見えないと、どこで向けるのを止めるか分からない → まっすぐになったら1回伝える。
  //   直らないときは10秒あけてもう1回だけ言う。直しすぎて逆を向いたときは、15秒を待たない
  // 旧(12/22〜12/30): 同じ斜めは1回だけ。まっすぐになっても何も言わない。逆向きでも前の知らせから15秒は言わない
  onSlant(side, now) {
    const h = this.slant;
    const s = side === "LEFT" || side === "RIGHT" ? side : "";
    const again = s && s === h.prev;
    const ok = side === "STRAIGHT" || (side === "MID" && h.prev === "MID"); // だいたいまっすぐ(MID は2回続いたら)
    if (ok) { h.said = ""; h.n = 0; } // 次に斜めになったときまた言う
    h.prev = side === "MID" ? "MID" : s;
    if (this.near) { h.wait = false; return []; } // 棚の前に着いたあとは、カートの向きの話をしない
    if (ok && h.wait) {
      h.wait = false;
      return [{ type: "instructions", text: `${NOTE}カートが棚に対して${side === "MID" ? "だいたい" : ""}まっすぐになりました。向きはもう直さなくてよいことを、短く伝えてください。` }];
    }
    if (!again || !this.target) return [];
    if (h.said === s) {
      if (h.n >= 2 || now - h.saidAt < SLANT_RETRY_MS) return [];
    } else if (h.last === s && now - h.saidAt < SLANT_REPEAT_MS) return [];
    const row = SHELF_LAYOUT[this.shelf]?.side;
    if (!row) return [];
    h.n = h.said === s ? h.n + 1 : 1;
    h.saidAt = now;
    h.said = s;
    h.last = s;
    h.wait = true;
    const frontNear = row === "A" ? s === "LEFT" : s === "RIGHT";
    const turn = (row === "A") === frontNear ? "左" : "右";
    return [{ type: "instructions", text: `${NOTE}カートが棚に対して斜めです。カートの前を少し${turn}に向けるよう、短く伝えてください。` }];
  }

  // 振動の向きと間隔(棚の前に着いてから、目的の商品が画面の真ん中から外れているあいだ)。鳴らさないときは null
  vibration(r) {
    if (!this.near || !r.ok || !r.box) return null;
    const dx = (r.box[0] + r.box[2]) / 2 - 0.5;
    const dy = (r.box[1] + r.box[3]) / 2 - 0.5;
    const d = Math.max(Math.abs(dx), Math.abs(dy));
    if (d < 0.12) return null;
    const dir = Math.abs(dy) > Math.abs(dx) ? (dy < 0 ? "UP" : "DOWN") : dx < 0 ? "LEFT" : "RIGHT";
    return { dir, ms: d > 0.35 ? VIB_MS.far : d > 0.22 ? VIB_MS.mid : VIB_MS.near };
  }
}

function boxWhere(b) {
  const cx = (b[0] + b[2]) / 2;
  const cy = (b[1] + b[3]) / 2;
  const h = cx < 0.35 ? "左" : cx > 0.65 ? "右" : "";
  const v = cy < 0.35 ? "上" : cy > 0.65 ? "下" : "";
  return h || v ? `${h}${v}` + (h && v ? "" : "の方") : "真ん中";
}
