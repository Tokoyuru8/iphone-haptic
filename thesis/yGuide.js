// 旧(12/8 夜の最初の Y)。今の Y は thesis/yNav.js(中間審査をそのまま移した版)。ここは Z の知らせに添える mode1Guidance / shelfToShelf だけ使っている
// 修論本審査版 Y: 中間審査の案内(決まった言い方＋振動)をスマホに移したもの(2026-12-08 夜)
// 元: speech-rec navigation_fixing.py(346ec21、12/4 の直し一覧1・2・3・6 まで入った版)
//   - モード1(棚探索): calculate_shelf_guidance_mode1 / calculate_shelf_to_shelf_direction
//   - モード2(商品ピッキング): calculate_relative_direction、LEVEL_TO_GAP_MS
// 違うところ(OAK-D・Jetson がないため):
//   - 棚の判定は、深度カメラ＋1商品の読み取りではなく、② 位置推定(映った商品の多数決)
//   - 到着(40cm 以内)の判定はなし。目的の棚が2回続けて決まったら「この棚です」
//   - 「はい」と答えたらモード2、の聞き取りはなし。「この棚です」から MODE2_AFTER_MS でモード2
//   - 目的の商品が映ったら、ここから先は Live(①)が手元を案内する(Y の定義: 従来の案内＋映ってからだけ Live)
// カメラの向きは中間審査と同じ前提: 棚探索ではスマホはカートのホルダーで右(上の列 A)を向き、
//   下の列 B へは棚3で「スマホを左に向けて」。12/8 夜 レオ決定: 新しい版(スマホ1台)でも付け方は中間審査と同じ
import { SHELF_LAYOUT, findByExactName } from "./storeDb";

// 「この棚です」からモード2に切り替えるまで(中間審査は「はい」と答えたら。スマホを外して棚に向ける時間)
export const MODE2_AFTER_MS = 5000;
// 同じ棚が何回続いたら決めるか(1回の読み違いで動かない)
export const SHELF_CONFIRM_N = 2;
// 振動の間隔(中間審査の LEVEL_TO_GAP_MS。遠いほど間があく)
export const LEVEL_TO_GAP_MS = { 3: 1000, 2: 500, 1: 200 };
// 同じ文を言い直す間隔(中間審査 REPEAT_SEC、「前へ進んでください」だけ)
export const REPEAT_MS = 6000;
export const REPEAT_TEXTS = ["前へ進んでください"];
const NEAR_TEXT = "もう少しです";
// 上の列から下の列へスマホを向ける棚(中間審査 FLIP_SHELF_IDX_A = 棚3)
const FLIP_SHELF = 3;

// 棚をまたぐ向き(モード2 で別の棚が映ったとき)。{ text, dir, level } か null(列またぎは何も言わない、12/4 まで)
export function shelfToShelf(cur, target) {
  const a = SHELF_LAYOUT[cur];
  const b = SHELF_LAYOUT[target];
  if (!a || !b) return null;
  if (a.side !== b.side) return null;
  const diff = b.idx - a.idx;
  if (diff === 0) return { text: "この棚です", dir: "STOP", level: 0 };
  const level = Math.min(Math.abs(diff), 3);
  return diff > 0 ? { text: `${diff}つ右の棚です`, dir: "RIGHT", level } : { text: `${-diff}つ左の棚です`, dir: "LEFT", level };
}

// モード1(棚探索)の言い方。cur: 今の棚、target: 目的の棚
export function mode1Guidance(cur, target) {
  const a = SHELF_LAYOUT[cur];
  const b = SHELF_LAYOUT[target];
  if (!a || !b) return null;
  if (a.side !== b.side) {
    if (a.side === "A" && b.side === "B") {
      const flipIdx = SHELF_LAYOUT[FLIP_SHELF].idx;
      if (a.idx > flipIdx) return { text: "前へ進んでください", dir: "FORWARD" };
      return { text: "スマホを左に向けて、前に進んでください", dir: "FLIP" };
    }
    return { text: "スマホを右に向けてください", dir: "FLIP" };
  }
  const diff = b.idx - a.idx;
  if (diff === 0) return { text: "この棚です", dir: "STOP" };
  // 上の列(カメラ右)は idx が減る向きが前、下の列(カメラ左)は idx が増える向きが前
  const forward = a.side === "A" ? diff < 0 : diff > 0;
  if (forward) return { text: Math.abs(diff) === 1 ? NEAR_TEXT : "前へ進んでください", dir: "FORWARD" };
  return { text: Math.abs(diff) === 1 ? "少し後ろに下がってください" : "後ろに下がってください", dir: "BACKWARD" };
}

// モード2(目的の棚の前で商品を探す)の言い方。映っている商品(DB の名前)から目的への向き
// 中間審査は1商品(name)から計算していた。ここでは目的の棚の商品の段・列の平均を使う
// 返り値 { text, dir, level } か null
export function mode2Guidance(names, target) {
  const onShelf = [];
  const other = {};
  for (const nm of names || []) {
    const p = findByExactName(nm);
    if (!p) continue;
    if (p.shelf === target.shelf) onShelf.push(p);
    else other[p.shelf] = (other[p.shelf] || 0) + 1;
  }
  if (onShelf.length === 0) {
    const best = Object.entries(other).sort((x, y) => y[1] - x[1])[0];
    return best ? shelfToShelf(Number(best[0]), target.shelf) : null;
  }
  const avg = (k) => onShelf.reduce((s, p) => s + p[k], 0) / onShelf.length;
  const dRow = Math.round(target.row - avg("row"));
  const dPos = Math.round(target.pos - avg("pos"));
  const total = Math.abs(dRow) + Math.abs(dPos);
  const level = total >= 3 ? 3 : total >= 2 ? 2 : 1;
  if (dRow !== 0) return { text: dRow > 0 ? "下です" : "上です", dir: dRow > 0 ? "DOWN" : "UP", level };
  if (dPos !== 0) return { text: dPos > 0 ? "右です" : "左です", dir: dPos > 0 ? "RIGHT" : "LEFT", level };
  return { text: "場所は合っています", dir: "STOP", level: 0 };
}

// Y で Live に渡す知らせ
export const Y_HANDOFF_TO_APP =
  "[システム] ここからはアプリが決まった言い方と振動で、目的の商品が見えるところまで案内します。アプリから「目的の商品が映っています」と知らせが来るまで、利用者に聞かれない限り話さないでください。";
export function yHandoffToLive(t) {
  return `[システム] 目的の商品(${t.name})がカメラに映っています。ここからはあなたが、手を伸ばして取れるまで案内してください。`;
}
