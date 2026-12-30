// GPT-Live(gpt-live-1.2)の画面(2026-12-22 レオ「今あるのは消さないで、GPT の Live も」)
// 「Live に任せる」の条件は修論本審査版の X と同じ(商品 DB と指示文を渡すだけ。Live が自分で判断して案内する)。
// 今までの Gemini / ChatGPT(Realtime) の画面とは別の部品にして、そちらには手を入れない。
// 確かめた公式(2026-12-22):
//   つなぎ方・映像: https://developers.openai.com/api/docs/guides/voice-webrtc.md?api=live
//   指示・知らせ・文字起こし・終わり方: https://developers.openai.com/api/docs/guides/live-conversations.md
//   裏方への依頼: https://developers.openai.com/api/docs/guides/live-delegation.md
// 料金(公式のモデルのページ): 映像つきで 1分 $0.07
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View, TextInput, Pressable, ScrollView, Switch } from "react-native";
import { WebView } from "react-native-webview";
import { useCameraPermissions, useMicrophonePermissions } from "expo-camera";
import { File, Directory } from "expo-file-system";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { loadApiKey, maskKey } from "./apiKeyStore";
import { FRAME_INTERVAL_MS, FRAME_WIDTH, FRAME_JPEG_QUALITY, OPENAI_VOICE } from "./liveConfig";
import { gptLivePage } from "./gptLivePage";
import { ASK_TARGET_TEXT, buildProposalInstruction, buildPremiseInstruction, FRONT_INSTRUCTION, FRONT_START_TEXT } from "../thesis/thesisConfig";
import { LiveAssist, resolveTarget, judgeFrame } from "../thesis/liveAssist";
import { lookUp, checkPick } from "../thesis/productLook";
import { PositionTracker } from "../thesis/positionTracker";
import { START, SHELF_W } from "../thesis/positionFilter";
import { targetX, distanceMm, headingDeg } from "../thesis/shelfMap";
import { SHELF_LAYOUT } from "../thesis/storeDb";
import ShelfMap from "./ShelfMap";
import { LOCATOR_MODELS } from "../thesis/locator";
import { slantFromJpegBase64, SLANT_WIDTH } from "../thesis/slantLines";
import { createRunDir, uploadRun, loadPcSettings } from "../upload/pcUpload";
import PcUploadBox from "../upload/PcUploadBox";

const GPT_LIVE_MODEL = "gpt-live-1.2";
const SESSIONS_URL = "https://api.openai.com/v1/live/sessions";
const KEEP_AWAKE_TAG = "gpt-live";
// 止め忘れで料金がかかり続けないように、この時間で自動で止める
const MAX_RUN_MS = 10 * 60 * 1000;
// 文字起こしには「話し終わり」の知らせがない(公式)ので、これだけ間が空いたら1行にまとめる
const LINE_GAP_MS = 1500;
const MARKS = ["棚に着いた", "商品を取った", "打ち切り"];
// 「正面を試す」の印。カメラに入った瞬間に押す(声が出るまでの秒数の始まりになる)
const FRONT_MARKS = ["人が入った", "物が入った", "いなくなった"];
// 裏方のモデルは付けない(X と同じ「Live だけ」の条件にするため)
const NO_BACKEND = "裏で調べる仕組みはありません。商品一覧と今の映像だけで、あなたがすぐに答えてください。「調べます」「お待ちください」とは言わないでください。";

// 進め方(12/22 夕方 レオ): 今までの X と同じもの / アプリの判断(位置・近さ・到着・斜め)も渡すもの / 位置推定の材料を撮るだけ
// 12/24 レオ: 画面の名前だけ、面談のスライドの②③にそろえた。記録の中の呼び方(X / ASSIST)は変えない
const MODES = { X: "② GPT-Live に任せる", ASSIST: "③ 提案", REC: "記録だけ(無料)" };
// X・Y 共通。12/22 20:03 に「黄色い箱です」と言われて伝わらなかったため
// 12/30 から使わない(②③共通の話し方の決まりに入っている)
const NO_COLOR = "利用者は目が見えません。「黄色い箱」のような色や見た目の説明は伝わらないので使わず、手を動かす向き(上・下・左・右・前)で案内してください。";
// 12/24 から使わない(X は前提と商品 DB だけ。buildPremiseInstruction)。旧:
// X だけ(12/22 レオ「X も斜めなら伝える。ただし計算の結果は使わない」): 斜めかどうかは Live の目で決める。言う基準は Y(約17度で1回)にそろえる
// 直す向きは thesis/liveAssist.js の onSlant と同じ(A列でも B列でも、左が遠い → 右へ、右が遠い → 左へ)
const X_SLANT_RULE = `カートの斜め:
- カートを押しているあいだ(スマホがホルダーに付いているとき)、棚板の線の傾きを映像で見て、カートが棚に対してはっきり斜めなら、カートの前をどちらに向ければまっすぐになるかを短く伝えてください(例:「カートの前を少し右に向けてください」)。
- 映像の中で、棚の左側が遠く見えたら前を右へ、右側が遠く見えたら前を左へ(右の棚でも左の棚でも同じ)。
- だいたいまっすぐなら何も言わないでください。同じ斜めは1回だけ伝えてください。`;
const ASSIST_RULES = `アプリからの知らせ:
- 「[システム]」で始まる文は、利用者の言葉ではなく、アプリの位置推定からの知らせです。読み上げずに、内容に沿って自分の言葉で短く案内してください。
- 棚の位置・近さ・到着・カートの斜めは、映像からの自分の判断より、知らせの方を優先してください。
- ただし知らせは2秒ほど前の写真から決めています。棚の位置と到着だけは、今の映像ではっきり違うときは、映像に合わせてください。
- カートの斜めと、手が届く近さかどうかは、映像では分かりにくいので、必ず知らせに従ってください。知らせがないのに「まっすぐです」「届きます」と言わないでください。`; // 12/30: 斜めの2回とも、GPT-Live の目は「まっすぐ」だった(12/24)
// 見た目の照合を使うときだけ足す決まり(12/22 14:55 に 150g を「400グラムです」と言い切ったため)
const PICK_RULE = `
- 手に取った商品が目的の商品かどうかは、アプリが確かめて知らせます。知らせが来るまで「合っています」「それです」と言い切らず、「確かめています」と伝えてください。`;
// 位置推定を案内に使うときだけ足す決まり
// 3行目: 12/22 20:03 の X は自分の目で止められたのに、Y は知らせを優先して2回とも棚4まで行きすぎたため
const POS_RULE = `
- 「目的の商品は、前の方です」などの知らせは、カートの動きを足して今の位置に直したものです。伝えるのは方向だけにして、「あと何メートル」「何センチ」のような長さは言わないでください。止まる知らせが来たら、ほかの話をやめて、すぐに「止まってください」と伝えてください。
- 止まることだけは、あなたの目も使ってください。目的の商品か、そのすぐ近くの商品が映像にはっきり映ったら、知らせを待たずに、すぐ「止まってください」と伝えてください。知らせと映像のどちらか早い方で止めます。
- 「目的の商品は、まだカメラに映っていません」という知らせは、スマホを動かす向きです。手の向きではないので、「スマホを左に動かしてください」のように必ず「スマホを」と言ってください。今の映像に目的の商品がもう映っていたら、この知らせは使わず、空いている手を案内してください。`;
const FLOW_MS = 200; // 映像の流れ用の小さい写真(1秒に5枚)
const JUDGE_STALE_MS = 4000;
// 斜めを声で言うのは、はっきり斜めのときだけ(12/22 レオ「言いすぎてもめんどいから大体真っ直ぐならいい」)。0.35 は 12/9 にレオが「斜め」とした所で約17度。検知と画面の表示は 0.2(約10度)のまま
const SLANT_SAY_K = 0.35;
const HALT_MS = 400; // 「止まって」の振動をくり返す間隔
const MOTION_MS = 200; // 映像の動きを測る間隔
// 「記録だけ」の印。スマホの真ん中が棚の真ん中に来た瞬間に押す(位置の正解になる)
const REC_MARKS = [1, 2, 3, 4, 7, 6, 5].map((n) => `棚${n}の真ん中`).concat(["止まった", "動き出した"]);
// 位置を画面に出す言葉
function whereText(p) {
  if (!p) return "まだ分からない";
  if (p.shelf === null) return `棚のあいだ ±${Math.round(p.sd / 10)}cm`;
  const r = (p.x - START[p.shelf]) / SHELF_W[p.shelf];
  return `棚${p.shelf} の${r < 0.33 ? "手前寄り" : r > 0.67 ? "奥寄り" : "真ん中"} ±${Math.round(p.sd / 10)}cm`;
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// front: 「正面を試す」タブ。棚の案内・位置推定は動かさない
export default function GptLiveScreen({ onStopped, onVibrate, front = false }) {
  const [apiKey, setApiKey] = useState(null);
  const [subjectId, setSubjectId] = useState("");
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("停止");
  const [lines, setLines] = useState([]);
  const [elapsed, setElapsed] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [mode, setMode] = useState(front ? "FRONT" : "ASSIST");
  const [nearRows, setNearRows] = useState(3); // Y の既定と同じ
  const [arriveBox, setArriveBox] = useState(0.3); // Y の既定と同じ
  const [useVib, setUseVib] = useState(false);
  const [stopVib, setStopVib] = useState(true); // 「止まって」を振動でも伝える(12/24 レオ)
  const [useLook, setUseLook] = useState(false); // 見た目をネットで調べて照合する。料金がかかるので基本オフ(12/22 レオ)
  const [judgeModel, setJudgeModel] = useState(LOCATOR_MODELS[0].id);
  const [targetName, setTargetName] = useState("");
  const [html, setHtml] = useState("");
  const [where, setWhere] = useState("");
  const [usePos, setUsePos] = useState(true); // 位置推定を案内に使う。オフなら写真の棚だけ(前のやり方)
  const [mapX, setMapX] = useState(true); // X でも裏で位置を計算して地図に出す。Live には何も伝えない(12/22 夜 レオ)
  const [map, setMap] = useState({ pos: null, dist: null, heading: null, target: null });
  const [camPerm, requestCamPerm] = useCameraPermissions();
  const [micPerm, requestMicPerm] = useMicrophonePermissions();
  const webRef = useRef(null);
  const pcBoxRef = useRef(null);
  const startingRef = useRef(false);
  const runRef = useRef(null); // { dir, frames, logFile, log, startAt, line, stopping, finished, eventNo }

  useEffect(() => {
    loadApiKey("openai").then(setApiKey);
    return () => {
      // 画面を移ったとき: Web 画面ごと消えて接続も切れる。ログだけ残す
      const r = runRef.current;
      if (r) {
        flushLine(r);
        addLog("stop", "画面を移った");
        saveLog();
        clearInterval(r.clock);
        setVib(r, null); clearInterval(r.haltTimer);
        runRef.current = null;
        deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
        onStopped?.();
      }
    };
  }, []);

  const addLog = (kind, text, at = Date.now()) => {
    const r = runRef.current;
    if (r) r.log.push(`${((at - r.startAt) / 1000).toFixed(1)}\t${kind}\t${String(text).replace(/[\t\n]/g, " ")}`);
  };
  const saveLog = () => {
    const r = runRef.current;
    if (!r) return;
    try { r.logFile.write(["time_s\tkind\ttext", ...r.log].join("\n")); } catch (_) {}
  };
  const pushLine = (text) => setLines((prev) => [...prev.slice(-30), text]);

  const toPage = (msg) => webRef.current?.injectJavaScript(`window.rx(${JSON.stringify(msg)});true;`);
  const sendEvent = (type, content, delegationId = null) => {
    const r = runRef.current;
    if (!r) return;
    r.eventNo += 1;
    toPage({ type: "send", event: { type, event_id: `app_${r.eventNo}`, delegation_id: delegationId, content } });
    addLog("event", `${type} ${content}`);
  };

  // 話し手ごとに文字をためて、間が空いたら1行にする(時刻は話し始め)
  const flushLine = (r, who) => {
    for (const w of who ? [who] : ["user", "model"]) {
      const l = r.line[w];
      if (!l) continue;
      clearTimeout(l.timer);
      delete r.line[w];
      addLog(w, l.text, l.at);
      pushLine(`${w === "user" ? "あなた" : "GPT-Live"}: ${l.text}`);
      r.talk.push(`${w === "user" ? "U" : "A"}: ${l.text}`);
      if (w === "user" && r.assist && !r.finished) findTarget(r);
    }
    saveLog();
  };
  const addDelta = (who, text) => {
    const r = runRef.current;
    if (!r || !text) return;
    const l = r.line[who] || (r.line[who] = { text: "", at: Date.now() });
    l.text += text;
    clearTimeout(l.timer);
    l.timer = setTimeout(() => { if (runRef.current === r) flushLine(r, who); }, LINE_GAP_MS);
  };

  // --- アプリの判断を渡す(ASSIST) ---
  const tell = (msgs) => !runRef.current?.silent && msgs.forEach((m) => sendEvent(`session.${m.type}.append`, m.text));

  // 会話から目的の商品を決める(利用者が話すたびに。同時に1つだけ)
  const findTarget = async (r) => {
    if (r.finding) { r.findAgain = true; return; }
    r.finding = true;
    try {
      const t0 = Date.now();
      const t = await resolveTarget(r.keys.openai, r.talk.slice(-12));
      if (runRef.current !== r) return;
      if (t && t.name !== r.assist.target?.name) {
        r.assist.setTarget(t);
        setTargetName(`${t.name}(棚${t.shelf} 上から${t.row}段目)`);
        addLog("target", `${t.name} ${Date.now() - t0}ms`);
        r.look = null;
        if (r.useLook) look(r, t);
      }
    } catch (e) {
      if (runRef.current === r) addLog("error", `目的の商品: ${e?.message}`);
    } finally {
      r.finding = false;
      if (r.findAgain && runRef.current === r) { r.findAgain = false; findTarget(r); }
    }
  };

  // 商品が決まったら、裏でネットを調べる。案内は待たせない
  const look = async (r, target) => {
    try {
      const i = await lookUp(r.keys.openai, target);
      if (runRef.current !== r || r.stopping || r.assist.target !== target) return;
      r.look = i;
      addLog("look", `${i.ms}ms 見た目=${i.look} 見分け方=${i.tell} 似た商品=${i.similar.join("|")} 写真=${i.images.join(" ")} 出典=${i.sources.join(" ")}`);
      if (i.look || i.tell) tell([{ type: "thinking", text: `[システム] 目的の商品の見た目(ネットで調べたもの。古いことがある): ${i.look} ${i.tell}` }]);
    } catch (e) {
      if (runRef.current === r) addLog("error", `見た目を調べる: ${e?.message}`);
    }
  };

  // 取った商品の照合
  const pick = async (r, b64, at) => {
    r.judging = true;
    const target = r.assist.target;
    try {
      const p = await checkPick(r.keys.openai, target, r.look, b64);
      if (runRef.current !== r || r.stopping || r.assist.target !== target) return;
      addLog("pick", `t=${((at - r.startAt) / 1000).toFixed(1)} ${p.ms}ms holding=${p.holding} match=${p.match} text=${p.text} 調べた結果=${r.look ? "あり" : "まだ"} 写真=${p.usedImages}`);
      if (Date.now() - at <= JUDGE_STALE_MS) tell(r.assist.onPick(p, Date.now()));
    } catch (e) {
      if (runRef.current === r) addLog("error", `照合: ${e?.message}`);
    } finally {
      r.judging = false;
    }
  };

  // 今の位置を出し直す: 地図に描いて、案内にも渡す
  const showPos = (r, t) => {
    if (!r.tracker || r.mode === "REC") return;
    const p = r.tracker.at(t);
    const g = r.assist?.target;
    setWhere(p ? `${whereText(p)}　棚まで約${Math.round(distanceMm(r.tracker.view) / 100) * 10}cm(目安)${r.heading === null ? "" : `　向き ${Math.abs(r.heading) < 5 ? "まっすぐ" : `${r.heading > 0 ? "右" : "左"}へ約${Math.round(Math.abs(r.heading) / 5) * 5}度`}`}` : "まだ分からない");
    setMap({ pos: p, dist: distanceMm(r.tracker.view), heading: r.heading, target: g ? { side: SHELF_LAYOUT[g.shelf].side, x: targetX(g), shelf: g.shelf } : null });
    if (r.assist && !r.silent && r.ready && !r.stopping) {
      const out = r.assist.onPosition(p, Date.now());
      if (out.length) addLog("guide", `t=${t.toFixed(1)} x=${Math.round(p.x)} 残り=${Math.round(r.assist.pos.rem)} sd=${Math.round(p.sd)}`);
      tell(out);
      if (r.stopVib) haltVib(r, r.assist.stopBuzz(Date.now()));
    }
  };

  // 「止まって」の振動。位置が届くたび(約0.4秒ごと)に呼ばれ、鳴らすあいだだけくり返す
  const haltVib = (r, on) => {
    if (on === !!r.haltTimer) return;
    addLog("halt", on ? `on 残り=${Math.round(r.assist.pos.rem)} 速さ=${Math.round(r.assist.pos.v)}` : "off");
    clearInterval(r.haltTimer);
    r.haltTimer = null;
    if (!on || !onVibrate) return;
    const until = Date.now() + 3500; // 位置が届かなくなっても鳴り続けない
    const tick = () => {
      if (runRef.current !== r || r.stopping || Date.now() > until) { clearInterval(r.haltTimer); return; }
      onVibrate("HALT");
    };
    r.haltTimer = setInterval(tick, HALT_MS);
    tick();
  };

  const setVib = (r, v) => {
    clearTimeout(r.vibTimer);
    r.vibTimer = null;
    if (!v || !onVibrate) return;
    const until = Date.now() + JUDGE_STALE_MS; // 古い判断で鳴らし続けない
    const tick = () => {
      if (runRef.current !== r || Date.now() > until) return;
      onVibrate(v.dir);
      r.vibTimer = setTimeout(tick, v.ms);
    };
    tick();
  };

  // 写真を1枚ずつ調べる。前の答えが返るまでは次を送らない
  const judge = async (r, b64, at) => {
    if (!r.assist?.target || r.judging || r.stopping) return;
    // 棚の前に着いたら、場所を見るのと、取った商品を見るのを交互にする
    if (r.useLook && r.assist.near && !r.assist.pick.done) {
      r.pickTurn = r.assist.pick.holding || !r.pickTurn; // つかんでいるあいだは続けて確かめる(12/30。待たずに取り終える人がいるため)
      if (r.pickTurn) return pick(r, b64, at);
    }
    r.judging = true;
    try {
      const target = r.assist.target;
      const j = await judgeFrame(r.judgeModel, r.keys, target, b64);
      if (runRef.current !== r || r.stopping || r.assist.target !== target) return;
      const t = ((at - r.startAt) / 1000).toFixed(1);
      if (!j.ok) { addLog("error", `判断 t=${t} ${j.ms}ms ${j.error}`); return; }
      addLog("locate", `t=${t} ${j.ms}ms shelf=${j.shelf ?? "-"} rows=${j.rows ?? "-"} box=${JSON.stringify(j.box)} products=${j.products.join("|")} items=${JSON.stringify(j.items.map((p) => [p.name, p.x]))}`);
      // 位置推定: 写真を撮った時刻の答えとして入れ、今の位置を出す
      if (r.tracker) {
        const how = r.tracker.addFix(j.items, (at - r.startAt) / 1000);
        const p = r.tracker.at((Date.now() - r.startAt) / 1000);
        addLog("pos", `t=${t} ${how} ${p ? `side=${p.side} x=${Math.round(p.x)} sd=${Math.round(p.sd)} shelf=${p.shelf ?? "-"} view=${Math.round(r.tracker.view)}` : "-"}`);
        showPos(r, (Date.now() - r.startAt) / 1000);
      }
      if (Date.now() - at > JUDGE_STALE_MS) { addLog("log", "古い判断なので使わない"); return; }
      // 商品の大きさから出した距離(12/27)。②でも計算して記録だけする
      if (j.box) {
        const d = r.assist.judgeReach(j);
        addLog("dist", `t=${t} cm=${d.cm ?? "-"} pose=${d.pose || "-"} rows=${j.rows ?? "-"} 判定=${d.cur || "-"} 決め手=${d.by}${d.why ? ` 使えない理由=${d.why}` : ""}`);
      }
      tell(r.assist.onFrame(j, Date.now()));
      const ph = r.assist.onPhone({ ...j, at }, Date.now());
      if (ph.length) { addLog("phone", `t=${t} ${r.assist.phone.dir}`); tell(ph); } // X では記録だけ(silent)
      const re = r.assist.onReach({ ...j, at }, Date.now());
      if (re.length) { addLog("reach", `t=${t} ${r.assist.reach.state} rows=${j.rows}`); tell(re); } // X では記録だけ(silent)
      if (r.useVib) {
        const v = r.assist.vibration(j);
        if (v) addLog("vib", `${v.dir} ${v.ms}ms`);
        setVib(r, v);
      }
    } finally {
      r.judging = false;
    }
  };

  const slant = (r, b64) => {
    try {
      const s = slantFromJpegBase64(b64);
      addLog("slant", `${s.ms}ms k=${s.k === null ? "-" : s.k.toFixed(3)} lines=${s.nLines} sharp=${s.sharp} side=${s.side}`);
      const h = headingDeg(s);
      if (h !== null) { r.heading = h; r.headingAt = Date.now(); } else if (Date.now() - (r.headingAt || 0) > 8000) r.heading = null;
      // 12/30: 約10〜17度は "MID"。「まっすぐになりました」は約10度より小さいときだけ言う
      const side = (s.side === "LEFT" || s.side === "RIGHT") && Math.abs(s.k) < SLANT_SAY_K ? "MID" : s.side;
      if (r.assist && r.ready) {
        const out = r.assist.onSlant(side, Date.now());
        if (out.length) addLog("slantsay", `${side} ${r.assist.slant.n}`); // X では記録だけ(silent)
        tell(out);
      }
    } catch (e) {
      addLog("error", `斜め: ${e?.message}`);
    }
  };

  const start = async () => {
    if (running || runRef.current || startingRef.current) return;
    startingRef.current = true;
    try { await startInner(); } finally { startingRef.current = false; }
  };
  const startInner = async () => {
    if (!camPerm?.granted && !(await requestCamPerm()).granted) return setStatus("カメラの許可がない");
    if (!micPerm?.granted && !(await requestMicPerm()).granted) return setStatus("マイクの許可がない");
    const startAt = Date.now();
    try {
      const dir = createRunDir(`${{ X: "gptlive", ASSIST: "gptliveA", REC: "record", FRONT: "front" }[mode]}_${subjectId.trim() || "noid"}_${stamp(new Date())}`);
      const frames = new Directory(dir, "frames");
      frames.create();
      const logFile = new File(dir, "log.tsv");
      logFile.create({ overwrite: true });
      runRef.current = {
        dir, frames, logFile, log: [], startAt, line: {}, eventNo: 0, talk: [], ready: false, tracker: front || (mode === "X" && !mapX) ? null : new PositionTracker(), mode, useVib: useVib && mode === "ASSIST", stopVib: stopVib && mode === "ASSIST", useLook: useLook && mode === "ASSIST",
        silent: mode === "X", // 判断を Live に渡さない
        judgeModel, heading: null,
        keys: { openai: apiKey, gemini: await loadApiKey("gemini") },
        assist: mode === "ASSIST" || (mode === "X" && mapX) ? new LiveAssist({ nearRows, arriveBox, usePos, useSize: mode === "ASSIST" }) : null,
      };
    } catch (e) {
      setStatus(`記録の準備に失敗: ${e?.message}`);
      return;
    }
    const r = runRef.current;
    setLines([]);
    setElapsed(0);
    setSeconds(0);
    setTargetName("");
    setWhere("");
    setMap({ pos: null, dist: null, heading: null, target: null });
    setHtml(gptLivePage({
      frameWidth: FRAME_WIDTH, frameQuality: FRAME_JPEG_QUALITY, frameIntervalMs: FRAME_INTERVAL_MS,
      slantWidth: SLANT_WIDTH, slantMs: mode === "ASSIST" || (mode === "X" && mapX) ? 2500 : 5000, connect: mode !== "REC", flowMs: mode === "REC" ? FLOW_MS : 0, motionMs: front || (mode === "X" && !mapX) ? 0 : MOTION_MS,
    }));
    addLog("start", `app=${(process.env.EXPO_PUBLIC_GIT_SHA || "local").slice(0, 7)} subject=${subjectId.trim() || "noid"} provider=GPT-Live model=${GPT_LIVE_MODEL} voice=${OPENAI_VOICE} backend=none variant=thesis stage=${mode}${mode === "ASSIST" ? ` nearRows=${nearRows} arriveBox=${arriveBox} vib=${useVib} stopvib=${stopVib} look=${useLook} pos=${usePos} size=true judge=${judgeModel} rule=premise+talk+ask+assist` : mode === "X" ? ` rule=premise+talk+ask map=${mapX} judge=${mapX ? judgeModel : "-"}` : ""}`);
    r.clock = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startAt) / 1000));
      if (Date.now() - startAt > MAX_RUN_MS) stop("10分たったので自動で停止");
    }, 1000);
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    setStatus("カメラとマイクを準備中...");
    setRunning(true); // Web 画面が出て、自分で準備を始める
  };

  // ページが作った申し込みに、キーと条件を付けて OpenAI に送る(キーはページに渡さない)
  const createSession = async (sdp) => {
    const r = runRef.current;
    setStatus("接続中...");
    try {
      const res = await fetch(SESSIONS_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          session: {
            model: GPT_LIVE_MODEL,
            // 12/24 レオ: X(②)は前提と商品 DB だけ。12/30 レオ: Y(③)は②と同じ文に、知らせの使い方と手に取るまでの順番だけを足す
            // 旧の X: `${buildThesisInstruction("X")}\n\n${NO_BACKEND}\n${NO_COLOR}\n\n${X_SLANT_RULE}`
            instructions: front ? `${FRONT_INSTRUCTION}\n\n${NO_BACKEND}` : !r.assist || r.silent ? `${buildPremiseInstruction()}\n\n${NO_BACKEND}` : `${buildProposalInstruction(`${ASSIST_RULES}${usePos ? POS_RULE : ""}${r.useLook ? PICK_RULE : ""}`)}\n\n${NO_BACKEND}`,
            audio: { output: { voice: OPENAI_VOICE } },
          },
          transport: { type: "webrtc", sdp },
        }),
      });
      const body = await res.json().catch(() => null);
      if (runRef.current !== r || r.stopping) return;
      if (!res.ok || !body?.transport?.sdp) {
        const why = `${res.status} ${body?.error?.code || ""} ${body?.error?.message || ""}`;
        addLog("error", `接続できない: ${why}`);
        stop(`接続できない: ${why}`);
        return;
      }
      addLog("log", "接続の返事が来た");
      toPage({ type: "answer", sdp: body.transport.sdp });
    } catch (e) {
      addLog("error", `接続できない: ${e?.message}`);
      if (runRef.current === r) stop(`接続できない: ${e?.message}`);
    }
  };

  const onEvent = (ev) => {
    switch (ev.type) {
      case "session.started":
        setStatus("接続済み");
        addLog("log", "接続完了");
        if (runRef.current) runRef.current.ready = true;
        sendEvent("session.instructions.append", front ? FRONT_START_TEXT : ASK_TARGET_TEXT);
        break;
      case "session.input_transcript.delta":
        addDelta("user", ev.delta);
        break;
      case "session.output_transcript.delta":
        addDelta("model", ev.delta);
        break;
      case "session.delegation.created":
        // 裏方に頼もうとした: 待たせないで自分で答えさせる
        addLog("delegation", JSON.stringify(ev.delegation || {}));
        sendEvent("session.thinking.append", NO_BACKEND, ev.delegation?.id ?? null);
        break;
      case "session.usage.updated":
        setSeconds(ev.usage?.seconds || 0);
        break;
      case "session.closed":
        addLog("log", `終わり ${ev.reason} 使った秒数 ${ev.usage?.seconds}`);
        break;
      case "error":
        addLog("error", `API: ${ev.error?.code || ""} ${ev.error?.message || ""}`);
        pushLine(`エラー: ${ev.error?.message || ev.error?.code}`);
        break;
      default:
        break;
    }
  };

  const onMessage = (e) => {
    const r = runRef.current;
    if (!r) return;
    let m;
    try { m = JSON.parse(e.nativeEvent.data); } catch (_) { return; }
    if (m.type === "offer") createSession(m.sdp);
    else if (m.type === "event") onEvent(m.event);
    else if (m.type === "log") {
      addLog("log", m.text);
      if (r.mode === "REC") setStatus("記録中");
    }
    else if (m.type === "error") {
      addLog("error", m.text);
      pushLine(`エラー: ${m.text}`);
    } else if (m.type === "frame") {
      const t = ((Date.now() - r.startAt) / 1000).toFixed(1).padStart(6, "0");
      try { new File(r.frames, `t${t}.jpg`).write(m.b64, { encoding: "base64" }); } catch (_) {}
      judge(r, m.b64, m.at || Date.now());
    } else if (m.type === "flow") {
      // 撮った時刻(ミリ秒)をファイル名にする。f<ミリ秒>.jpg
      try { new File(r.frames, `f${String((m.at || Date.now()) - r.startAt).padStart(6, "0")}.jpg`).write(m.b64, { encoding: "base64" }); } catch (_) {}
    } else if (m.type === "motion") {
      const s = (ms) => (ms - r.startAt) / 1000;
      m.list.forEach(([a, b, dx, , score, second]) => r.tracker?.addMotion(s(a), s(b), { dx, score, second }));
      m.list.forEach(([, b, , dy]) => r.assist?.onMotion(dy, b)); // スマホを外した瞬間を見つける
      // 1つ = 始め,終わり,横,縦,合い具合,2番目,かかったミリ秒
      addLog("motion", m.list.map(([a, b, dx, dy, sc, se, ms]) => [s(a).toFixed(2), s(b).toFixed(2), dx.toFixed(4), dy.toFixed(4), sc.toFixed(2), se.toFixed(2), ms].join(",")).join(" "));
      if (m.list.length) showPos(r, s(m.list[m.list.length - 1][1]));
    } else if (m.type === "slant") slant(r, m.b64);
    else if (m.type === "closed") finish(r.stopping || m.reason);
  };

  const stop = (reason) => {
    const r = runRef.current;
    if (!r || r.stopping) return;
    r.stopping = reason;
    setStatus("停止しています...");
    toPage({ type: "stop" });
    // ページから返事がなくても必ず止める
    setTimeout(() => { if (runRef.current === r) finish(reason); }, 6000);
  };

  const finish = async (reason) => {
    const r = runRef.current;
    if (!r || r.finished) return;
    r.finished = true;
    clearInterval(r.clock);
    setVib(r, null); clearInterval(r.haltTimer);
    flushLine(r);
    addLog("stop", reason);
    saveLog();
    runRef.current = null;
    setRunning(false); // Web 画面を消す = カメラとマイクも確実に止まる
    deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    onStopped?.();
    const why = reason === "停止ボタン" ? "停止" : `停止(${reason})`;
    setStatus(`${why}。PC に送っています...`);
    const up = await uploadRun(r.dir, await loadPcSettings());
    setStatus(up.ok ? `${why}。PC に送った` : `${why}。PC に送れなかった(${up.error})。iPhone に残してある`);
    pcBoxRef.current?.refresh();
  };

  const mark = (label) => {
    addLog("mark", label);
    pushLine(`[${((Date.now() - runRef.current.startAt) / 1000).toFixed(1)}秒] ${label}`);
    saveLog();
  };

  const choice = (key, label, on, onPress) => (
    <Pressable key={key} style={[styles.choice, on && styles.choiceOn]} onPress={onPress} disabled={running}>
      <Text style={styles.markText}>{label}</Text>
    </Pressable>
  );

  return (
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <Text style={styles.model}>{GPT_LIVE_MODEL}　映像つきで1分 約$0.07(「③ 提案」はVLM の料金も別にかかる)</Text>
      {front && <Text style={styles.label}>スマホをカートの進む向きに向けて使う。人や物がカメラに入った瞬間に、下のボタンを押す。声が合図になるとは限らないので、必ず目で見ながら進む。映像は OpenAI に送られる(映るのは自分か、了解をもらった人だけ)</Text>}
      <View style={styles.wrap}>
        {!front && Object.entries(MODES).map(([id, label]) => choice(id, label, mode === id, () => setMode(id)))}
      </View>
      {mode === "REC" && <Text style={styles.label}>GPT-Live にはつながず、棚の前を通る映像を細かく撮る(1秒に5枚)。スマホの真ん中が棚の真ん中に来たら、その棚のボタンを押す(位置の正解になる)</Text>}
      {mode === "ASSIST" && (
        <>
          <Text style={styles.label}>近さの線引き(映っている段がこれより多ければ「まだ遠い」)</Text>
          <View style={styles.wrap}>
            {[0, 2, 3, 4, 5].map((k) => choice(k, k ? `${k}段` : "オフ", nearRows === k, () => setNearRows(k)))}
          </View>
          <Text style={styles.label}>到着の枠(目的の商品が画面のこの割合以上で「到着」)</Text>
          <View style={styles.wrap}>
            {[0, 0.3, 0.4, 0.5, 0.6].map((k) => choice(k, k ? `${Math.round(k * 10)}割` : "オフ", arriveBox === k, () => setArriveBox(k)))}
          </View>
          <View style={styles.row}>
            <Text style={[styles.label, { flex: 1 }]}>「止まって」を振動でも伝える(カートが止まるまで続く)</Text>
            <Switch value={stopVib} onValueChange={setStopVib} disabled={running} />
          </View>
          <Pressable style={styles.choice} onPress={() => { addLog("vibtest", "HALT"); onVibrate?.("HALT"); }}>
            <Text style={styles.markText}>振動を試す(案内中に押して、持ち手で感じるか確かめる)</Text>
          </Pressable>
          <View style={styles.row}>
            <Text style={[styles.label, { flex: 1 }]}>商品に近づくほど細かく振動する(試し。2〜3秒遅れる)</Text>
            <Switch value={useVib} onValueChange={setUseVib} disabled={running} />
          </View>
          <View style={styles.row}>
            <Text style={[styles.label, { flex: 1 }]}>位置推定を案内に使う(進む向き・ゆっくり・止まる)</Text>
            <Switch value={usePos} onValueChange={setUsePos} disabled={running} />
          </View>
          <View style={styles.row}>
            <Text style={[styles.label, { flex: 1 }]}>見た目をネットで調べて、取った商品を確かめる(1回 約1.5円＋文字の分。ふだんはオフ)</Text>
            <Switch value={useLook} onValueChange={setUseLook} disabled={running} />
          </View>
          {targetName ? <Text style={styles.info}>目的: {targetName}</Text> : null}
        </>
      )}
      {mode === "X" && (
        <View style={styles.row}>
          <Text style={[styles.label, { flex: 1 }]}>位置を地図に出す(記録だけ。GPT-Live には伝えない。VLM の料金が別にかかる)</Text>
          <Switch value={mapX} onValueChange={setMapX} disabled={running} />
        </View>
      )}
      <View style={styles.cameraBox}>
        {running && (
          <WebView
            ref={webRef}
            style={styles.camera}
            originWhitelist={["*"]}
            // https の住所にしないと、Web 画面でカメラとマイクが使えない
            source={{ html, baseUrl: "https://localhost/" }}
            onMessage={onMessage}
            onError={(e) => stop(`Web 画面のエラー: ${e.nativeEvent.description}`)}
            onContentProcessDidTerminate={() => finish("Web 画面が落ちた")}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            mediaCapturePermissionGrantType="grant"
            scrollEnabled={false}
          />
        )}
      </View>
      {(mode === "ASSIST" || (mode === "X" && mapX)) && (
        <>
          <ShelfMap {...map} />
          {where ? <Text style={styles.info}>{where}</Text> : null}
        </>
      )}
      <Text style={styles.status}>{status}</Text>
      <Text style={styles.info}>
        {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}　料金の対象 {Math.round(seconds)}秒
      </Text>
      <View style={styles.row}>
        <Text style={styles.label}>被験者 ID</Text>
        <TextInput style={styles.input} value={subjectId} onChangeText={setSubjectId} placeholder="例: P01"
          placeholderTextColor="#777" autoCapitalize="characters" autoCorrect={false} editable={!running} />
      </View>
      <Pressable
        style={[styles.bigBtn, running ? styles.stopBtn : styles.startBtn, !apiKey && styles.disabled]}
        onPress={running ? () => stop("停止ボタン") : start}
        disabled={!apiKey}
      >
        <Text style={styles.bigBtnText}>{running ? "停止" : "開始"}</Text>
      </Pressable>
      {running && (
        <View style={mode === "REC" ? styles.wrap : styles.markRow}>
          {(mode === "REC" ? REC_MARKS : front ? FRONT_MARKS : MARKS).map((m) => (
            <Pressable key={m} style={mode === "REC" ? styles.choice : styles.markBtn} onPress={() => mark(m)}>
              <Text style={styles.markText}>{m}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <View style={styles.transcript}>
        {lines.map((l, i) => <Text key={i} style={styles.line}>{l}</Text>)}
      </View>
      <Text style={styles.info}>
        API キー: {maskKey(apiKey)}{apiKey ? "(ChatGPT と同じもの)" : "。「その他」の「旧・12/9の版」の ChatGPT で保存すると使える"}
      </Text>
      {mode === "ASSIST" && (
        <>
          <Text style={styles.label}>VLM(写真を読むモデル)</Text>
          <View style={styles.wrap}>
            {LOCATOR_MODELS.map((m) => choice(m.id, m.label, judgeModel === m.id, () => setJudgeModel(m.id)))}
          </View>
        </>
      )}
      <PcUploadBox ref={pcBoxRef} disabled={running} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { alignItems: "stretch", paddingVertical: 10, width: "100%" },
  model: { color: "#888", fontSize: 12, textAlign: "center", marginVertical: 4 },
  cameraBox: { height: 220, borderRadius: 8, overflow: "hidden", backgroundColor: "#000", marginBottom: 8 },
  camera: { flex: 1, backgroundColor: "#000" },
  status: { color: "#4ecca3", fontSize: 18, textAlign: "center" },
  info: { color: "#aaa", fontSize: 12, textAlign: "center", marginVertical: 4 },
  row: { flexDirection: "row", alignItems: "center", marginVertical: 4 },
  label: { color: "#ddd", fontSize: 14 },
  input: { flex: 1, marginLeft: 12, backgroundColor: "#16213e", color: "#fff", borderRadius: 6, padding: 10 },
  bigBtn: { paddingVertical: 18, borderRadius: 10, alignItems: "center", marginVertical: 8 },
  startBtn: { backgroundColor: "#4ecca3" },
  stopBtn: { backgroundColor: "#e94560" },
  disabled: { opacity: 0.4 },
  bigBtnText: { color: "#fff", fontSize: 22, fontWeight: "bold" },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginVertical: 6 },
  choice: { backgroundColor: "#16213e", paddingVertical: 10, paddingHorizontal: 10, borderRadius: 8 },
  choiceOn: { backgroundColor: "#0f3460", borderWidth: 2, borderColor: "#4ecca3" },
  markRow: { flexDirection: "row", gap: 6, marginBottom: 8 },
  markBtn: { flex: 1, backgroundColor: "#0f3460", paddingVertical: 14, borderRadius: 8, alignItems: "center" },
  markText: { color: "#fff", fontSize: 14, fontWeight: "bold" },
  transcript: { backgroundColor: "#16213e", borderRadius: 8, padding: 8, minHeight: 80, marginBottom: 8 },
  line: { color: "#eee", fontSize: 14, marginBottom: 2 },
});
