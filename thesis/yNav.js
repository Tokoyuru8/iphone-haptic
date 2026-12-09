// 修論本審査版 Y: 中間審査の案内を、そのままスマホに移したもの(2026-12-08 夜 作り直し)
// 元: speech-rec navigation_fixing.py(346ec21、12/4 の直し一覧1・2・3・6 まで入った版)の
//   run_auto_logic(モード1・モード2)/ run_final_check / final_check_text / main の読み上げ・振動の出し方
// 12/8 夜 レオ: 「前のシステムと基本、最後の最後まで一緒にしてほしい」。Live は質問に答えるだけ(案1)
// 旧(12/8 夜の最初の版): thesis/yGuide.js(言い方だけ移し、止まって・行き過ぎ・見失い・はい待ち・手元の案内・最終確認がなかった)
//
// 中間審査と違うところ(OAK-D がないため。ここ以外は同じ):
//   - 深度がないので「棚が遠い(近づいて)」「目標の棚が遠すぎる」は判定しない
//   - 「到着しました」は距離30cmではなく、中間審査の予備の決め方「目標が真ん中のまま10秒」だけで決める
//     (深度がないと中間審査でも pwm=0 で前へ進む振動は鳴らない。ここも同じく鳴らさない)
//   - モニターの前を「画面の暗いかたまり」で見分ける処理はない(画像処理のライブラリがない)。
//     AI の答えに「モニター」などが出たときの「後ろに下がってください」(MONITOR_WORDS)は同じ
//   - ブレの少ない1枚を5枚から選ぶ処理はない(撮ったらそのまま送る)
//   - 12/9 研究室 レオ: 深度の代わりに「映っている段の数」で遠いかを見る(nearRows。オンのときだけ)
import { SHELF_LAYOUT, positionsOf } from "./storeDb";
import { NEAR_QUESTION } from "../bench/visionConfig";

// --- 中間審査と同じ値 ---
export const STALE_MS = 4000; // STALE_SEC: 返事がこれより遅ければ待つのをやめて撮り直す
export const STOP_HOLD_MS = 1500; // STOP_HOLD_SEC: 「止まってください」のあと、撮り直すまで待つ
export const ERROR_PAUSE_MS = 1000; // 通信エラーのあと送らない時間
const CONFIRM_FALLBACK = 4;
const FORWARD_LOST_MAX_MS = 8000;
const FLIP_WAIT_MS = 15000;
const BACK_WAIT_MS = 15000;
const NUDGE_WAIT_MS = 2500;
const MAX_NUDGES = 3;
const ARRIVE_MAX_MS = 10000;
export const CHECK_DELAY_MS = 3000;
const CHECK_REPEAT_MS = 4000;
const REPEAT_MS = 6000;
export const MODE1_CENTER_RATIO = 0.5;
export const CHECK_CENTER = 0.5;
// 旧(中間審査と同じ): export const LEVEL_TO_GAP_MS = { 3: 1000, 2: 500, 1: 200 };  振動の間隔は 1.3秒 / 0.8秒 / 0.5秒
// 12/9 研究室 レオ「もっと分かりやすいくらい振動の間隔を変えていい」→ 1.5秒 / 0.7秒 / 0.3秒(遠い・中くらい・近い)
export const LEVEL_TO_GAP_MS = { 3: 1200, 2: 400, 1: 0 };
export const READY_WORDS = ["はい", "ハイ", "できた", "出来た", "向けた", "オッケー", "OK", "ok", "いいよ"];
export const READY_ASK_TIMEOUT_MS = 25000;
// 12/9 未明 レオ(案3): 文字起こしに READY_WORDS がないときは、Live 本体に聞き直させる(0.5〜1秒遅れてよい。正確さ優先)
export const READY_JUDGE_INSTRUCTIONS =
  "直前の利用者の発話(音声)を聞いて判定してください。利用者は「スマホを棚に向けたら、はいと言ってください」と言われています。" +
  "準備ができた・了解・はい、という意味の返事なら YES、いいえ・まだ・待って・関係ない話・雑音・聞き取れない、なら NO。" +
  "YES か NO の1語だけを出力してください。";
export const READY_REASK_TEXT = "もう一度お願いします。スマホを棚に向けたら、はいと言ってください";
const MONITOR_WORDS = ["モニター", "モニタ", "画面", "ディスプレイ", "反射", "映り込み"];
const NEAR_TEXT = "もう少しです";
const NEAR_TEXTS = [NEAR_TEXT];
const REPEAT_TEXTS = ["前へ進んでください"];
export const CHECK_OK = "この商品で合っています";
export const GOAL_TEXT = "到着しました";
export const MAX_PWM = 1000;
const MIN_PWM = 300;
const FLIP_SHELF_BY_TARGET = {};

export const NAV_SHELF = 1;
export const NAV_PICK = 2;
const STATE_SEARCH = 1;
const STATE_ARRIVED = 2;

// --- 画像認識への聞き方(ask_gpt_high_performance と同じ文。参照画像は本番 11/19〜 使っていないので付けない) ---
const VERTICAL_RULE =
  "4. **上下判定**: name に書いた商品の、画像に映っている部分の中心が、画像の高さを3等分した" +
  "上・中・下のどこにあるかを screen_v に TOP / MIDDLE / BOTTOM で答える。\n" +
  // 12/9 研究室 レオ: 到着を「目的の商品の枠が画面の何割か」で決める(中間審査の30cmの代わり)
  "5. **目的の商品の枠**: found が true のとき、ターゲットの枠を target_box に [左, 上, 右, 下](画像の左上が0、右下が1)で答える。found が false なら null。\n";
export function buildYPrompt(targetName, wantVertical) {
  return (
    `ターゲット:『${targetName}』\n\n` +
    "■ 撮影環境 (重要):\n" +
    "カメラはスマートフォンの背面に付いた深度カメラです。棚を探す段階では買い物カートのホルダーに固定され、通路の横の棚を映します。" +
    "商品を取る段階では、ユーザーがスマートフォンごと手に持って棚に向けます。\n" +
    "1. **見切れの考慮**: 商品に近づくと一部しか映らないことがありますが、特徴や色で判断してください。\n\n" +
    "■ 指示:\n" +
    "1. **ターゲット判定**: 色や文字を確認し、一致（または上部一致）なら found: true。\n" +
    "2. **ランドマーク特定 (最重要)**:\n" +
    "   found: false であっても、**リスト内の別の商品が見えているなら、必ずその名前を name に出力**してください。\n" +
    "3. **中央判定**: 画面中央30%にある場合のみ screen_pos='CENTER'。\n" +
    (wantVertical ? VERTICAL_RULE : "") +
    // 12/9 研究室 レオ: 棚を探す段階だけ、近さの目安(段の数・横の商品の数)も答えさせる(深度がないため)
    (wantVertical ? "" : `4. **近さの目安**: ${NEAR_QUESTION}\n`) +
    "\n" +
    "JSON出力形式: {" +
    '  "camera_color": "カメラ映像の色", ' +
    '  "found": true/false, ' +
    '  "name": "見えている商品名(リスト内から特定)", ' +
    '  "shelf": X, "row": Y, "pos": Z, ' +
    '  "screen_pos": "CENTER/LEFT/RIGHT"' +
    // 旧(〜12/9 研究室): (wantVertical ? ', "screen_v": "TOP/MIDDLE/BOTTOM"' : "") +
    (wantVertical ? ', "screen_v": "TOP/MIDDLE/BOTTOM", "target_box": [0.4, 0.3, 0.6, 0.7] または null' : ', "rows_visible": N, "items_across": N') +
    "}"
  );
}

// --- 棚の並びからの向き(navigation_fixing.py と同じ) ---
function shelfToShelf(cur, tgt) {
  const level = 3;
  const a = SHELF_LAYOUT[cur];
  const b = SHELF_LAYOUT[tgt];
  if (!a || !b) return ["対象外の棚です", "STOP", level];
  if (a.side !== b.side) return [null, null, level]; // 列またぎは何も言わない(11/18 レオ決定)
  const diff = b.idx - a.idx;
  if (diff === 0) return ["この棚です", "STOP", 0];
  if (diff > 0) return [`${diff}つ右の棚です`, "RIGHT", Math.min(diff, level)];
  return [`${-diff}つ左の棚です`, "LEFT", Math.min(-diff, level)];
}

function shelfGuidanceMode1(cur, tgt) {
  const r = shelfToShelf(cur, tgt);
  const a = SHELF_LAYOUT[cur];
  const b = SHELF_LAYOUT[tgt];
  if (!a || !b) return r;
  const level = r[2];
  if (a.side !== b.side) {
    if (a.side === "A" && b.side === "B") {
      const flipIdx = SHELF_LAYOUT[FLIP_SHELF_BY_TARGET[tgt] || 3].idx;
      if (a.idx > flipIdx) return ["前へ進んでください", "FORWARD", level];
      return ["スマホを左に向けて、前に進んでください", "FLIP", level];
    }
    return ["スマホを右に向けてください", "FLIP", level];
  }
  const diff = b.idx - a.idx;
  const forward = a.side === "A" ? diff < 0 : diff > 0;
  if (diff !== 0 && forward) return [Math.abs(diff) === 1 ? NEAR_TEXT : "前へ進んでください", "FORWARD", level];
  if (diff !== 0) return [Math.abs(diff) === 1 ? "少し後ろに下がってください" : "後ろに下がってください", "BACKWARD", level];
  return r;
}

function shelfStepCheck(prev, cur, flipInstructed) {
  const p = SHELF_LAYOUT[prev];
  const c = SHELF_LAYOUT[cur];
  if (p.side === c.side) return Math.abs(c.idx - p.idx) <= 1 ? "ok" : "jump";
  if (p.side === "A" && c.side === "B" && flipInstructed) return "ok";
  return "reject";
}

function relativeDirection(dS, dR, dP, t) {
  if (dS !== t.shelf) return shelfToShelf(dS, t.shelf);
  const diffRow = t.row - dR;
  const diffPos = t.pos - dP;
  const total = Math.abs(diffRow) + Math.abs(diffPos);
  const level = total >= 3 ? 3 : total >= 2 ? 2 : 1;
  if (diffRow !== 0) return [`${diffRow > 0 ? "下" : "上"}です`, diffRow > 0 ? "DOWN" : "UP", level];
  if (diffPos !== 0) return [`${diffPos < 0 ? "左" : "右"}です`, diffPos < 0 ? "LEFT" : "RIGHT", level];
  return ["場所は合っています", "STOP", 0];
}

function instructionAndDir(screenPos, screenV) {
  const pos = String(screenPos || "").toUpperCase();
  const v = String(screenV || "").toUpperCase();
  const center = pos.includes("CENTER") || pos.includes("中央");
  if (center) {
    if (v.includes("TOP")) return ["少し上です", "UP", 1];
    if (v.includes("BOTTOM")) return ["少し下です", "DOWN", 1];
    return ["到達！(距離合わせ)", "STOP", 0];
  }
  if (pos.includes("LEFT")) return ["少し左です", "LEFT", 1];
  if (pos.includes("RIGHT")) return ["少し右です", "RIGHT", 1];
  return [`画面の${screenPos}です`, "STOP", 0];
}

const withForward = (text) => (NEAR_TEXTS.includes(text) ? `前へ、${text}` : text);

const asName = (x) => {
  if (x === null || x === undefined) return "不明";
  const s = String(x).trim();
  return ["", "null", "None"].includes(s) ? "不明" : s;
};
const asInt = (x) => {
  const n = parseInt(x, 10);
  return Number.isFinite(n) ? n : -1;
};
const sec = (ms) => (ms / 1000).toFixed(2);

// 最終確認の文(final_check_text と同じ)。landmark: 真ん中の商品を DB に照らした結果 { name, shelf, row, pos } か null
function finalCheckText(data, landmark, t) {
  const name = String(data.name || "").trim();
  if (data.found || name === t.name) return CHECK_OK;
  if (!name || ["不明", "null", "None"].includes(name)) return null;
  if (!landmark) return null;
  if (landmark.name === t.name) return CHECK_OK;
  if (landmark.shelf !== t.shelf) return null; // 違う棚は読み違いが多いので黙る(12/2)
  if (landmark.row !== t.row) return "少しずれました。" + (t.row < landmark.row ? "上の段です" : "下の段です");
  const ps = positionsOf(t.name, t.shelf, t.row);
  const qs = positionsOf(landmark.name, t.shelf, t.row);
  const P = ps.length ? ps : [t.pos];
  const Q = qs.length ? qs : [landmark.pos];
  let d = null;
  for (const p of P) for (const q of Q) if (d === null || Math.abs(p - q) < Math.abs(d)) d = p - q;
  if (d === 0) return CHECK_OK;
  const side = d > 0 ? "右" : "左";
  return Math.abs(d) === 1 ? `少しずれました。${side}隣です` : `少しずれました。${side}の方です`;
}

// 1試行ぶんの案内の状態(navigation_fixing.py の global たち)
export class YNav {
  constructor(target) {
    this.t = target;
    // 12/9 研究室 レオ「左に向けた瞬間に この棚です になる。距離がなくても分かる指標が欲しい」:
    // 映っている段の数がこれより多ければ遠いとみなし、「この棚です」の代わりに「棚に近づいてください」と言う。null なら使わない
    this.nearRows = null;
    // 12/9 研究室 レオ: 到着を枠の大きさで決める。目的の商品の枠の幅か高さの大きい方が、画面のこの割合以上になったら到着。null なら使わない(真ん中のまま10秒だけ)
    this.arriveBox = null;
    this.lastBoxSize = null;
    this.navMode = NAV_SHELF;
    this.state = STATE_SEARCH;
    this.lostCounter = 0;
    this.lastValidDir = null;
    this.arriveConfirm = 0;
    this.lostSince = null;
    this.nudgeCount = 0;
    this.lastPhaseChange = 0;
    this.shelfMatch = 0;
    this.giveup = false;
    this.slowArmed = false;
    this.slowBackUsed = false;
    this.lastSeenShelf = null;
    this.jumpCand = null;
    this.flipInstructed = false;
    this.lastGuidance = null;
    this.confirmNames = new Set();
    this.confirmFound = false;
    this.nearPrefix = false;
    this.mode2BackSpoken = false;
    this.repeatKey = null;
    this.repeatT = 0;
    this.holdUntil = 0;
    this.arriveSince = null;
    this.inGoal = false;
    this.forwardSpoken = false;
    this.checkFrom = null;
    this.checkText = null;
    this.checkSaidT = 0;
    this.checkPending = null;
  }

  // 次の写真をどう送るか。null なら送らない。{ crop: "center_w" | "full" | "center_wh", vertical, waitMs }
  // 案内を止めていたぶん(Y: 利用者の質問に Live が答えるあいだ)、時刻の記録を後ろにずらす。
  // ずらさないと、再開した瞬間に「見失って8秒」などと判断してしまう(中間審査にはない、12/8 深夜 B)
  shiftTime(dt) {
    for (const k of Object.keys(this)) {
      if (typeof this[k] === "number" && this[k] > 1e12) this[k] += dt;
    }
  }

  sendSpec(now) {
    if (this.checkFrom !== null && this.navMode === NAV_PICK) {
      if (now < this.checkFrom) return null;
      return { crop: "center_wh", vertical: false, waitMs: 100 };
    }
    if (this.navMode === NAV_SHELF) {
      if (now < this.holdUntil) return null;
      return { crop: "center_w", vertical: false, waitMs: 100 };
    }
    return { crop: "full", vertical: true, waitMs: this.state === STATE_ARRIVED ? 500 : 100 };
  }

  // 1回分(中間審査の1コマ)。res: { data, landmark, latency } か null(新しい答えがない)
  // 返り値 { vib, pwm, level, speak, log, forceSpeak, dropInflight }。vib が null なら前の振動・読み上げのまま
  step(now, res) {
    const out = { vib: null, pwm: null, level: null, speak: null, log: null, forceSpeak: false, dropInflight: false };
    if (this.navMode === NAV_SHELF) return this.mode1(now, res, out);
    if (this.checkFrom !== null) return this.finalCheck(now, res, out);
    return this.mode2(now, res, out);
  }

  resetLost() {
    this.lostCounter = 0;
    this.lostSince = null;
    this.nudgeCount = 0;
    this.giveup = false;
  }

  mode1(now, res, out) {
    const t = this.t;
    if (res) {
      const data = res.data || {};
      const detected = asName(data.name);
      const color = data.camera_color || "-";
      let base = `[モード1][${color}] ${detected} (${sec(res.latency)}s)`;
      let cur = null;
      const wasSlow = this.slowArmed;
      this.slowArmed = false;
      const monitorLike = MONITOR_WORDS.some((k) => `${color} ${detected}`.includes(k));
      const landmark = !data.found && detected !== "不明" ? res.landmark : null;
      const nothing = !data.found && !landmark;
      if (wasSlow && !this.slowBackUsed && (nothing || monitorLike)) {
        this.slowBackUsed = true;
        this.lostCounter = 1;
        this.lostSince = null;
        this.shelfMatch = 0;
        out.vib = "BACK_RETRY";
        this.lastValidDir = "BACK_RETRY";
        out.log = `${base} => 止めたあと${monitorLike ? "モニターらしい" : "何も見えない"}。棚ではない所で反応した可能性 => 少し戻ってもらう`;
        out.speak = "後ろに下がってください";
      } else if (data.found) {
        this.resetLost();
        cur = asInt(data.shelf);
      } else if (landmark) {
        this.resetLost();
        cur = landmark.shelf;
        base += ` (DB照合[${res.method || "fuzzy"}]: ${landmark.name} score=${(res.score || 0).toFixed(2)})`;
      } else {
        if (detected !== "不明") out.log = `${base} (DB照合不成立 => 見失いと同じ扱い)`;
        this.lostCounter += 1;
        if (this.lastValidDir !== "APPROACH") this.shelfMatch = 0;
      }

      if (cur !== null && SHELF_LAYOUT[cur]) {
        let stepR = "ok";
        if (this.lastSeenShelf !== null && SHELF_LAYOUT[this.lastSeenShelf]) {
          stepR = shelfStepCheck(this.lastSeenShelf, cur, this.flipInstructed);
        }
        if (stepR === "reject") {
          this.jumpCand = null;
          out.log = `${base} => 反対の列の棚(棚${this.lastSeenShelf}の次に棚${cur})。向け直しの指示前なので弾く`;
          cur = null;
        } else if (stepR === "jump" && this.jumpCand !== cur) {
          this.jumpCand = cur;
          out.log = `${base} => 棚の並びと合わない(棚${this.lastSeenShelf}の次に棚${cur})。保留`;
          cur = null;
        } else {
          this.jumpCand = null;
          this.lastSeenShelf = cur;
        }
        if (cur === null && wasSlow && this.lastGuidance) {
          this.shelfMatch = 0;
          [out.speak, out.vib] = this.lastGuidance;
          if (NEAR_TEXTS.includes(out.speak)) {
            this.nearPrefix = true;
            out.speak = withForward(out.speak);
          }
          out.log = `${out.log || base} => 止める前の案内を続ける: ${out.speak}`;
        }
      }

      if (cur !== null) {
        if (cur === t.shelf) {
          this.shelfMatch += 1;
          if (this.shelfMatch === 1) {
            this.confirmNames = new Set();
            this.confirmFound = false;
          }
          if (data.found) this.confirmFound = true;
          this.confirmNames.add(detected);
          const evidenceOk = this.confirmFound || this.confirmNames.size >= 2 || this.shelfMatch >= CONFIRM_FALLBACK;
          const side = (SHELF_LAYOUT[cur] || { side: "A" }).side === "A" ? "右" : "左";
          if (this.shelfMatch >= 2 && !evidenceOk) {
            out.vib = "STOP";
            this.slowArmed = true;
            out.log = `${base} => この棚らしい(確認中${this.shelfMatch}回目、証拠1種類: ${[...this.confirmNames].join(",")})`;
            out.speak = "止まってください";
          } else if (this.shelfMatch >= 2 && this.nearRows && asInt(data.rows_visible) > this.nearRows) {
            // 12/9 研究室: 遠すぎる(段が多く映っている)。近づくまで「この棚です」にしない
            out.vib = "STOP";
            this.shelfMatch = 1;
            out.log = `${base} => この棚だが遠い(段${data.rows_visible} > ${this.nearRows})。近づいてもらう`;
            // 旧(12/9 bc8b347): out.speak = "棚に近づいてください";  どちらの棚か分からなかった
            out.speak = `${side}側の棚に近づいてください`;
            this.slowArmed = true;
            out.dropInflight = true;
            this.holdUntil = now + STOP_HOLD_MS;
          } else if (this.shelfMatch >= 2) {
            this.navMode = NAV_PICK;
            this.resetLost();
            this.shelfMatch = 0;
            this.lastValidDir = null;
            out.vib = "STOP";
            out.log = `${base} => この棚です(連続確認済み)。モード2(ピッキング)へ切替`;
            out.speak = `この棚です。スマホをホルダーから外して、${side}側の棚に向けてください`;
          } else {
            out.vib = "STOP";
            out.log = `${base} => この棚らしい(確認中${this.shelfMatch}/2)`;
            out.speak = "止まってください";
            this.slowArmed = true;
            out.dropInflight = true; // 動いている間の写真は捨て、止まってから撮り直す
            this.holdUntil = now + STOP_HOLD_MS;
          }
        } else {
          this.shelfMatch = 0;
          let [msg, v, lvl] = shelfGuidanceMode1(cur, t.shelf);
          if (v === "BACKWARD" && this.lastValidDir === "FORWARD") {
            msg = `行き過ぎです。${msg}`;
          } else if (v === "BACKWARD" && this.lastGuidance && this.lastGuidance[1] === "BACKWARD" &&
                     this.lastGuidance[0] === `行き過ぎです。${msg}`) {
            msg = this.lastGuidance[0];
          }
          out.vib = v;
          out.pwm = lvl === 3 ? MAX_PWM : lvl === 2 ? (MAX_PWM - MIN_PWM) / 2 : MIN_PWM;
          out.level = lvl;
          if (NEAR_TEXTS.includes(msg)) {
            if (wasSlow || this.lastValidDir !== "FORWARD") this.nearPrefix = true;
            else if (!this.lastGuidance || this.lastGuidance[0] !== msg) this.nearPrefix = false;
          }
          out.log = `${base} => ${msg}`;
          out.speak = this.nearPrefix ? withForward(msg) : msg;
          if ([...REPEAT_TEXTS, ...NEAR_TEXTS].includes(msg)) {
            const key = `${out.speak}|${cur}`;
            if (key !== this.repeatKey) {
              this.repeatKey = key;
              this.repeatT = now;
            } else if (now - this.repeatT >= REPEAT_MS) {
              this.repeatT = now;
              out.forceSpeak = true;
              out.log += " (同じ案内が続くので、もう一度言う)";
            }
          } else {
            this.repeatKey = null;
          }
          this.lastGuidance = [msg, v];
        }
      }
      if (["LEFT", "RIGHT", "FORWARD", "BACKWARD", "FLIP", "APPROACH"].includes(out.vib)) this.lastValidDir = out.vib;
      if (out.vib === "FLIP") this.flipInstructed = true;
    }

    // 向け直し・戻っている間に見えない: 待つ
    if (out.vib === null && this.lostCounter > 0 && ["FLIP", "APPROACH", "BACK_RETRY", "BACKWARD"].includes(this.lastValidDir) && !this.giveup) {
      const isBack = ["BACK_RETRY", "BACKWARD"].includes(this.lastValidDir);
      if (this.lostSince === null) {
        this.lostSince = now;
        this.nudgeCount = 0;
        this.lastPhaseChange = now;
      }
      if (now - this.lostSince < (isBack ? BACK_WAIT_MS : FLIP_WAIT_MS)) {
        out.vib = this.lastValidDir;
        out.pwm = 0;
        out.log = `${{ FLIP: "スマホの向け直し", APPROACH: "棚へ接近", BACK_RETRY: "戻る", BACKWARD: "戻る" }[this.lastValidDir]}中に見えない(${sec(now - this.lostSince)}s) => 待つ`;
      } else {
        out.vib = "STOP";
        out.pwm = 0;
        out.log = `向け直しから${FLIP_WAIT_MS / 1000}秒見えない => 音声通知のみ`;
        out.speak = "見つかりません。スマホの向きを確認してください";
        if (isBack) {
          out.log = `戻ってから${BACK_WAIT_MS / 1000}秒見えない => 止まってもらう`;
          out.speak = "見つかりません。止まってください";
        }
        this.giveup = true;
        this.lastPhaseChange = now;
      }
    }

    // 前進中に見えない: 前進を続けてもらう
    if (out.vib === null && this.lostCounter > 0 && this.lastValidDir === "FORWARD" && !this.giveup) {
      if (this.lostSince === null) {
        this.lostSince = now;
        this.nudgeCount = 0;
        this.lastPhaseChange = now;
      }
      if (now - this.lostSince < FORWARD_LOST_MAX_MS) {
        out.vib = "FORWARD";
        out.pwm = 0;
        out.log = `前進中に見えない(${sec(now - this.lostSince)}s) => 前進を続ける`;
        out.speak = "そのまま前へ";
      } else {
        out.vib = "BACK_RETRY";
        out.pwm = 0;
        this.lastValidDir = "BACK_RETRY";
        out.log = `前進中に${FORWARD_LOST_MAX_MS / 1000}秒見えない => 戻ってもらう(1回だけ)`;
        out.speak = "見つかりません。後ろに下がってください";
        this.lostSince = now;
        this.lastPhaseChange = now;
      }
    }

    // 見失い: 止まって待つ → 1回だけ戻ってもらう → 見つからなければ止まってもらう
    if (out.vib === null && this.lostCounter > 0) {
      if (this.lostSince === null) {
        this.lostSince = now;
        this.nudgeCount = 0;
        this.lastPhaseChange = now;
        out.vib = "STOP";
        out.pwm = 0;
        out.log = "見失い検知 => 停止(VLM再認識待ち)";
        out.speak = "見失いました";
      } else if (this.nudgeCount >= MAX_NUDGES) {
        out.vib = "STOP";
        out.pwm = 0;
        out.log = `迷子(探索${this.nudgeCount}回失敗) => 音声通知のみ`;
        if (!this.giveup) {
          out.speak = "見つかりません。止まってください";
          this.giveup = true;
        }
      } else if (now - this.lastPhaseChange >= NUDGE_WAIT_MS) {
        const rev = { RIGHT: "LEFT", LEFT: "RIGHT", FORWARD: "BACKWARD", BACKWARD: "FORWARD" };
        out.vib = this.lastValidDir ? rev[this.lastValidDir] || "STOP" : "STOP";
        out.pwm = MAX_PWM;
        this.nudgeCount += 1;
        this.lastPhaseChange = now;
        out.log = `見失い探索${this.nudgeCount}回目 => ${out.vib}へ少し戻る`;
        if (this.nudgeCount === 1 && !this.giveup) {
          out.speak = out.vib === "BACKWARD" ? "後ろに下がってください" : "戻ってください";
        }
      } else {
        out.vib = "STOP";
        out.pwm = 0;
        out.log = "見失い中 => 停止";
      }
    }
    return out;
  }

  mode2(now, res, out) {
    const t = this.t;
    const curState = this.state;
    let nextState = curState;
    if (curState !== STATE_ARRIVED) this.arriveSince = null;
    else if (this.arriveSince === null) this.arriveSince = now;
    if (curState === STATE_ARRIVED) {
      // 深度がないので距離では決めない。中間審査の予備「目標が真ん中のまま10秒で到着」だけ
      if (!this.inGoal && this.arriveSince !== null && now - this.arriveSince >= ARRIVE_MAX_MS) {
        this.inGoal = true;
      }
      // 12/9 研究室: 枠が十分大きければ(=近ければ)10秒を待たずに到着。10秒は予備として残す
      if (!this.inGoal && this.arriveBox && this.lastBoxSize !== null && this.lastBoxSize >= this.arriveBox) {
        this.inGoal = true;
      }
      if (!this.inGoal) {
        out.vib = "FORWARD";
        out.pwm = 0; // 距離が測れないときの中間審査と同じ(前へ進む振動は鳴らない)
        // 旧(12/9 d0305db): out.log = "距離合わせ中(距離なし。真ん中のまま10秒で到着)";
        out.log = this.arriveBox
          ? `距離合わせ中(枠 ${this.lastBoxSize === null ? "-" : this.lastBoxSize.toFixed(2)} / 線 ${this.arriveBox}。届かなければ真ん中のまま10秒で到着)`
          : "距離合わせ中(距離なし。真ん中のまま10秒で到着)";
        if (!this.forwardSpoken) {
          out.speak = "少し前方に進んでください";
          this.forwardSpoken = true;
        }
      } else {
        out.vib = "GOAL";
        out.log = "GOAL! ターゲットの正面です";
        out.speak = GOAL_TEXT;
      }
    }

    if (res) {
      const data = { ...(res.data || {}) };
      const detected = asName(data.name);
      const color = data.camera_color || "-";
      let base = `[${color}] ${detected} (${sec(res.latency)}s)`;
      const lm = res.landmark;
      if (!data.found && detected !== "不明" && lm && lm.name === t.name) {
        data.found = true;
        data.name = t.name;
        data.shelf = t.shelf;
        data.row = t.row;
        data.pos = t.pos;
        base += " (目標の名前なので見つけた扱い)";
      }
      // 12/9 研究室: 目的の商品の枠の大きさ(幅か高さの大きい方。画面の割合)。見つけていなければ null
      {
        const b = Array.isArray(data.target_box) && data.target_box.length === 4 ? data.target_box.map(Number) : null;
        this.lastBoxSize = data.found && b && b.every((x) => Number.isFinite(x)) ? Math.max(Math.abs(b[2] - b[0]), Math.abs(b[3] - b[1])) : null;
      }
      if (data.found) {
        this.lostCounter = 0;
        const dS = asInt(data.shelf);
        const dR = asInt(data.row);
        const dP = asInt(data.pos);
        const sameSR = dS === t.shelf && dR === t.row;
        const isLoc = sameSR && (dP === t.pos || data.name === t.name);
        if (isLoc) {
          const [msg, v, lvl] = instructionAndDir(data.screen_pos, data.screen_v);
          if (msg.includes("到達")) {
            this.arriveConfirm += 1;
            if (this.arriveConfirm >= 2) {
              nextState = STATE_ARRIVED;
              out.vib = "STOP";
              out.log = `${base} => 中央検知！(連続確認済み)`;
              out.speak = curState !== STATE_ARRIVED ? "少し前方に進んでください" : null;
            } else {
              nextState = STATE_SEARCH;
              out.vib = "STOP";
              out.log = `${base} => 中央検知(確認中 ${this.arriveConfirm}/2)`;
              out.speak = "止まってください";
            }
          } else {
            this.arriveConfirm = 0;
            nextState = STATE_SEARCH;
            out.vib = v;
            out.pwm = MIN_PWM;
            out.level = lvl;
            out.log = `${base} => 視覚誘導: ${msg}`;
            out.speak = msg;
          }
        } else {
          this.arriveConfirm = 0;
          nextState = STATE_SEARCH;
          const [msg, v, lvl] = relativeDirection(dS, dR, dP, t);
          out.vib = v;
          out.pwm = lvl === 3 ? MAX_PWM : lvl === 2 ? (MAX_PWM - MIN_PWM) / 2 : MIN_PWM;
          out.level = lvl;
          out.log = `${base} => 場所矛盾: ${msg || "反対側の列(案内なし)"}`;
          out.speak = msg;
        }
      } else if (detected !== "不明") {
        this.arriveConfirm = 0;
        this.lostCounter = 0;
        if (!lm) {
          out.log = `${base} (座標解決失敗: DB照合不成立 score=${(res.score || 0).toFixed(2)})`;
        } else {
          const [msg, v, lvl] = relativeDirection(lm.shelf, lm.row, lm.pos, t);
          out.vib = v;
          out.pwm = lvl === 3 ? MAX_PWM : lvl === 2 ? 330 : MIN_PWM;
          out.level = lvl;
          out.log = `${base} => 相対案内: ${msg || "反対側の列(案内なし)"} (DB照合[${res.method || "fuzzy"}]: ${lm.name} score=${(res.score || 0).toFixed(2)})`;
          out.speak = msg;
          nextState = STATE_SEARCH;
        }
      } else {
        this.arriveConfirm = 0;
        if (curState === STATE_SEARCH) this.lostCounter += 1;
      }
      if (["LEFT", "RIGHT", "UP", "DOWN"].includes(out.vib)) this.lastValidDir = out.vib;
      if (detected !== "不明" || data.found) this.mode2BackSpoken = false;
    }

    // 見失い(モード2): 逆向きに戻してもらう。3回続けば1回だけ「一歩後ろに」
    if (curState === STATE_SEARCH && out.vib === null && this.lostCounter > 0) {
      if (this.lostCounter >= 3) {
        out.vib = "STOP";
        out.pwm = 0;
        out.log = `迷子(${this.lostCounter}回) => 振動は止めて、声だけ`;
        if (!this.mode2BackSpoken) {
          this.mode2BackSpoken = true;
          out.forceSpeak = true;
          out.speak = "商品が見えません。一歩後ろに下がってください";
        }
      } else if (this.lastValidDir) {
        const rev = { RIGHT: "LEFT", LEFT: "RIGHT", UP: "DOWN", DOWN: "UP" };
        out.vib = rev[this.lastValidDir] || "STOP";
        out.pwm = MAX_PWM;
        out.level = 3;
        out.log = `枠外ロスト => ${out.vib}へ引き戻し中`;
        out.speak = { RIGHT: "右に戻してください", LEFT: "左に戻してください", UP: "うえに戻してください", DOWN: "したに戻してください" }[out.vib] || null;
      }
    }
    this.state = nextState;
    return out;
  }

  // 「到着しました」から3秒後、画面の真ん中の商品で合っているかを言う(run_final_check と同じ)
  finalCheck(now, res, out) {
    out.vib = "STOP";
    out.pwm = 0;
    out.level = 0;
    if (now < this.checkFrom) {
      out.speak = this.checkText;
      return out;
    }
    if (res) {
      const data = res.data || {};
      const txt = finalCheckText(data, res.landmark, this.t);
      out.log = `[最終確認] ${JSON.stringify(data.name ?? null)} => ${txt || "(黙る)"}`;
      if (txt && txt === this.checkText) {
        if (now - this.checkSaidT >= CHECK_REPEAT_MS) {
          this.checkSaidT = now;
          out.forceSpeak = true;
          out.log += "（同じ答え。もう一度言う）";
        }
      } else if (txt && (this.checkText === null || txt === this.checkPending)) {
        this.checkText = txt;
        this.checkSaidT = now;
      } else if (txt && txt !== this.checkText) {
        out.log += "（1回目。もう1回同じなら言う）";
      }
      this.checkPending = txt;
    }
    out.speak = this.checkText;
    return out;
  }
}

// 読み上げてよいか(main の読み上げの決まり)。goalSpoken: 「到着しました」を言ったあとか
export function speakAllowed(text, goalSpoken, checkText) {
  if (!text) return false;
  if (text === GOAL_TEXT) return !goalSpoken;
  if (!goalSpoken) return true;
  return text === CHECK_OK || text === checkText || text.startsWith("少しずれました") || text.startsWith("ずれました");
}

