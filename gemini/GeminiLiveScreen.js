// Gemini Live 単体の条件で使う画面(2026-12-08)
// 2026-12-08 追記: 上のボタンで Gemini と ChatGPT(OpenAI Realtime API) を切り替えられる
// iPhone の背面カメラ → 1秒に1枚 Gemini へ。マイクの声も送る。返ってきた音声を再生する。
// 振動はスイッチで入れる(Gemini から vibrate 関数が呼ばれたら鳴らす)
import { useEffect, useRef, useState } from "react";
import * as Speech from "expo-speech";
import * as Haptics from "expo-haptics";
// 12/9 研究室 レオ「商品名の聞き取りは前のやり方がいい」: Y は iPhone の音声認識で聞く(中間審査の App.js と同じ部品)
import { ExpoSpeechRecognitionModule } from "expo-speech-recognition";
import { StyleSheet, Text, View, TextInput, Pressable, Switch, Share, ScrollView } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { File, Directory } from "expo-file-system";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { loadApiKey, saveApiKey, deleteApiKey, maskKey } from "./apiKeyStore";
import { LiveSession } from "./liveSession";
import { OpenAISession } from "./openaiSession";
import { LiveAudio } from "./liveAudio";
import { createRunDir, uploadRun, loadPcSettings } from "../upload/pcUpload";
import PcUploadBox from "../upload/PcUploadBox";
import {
  FRAME_INTERVAL_MS, FRAME_WIDTH, FRAME_JPEG_QUALITY, LIVE_MODEL,
  INPUT_SAMPLE_RATE, OPENAI_MODEL, OPENAI_SAMPLE_RATE, OPENAI_NOISE_REDUCTION,
} from "./liveConfig";
// 修論本審査版(variant="thesis")で使う
import {
  STAGES, ASK_TARGET_AFTER_MS, ASK_TARGET_TEXT, LOCATE_EVERY_N_FRAMES,
  SELECT_TOOL_GEMINI, SELECT_TOOL_OPENAI, MANUAL_EVENTS, buildThesisInstruction, USES_LOCATOR,
} from "../thesis/thesisConfig";
import { SHELF_LAYOUT, PRODUCTS, findByExactName, neighborsOf, shelfRelation, hintToward, hintText, fuzzyMatch, fuzzyTop, shelfContextText } from "../thesis/storeDb";
import { LOCATOR_MODELS, locate } from "../thesis/locator";
// 旧(12/8 夜の最初の Y): thesis/yGuide.js の mode1Guidance / mode2Guidance / Y_HANDOFF_TO_APP / yHandoffToLive
// 12/8 夜 作り直し(レオ「中間審査と最後の最後まで一緒に」、案1): thesis/yNav.js
import {
  YNav, buildYPrompt, NAV_SHELF, NAV_PICK, STALE_MS, ERROR_PAUSE_MS, CHECK_DELAY_MS, MODE1_CENTER_RATIO, CHECK_CENTER,
  LEVEL_TO_GAP_MS, READY_WORDS, READY_ASK_TIMEOUT_MS, READY_REASK_TEXT, GOAL_TEXT, speakAllowed, READY_JUDGE_INSTRUCTIONS,
} from "../thesis/yNav";
// 旧(12/8 深夜 f5e9d69): import { Y_SELECT_RESULT, yContextText, yArrivedText } from "../thesis/thesisConfig";
// 旧(12/9 未明 819bfe8): import { Y_SELECT_RESULT, yContextText, yArrivedText, yQuestionText, Y_SLANT_EVERY_MS, Y_SLANT_TEXT } from "../thesis/thesisConfig";
import { Y_SELECT_RESULT, yContextText, yArrivedText, yQuestionText, Y_SLANT_EVERY_MS, Y_SLANT_TEXT, yLongPressContext, ySelectedContext } from "../thesis/thesisConfig";
// Z の知らせに添える「中間審査の案内なら…」には、前の Y の言い方をそのまま使う
import { mode1Guidance, shelfToShelf } from "../thesis/yGuide";
import { slantFromJpegBase64, SLANT_K, SLANT_WIDTH } from "../thesis/slantLines";
import { askOpenAI, askGemini } from "../bench/visionClients";
import { OPENAI_VISION_URL, SLANT_QUESTION, slantFromGaps } from "../bench/visionConfig";

// Z の自動の知らせ: 同じ種類を続けて送らない間隔
const SHELF_EVENT_COOLDOWN_MS = 8000;
const HINT_EVENT_COOLDOWN_MS = 6000;
const SLANT_EVENT_COOLDOWN_MS = 15000;
// 棚を決めるのに必要な票(読めた商品の数と、その中で一番多い棚の割合)
const SHELF_MIN_TOTAL = 2;
const SHELF_MIN_RATIO = 0.6;

// 開始してからこの時間は停止ボタンに反応しない(開始を2回押して、2回目が停止になるのを防ぐ)
const STOP_GUARD_MS = 2000;
const KEEP_AWAKE_TAG = "gemini-live";
// 試行の区間を記録するボタン(ロードマップ: 通しでやって区間ごとに測る)
const MARKS = ["棚に着いた", "商品を取った", "打ち切り"];

function stamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

const PROVIDERS = {
  gemini: { label: "Gemini", model: LIVE_MODEL },
  openai: { label: "ChatGPT", model: OPENAI_MODEL },
};

// variant: "alone"(Gemini Live 単体の条件。今までどおり) / "thesis"(修論本審査版。DB を渡す・きっかけを送る)
export default function GeminiLiveScreen({ onVibrate, onStopped, variant = "alone" }) {
  const isThesis = variant === "thesis";
  const [provider, setProvider] = useState("gemini");
  // 旧(〜12/9): useState("Z")。12/9 夜 レオ: X と Y だけにした
  const [stage, setStage] = useState("Y");
  // 12/22: X の Gemini の考える深さ("" は今までどおりの速さ優先)
  const [thinkingLevel, setThinkingLevel] = useState("");
  const [target, setTarget] = useState(null); // select_product で決まった商品 {shelf,row,pos,name}
  const [autoLocate, setAutoLocate] = useState(true);
  const [locatorModel, setLocatorModel] = useState(LOCATOR_MODELS[0].id);
  const [locInfo, setLocInfo] = useState(""); // 位置推定の最新の結果(画面に出す)
  // 12/9 研究室 レオ: Y の「この棚です」を、映っている段の数がこれ以下のときだけにする(0 はオフ = 中間審査と同じ)
  // 旧(〜12/9): const [nearRows, setNearRows] = useState(0);
  const [nearRows, setNearRows] = useState(3); // 12/9 夜 レオ: 既定を3段に
  // 12/9 研究室 レオ: Y の到着を「目的の商品の枠が画面の何割か」で決める(0 はオフ = 真ん中のまま10秒だけ)
  // 旧(〜12/9): const [arriveBox, setArriveBox] = useState(0.4);
  const [arriveBox, setArriveBox] = useState(0.3); // 12/9 夜 レオ: 既定を3割に
  const targetRef = useRef(null);
  targetRef.current = target;
  const locKeysRef = useRef({});
  const locBusyRef = useRef(false);
  const frameCountRef = useRef(0);
  const locStateRef = useRef({});
  const askTimerRef = useRef(null);
  // Y: 段階(select → mode1 → mode2wait → mode2 → live)、読み上げ中か(読み上げ中はマイクの音を Live に送らない)、振動のループ
  const yRef = useRef({});
  const ttsBusyRef = useRef(false);
  const ttsCountRef = useRef(0);
  const vibLoopRef = useRef(null);
  // Y(12/8 夜 作り直し): 中間審査の案内の状態、画像認識の送り方、振動・読み上げの最後の状態、「はい」待ち
  const yNavRef = useRef(null);
  const yTickRef = useRef(null);
  const yReqRef = useRef({});
  const yActRef = useRef({});
  const ySndRef = useRef({});
  const readyWaitRef = useRef(null);
  const yLogKeyRef = useRef("");
  const lastLiveFrameAtRef = useRef(0);
  // 12/8 深夜 レオ: 「到着しました」まではアプリだけ(Live にマイクも映像も送らない)。到着したら Live に切り替えてアプリは黙る
  const yAppOnlyRef = useRef(false);
  const yListenRef = useRef(false); // 「はい」を聞くあいだだけマイクを送る(ChatGPT は返事を作らない設定)
  // 中間審査 frame_buf / pick_sharpest: 答えを待つあいだも撮り続け、0.5秒以内の写真から一番くっきりした1枚を送る
  const yBufRef = useRef([]);
  const yCapLoopRef = useRef(false);
  const cameraReadyRef = useRef(false);
  // 12/8 深夜 レオ「B＋C 軽い版」
  // B: 案内の途中で利用者が話しかけたら、アプリは止まって Live に答えさせる(ChatGPT だけ。返事を作らない設定にできるため)
  const yQRef = useRef({ active: false });
  // 12/9 研究室: Y は Live のマイク(と Live の声の再生)を、長押しの質問と到着のあとだけ動かす
  // (案内中に動かすと、マイクの音で Live 側の割り込みが起き、アプリの声が途中で切れていた疑い。iPhone の音声認識とも取り合いになる)
  const micStartRef = useRef(null); // マイクを始める関数(startInner で作る)
  const micOnRef = useRef(false);
  const yLastSaidRef = useRef("");
  // C: 数秒に1回、案内とは別の呼び出しで斜めを見る(中間審査の聞き方は変えない)
  const ySlantRef = useRef({ busy: false, last: 0, prevSide: "", lastSaidAt: 0 });
  const [apiKey, setApiKey] = useState(null);
  const [keyInput, setKeyInput] = useState("");
  const [camPerm, requestCamPerm] = useCameraPermissions();
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("停止");
  const [elapsed, setElapsed] = useState(0);
  const [reconnects, setReconnects] = useState(0);
  const [framesSent, setFramesSent] = useState(0);
  const [tokens, setTokens] = useState(0);
  const [lines, setLines] = useState([]); // 画面に出す会話
  const [useVibrate, setUseVibrate] = useState(false);
  const [useInstruction, setUseInstruction] = useState(true);
  const [proactiveVideo, setProactiveVideo] = useState(false);
  // 12/22 研究室: X の Gemini だけは最初からオン(オフだと、目的の商品が映っても黙っていた。タブを移ると設定が戻るので、既定をオンにする)
  const [proactiveX, setProactiveX] = useState(true);
  const isGeminiX = isThesis && stage === "X" && provider === "gemini";
  const proactiveOn = isGeminiX ? proactiveX : proactiveVideo;
  // 12/9 夜 レオ: マイクに iPhone のエコー消しをかける(試し。オフが今まで)
  const [echoCancel, setEchoCancel] = useState(false);
  // 12/22 レオ: スピーカーで声が途中から小さくなる。写真を撮る瞬間に iPhone がほかの音を下げている疑い
  //   → Live の声が鳴っているあいだは写真を撮らない。オンにすると今までどおり撮る(比べる用)
  const [photoWhileTalking, setPhotoWhileTalking] = useState(false);
  const [subjectId, setSubjectId] = useState("");
  const [logFileName, setLogFileName] = useState("");

  const cameraRef = useRef(null);
  const sessionRef = useRef(null);
  const audioRef = useRef(null);
  const frameTimerRef = useRef(null);
  const clockRef = useRef(null);
  const capturingRef = useRef(false);
  const startTimeRef = useRef(0);
  const logRef = useRef([]); // 書き出し用の全ログ
  const logFileRef = useRef(null); // iPhone の中に自動で保存するファイル
  // 12/8: 1回分(開始〜停止)を pending/live_<ID>_<日時>/ にまとめる。log.tsv と frames/(送った写真)。停止したら PC に送る
  const runDirRef = useRef(null);
  const framesDirRef = useRef(null);
  const pcBoxRef = useRef(null);
  const startingRef = useRef(false); // 開始の処理の途中か(二重に開始しない)
  const geminiLineRef = useRef("");
  const userLineRef = useRef("");
  const useVibrateRef = useRef(useVibrate);
  useVibrateRef.current = useVibrate;

  useEffect(() => {
    return () => {
      stopAll("画面を閉じた");
    };
  }, []);

  // 選んでいる方のキーを読み込む
  useEffect(() => {
    setApiKey(null);
    loadApiKey(provider).then((k) => setApiKey(k));
  }, [provider]);

  const addLog = (kind, text) => {
    const t = startTimeRef.current ? ((Date.now() - startTimeRef.current) / 1000).toFixed(1) : "0.0";
    logRef.current.push(`${t}\t${kind}\t${text}`);
  };

  const pushLine = (text) => setLines((prev) => [...prev.slice(-30), text]);

  // ログを iPhone の中に保存する(「ログを書き出す」を押し忘れても残る。ファイル アプリの「このiPhone内 > iphone-haptic」から見られる)
  const saveLog = () => {
    if (!logFileRef.current) return;
    try {
      logFileRef.current.write(["time_s\tkind\ttext", ...logRef.current].join("\n"));
    } catch (e) {
      // 保存に失敗しても試行は止めない
    }
  };

  // 区間のボタン
  const mark = (label) => {
    if (!sessionRef.current) return;
    addLog("mark", label);
    pushLine(`[${((Date.now() - startTimeRef.current) / 1000).toFixed(1)}秒] ${label}`);
    saveLog();
  };

  // 修論本審査版: アプリから Live に「[システム] ...」の知らせを送る(source: manual / auto)
  const sendEvent = (text, source) => {
    const s = sessionRef.current;
    if (!s) return false;
    const ok = s.sendText(text);
    addLog(`event_${source}`, `${ok ? "" : "(送れなかった) "}${text}`);
    pushLine(`[${source === "manual" ? "手動" : "自動"}] ${text.replace("[システム] ", "")}`);
    saveLog();
    return ok;
  };

  // Live が select_product を呼んだとき
  // source: "live"(Live が select_product を呼んだ) / "voice"(12/9 研究室 Y: アプリが iPhone の音声認識で聞いて決めた)
  const onSelectProduct = (args, source = "live") => {
    const p = findByExactName(String(args.name || ""));
    if (!p) {
      addLog("select", `一覧にない: ${args.name}`);
      return { result: "その名前は商品一覧にありません。一覧の名前そのままで、もう一度呼んでください。" };
    }
    setTarget(p);
    targetRef.current = p;
    // 商品が決まったら、次の位置推定で「今どの棚の前か・目的の棚はどっちか」を改めて送る(12/8: 決まる前と同じ棚だと送っていなかった)
    locStateRef.current = { ...locStateRef.current, arrivedSent: false, foundSent: false, lastShelf: null, lastShelfAt: 0 };
    addLog("select", `${p.name} 棚${p.shelf} ${p.row}段 ${p.pos}番`);
    pushLine(`[目的] ${p.name}(棚${p.shelf} 上から${p.row}段目 左から${p.pos}番目)`);
    const nb = neighborsOf(p).map((x) => x.name).join("、");
    if (stage === "Y") {
      // 旧(12/8 夜の最初の Y): yRef.current = { phase: "mode1" } にして、位置推定(Z と同じ)の結果で言い方を決めていた
      if (source === "voice") {
        try { sessionRef.current?.sendContext?.(ySelectedContext(p)); } catch (_) {}
        yStartNav(p);
        return null;
      }
      yStartNav(p);
      return { result: `決定: ${p.name}。${Y_SELECT_RESULT}`, scheduling: "WHEN_IDLE" };
    }
    return {
      result: `決定: ${p.name} は 棚${p.shelf} 上から${p.row}段目 左から${p.pos}番目。${nb ? `隣は ${nb}。` : ""}`,
      scheduling: "WHEN_IDLE",
    };
  };

  // Z: 1枚を位置推定に回して、変化があれば Live に知らせる(待たずに裏で動く)
  const runLocate = async (b64, tSec) => {
    if (locBusyRef.current) return;
    locBusyRef.current = true;
    try {
      // asked: 問い合わせたときの目的(target_found はこれについての答え)。tgt: 答えが返ったときの目的
      // 12/8 夜: 問い合わせ中に商品が決まると、決まる前の目的(なし)で「目的の棚は…」を付けずに送っていた
      const asked = targetRef.current;
      const r = await locate(locatorModel, locKeysRef.current, asked?.name, b64);
      if (!sessionRef.current) return;
      const tgt = targetRef.current;
      if (!r.ok) {
        addLog("locate", `t=${tSec} 失敗 ${r.error}`);
        return;
      }
      const v = r.vote;
      addLog("locate", `t=${tSec} ${r.ms}ms vote=${v ? `${v.shelf}:${v.votes}/${v.total}` : "-"} found=${r.targetFound} box=${JSON.stringify(r.targetBox)} side=${r.nearerSide} gaps=${JSON.stringify(r.gaps)} ratio=${r.slantRatio ? r.slantRatio.toFixed(2) : "-"} products=${r.products.join("|")}`);
      setLocInfo(`${v ? `棚${v.shelf}(${v.votes}/${v.total})` : "棚?"}　${r.targetFound ? "目的あり" : ""}　${r.nearerSide}　${r.ms}ms`);
      // 旧(12/8 夜の最初の Y): if (stage === "Y") { runY(r, tgt); return; }
      const st = locStateRef.current;
      const now = Date.now();
      // 目的の商品が映った(= 目的の棚に着いている)。12/8 夜: 棚の多数決は目的の棚の近くでは商品が少なく決まらず、
      // 「着いた」が「それです」の後になったので、映ったときに棚・段・列も一緒に送る
      let foundNow = false;
      if (tgt && asked === tgt && r.targetFound && !st.foundSent) {
        st.foundSent = true;
        foundNow = true;
        const where = st.arrivedSent ? "" : `目的の棚(棚${tgt.shelf})の前に着いています。目的の商品は上から${tgt.row}段目、左から${tgt.pos}番目のはずです。スマホをホルダーから外して棚に向けるよう伝えてください(もう手に持っていれば不要)。`;
        st.arrivedSent = true;
        st.lastShelf = tgt.shelf;
        st.lastShelfAt = now;
        // 旧(12/8): 枠の位置(「画面の右」など)も添えていた。1回目の試しで左端に映っていたのに「右」と返り、利用者を逆へ動かしたので外す
        // 位置は映像を見て Live が判断する。枠は log の locate に残す
        sendEvent(`[システム] 目的の商品がカメラに映っています。${where}映像で位置を確かめて、手元の案内を始めてください。`, "auto");
      }
      // 今どの棚の前か
      if (!foundNow && v && v.total >= SHELF_MIN_TOTAL && v.votes / v.total >= SHELF_MIN_RATIO) {
        if (tgt && v.shelf === tgt.shelf && !st.arrivedSent) {
          st.arrivedSent = true;
          st.lastShelf = v.shelf;
          st.lastShelfAt = now;
          sendEvent(MANUAL_EVENTS[0].text(tgt), "auto");
        } else if (v.shelf !== st.lastShelf && now - (st.lastShelfAt || 0) > SHELF_EVENT_COOLDOWN_MS) {
          st.lastShelf = v.shelf;
          st.lastShelfAt = now;
          // 旧(12/8): const rel = tgt ? shelfRelation(v.shelf, tgt.shelf) : "";(「目的の棚は右へ1つ先」など、棚から見た向き)
          // 12/8 夜 レオ: モード1はスマホをカートに付けて右向き(中間審査と同じ)。中間審査と同じ言い方(カートの動き)を添える
          // まだ目的の棚に着いていなければモード1の言い方、着いたあと(手に持って別の棚が映った)は棚から見た向き
          let rel = "";
          if (tgt) {
            const g = st.arrivedSent ? shelfToShelf(v.shelf, tgt.shelf) : mode1Guidance(v.shelf, tgt.shelf);
            rel = g && g.text ? `中間審査の案内なら「${g.text}」` : "";
          }
          sendEvent(`[システム] 利用者は今、棚${v.shelf}の前にいます。${rel ? `${rel}です。` : ""}`, "auto");
        }
      }
      // 目的の棚の前で、まだ目的の商品が映っていないとき: 映っている商品から目的への向きを知らせる(言い方が変わったときだけ)
      if (tgt && !st.foundSent && !r.targetFound) {
        const h = hintToward(r.products, tgt);
        const ht = hintText(h);
        if (ht && ht !== st.lastHint && now - (st.lastHintAt || 0) > HINT_EVENT_COOLDOWN_MS) {
          st.lastHint = ht;
          st.lastHintAt = now;
          sendEvent(`[システム] 今映っている商品(${h.seen.slice(0, 2).join("、")}など)から見て、目的の商品は${ht}にあるはずです。カメラを向ける向きか、手を動かす向きで伝えてください。`, "auto");
        }
      }
      // カートが斜め(2回続けて同じ向きなら)
      const side = r.nearerSide === "LEFT" || r.nearerSide === "RIGHT" ? r.nearerSide : "";
      if (side && side === st.prevSide && now - (st.lastSlantAt || 0) > SLANT_EVENT_COOLDOWN_MS) {
        st.lastSlantAt = now;
        sendEvent(MANUAL_EVENTS[side === "RIGHT" ? 2 : 3].text(), "auto");
      }
      st.prevSide = side;
    } catch (e) {
      addLog("locate", `t=${tSec} 例外 ${e?.message}`);
    } finally {
      locBusyRef.current = false;
    }
  };

  // --- Y(中間審査の案内) ---
  // アプリが言った案内を、返事させずに Live の会話に足す(質問に答えるときの参考。今は ChatGPT だけ)
  const yContext = (text) => {
    const s = sessionRef.current;
    if (!s || !s.sendContext) return;
    const ok = s.sendContext(yContextText(text));
    if (ok) addLog("y_ctx", text);
  };
  const yStopVib = () => {
    if (vibLoopRef.current) clearTimeout(vibLoopRef.current);
    vibLoopRef.current = null;
  };
  // 向きの振動を間隔をあけてくり返す(中間審査: iPhone 側で パターン→間隔→… を刻む)
  // 旧(12/8 夜の最初の Y): 2つ目の引数は level(LEVEL_TO_GAP_MS で間隔に直していた)。今は間隔(ミリ秒)をそのまま
  const ySetVib = (dir, gap) => {
    const y = yRef.current;
    if (y.vibDir === dir && y.vibGap === gap) return;
    y.vibDir = dir;
    y.vibGap = gap;
    yStopVib();
    if (!["UP", "DOWN", "LEFT", "RIGHT"].includes(dir) || !onVibrate) return;
    const tick = () => {
      if (!sessionRef.current) return;
      onVibrate(dir);
      vibLoopRef.current = setTimeout(tick, gap + 300);
    };
    tick();
  };
  // 決まった言い方を読み上げる。読み上げは順番待ちになるので、残りの数で「読み上げ中」を決める(読み上げ中はマイクを送らない)
  // 旧(12/8 夜の最初の Y): ここで同じ文を弾き、「前へ進んでください」だけ6秒ごとに言い直していた。今は中間審査と同じく yTick が決める
  // 12/9 研究室: 言い終わったら解決する Promise を返す(商品名を聞くとき、言い終わってから聞き取りを始めるため)
  // 12/9 研究室 レオ「少し左です が 少し非 で切れる」: 読み始めから終わりまでの時間と、最後まで言えたか(止められたか)を y_tts に残す
  const ySpeak = (text) => new Promise((resolve) => {
    addLog("y_say", text);
    if (text !== Y_SLANT_TEXT && !text.startsWith("カートの")) yLastSaidRef.current = text;
    // 旧(12/8 夜): yContext(text);  アプリが言った案内を Live の会話に足していた。到着まではアプリだけにしたので送らない
    pushLine(`[アプリ] ${text}`);
    ttsCountRef.current += 1;
    ttsBusyRef.current = true;
    let finished = false;
    let startedAt = 0;
    const done = (how) => () => {
      if (finished) return;
      finished = true;
      ttsCountRef.current = Math.max(0, ttsCountRef.current - 1);
      ttsBusyRef.current = ttsCountRef.current > 0;
      addLog("y_tts", `${text} ${startedAt ? `${Date.now() - startedAt}ms` : "始まる前"} ${how}`);
      resolve(how);
    };
    try {
      Speech.speak(text, {
        language: "ja-JP",
        onStart: () => { startedAt = Date.now(); },
        onDone: done("最後まで"),
        onStopped: done("止められた"),
        onError: done("エラー"),
      });
    } catch (e) {
      done("エラー")();
      addLog("error", `読み上げ: ${e?.message}`);
    }
  });

  // --- 12/9 研究室: iPhone の音声認識で聞く(中間審査 App.js の確認の聞き取りと同じ設定) ---
  // 言い終わってから 0.3秒待って聞き始め、最後の文字から1.5秒無音で終わり、10秒で打ち切る。聞き取れた文字(なければ "")を返す
  // 聞き始めの「ピッ」と振動は App.js の "start" の受け取りが鳴らす(同じ部品なので、どの画面でも鳴る)
  const Y_LISTEN_DELAY_MS = 300; // App.js CONFIRM_LISTEN_DELAY_MS
  const Y_LISTEN_SILENCE_MS = 1500; // App.js CONFIRM_SILENCE_MS
  const Y_LISTEN_MAX_MS = 10000; // App.js CONFIRM_MAX_LISTEN_MS
  const yListenIOS = (hintWords = []) => new Promise((resolve) => {
    let text = "";
    let finished = false;
    let silenceTimer = null;
    let maxTimer = null;
    const subs = [];
    const finish = () => {
      if (finished) return;
      finished = true;
      if (silenceTimer) clearTimeout(silenceTimer);
      if (maxTimer) clearTimeout(maxTimer);
      for (const s of subs) { try { s.remove(); } catch (_) {} }
      // App.js restoreSpeechAudioCategory と同じ: 読み上げをイヤホン(メディア音量)に戻す
      try { ExpoSpeechRecognitionModule.setCategoryIOS({ category: "playback", categoryOptions: [], mode: "default" }); } catch (_) {}
      resolve(text);
    };
    const stopRec = () => { try { ExpoSpeechRecognitionModule.stop(); } catch (_) {} };
    try {
      subs.push(ExpoSpeechRecognitionModule.addListener("result", (ev) => {
        const tr = ev?.results?.[0]?.transcript || "";
        if (!tr) return;
        text = tr;
        if (silenceTimer) clearTimeout(silenceTimer);
        silenceTimer = setTimeout(stopRec, Y_LISTEN_SILENCE_MS);
      }));
      // 最終結果が end のあとに届くことがあるので少し待つ(App.js CONFIRM_END_WAIT_MS)
      subs.push(ExpoSpeechRecognitionModule.addListener("end", () => setTimeout(finish, 400)));
      subs.push(ExpoSpeechRecognitionModule.addListener("error", (ev) => {
        addLog("error", `音声認識: ${ev?.error || ""} ${ev?.message || ""}`);
        setTimeout(finish, 800);
      }));
    } catch (e) {
      addLog("error", `音声認識の準備: ${e?.message}`);
      finish();
      return;
    }
    setTimeout(() => {
      if (finished || !sessionRef.current) { finish(); return; }
      try {
        ExpoSpeechRecognitionModule.start({
          lang: "ja-JP",
          interimResults: true,
          continuous: true,
          contextualStrings: hintWords,
          iosCategory: { category: "playAndRecord", categoryOptions: ["defaultToSpeaker"] },
        });
      } catch (e) {
        addLog("error", `音声認識の開始: ${e?.message}`);
        finish();
        return;
      }
      maxTimer = setTimeout(stopRec, Y_LISTEN_MAX_MS);
    }, Y_LISTEN_DELAY_MS);
  });

  // 聞き取った言葉から DB の商品を1つ選ぶ(DB の名前は英語なので、文字だけの AI に一覧から選ばせ、読み上げ用の日本語名も返させる)
  const Y_PRODUCT_NAMES = [...new Set(PRODUCTS.map((p) => p.name))];
  // 音声認識に渡す候補の言葉(棚の主な商品の呼び方。数字の聞き取りもよくする)
  const Y_HINT_WORDS = [
    "アヲハタ", "いちご", "ブルーベリー", "オレンジマーマレード", "ハインツ", "トマトケチャップ", "アタック", "粉", "洗剤",
    "カルビー", "じゃがビー", "うすしお", "ネスカフェ", "ゴールドブレンド", "ココア", "ケロッグ", "オールブラン", "トワイニング",
    "400グラム", "150グラム", "55",
  ];
  const yResolveSpoken = async (spoken) => {
    const key = locKeysRef.current.openai;
    if (!key || !spoken) return null;
    const prompt =
      "スーパーで、視覚障がいのある利用者が探している商品を声で言いました(iPhone の音声認識の文字なので、聞き違いがあり得ます)。\n" +
      `聞き取った言葉: 「${spoken}」\n\n店の商品一覧:\n${Y_PRODUCT_NAMES.map((n) => `- ${n}`).join("\n")}\n\n` +
      "一覧から、利用者が言った商品を1つ選んでください。味・種類・容量が言葉と食い違う商品は選ばないでください。" +
      "1つに決められないときや、一覧にないときは null にしてください。\n" +
      // 旧(12/9 442839b): "yomi は、選んだ商品を利用者に確かめるときに読み上げる日本語の呼び方です(例: 「アヲハタ55 いちご 400グラム」)。\n"
      // 12/9 研究室 レオ: 「カオウ アタック こうきのう バイオ イーエックス ふんまつ 900グラム」と長かった → 短く
      "yomi は、選んだ商品を利用者に確かめるときに読み上げる短い日本語の呼び方です。ブランド名・味や種類・容量だけで、会社名や長い宣伝文句は入れないでください" +
      "(例: 「アヲハタ55 いちご 400グラム」「アタック 粉 900グラム」「ハインツ トマトケチャップ」)。\n" +
      // 12/9 研究室 レオ: 「ケチャップ」だけだと3つ(ハインツ400g・カゴメ180g・カゴメ500g)あって決められず、聞き直しても何が足りないか分からなかった → 候補を返す
      // 旧(12/9 442839b): 'JSON だけで答えてください: {"name": "一覧の名前そのまま" または null, "yomi": "日本語の呼び方"}';
      "言葉に合う商品が一覧に2つ以上あって1つに決められないときは、name を null にし、candidates に合う商品を最大4つ、" +
      "利用者が言い分けやすい短い呼び方(ブランドと容量など。例: 「ハインツ 400グラム」「カゴメ 180グラム」)で入れてください。\n" +
      'JSON だけで答えてください: {"name": "一覧の名前そのまま" または null, "yomi": "日本語の呼び方", "candidates": ["短い呼び方", ...] または []}';
    try {
      const t0 = Date.now();
      const res = await fetch(OPENAI_VISION_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: "gpt-5.6-terra",
          reasoning_effort: "none",
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
          max_completion_tokens: 300,
        }),
      });
      const body = await res.json();
      const j = JSON.parse(body?.choices?.[0]?.message?.content || "{}");
      const p = j?.name ? findByExactName(String(j.name)) : null;
      const cands = !p && Array.isArray(j?.candidates) ? j.candidates.map(String).filter(Boolean).slice(0, 4) : [];
      addLog("y", `商品名の照合: 「${spoken}」 → ${p ? `${p.name}(${j.yomi})` : cands.length >= 2 ? `候補 ${cands.join(" / ")}` : "決められない"} ${Date.now() - t0}ms`);
      // 旧(12/9 442839b): return p ? { p, yomi: String(j.yomi || p.name) } : null;
      // 12/9 研究室 レオ: 読み上げで「粉」が「こ」になった → ひらがなにする
      const kana = (x) => x.replace(/粉/g, "こな");
      return p ? { p, yomi: kana(String(j.yomi || p.name)) } : cands.length >= 2 ? { p: null, cands: cands.map(kana) } : null;
    } catch (e) {
      addLog("error", `商品名の照合: ${e?.message}`);
      return null;
    }
  };

  // 商品を聞いて決める(中間審査と同じく、アプリが聞いて、確かめてから案内を始める)。3回まで聞き直す
  const ySelectByVoice = async () => {
    // 12/9 研究室: 候補が複数のときは候補を読み上げて聞き、前に言った言葉とつなげて照合する
    let ask = "お探しの商品はありますか？";
    let prev = "";
    for (let i = 0; i < 3; i++) {
      if (!sessionRef.current || targetRef.current) return;
      // 旧(12/9 d0305db): await ySpeak(i === 0 ? "お探しの商品はありますか？" : "すみません、もう一度、商品名を言ってください");
      await ySpeak(ask);
      ask = "すみません、もう一度、商品名を言ってください";
      const heard = await yListenIOS(Y_HINT_WORDS);
      if (!sessionRef.current) return;
      addLog("user", `(商品名・iPhone の聞き取り) ${heard}`);
      pushLine(`あなた: ${heard}`);
      if (!heard) continue;
      const spoken = prev ? `${prev} ${heard}` : heard;
      prev = "";
      const r = await yResolveSpoken(spoken);
      if (!sessionRef.current) return;
      if (r && !r.p) {
        prev = spoken;
        ask = `${r.cands.join("、")}があります。どれですか`;
        continue;
      }
      if (!r) continue;
      // 12/9 研究室 レオ: 確かめの答えが聞き取れなかったときは、商品名からではなく確かめだけ聞き直す(1回まで)
      // 旧(12/9 bc8b347): 確かめを1回聞いて、はいでなければ商品名から聞き直していた
      let ans = "";
      for (let k = 0; k < 2; k++) {
        await ySpeak(k === 0 ? `${r.yomi}ですね。合っていれば、はいと言ってください` : `${r.yomi}で合っていますか。はいか、いいえで答えてください`);
        ans = await yListenIOS(["はい", "いいえ"]);
        if (!sessionRef.current) return;
        addLog("user", `(商品の確認・iPhone の聞き取り) ${ans}`);
        pushLine(`あなた: ${ans}`);
        if (ans) break;
      }
      if (READY_WORDS.some((w) => ans.includes(w)) && !ans.includes("いいえ")) {
        onSelectProduct({ name: r.p.name }, "voice");
        return;
      }
    }
    if (sessionRef.current && !targetRef.current) {
      addLog("y", "商品を決められなかった(3回)");
      ySpeak("商品を決められませんでした。停止して、もう一度始めてください");
    }
  };
  // 旧(12/8 夜の最初の Y。中間審査の言い方だけを移していた。止まって・行き過ぎ・見失い・はい待ち・手元の案内・最終確認がなく、
  // 位置推定は Live の写真3枚に1枚。レオ「前のシステムと最後の最後まで一緒にしてほしい」で作り直し)
  // const yToLive = (tgt) => {
  //   yRef.current.phase = "live";
  //   yStopVib();
  //   addLog("y", "live へ");
  //   sendEvent(yHandoffToLive(tgt), "auto");
  // };
  // const runY = (r, tgt) => {
  //   const y = yRef.current;
  //   if (!tgt || !y.phase || y.phase === "select" || y.phase === "live" || y.phase === "mode2wait") return;
  //   if (r.targetFound) {
  //     yToLive(tgt);
  //     return;
  //   }
  //   if (y.phase === "mode1") {
  //     const v = r.vote;
  //     if (!(v && v.total >= SHELF_MIN_TOTAL && v.votes / v.total >= SHELF_MIN_RATIO)) return;
  //     y.run = v.shelf === y.runShelf ? (y.run || 0) + 1 : 1;
  //     y.runShelf = v.shelf;
  //     if (y.run < SHELF_CONFIRM_N) return;
  //     const g = mode1Guidance(v.shelf, tgt.shelf);
  //     if (!g) return;
  //     if (g.dir === "STOP") {
  //       y.phase = "mode2wait";
  //       ySpeak("この棚です。スマホを棚に向けてください");
  //       addLog("y", "mode2 を待つ");
  //       setTimeout(() => {
  //         if (yRef.current.phase === "mode2wait") {
  //           yRef.current.phase = "mode2";
  //           addLog("y", "mode2 へ");
  //         }
  //       }, MODE2_AFTER_MS);
  //       return;
  //     }
  //     ySpeak(g.text);
  //     return;
  //   }
  //   // mode2
  //   const g = mode2Guidance(r.products, tgt);
  //   if (!g) {
  //     if (!y.backSpoken) {
  //       y.backSpoken = true;
  //       ySpeak("一歩後ろに下がってください");
  //     }
  //     ySetVib("STOP", 0);
  //     return;
  //   }
  //   y.backSpoken = false;
  //   ySpeak(g.text);
  //   ySetVib(g.dir, g.level);
  // };

  // --- Y(12/8 夜 作り直し): 中間審査の main ループと同じ。0.1秒ごとに1コマ分を進める ---
  const yStartNav = (p) => {
    yNavRef.current = new YNav(p);
    yNavRef.current.nearRows = nearRows || null;
    yNavRef.current.arriveBox = arriveBox || null;
    yReqRef.current = { busy: false, id: 0, started: 0, lastReq: 0, errUntil: 0, latest: null };
    yActRef.current = { vib: "STOP", pwm: 0, level: null, speak: null };
    ySndRef.current = { lastDir: null, lastGap: null, lastSend: 0, lastSpeak: null, goalSpoken: false, lastCtx: "" };
    readyWaitRef.current = null;
    yLogKeyRef.current = "";
    yRef.current = { phase: "nav" };
    yAppOnlyRef.current = true;
    yListenRef.current = false;
    yQRef.current = { active: false };
    yLastSaidRef.current = "";
    ySlantRef.current = { busy: false, last: Date.now(), prevSide: "", lastSaidAt: 0 };
    sessionRef.current?.setAutoRespond?.(false);
    // 旧(12/8 深夜 f5e9d69): addLog("y", "案内を始める(モード1)。到着まではアプリだけ");
    // 旧(12/9 未明 819bfe8): addLog("y", `案内を始める(モード1)。到着まではアプリが案内。話しかけたら Live が答える=${!!sessionRef.current?.setAutoRespond}。斜めは${Y_SLANT_EVERY_MS / 1000}秒に1回`);
    addLog("y", `案内を始める(モード1)。到着まではアプリが案内。長押しで Live に質問=${!!sessionRef.current?.setAutoRespond}。斜めは${Y_SLANT_EVERY_MS / 1000}秒に1回。近さの線引き=${nearRows ? `段${nearRows}以下` : "オフ"}。到着の枠=${arriveBox ? `画面の${Math.round(arriveBox * 10)}割` : "オフ(10秒)"}`);
    yCaptureLoop();
    if (yTickRef.current) clearInterval(yTickRef.current);
    yTickRef.current = setInterval(yTick, 100);
  };

  // 写真を撮る(Live の1秒1枚と同じカメラ。撮っている途中なら終わるまで待つ)。{ uri, width, height } か null
  const grabPhoto = async () => {
    const t0 = Date.now();
    while (capturingRef.current) {
      if (Date.now() - t0 > 1500) return null;
      await new Promise((r) => setTimeout(r, 30));
    }
    // カメラの準備ができるまで撮らない(準備完了の知らせが来ないときは開始から4秒で撮り始める)
    if (!cameraRef.current || !sessionRef.current) return null;
    if (!cameraReadyRef.current && Date.now() - startTimeRef.current < 4000) return null;
    capturingRef.current = true;
    try {
      // 12/8 深夜: 開始直後に撮れないまま止まり、4秒の打ち切りが2回続いた。2秒で諦める
      return await Promise.race([
        cameraRef.current.takePictureAsync({ quality: 0.7, shutterSound: false }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("2秒たっても撮れない")), 2000)),
      ]);
    } catch (e) {
      addLog("error", `カメラ(Y): ${e?.message}`);
      return null;
    } finally {
      capturingRef.current = false;
    }
  };

  // 中間審査の resolve_landmark_coordinate と同じ: 単語の重なりで DB の名前に合わせ、足りなければ文字だけの AI に候補から選ばせる
  const resolveLandmark = async (raw) => {
    const fz = fuzzyMatch(raw, 0.5);
    if (fz.name) return { landmark: findByExactName(fz.name), score: fz.score, method: "fuzzy" };
    const cands = fuzzyTop(raw, 5);
    const key = locKeysRef.current.openai;
    if (!key || !cands.length || cands[0].score <= 0) return { landmark: null, score: fz.score, method: "unresolved" };
    const prompt =
      "カメラ画像から読み取った商品名と、データベースの商品名候補を照合します。\n" +
      `読み取った商品名: 「${raw}」\n候補:\n${cands.map((c) => `- ${c.name}`).join("\n")}\n\n` +
      "読み取った商品名と同一商品と考えられる候補を1つ選んでください。" +
      "表記揺れ（略記・直訳・大文字小文字）は同一とみなしますが、" +
      "別商品・別容量しかない場合は null を返してください。\n" +
      'JSON出力形式: {"produto": "候補の完全な商品名" または null}';
    try {
      const res = await fetch(OPENAI_VISION_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: "gpt-5.6-terra", // 中間審査 product_resolver.py の TEXT_VLM_MODEL
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
          max_completion_tokens: 2000,
        }),
      });
      const body = await res.json();
      const picked = JSON.parse(body?.choices?.[0]?.message?.content || "{}")?.produto;
      const hit = cands.find((c) => c.name === picked);
      if (hit) return { landmark: findByExactName(hit.name), score: hit.score, method: "text_vlm" };
    } catch (_) {}
    return { landmark: null, score: fz.score, method: "unresolved" };
  };

  // 写真をため続ける(中間審査 push_frame)。0.5秒より古いものは消す
  const Y_FRAME_MAX_AGE_MS = 500; // 中間審査 FRAME_PICK_MAX_AGE
  const yDropOld = (now) => {
    const keep = [];
    for (const f of yBufRef.current) {
      if (now - f.t <= Y_FRAME_MAX_AGE_MS) keep.push(f);
      else { try { new File(f.uri).delete(); } catch (_) {} }
    }
    yBufRef.current = keep;
  };
  const yCaptureLoop = async () => {
    if (yCapLoopRef.current) return;
    yCapLoopRef.current = true;
    try {
      while (sessionRef.current && yNavRef.current && yAppOnlyRef.current) {
        if (readyWaitRef.current) {
          await new Promise((r) => setTimeout(r, 100));
          continue;
        }
        const ph = await grabPhoto();
        const now = Date.now();
        if (ph) {
          let size = 0;
          try { size = new File(ph.uri).size || 0; } catch (_) {}
          yBufRef.current.push({ t: now, uri: ph.uri, w: ph.width, h: ph.height, size });
        } else {
          await new Promise((r) => setTimeout(r, 100));
        }
        yDropOld(Date.now());
      }
    } finally {
      yCapLoopRef.current = false;
      for (const f of yBufRef.current) { try { new File(f.uri).delete(); } catch (_) {} }
      yBufRef.current = [];
    }
  };
  // 送る写真を選ぶ(中間審査 pick_sharpest)。くっきり度は JPEG の大きさで代わりに測る(ぼけると細かい模様が減って小さくなる。
  // 中間審査は Laplacian の分散。スマホでは画素を読む部品がないため。12/9 に保存した写真で両方を比べて確かめる)
  const yPickFrame = async () => {
    const t0 = Date.now();
    for (;;) {
      yDropOld(Date.now());
      const buf = yBufRef.current;
      if (buf.length) {
        let best = buf[0];
        for (const f of buf) if (f.size > best.size) best = f;
        yBufRef.current = buf.filter((f) => f !== best);
        // C: 斜めチェックの番が来ていたら、選ばれなかった写真を1枚回す(案内の写真は取らないので遅れない)
        const sl = ySlantRef.current;
        const nv = yNavRef.current;
        if (nv && nv.navMode === NAV_SHELF && !sl.busy && !yQRef.current.active && Date.now() - sl.last >= Y_SLANT_EVERY_MS && yBufRef.current.length) {
          const other = yBufRef.current[yBufRef.current.length - 1];
          yBufRef.current = yBufRef.current.filter((f) => f !== other);
          ySlant(other);
        }
        return { ...best, n: buf.length, sizes: buf.map((f) => f.size) };
      }
      if (Date.now() - t0 > 1500 || !yNavRef.current) return null;
      await new Promise((r) => setTimeout(r, 30));
    }
  };

  // C: 斜めチェック。2回続けて同じ向きならアプリが決まった言い方で言う
  // 12/9 夜 レオ: AI に棚板の間隔を測らせる方法(下のコメント)はほぼ当たらなかった(4〜38%)。
  //   AI を使わず、スマホの中で棚板の線の寄り合い方を測る(thesis/slantLines.js)。12/9 の写真で 98%、通信なし・約0.1秒
  // 旧(12/9 dc743e5): 棚板2枚の間の高さを左右で測らせ、比で決める。Z と同じ測り方
  const ySlant = async (frame) => {
    const sl = ySlantRef.current;
    sl.busy = true;
    sl.last = Date.now();
    const tSec = ((Date.now() - startTimeRef.current) / 1000).toFixed(1);
    let ctx = null;
    let ref = null;
    let ctx2 = null;
    let ref2 = null;
    try {
      ctx = ImageManipulator.manipulate(frame.uri);
      if (frame.w > 800) ctx = ctx.resize({ width: 800 });
      ref = await ctx.renderAsync();
      // 旧(12/9 dc743e5): const img = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.8, base64: true });
      const img = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });
      try { new File(frame.uri).delete(); } catch (_) {}
      // 計算は 320px に縮めた写真で(JS で画素をほどくので小さくする。縮めるのはネイティブ側)
      ctx2 = ImageManipulator.manipulate(img.uri).resize({ width: SLANT_WIDTH });
      ref2 = await ctx2.renderAsync();
      const small = await ref2.saveAsync({ format: SaveFormat.JPEG, compress: 0.9, base64: true });
      try { new File(small.uri).delete(); } catch (_) {}
      await new Promise((res) => setTimeout(res, 0));
      const s = slantFromJpegBase64(small.base64);
      // 旧(12/9 dc743e5): AI に聞いていた部分
      // const prompt = `これはスーパーの棚を、買い物カートに付けた iPhone の背面カメラで撮った写真です。
      // gap_left, gap_right: ${SLANT_QUESTION}
      //
      // JSON だけで答えてください:
      // {"gap_left":0.3,"gap_right":0.3}`;
      // const m = LOCATOR_MODELS.find((x) => x.id === locatorModel) || LOCATOR_MODELS[0];
      // const key = locKeysRef.current[m.keyProvider];
      // if (!key) throw new Error(`${m.keyProvider} のキーがない`);
      // const r = m.keyProvider === "openai"
      //   ? await askOpenAI(key, prompt, img.base64, m.id, m.effort)
      //   : await askGemini(key, m.id, m.thinkingLevel, prompt, img.base64);
      if (framesDirRef.current && img?.uri) {
        try { new File(img.uri).move(new File(framesDirRef.current, `t${tSec.padStart(6, "0")}s.jpg`)); } catch (_) {
          try { new File(img.uri).delete(); } catch (__) {}
        }
      } else {
        try { new File(img.uri).delete(); } catch (_) {}
      }
      // 旧(12/9 dc743e5):
      // if (!r.ok) throw new Error(r.error);
      // const j = r.json || {};
      // const s = slantFromGaps(j.gap_left, j.gap_right);
      // addLog("y_slant", `t=${tSec} ${r.ms}ms gaps=${JSON.stringify([j.gap_left ?? null, j.gap_right ?? null])} ratio=${s.ratio ? s.ratio.toFixed(2) : "-"} side=${s.side || "-"}`);
      addLog("y_slant", `t=${tSec} ${s.ms}ms k=${s.k === null ? "-" : s.k.toFixed(3)} th=${SLANT_K} lines=${s.nLines} spread=${s.spread.toFixed(2)} roll=${s.roll.toFixed(1)} sharp=${s.sharp} side=${s.side}`);
      const side = s.side === "LEFT" || s.side === "RIGHT" ? s.side : "";
      const now = Date.now();
      const nv = yNavRef.current;
      if (side && side === sl.prevSide && now - sl.lastSaidAt > SLANT_EVENT_COOLDOWN_MS
          && nv && nv.navMode === NAV_SHELF && !readyWaitRef.current && !yQRef.current.active) {
        sl.lastSaidAt = now;
        // 12/9 研究室 レオ: どっちに直せばいいかを言う。A列はスマホが右向きで写真の左=カートの前、B列は左向きで写真の右=カートの前
        // 旧(12/9 16e2510): ySpeak(Y_SLANT_TEXT);
        const row = (SHELF_LAYOUT[nv.lastSeenShelf] || {}).side;
        const frontNear = row === "A" ? side === "LEFT" : row === "B" ? side === "RIGHT" : null;
        // 旧(12/9 fb425d0): 「棚から離して/棚のほうへ」。レオ「棚の方じゃ分からない。右左の方がいい」→ カートの前を向ける左右で言う
        // const text = frontNear === null ? Y_SLANT_TEXT
        //   : frontNear ? "カートの前が棚に寄っています。カートの前を、少し棚から離してください"
        //   : "カートの後ろが棚に寄っています。カートの前を、少し棚のほうへ向けてください";
        // A列は棚が右: 前が寄っていたら前を左へ、後ろが寄っていたら前を右へ。B列は棚が左なので逆
        const turn = frontNear === null ? null : (row === "A") === frontNear ? "左" : "右";
        const text = turn === null ? Y_SLANT_TEXT : `カートが斜めです。カートの前を、少し${turn}に向けてください`;
        addLog("y", `斜め(写真の${side === "RIGHT" ? "右" : "左"}が近い。${row || "?"}列)を2回続けて見た → 知らせる`);
        ySpeak(text);
      }
      sl.prevSide = side;
    } catch (e) {
      addLog("y_slant", `t=${tSec} 失敗 ${e?.message}`);
      try { new File(frame.uri).delete(); } catch (_) {}
    } finally {
      try { ctx?.release(); } catch (_) {}
      try { ref?.release(); } catch (_) {}
      try { ctx2?.release(); } catch (_) {}
      try { ref2?.release(); } catch (_) {}
      sl.busy = false;
    }
  };

  // B: 案内の途中で利用者が話しかけた。アプリの声と振動を止め、そのときの写真と今の案内を添えて Live に答えさせる
  const Y_Q_IGNORE = ["はい", "うん", "ええ", "えー", "あー", "あの", "えっと", "おー", "ん"];
  const yIsQuestion = (text) => {
    const t = String(text || "").replace(/[\s、。,.!?！？「」]/g, "");
    return t.length >= 2 && !Y_Q_IGNORE.includes(t);
  };
  const yAskLive = async (text) => {
    const s = sessionRef.current;
    const n = yNavRef.current;
    if (!s || !n || yQRef.current.active) return;
    yQRef.current = { active: true, t0: Date.now(), doneAt: 0 };
    try { Speech.stop(); } catch (_) {}
    ttsCountRef.current = 0;
    ttsBusyRef.current = false;
    ySetVib("STOP", null);
    const rq = yReqRef.current;
    rq.id += 1;
    rq.busy = false;
    rq.latest = null;
    addLog("y", `案内の途中で話しかけられた → 案内を止めて Live が答える: ${text}`);
    let withPhoto = false;
    const pick = await yPickFrame();
    if (pick) {
      let ctx = null;
      let ref = null;
      try {
        ctx = ImageManipulator.manipulate(pick.uri);
        if (pick.w > 800) ctx = ctx.resize({ width: 800 });
        ref = await ctx.renderAsync();
        const img = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.8, base64: true });
        withPhoto = !!s.sendFrame(img.base64);
        if (withPhoto) setFramesSent((k) => k + 1);
        const tSec = ((Date.now() - startTimeRef.current) / 1000).toFixed(1);
        try { new File(img.uri).move(new File(framesDirRef.current, `t${tSec.padStart(6, "0")}q.jpg`)); } catch (_) {
          try { new File(img.uri).delete(); } catch (__) {}
        }
      } catch (e) {
        addLog("error", `質問の写真: ${e?.message}`);
      } finally {
        try { new File(pick.uri).delete(); } catch (_) {}
        try { ctx?.release(); } catch (_) {}
        try { ref?.release(); } catch (_) {}
      }
    }
    if (!sessionRef.current || !yQRef.current.active) return;
    sendEvent(yQuestionText(yLastSaidRef.current, n.t, withPhoto), "auto");
  };
  // const Y_Q_TIMEOUT_MS = 20000;  旧(12/9 未明 819bfe8)
  const Y_Q_TIMEOUT_MS = 25000; // 12/9 研究室: 長押しは写真と「どうぞ」のぶん長くなるので少し延ばす

  // 1枚撮って送る(中間審査 gpt_worker)。返事は yReqRef.latest に置く。古い番号の返事は捨てる
  const ySend = async (spec) => {
    const rq = yReqRef.current;
    const n = yNavRef.current;
    if (!n) return;
    rq.busy = true;
    rq.id += 1;
    const myId = rq.id;
    rq.started = Date.now();
    rq.lastReq = Date.now();
    const tSec = ((Date.now() - startTimeRef.current) / 1000).toFixed(1);
    let ctx = null;
    let ref = null;
    let img = null;
    try {
      // 旧(12/8 夜): const photo = await grabPhoto();  答えが来てから撮っていた(1回 0.3〜0.5秒遅れる)
      const pick = await yPickFrame();
      if (!pick) throw new Error("写真が撮れない");
      const photo = { uri: pick.uri, width: pick.w, height: pick.h };
      const pickInfo = `age=${Date.now() - pick.t}ms of${pick.n} size=${Math.round(pick.size / 1000)}k[${pick.sizes.map((x) => Math.round(x / 1000)).join(",")}]`;
      ctx = ImageManipulator.manipulate(photo.uri);
      const W = photo.width;
      const H = photo.height;
      if (spec.crop === "center_w") {
        const cw = Math.round(W * MODE1_CENTER_RATIO);
        ctx = ctx.crop({ originX: Math.round((W - cw) / 2), originY: 0, width: cw, height: H });
      } else if (spec.crop === "center_wh") {
        const cw = Math.round(W * CHECK_CENTER);
        const ch = Math.round(H * CHECK_CENTER);
        ctx = ctx.crop({ originX: Math.round((W - cw) / 2), originY: Math.round((H - ch) / 2), width: cw, height: ch });
      }
      // 中間審査: 横が800を超えたら800に縮める
      const cropW = spec.crop === "full" ? W : Math.round(W * (spec.crop === "center_w" ? MODE1_CENTER_RATIO : CHECK_CENTER));
      if (cropW > 800) ctx = ctx.resize({ width: 800 });
      ref = await ctx.renderAsync();
      img = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.8, base64: true });
      try { new File(photo.uri).delete(); } catch (_) {}
      // 撮った写真は Live にも回す(Live の1秒1枚の代わり。1秒より詰めては送らない)
      if (!yAppOnlyRef.current && spec.crop === "full" && Date.now() - lastLiveFrameAtRef.current >= FRAME_INTERVAL_MS && sessionRef.current?.sendFrame(img.base64)) {
        lastLiveFrameAtRef.current = Date.now();
        setFramesSent((k) => k + 1);
      }
      const tgt = n.t;
      const sys = buildYPrompt(tgt.name, spec.vertical);
      const m = LOCATOR_MODELS.find((x) => x.id === locatorModel) || LOCATOR_MODELS[0];
      const key = locKeysRef.current[m.keyProvider];
      if (!key) throw new Error(`${m.keyProvider} のキーがない`);
      const r = m.keyProvider === "openai"
        ? await askOpenAI(key, sys, img.base64, m.id, m.effort, shelfContextText())
        : await askGemini(key, m.id, m.thinkingLevel, `${sys}\n\n${shelfContextText()}`, img.base64);
      const latency = Date.now() - rq.started;
      if (myId !== yReqRef.current.id) {
        addLog("y_req", `t=${tSec} 古い答えを捨てる(${(latency / 1000).toFixed(1)}秒)`);
      } else if (!r.ok) {
        addLog("y_req", `t=${tSec} ${latency}ms 失敗 ${r.error}`);
        rq.latest = { error: true, startedAt: rq.started };
        rq.busy = false;
      } else {
        const data = r.json || {};
        const nm = data.name === null || data.name === undefined ? "" : String(data.name).trim();
        let lm = { landmark: null, score: 0, method: null };
        if (!data.found && nm && !["不明", "null", "None"].includes(nm)) lm = await resolveLandmark(nm);
        const latency2 = Date.now() - rq.started;
        addLog("y_req", `t=${tSec} ${r.ms}ms ${spec.crop} ${pickInfo} ${JSON.stringify(data)}${lm.landmark ? ` => ${lm.method}:${lm.landmark.name}` : ""}`);
        if (myId === yReqRef.current.id) {
          rq.latest = { data, landmark: lm.landmark, score: lm.score, method: lm.method, latency: latency2, startedAt: rq.started };
          rq.busy = false;
        }
      }
      // 送った写真は frames に残す(t<秒>y.jpg。Live に送った写真と区別)
      if (framesDirRef.current && img?.uri) {
        try { new File(img.uri).move(new File(framesDirRef.current, `t${tSec.padStart(6, "0")}y.jpg`)); } catch (_) {
          try { new File(img.uri).delete(); } catch (__) {}
        }
      }
    } catch (e) {
      addLog("y_req", `t=${tSec} 失敗 ${e?.message}`);
      if (myId === yReqRef.current.id) {
        rq.latest = { error: true, startedAt: rq.started };
        rq.busy = false;
      }
    } finally {
      try { ctx?.release(); } catch (_) {}
      try { ref?.release(); } catch (_) {}
    }
  };

  // 中間審査 trigger_confirm_iphone: 質問を読み上げ、Live の聞き取り(利用者の言葉)で「はい」を待つ
  // 旧(12/9 未明 819bfe8): Live の文字起こしで「はい」を聞いていた
  // const yAsk = (q) => {
  //   const rw = readyWaitRef.current;
  //   if (rw) rw.answer = null;
  //   yListenRef.current = !!sessionRef.current?.setAutoRespond; // ChatGPT だけ(返事を作らない設定にできる)
  //   ySpeak(q);
  // };
  // 12/9 研究室 レオ「前のやり方がいい」: 言い終わってから iPhone の音声認識で聞く(中間審査と同じ)。聞けなければ answer は ""
  const yAsk = async (q) => {
    const rw = readyWaitRef.current;
    if (!rw) return;
    rw.answer = null;
    rw.listening = true;
    await ySpeak(q);
    const ans = await yListenIOS(["はい"]);
    if (readyWaitRef.current !== rw) return;
    addLog("user", `(はい待ち・iPhone の聞き取り) ${ans}`);
    pushLine(`あなた: ${ans}`);
    rw.listening = false;
    rw.answer = ans;
  };

  // 12/9 研究室: Live のマイクを始める / 止める(Y は長押しの質問と到着のあとだけ)
  const yMicOn = async () => {
    if (micOnRef.current || !micStartRef.current) return true;
    try {
      await micStartRef.current();
      addLog("y", "Live のマイクを始めた");
      return true;
    } catch (e) {
      micOnRef.current = false;
      addLog("error", `マイク: ${e?.message}`);
      return false;
    }
  };
  const yMicOff = async () => {
    if (!micOnRef.current || !audioRef.current) return;
    micOnRef.current = false;
    try { await audioRef.current.stop(); } catch (_) {}
    // App.js restoreSpeechAudioCategory と同じ: アプリの読み上げをイヤホン(メディア音量)に戻す
    try { ExpoSpeechRecognitionModule.setCategoryIOS({ category: "playback", categoryOptions: [], mode: "default" }); } catch (_) {}
    addLog("y", "Live のマイクを止めた(案内に戻る)");
  };

  // 12/9 研究室 レオ: 案内の途中の質問は、画面の長押しのときだけ(声で止めると雑音・独り言でも止まっていた)
  // 長押し → 案内の声・振動・写真の問い合わせを止める → 振動で知らせ「どうぞ」→ 写真と知らせを会話に足し(返事はさせない)、
  // マイクを開けて Live が答えるのを待つ → 答えが鳴り終わったら(何も言わなければ8秒で)案内に戻る(yTick)
  const Y_Q_NO_SPEECH_MS = 8000;
  const yLongPress = async () => {
    const s = sessionRef.current;
    const n = yNavRef.current;
    if (!isThesis || stage !== "Y" || !s || !n || !yAppOnlyRef.current || readyWaitRef.current || yQRef.current.active) return;
    if (!s.setAutoRespond) {
      addLog("y", "長押し: Gemini では使えない(ChatGPT だけ)");
      return;
    }
    // 12/9 研究室 レオ「押しているあいだは Live、話したら案内に戻る」: holding=押している、released=指を離した、asked=Live に答えさせた
    yQRef.current = { active: true, t0: Date.now(), doneAt: 0, heardAt: 0, holding: true, speechAt: 0, released: false, releasedAt: 0, asked: false };
    try { Speech.stop(); } catch (_) {}
    ttsCountRef.current = 0;
    ttsBusyRef.current = false;
    ySetVib("STOP", null);
    const rq = yReqRef.current;
    rq.id += 1;
    rq.busy = false;
    rq.latest = null;
    addLog("y", "長押し → 案内を止めて Live に質問");
    // 旧(12/9 442839b): Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)  ここで1回だけ
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    let withPhoto = false;
    const pick = await yPickFrame();
    if (pick) {
      let ctx = null;
      let ref = null;
      try {
        ctx = ImageManipulator.manipulate(pick.uri);
        if (pick.w > 800) ctx = ctx.resize({ width: 800 });
        ref = await ctx.renderAsync();
        const img = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.8, base64: true });
        withPhoto = !!s.sendFrame(img.base64);
        if (withPhoto) setFramesSent((k) => k + 1);
        const tSec = ((Date.now() - startTimeRef.current) / 1000).toFixed(1);
        try { new File(img.uri).move(new File(framesDirRef.current, `t${tSec.padStart(6, "0")}q.jpg`)); } catch (_) {
          try { new File(img.uri).delete(); } catch (__) {}
        }
      } catch (e) {
        addLog("error", `質問の写真: ${e?.message}`);
      } finally {
        try { new File(pick.uri).delete(); } catch (_) {}
        try { ctx?.release(); } catch (_) {}
        try { ref?.release(); } catch (_) {}
      }
    }
    if (!sessionRef.current || !yQRef.current.active) return;
    s.sendContext?.(yLongPressContext(yLastSaidRef.current, n.t, withPhoto));
    // 旧(12/9 442839b): 「どうぞ」と言い、自動の返事ありにしてマイクを開けていた(話し終わりの判定で、言い切る前に終わった扱いになった)
    // await ySpeak("どうぞ");
    // s.setAutoRespond(true);
    // 12/9 研究室: 押しているあいだは返事を作らずに聞くだけ。指を離したら答えさせる(yPressOut)
    await yMicOn();
    const q = yQRef.current;
    if (!sessionRef.current || !q.active) return;
    q.listenAt = Date.now();
    if (q.holding) {
      // マイクの準備ができた合図(2回目の振動)。ここから話してよい
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      addLog("y", "長押し: マイクの準備ができた(話してよい)");
    } else {
      yReleaseQ(q); // 準備の前に指を離していた
    }
  };
  // 指を離したとき(長押しの質問中だけ意味がある)
  const yPressOut = () => {
    const q = yQRef.current;
    if (!q.active || !q.holding) return;
    q.holding = false;
    if (q.listenAt) yReleaseQ(q);
  };
  // 離してから0.8秒待って(話し終わりの区切りが付くのを待つ)、話していれば Live に答えさせる。話していなければすぐ案内に戻る(yTick)
  const yReleaseQ = (q) => {
    q.releasedAt = Date.now();
    addLog("y", `長押しを離した(押していた時間 ${((q.releasedAt - q.t0) / 1000).toFixed(1)}秒、声 ${q.speechAt || q.heardAt ? "あり" : "なし"})`);
    setTimeout(() => {
      if (yQRef.current !== q || !sessionRef.current) return;
      if (q.speechAt || q.heardAt) {
        q.asked = true;
        sessionRef.current.requestResponse?.();
        addLog("y", "Live に答えさせた");
      }
      q.released = true;
    }, 800);
  };

  // iPhone 側の振動(中間審査 App.js の vibrate の受け方と同じ)
  const yHaptic = (dir, pwm, gap) => {
    if (["UP", "DOWN", "LEFT", "RIGHT"].includes(dir) && gap !== null) {
      ySetVib(dir, gap);
    } else if (dir === "GOAL") {
      ySetVib("STOP", null);
      if (onVibrate) onVibrate("GOAL");
    } else if (dir === "STOP" || !pwm) {
      ySetVib("STOP", null);
    } else {
      ySetVib("STOP", null);
      if (onVibrate) onVibrate(dir);
    }
  };

  // 到着したら: アプリの案内・振動・撮影を止め、Live にマイク・映像を送り始め、手元からを任せる(「到着しました」を言い終えてから)
  const yHandToLive = (t) => {
    if (yTickRef.current) clearInterval(yTickRef.current);
    yTickRef.current = null;
    yNavRef.current = null;
    yRef.current = { phase: "live" };
    ySetVib("STOP", null);
    const t0 = Date.now();
    const go = async () => {
      if (!sessionRef.current) return;
      if (ttsCountRef.current > 0 && Date.now() - t0 < 5000) {
        setTimeout(go, 100);
        return;
      }
      // 12/9 研究室 レオ「到着しました の前に Live が入ってきた」: 言い終わってから少し待って、マイクを始めてから Live に渡す
      await new Promise((r) => setTimeout(r, 300));
      if (!sessionRef.current) return;
      yAppOnlyRef.current = false;
      yListenRef.current = false;
      await yMicOn();
      if (!sessionRef.current) return;
      sessionRef.current.setAutoRespond?.(true);
      addLog("y", `到着しました を言い終えた → Live に渡す(${Date.now() - t0}ms)`);
      sendEvent(yArrivedText(t), "auto");
    };
    go();
  };

  const yTick = () => {
    const n = yNavRef.current;
    if (!n || !sessionRef.current) return;
    const now = Date.now();
    const rq = yReqRef.current;
    const act = yActRef.current;
    const snd = ySndRef.current;
    // B: Live が答えているあいだは案内を止める。答え終わって声が鳴り終わったら(または20秒で)案内に戻る
    const q = yQRef.current;
    if (q.active) {
      const playEnd = audioRef.current?.playingUntil?.() || 0;
      const answered = q.doneAt && now > Math.max(q.doneAt, playEnd) + 500;
      // 旧(12/9 未明 819bfe8): if (!answered && now - q.t0 <= Y_Q_TIMEOUT_MS) return;
      // 12/9 研究室(長押し): 「どうぞ」のあと何も言わなければ8秒で戻る
      // 旧(12/9 442839b): const noSpeech = q.listenAt && !q.heardAt && now - q.listenAt > Y_Q_NO_SPEECH_MS;
      // 12/9 研究室(押しているあいだだけ聞く): 離して何も言っていなければすぐ戻る。押しっぱなしは60秒、離してからは25秒で打ち切り
      const noSpeech = q.released && !q.asked;
      const timedOut = q.releasedAt ? now - q.releasedAt > Y_Q_TIMEOUT_MS : now - q.t0 > 60000;
      if (!q.closing) {
        if (!answered && !noSpeech && !timedOut) return;
        // マイクを止め終わってから案内に戻る(止めている途中にアプリが話すと、声が切れるおそれ)
        q.closing = true;
        q.why = answered ? `Live が答え終わった(${((now - q.t0) / 1000).toFixed(1)}秒)` : noSpeech ? "長押しのあと何も言わなかった" : "Live の答えが終わらない";
        sessionRef.current?.setAutoRespond?.(false);
        yMicOff().finally(() => { q.closed = true; });
        return;
      }
      if (!q.closed) return;
      yQRef.current = { active: false };
      n.shiftTime(now - q.t0);
      // 旧(12/9 未明 819bfe8): addLog("y", answered ? `Live が答え終わった(…秒) → 案内に戻る` : "Live の答えが終わらない → 案内に戻る");
      addLog("y", `${q.why} → 案内に戻る`);
      snd.lastSpeak = null;
      snd.lastDir = null;
      snd.lastGap = null;
      rq.id += 1;
      rq.busy = false;
      rq.latest = null;
      rq.lastReq = 0;
    }
    if (rq.busy && now - rq.started > STALE_MS) {
      rq.id += 1;
      rq.busy = false;
      addLog("y_log", `返事が${STALE_MS / 1000}秒を超えたので、新しい画像を送り直す`);
    }
    if (rq.latest && now - rq.latest.startedAt > STALE_MS) {
      rq.latest = null;
      addLog("y_log", "古い答えを捨てる");
    }
    if (rq.latest && rq.latest.error) {
      rq.latest = null;
      rq.errUntil = now + ERROR_PAUSE_MS;
      addLog("y_log", "通信エラー。この答えは使わない");
    }
    if (now < rq.errUntil) rq.lastReq = now;

    const rw = readyWaitRef.current;
    if (rw) {
      // モード2を始める前の「はい」待ち。待っているあいだは案内しない
      const ans = rw.answer;
      // Gemini は「はい」を聞くと返事をしてしまうので聞かない。中間審査の前の版と同じく5秒で始める
      const timedOut = now - rw.t0 > (yListenRef.current ? READY_ASK_TIMEOUT_MS : 5000);
      // 12/9 未明: Live 本体に聞き直しているあいだは待つ(長くても3秒)
      // 12/9 研究室: iPhone の音声認識で聞いているあいだも待つ
      if (rw.judging || rw.listening) {
        // 何もしない
      } else if (ans !== null || timedOut) {
        const yes = !!ans && READY_WORDS.some((w) => ans.includes(w));
        if (yes || rw.asked >= 2) {
          addLog("y", `モード2開始の確認: 答え=${JSON.stringify(ans)} ${yes ? "(はい)" : "(聞き取れず。そのまま始める)"} 待った時間 ${((now - rw.tFirst) / 1000).toFixed(1)}秒`);
          readyWaitRef.current = null;
          yListenRef.current = false;
          rq.lastReq = 0;
          rq.latest = null;
        } else {
          rw.asked += 1;
          rw.t0 = now;
          addLog("y", `モード2開始の確認: 答え=${JSON.stringify(ans)} => もう一度聞く`);
          yAsk(READY_REASK_TEXT);
        }
      }
    } else {
      const spec = n.sendSpec(now);
      if (spec && !rq.busy && now - rq.lastReq > spec.waitMs) ySend(spec);
      const prevMode = n.navMode;
      const res = rq.latest;
      rq.latest = null;
      const out = n.step(now, res);
      if (out.dropInflight) {
        rq.id += 1;
        rq.busy = false;
      }
      if (prevMode === NAV_SHELF && n.navMode === NAV_PICK) {
        const q = out.speak ? `${out.speak}。向けたら、はいと言ってください` : "スマホを棚に向けたら、はいと言ってください";
        readyWaitRef.current = { t0: now, tFirst: now, asked: 1, answer: null };
        addLog("y", `モード2開始の確認を送った: ${q}`);
        yAsk(q);
        out.speak = null;
        snd.lastSpeak = null;
      }
      if (out.log) {
        const k = out.log.replace(/\(\d+(\.\d+)?s\)/g, "");
        if (res || k !== yLogKeyRef.current) addLog("y_log", out.log);
        yLogKeyRef.current = k;
      }
      if (out.forceSpeak) snd.lastSpeak = null;
      if (out.vib !== null) {
        act.vib = out.vib;
        act.pwm = out.pwm ?? 0;
        act.level = out.level;
        act.speak = out.speak;
      }
    }

    // 振動と読み上げ(中間審査 main と同じ: 向きが変わったとき、または一定の間隔で送る。読み上げは言い方か向きが変わったとき)
    const curDir = act.vib || "STOP";
    const ratio = Math.max(0, Math.min((act.pwm || 0) / 1000, 1));
    const interval = curDir === "GOAL" ? 1000 : 500 + ratio * 1000;
    const dirChanged = curDir !== snd.lastDir;
    const gap = ["UP", "DOWN", "LEFT", "RIGHT"].includes(curDir) ? (LEVEL_TO_GAP_MS[act.level] ?? null) : null;
    const gapChanged = gap !== snd.lastGap;
    const speakChanged = act.speak !== snd.lastSpeak;
    if (dirChanged || gapChanged || now - snd.lastSend > interval) {
      if (n.navMode !== NAV_SHELF) yHaptic(curDir, act.pwm || 0, gap);
      if ((dirChanged || speakChanged) && act.speak && speakAllowed(act.speak, snd.goalSpoken, n.checkText)) {
        if (act.speak === GOAL_TEXT) {
          snd.goalSpoken = true;
          // 旧(12/8 夜): n.checkFrom = now + CHECK_DELAY_MS;  3秒後からアプリが最終確認をしていた
          // 12/8 深夜 レオ: 「到着しました」が1回流れたらアプリの声は切って Live に切り替える(二重音声をなくす)
          addLog("y", "到着しました → Live に切り替える");
          // 12/9 研究室: 順番待ちのアプリの声を捨ててから「到着しました」だけ言う(言い終わるのを yHandToLive が待つ)
          try { Speech.stop(); } catch (_) {}
          ttsCountRef.current = 0;
          ttsBusyRef.current = false;
          ySpeak(act.speak);
          snd.lastSpeak = act.speak;
          yHandToLive(n.t);
          return;
        }
        ySpeak(act.speak);
        snd.lastSpeak = act.speak;
      }
      snd.lastDir = curDir;
      snd.lastGap = gap;
      snd.lastSend = now;
    }
  };

  const onSaveKey = async () => {
    if (!keyInput.trim()) return;
    await saveApiKey(provider, keyInput);
    setApiKey(keyInput.trim());
    setKeyInput("");
  };

  const onDeleteKey = async () => {
    await deleteApiKey(provider);
    setApiKey(null);
  };

  const captureFrame = async () => {
    // Y: 到着まではアプリだけ。Live に映像を送らず、カメラは案内の写真に使う
    if (yAppOnlyRef.current) return;
    // 開始直後はカメラの準備ができておらず撮れない(12/8 深夜 5回エラー)
    if (!cameraReadyRef.current && Date.now() - startTimeRef.current < 4000) return;
    const session = sessionRef.current;
    if (!cameraRef.current || !session || !session.ready || capturingRef.current) return;
    if (!photoWhileTalking && (audioRef.current?.playingUntil?.() || 0) > Date.now()) return;
    capturingRef.current = true;
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.7, shutterSound: false });
      const ctx = ImageManipulator.manipulate(photo.uri).resize({ width: FRAME_WIDTH });
      const ref = await ctx.renderAsync();
      const img = await ref.saveAsync({ format: SaveFormat.JPEG, compress: FRAME_JPEG_QUALITY, base64: true });
      // Y: 案内の写真を Live にも回しているので、1秒以内に送っていれば送らない
      if (!yAppOnlyRef.current && img.base64 && Date.now() - lastLiveFrameAtRef.current >= FRAME_INTERVAL_MS - 100 && session.sendFrame(img.base64)) {
        lastLiveFrameAtRef.current = Date.now();
        setFramesSent((n) => n + 1);
      }
      // 修論本審査版 Z: 数枚に1枚を位置推定にも回す
      // 旧(〜12/8 夜): Y もここで位置推定していた。今の Y は yTick が自分で撮って送る(返ってきたらすぐ次)
      if (isThesis && stage === "Z" && autoLocate && img.base64) {
        frameCountRef.current += 1;
        if (frameCountRef.current % LOCATE_EVERY_N_FRAMES === 0) {
          runLocate(img.base64, ((Date.now() - startTimeRef.current) / 1000).toFixed(1));
        }
      }
      ctx.release();
      ref.release();
      try { new File(photo.uri).delete(); } catch (_) {}
      // 旧(12/8 まで): 送った写真もすぐ消していた。今は会話のログと秒数で紐付けて残し、停止したら PC に送る
      // ファイル名は開始からの秒数(例 t0012.3.jpg)。log.tsv の time_s と同じ数え方
      let kept = false;
      if (framesDirRef.current) {
        const t = ((Date.now() - startTimeRef.current) / 1000).toFixed(1).padStart(6, "0");
        try {
          new File(img.uri).move(new File(framesDirRef.current, `t${t}.jpg`));
          kept = true;
        } catch (_) {}
      }
      if (!kept) {
        try { new File(img.uri).delete(); } catch (_) {}
      }
    } catch (e) {
      addLog("error", `カメラ: ${e?.message}`);
    } finally {
      capturingRef.current = false;
    }
  };

  const start = async () => {
    if (!apiKey || startingRef.current || sessionRef.current) return;
    startingRef.current = true;
    try {
      await startInner();
    } finally {
      startingRef.current = false;
    }
  };

  const startInner = async () => {
    if (!camPerm?.granted) {
      const r = await requestCamPerm();
      if (!r.granted) {
        setStatus("カメラの許可がない");
        return;
      }
    }
    logRef.current = [];
    setLines([]);
    setFramesSent(0);
    setReconnects(0);
    setTokens(0);
    geminiLineRef.current = "";
    userLineRef.current = "";
    startTimeRef.current = Date.now();
    const sid = subjectId.trim() || "noid";
    // 旧(12/8 まで): ログは Documents/live_<ID>_<日時>.tsv に1つだけ置いていた
    const runName = `${isThesis ? `thesis${stage}` : "live"}_${sid}_${stamp(new Date())}`;
    if (isThesis) {
      yRef.current = { phase: "select" };
      yNavRef.current = null;
      readyWaitRef.current = null;
      lastLiveFrameAtRef.current = 0;
      yAppOnlyRef.current = false;
      yListenRef.current = false;
      setTarget(null);
      targetRef.current = null;
      setLocInfo("");
      frameCountRef.current = 0;
      locStateRef.current = {};
      locKeysRef.current = { openai: await loadApiKey("openai"), gemini: await loadApiKey("gemini") };
    }
    try {
      const dir = createRunDir(runName);
      const frames = new Directory(dir, "frames");
      frames.create();
      runDirRef.current = dir;
      framesDirRef.current = frames;
      logFileRef.current = new File(dir, "log.tsv");
      logFileRef.current.create({ overwrite: true });
      setLogFileName(`${runName}(停止したら PC に送る)`);
    } catch (e) {
      runDirRef.current = null;
      framesDirRef.current = null;
      logFileRef.current = null;
      setLogFileName("(保存できない)");
    }
    const P = PROVIDERS[provider];
    addLog("start", `app=${(process.env.EXPO_PUBLIC_GIT_SHA || "local").slice(0, 7)} subject=${sid} provider=${P.label} model=${P.model} instruction=${useInstruction} vibrate=${useVibrate} proactiveVideo=${proactiveOn} echoCancel=${echoCancel} gain=auto photoWhileTalking=${photoWhileTalking}${provider === "gemini" ? ` thinking=${(isThesis && stage === "X" && thinkingLevel) || "off"}` : ""}${provider === "openai" ? ` noise=${OPENAI_NOISE_REDUCTION}` : ""}${isThesis ? ` variant=thesis stage=${stage} autoLocate=${USES_LOCATOR(stage) && autoLocate} locator=${locatorModel}` : ""}`);

    // 旧(〜12/9): const audio = new LiveAudio();
    const audio = new LiveAudio({ echoCancel });
    audioRef.current = audio;
    audio.onRoute = (m) => addLog("log", m);

    const SessionClass = provider === "openai" ? OpenAISession : LiveSession;
    const session = new SessionClass(
      apiKey,
      {
        onStatus: (s) => {
          setStatus(s);
          addLog("status", s);
        },
        onAudio: (b64) => audio.play(b64),
        onInterrupted: () => {
          // 12/9 研究室: 長押しのあいだに話し始めた(話し声の判定)
          if (yQRef.current.active && !yQRef.current.speechAt) yQRef.current.speechAt = Date.now();
          audio.clearPlayback();
          addLog("interrupted", "");
        },
        onTranscript: (who, text) => {
          if (who === "model") geminiLineRef.current += text;
          else if (who === "user") userLineRef.current += text;
          else if (who === "turnComplete") {
            if (userLineRef.current) {
              pushLine(`あなた: ${userLineRef.current}`);
              addLog("user", userLineRef.current);
              // Y: 「はい」待ちのあいだの利用者の言葉(中間審査の聞き取りの代わり)
              if (readyWaitRef.current && readyWaitRef.current.answer === null) readyWaitRef.current.answer = userLineRef.current;
            }
            if (geminiLineRef.current) {
              pushLine(`${P.label}: ${geminiLineRef.current}`);
              addLog("model", geminiLineRef.current);
            }
            // 12/22: 声の大きさと出力先を1回ごとに残す(途中から小さくなる原因を見分ける)
            const vs = audio.voiceStatsText();
            if (vs) addLog("voice", vs);
            audio.refreshRoute();
            geminiLineRef.current = "";
            userLineRef.current = "";
            // B: Live の答えが終わった(声はこのあともしばらく鳴るので、yTick が鳴り終わりを待つ)
            // 旧(12/9 442839b): if (yQRef.current.active && !yQRef.current.doneAt) yQRef.current.doneAt = Date.now();
            // 12/9 研究室: 指を離して答えさせたあとの返事だけを数える(前の返事の終わりで、すぐ案内に戻っていた)
            if (yQRef.current.active && yQRef.current.asked && !yQRef.current.doneAt) yQRef.current.doneAt = Date.now();
          }
        },
        onUserFinal: (text, itemId) => {
          const rw0 = readyWaitRef.current;
          if (rw0 && rw0.answer === null && yListenRef.current && !rw0.judging) {
            // 旧(12/8 深夜): readyWaitRef.current.answer = text;  文字起こしの字だけで決めていた
            // 12/9 未明 レオ(案3): 文字起こしに「はい」などがあればすぐ進む。なければ Live 本体に聞き直させる(0.5〜1秒遅れてよい)
            if (READY_WORDS.some((w) => text.includes(w)) || !session.judgeUtterance) {
              rw0.answer = text;
              addLog("user", `(はい待ち) ${text}`);
              return;
            }
            rw0.judging = true;
            const tj = Date.now();
            addLog("user", `(はい待ち) ${text} → 文字起こしに「はい」がないので Live 本体に聞き直す`);
            session.judgeUtterance(itemId, READY_JUDGE_INSTRUCTIONS).then((ans) => {
              const rw = readyWaitRef.current;
              if (rw !== rw0) return;
              rw.judging = false;
              const yes = !!ans && /YES/i.test(ans) && !/NO/i.test(ans.replace(/YES/gi, ""));
              addLog("y", `はいの聞き直し: ${JSON.stringify(ans)} ${Date.now() - tj}ms → ${yes ? "はい" : ans === null ? "答えなし(文字起こしのまま)" : "はいではない"}`);
              rw.answer = yes ? `はい(Live の聞き直し: ${text})` : text;
            });
            return;
          }
          // B: 案内の途中の話しかけ
          // 旧(12/9 未明 819bfe8): 声だけで止めていた(雑音・独り言でも止まった)。12/9 研究室 レオ: 長押しのときだけにする
          // if (yAppOnlyRef.current && yNavRef.current && !readyWaitRef.current && !yQRef.current.active) {
          //   if (yIsQuestion(text)) yAskLive(text);
          //   else addLog("user", `(案内中・聞き流す) ${text}`);
          // }
          if (yQRef.current.active && !yQRef.current.heardAt) yQRef.current.heardAt = Date.now();
        },
        onToolCall: (name, args) => {
          addLog("tool", `${name} ${JSON.stringify(args)}`);
          if (name === "select_product") return onSelectProduct(args);
          if (name === "vibrate" && useVibrateRef.current && onVibrate) {
            onVibrate(String(args.pattern || "").toUpperCase());
          }
        },
        onUsage: (u) => {
          if (u.totalTokenCount) setTokens((n) => n + u.totalTokenCount);
        },
        onLog: (m) => {
          addLog("log", m);
          if (m.startsWith("つなぎ直し(")) setReconnects((n) => n + 1);
        },
        onGiveUp: () => stopAll("接続できない"),
      },
      isThesis
        ? {
            useInstruction: true,
            useVibrateTool: useVibrate,
            proactiveVideo: proactiveOn,
            thinkingLevel: provider === "gemini" && stage === "X" ? thinkingLevel : "",
            instructionText: buildThesisInstruction(stage),
            extraTools: USES_LOCATOR(stage) ? [provider === "openai" ? SELECT_TOOL_OPENAI : SELECT_TOOL_GEMINI] : [],
          }
        : { useInstruction, useVibrateTool: useVibrate, proactiveVideo: proactiveOn }
    );
    sessionRef.current = session;

    const startMic = async () => {
      if (micOnRef.current) return;
      micOnRef.current = true;
      await audio.start(
        // Y: アプリが読み上げているあいだはマイクの音を送らない(読み上げを利用者の声と取り違えないため)
        // 12/8 深夜: Y は到着まで Live にマイクを送らない(「はい」を聞くときだけ)
        (b64, mime) => {
          if (ttsBusyRef.current) return;
          // 旧(12/8 深夜 f5e9d69): if (yAppOnlyRef.current && !yListenRef.current) return;
          // 12/8 深夜 B: ChatGPT は案内中もマイクを送る(返事は作らない設定。話しかけたらアプリが答えさせる)。Gemini は今までどおり送らない
          if (yAppOnlyRef.current && !yListenRef.current && !session.setAutoRespond) return;
          // Live の声が鳴っているあいだは送らない(Live の声を利用者の話しかけと取り違えないため)
          if (yAppOnlyRef.current && audioRef.current?.playingUntil?.() > Date.now()) return;
          // 12/9 未明 案A: 本体スピーカーのときは、Live の声が鳴っているあいだ送らない(全部の画面・条件で。イヤホンなら止めない)
          if (audio.micBlockedBySpeaker()) return;
          session.sendAudio(b64, mime);
        },
        (err) => addLog("error", `マイク: ${err}`),
        provider === "openai" ? OPENAI_SAMPLE_RATE : INPUT_SAMPLE_RATE,
        provider === "openai"
      );
    };
    micStartRef.current = startMic;
    // 12/9 研究室: Y は最初はマイクを動かさない(商品名は iPhone の音声認識で聞く)。長押し・到着のときに yMicOn で始める
    const isYRun = isThesis && stage === "Y";
    micOnRef.current = false;
    try {
      if (!isYRun) await startMic();
    } catch (e) {
      setStatus(`音声の準備に失敗: ${e?.message}`);
      addLog("error", e?.message);
      await stopAll("音声の準備に失敗");
      return;
    }

    session.connect();
    // 試行中は画面を消さない(ロックされるとカメラが止まる)
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    frameTimerRef.current = setInterval(captureFrame, FRAME_INTERVAL_MS);
    // 修論本審査版: 開始から約5秒で「お探しの商品はありますか？」と聞かせる(まだつながっていなければ1秒ごとに試す、20秒まで)
    if (isThesis) {
      const askAt = Date.now();
      const tryAsk = () => {
        askTimerRef.current = null;
        const s = sessionRef.current;
        if (!s) return;
        if (s.ready && sendEvent(ASK_TARGET_TEXT, "auto")) return;
        if (Date.now() - askAt < 20000) askTimerRef.current = setTimeout(tryAsk, 1000);
        else addLog("error", "最初の問いかけを送れなかった");
      };
      // 旧(12/9 未明 819bfe8): Y も Live に「お探しの商品はありますか？」と聞かせていた
      if (isYRun) {
        askTimerRef.current = setTimeout(() => {
          askTimerRef.current = null;
          sessionRef.current?.setAutoRespond?.(false);
          ySelectByVoice();
        }, ASK_TARGET_AFTER_MS);
      } else askTimerRef.current = setTimeout(tryAsk, ASK_TARGET_AFTER_MS);
    }
    clockRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - startTimeRef.current) / 1000)), 1000);
    setRunning(true);
  };

  // reason: 何がきっかけで止まったか(2026-12-08、開始0.6秒で止まった件を調べるためログに残す)
  const stopAll = async (reason = "不明") => {
    if (frameTimerRef.current) clearInterval(frameTimerRef.current);
    if (clockRef.current) clearInterval(clockRef.current);
    frameTimerRef.current = null;
    clockRef.current = null;
    if (askTimerRef.current) clearTimeout(askTimerRef.current);
    askTimerRef.current = null;
    yStopVib();
    yRef.current = {};
    if (yTickRef.current) clearInterval(yTickRef.current);
    yTickRef.current = null;
    yNavRef.current = null;
    readyWaitRef.current = null;
    yAppOnlyRef.current = false;
    yListenRef.current = false;
    yQRef.current = { active: false };
    ttsBusyRef.current = false;
    ttsCountRef.current = 0;
    try { Speech.stop(); } catch (_) {}
    if (sessionRef.current) {
      addLog("stop", reason);
      saveLog();
      sessionRef.current.close();
      sessionRef.current = null;
    }
    try { deactivateKeepAwake(KEEP_AWAKE_TAG); } catch (_) {}
    if (audioRef.current) {
      await audioRef.current.stop();
      audioRef.current = null;
    }
    micOnRef.current = false;
    micStartRef.current = null;
    try { ExpoSpeechRecognitionModule.stop(); } catch (_) {}
    setRunning(false);
    if (onStopped) onStopped();
    // この回を PC に送る(届かなければ iPhone に残る。「未送信を送る」であとから送れる)
    const runDir = runDirRef.current;
    runDirRef.current = null;
    framesDirRef.current = null;
    logFileRef.current = null;
    if (runDir) {
      setStatus("停止。PC に送っています...");
      const up = await uploadRun(runDir, await loadPcSettings());
      setStatus(up.ok ? "停止。PC に送った" : `停止。PC に送れなかった(${up.error})。iPhone に残してある`);
      pcBoxRef.current?.refresh();
    }
  };

  const onPressStop = () => {
    if (Date.now() - startTimeRef.current < STOP_GUARD_MS) {
      addLog("log", "停止ボタン(開始から2秒以内なので無視)");
      return;
    }
    stopAll("停止ボタン");
  };

  const shareLog = () => {
    Share.share({ message: ["time_s\tkind\ttext", ...logRef.current].join("\n") });
  };

  const mmss = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;

  // 12/9 研究室: 画面のどこでも長押し(0.5秒)で Live に質問(Y の案内中だけ。ボタンの上は各ボタンが優先)
  // 12/9 夜: 画面全体の長押しは Y の案内中だけ(いつも付けているとスクロールと取り合って重くなった)
  return (
    <Pressable style={{ flex: 1 }} onLongPress={yLongPress} onPressOut={yPressOut} delayLongPress={500} disabled={!(isThesis && running && stage === "Y")}>
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <View style={styles.providerRow}>
        {Object.entries(PROVIDERS).map(([id, p]) => (
          <Pressable
            key={id}
            style={[styles.providerBtn, provider === id && styles.providerBtnActive]}
            onPress={() => setProvider(id)}
            disabled={running}
          >
            <Text style={styles.providerText}>{p.label}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={styles.model}>{PROVIDERS[provider].model}</Text>
      {isThesis && (
        <View style={styles.providerRow}>
          {Object.entries(STAGES).map(([id, st]) => (
            <Pressable
              key={id}
              style={[styles.providerBtn, styles.stageBtn, stage === id && styles.providerBtnActive]}
              onPress={() => setStage(id)}
              disabled={running}
            >
              <Text style={styles.stageText}>{st.label}</Text>
            </Pressable>
          ))}
        </View>
      )}

      {isGeminiX && (
        <View style={styles.row}>
          <Text style={[styles.label, { flexShrink: 1, marginRight: 8 }]}>映像が変わったら自分から話す</Text>
          <Switch value={proactiveX} onValueChange={setProactiveX} disabled={running} />
        </View>
      )}

      <View style={styles.cameraBox}>
        <CameraView ref={cameraRef} style={styles.camera} facing="back" animateShutter={false} active={running}
          onCameraReady={() => { cameraReadyRef.current = true; addLog("log", "カメラ準備完了"); }} />
      </View>

      <Text style={styles.status}>{status}</Text>
      <Text style={styles.info}>
        {mmss}　送った画像 {framesSent}枚　つなぎ直し {reconnects}回　トークン {tokens}
      </Text>

      <View style={styles.row}>
        <Text style={styles.label}>被験者 ID</Text>
        <TextInput
          style={[styles.input, styles.subjectInput]}
          value={subjectId}
          onChangeText={setSubjectId}
          placeholder="例: P01"
          placeholderTextColor="#777"
          autoCapitalize="characters"
          autoCorrect={false}
          editable={!running}
        />
      </View>

      <Pressable
        style={[styles.bigBtn, running ? styles.stopBtn : styles.startBtn, !apiKey && styles.disabled]}
        onPress={running ? onPressStop : start}
        disabled={!apiKey}
      >
        <Text style={styles.bigBtnText}>{running ? "停止" : "開始"}</Text>
      </Pressable>

      {running && (
        <View style={styles.markRow}>
          {MARKS.map((m) => (
            <Pressable key={m} style={[styles.markBtn, m === "打ち切り" && styles.markBtnAbort]} onPress={() => mark(m)}>
              <Text style={styles.markText}>{m}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {isThesis && (
        <Text style={styles.target}>
          目的: {target ? `${target.name}(棚${target.shelf} 上から${target.row}段目 左から${target.pos}番目)` : "まだ決まっていない"}
        </Text>
      )}
      {isThesis && USES_LOCATOR(stage) && locInfo ? <Text style={styles.info}>位置推定: {locInfo}</Text> : null}
      {isThesis && stage === "Z" && running && (
        <View style={styles.eventWrap}>
          {MANUAL_EVENTS.map((ev) => (
            <Pressable key={ev.label} style={styles.eventBtn} onPress={() => sendEvent(ev.text(targetRef.current), "manual")}>
              <Text style={styles.markText}>{ev.label}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {logFileName ? <Text style={styles.info}>ログの保存先: {logFileName}</Text> : null}

      <View style={styles.transcript}>
        {lines.map((l, i) => (
          <Text key={i} style={styles.line}>{l}</Text>
        ))}
      </View>

      <View style={styles.row}>
        <Text style={styles.label}>振動を使う(Gemini から呼ぶ)</Text>
        <Switch value={useVibrate} onValueChange={setUseVibrate} disabled={running} />
      </View>
      {!isThesis && (
        <View style={styles.row}>
          <Text style={styles.label}>誘導の指示文を使う</Text>
          <Switch value={useInstruction} onValueChange={setUseInstruction} disabled={running} />
        </View>
      )}
      {isThesis && USES_LOCATOR(stage) && (
        <>
          {stage === "Z" && (
            <View style={styles.row}>
              <Text style={styles.label}>自動で位置推定して知らせる</Text>
              <Switch value={autoLocate} onValueChange={setAutoLocate} disabled={running} />
            </View>
          )}
          <Text style={styles.label}>{stage === "Y" ? "案内の画像認識に使うモデル(中間審査は gpt-5.6-terra)" : "位置推定に使うモデル(キーは各タブで保存したもの)"}</Text>
          <View style={styles.eventWrap}>
            {LOCATOR_MODELS.map((m) => (
              <Pressable
                key={m.id}
                style={[styles.eventBtn, locatorModel === m.id && styles.providerBtnActive]}
                onPress={() => setLocatorModel(m.id)}
                disabled={running}
              >
                <Text style={styles.markText}>{m.label}</Text>
              </Pressable>
            ))}
          </View>
          {stage === "Y" && (
            <>
              <Text style={styles.label}>近さの線引き(映っている段がこれ以下で「この棚です」。オフは中間審査と同じ)</Text>
              <View style={styles.eventWrap}>
                {[0, 2, 3, 4, 5].map((k) => (
                  <Pressable
                    key={k}
                    style={[styles.eventBtn, nearRows === k && styles.providerBtnActive]}
                    onPress={() => setNearRows(k)}
                    disabled={running}
                  >
                    <Text style={styles.markText}>{k ? `${k}段` : "オフ"}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.label}>到着の枠(目的の商品の枠が画面のこの割合以上で「到着しました」。オフは真ん中のまま10秒)</Text>
              <View style={styles.eventWrap}>
                {[0, 0.3, 0.4, 0.5, 0.6].map((k) => (
                  <Pressable
                    key={k}
                    style={[styles.eventBtn, arriveBox === k && styles.providerBtnActive]}
                    onPress={() => setArriveBox(k)}
                    disabled={running}
                  >
                    <Text style={styles.markText}>{k ? `${Math.round(k * 10)}割` : "オフ"}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          )}
        </>
      )}
      <View style={styles.row}>
        {/* 文が長いとスイッチが画面の外に押し出されていた */}
        <Text style={[styles.label, { flexShrink: 1, marginRight: 8 }]}>マイクのエコー消し(試し)</Text>
        <Switch value={echoCancel} onValueChange={setEchoCancel} disabled={running} />
      </View>
      <View style={styles.row}>
        <Text style={[styles.label, { flexShrink: 1, marginRight: 8 }]}>声の間も写真を撮る(試し)</Text>
        <Switch value={photoWhileTalking} onValueChange={setPhotoWhileTalking} disabled={running} />
      </View>
      {provider === "gemini" && isThesis && stage === "X" && (
        <>
          <Text style={styles.label}>考える深さ(速さ優先は今までと同じ。深いほど返事が遅くなる)</Text>
          <View style={styles.eventWrap}>
            {[["", "速さ優先"], ["LOW", "浅い"], ["MEDIUM", "中"], ["HIGH", "深い"]].map(([v, label]) => (
              <Pressable
                key={label}
                style={[styles.eventBtn, thinkingLevel === v && styles.providerBtnActive]}
                onPress={() => setThinkingLevel(v)}
                disabled={running}
              >
                <Text style={styles.markText}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
      {provider === "gemini" && !isGeminiX && (
        <View style={styles.row}>
          <Text style={styles.label}>映像が変わったら自分から話す</Text>
          <Switch value={proactiveVideo} onValueChange={setProactiveVideo} disabled={running} />
        </View>
      )}

      <Pressable style={styles.smallBtn} onPress={shareLog}>
        <Text style={styles.smallBtnText}>ログを書き出す</Text>
      </Pressable>

      <View style={styles.keyBox}>
        <Text style={styles.label}>{PROVIDERS[provider].label} の API キー: {maskKey(apiKey)}</Text>
        <TextInput
          style={styles.input}
          value={keyInput}
          onChangeText={setKeyInput}
          placeholder="ここに貼り付けて保存"
          placeholderTextColor="#777"
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
        />
        <View style={styles.rowBtns}>
          <Pressable style={styles.smallBtn} onPress={onSaveKey} disabled={running}>
            <Text style={styles.smallBtnText}>保存</Text>
          </Pressable>
          <Pressable style={styles.smallBtn} onPress={onDeleteKey} disabled={running}>
            <Text style={styles.smallBtnText}>削除</Text>
          </Pressable>
        </View>
      </View>

      <PcUploadBox ref={pcBoxRef} disabled={running} />
    </ScrollView>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scroll: { alignItems: "stretch", paddingVertical: 10, width: "100%" },
  providerRow: { flexDirection: "row", gap: 8, justifyContent: "center" },
  providerBtn: { flex: 1, paddingVertical: 12, borderRadius: 8, backgroundColor: "#16213e", alignItems: "center" },
  providerBtnActive: { backgroundColor: "#0f3460", borderWidth: 2, borderColor: "#4ecca3" },
  providerText: { color: "#fff", fontSize: 18, fontWeight: "bold" },
  model: { color: "#888", fontSize: 12, textAlign: "center", marginVertical: 4 },
  cameraBox: { height: 220, borderRadius: 8, overflow: "hidden", backgroundColor: "#000", marginBottom: 8 },
  camera: { flex: 1 },
  status: { color: "#4ecca3", fontSize: 18, textAlign: "center" },
  info: { color: "#aaa", fontSize: 12, textAlign: "center", marginVertical: 4 },
  bigBtn: { paddingVertical: 18, borderRadius: 10, alignItems: "center", marginVertical: 8 },
  startBtn: { backgroundColor: "#4ecca3" },
  stopBtn: { backgroundColor: "#e94560" },
  disabled: { opacity: 0.4 },
  bigBtnText: { color: "#fff", fontSize: 22, fontWeight: "bold" },
  transcript: { backgroundColor: "#16213e", borderRadius: 8, padding: 8, minHeight: 80, marginBottom: 8 },
  line: { color: "#eee", fontSize: 14, marginBottom: 2 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginVertical: 4 },
  rowBtns: { flexDirection: "row", gap: 8 },
  label: { color: "#ddd", fontSize: 14 },
  smallBtn: { backgroundColor: "#0f3460", paddingVertical: 10, paddingHorizontal: 16, borderRadius: 8, alignItems: "center", marginVertical: 4 },
  smallBtnText: { color: "#fff", fontSize: 14 },
  keyBox: { marginTop: 12, borderTopWidth: 1, borderTopColor: "#333", paddingTop: 8 },
  subjectInput: { flex: 1, marginLeft: 12 },
  markRow: { flexDirection: "row", gap: 6, marginBottom: 8 },
  markBtn: { flex: 1, backgroundColor: "#0f3460", paddingVertical: 14, borderRadius: 8, alignItems: "center" },
  markBtnAbort: { backgroundColor: "#8a3b12" },
  stageBtn: { paddingVertical: 8, marginTop: 4 },
  stageText: { color: "#fff", fontSize: 14, fontWeight: "bold" },
  target: { color: "#f6c90e", fontSize: 15, textAlign: "center", marginVertical: 4 },
  eventWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 },
  eventBtn: { backgroundColor: "#0f3460", paddingVertical: 12, paddingHorizontal: 10, borderRadius: 8, alignItems: "center" },
  markText: { color: "#fff", fontSize: 14, fontWeight: "bold" },
  input: { backgroundColor: "#16213e", color: "#fff", borderRadius: 6, padding: 10, marginVertical: 6 },
});
