import { useEffect, useRef, useState, useCallback } from "react";
import { StyleSheet, Text, View, TextInput, Pressable, Switch, Share, ScrollView } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as Haptics from "expo-better-haptics";
// 音声ハイブリッド誘導（2026-07-10、6/15面談で先生と合意した方式）: 到達・モード切替は音声で通知
import * as Speech from "expo-speech";
// 容量ファミリー確認（2026-07-14）: 音声入力段の容量違い確認用（設計: product-family-resolution-202607.md）
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from "expo-speech-recognition";
// Gemini Live 単体の比較条件(2026-12-08): iPhone のカメラ映像と声を Gemini Live に送る画面
import GeminiLiveScreen from "./gemini/GeminiLiveScreen";
import GptLiveScreen from "./gemini/GptLiveScreen";
import AutoBenchScreen from "./bench/AutoBenchScreen";
import DistanceScreen from "./thesis/DistanceScreen";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 発話前のオーディオ出力先強制復元(2026-07-29): STT終了が"end"/"error"イベントを
// 経由しない(タイムアウト等)場合、playAndRecordカテゴリのまま固定され、TTSが
// 通話音量ライン扱いになって音量が小さくなる不具合があったための保険
//
// 2026-07-29 修正: 下記の旧実装は「復元」になっておらず、逆に音量低下の原因だったので無効化する。
//   (1) setCategoryIOS は mode も同時に設定するが、省略すると既定値 .measurement が入る
//       (expo-speech-recognition ios/SpeechRecognitionOptions.swift:191)。measurement は
//       録音を素の信号で取るためのモードで、出力側の信号処理も切るため再生音量が落ちる。
//   (2) playAndRecord + allowBluetooth は Bluetooth 機器を通話用 HFP で掴むため、TTS が
//       メディア音量ではなく通話音量ラインに乗ってしまう。
//   (3) STT 開始時に setActive(true) されたセッションはライブラリ側で setActive(false)
//       されない (ExpoSpeechRecognizer.swift の stopListening はエンジンを止めるだけ)。
//       このため STT を一度も通していない初回発話だけ既定ルートで大きく鳴り、
//       2回目以降が小さくなるという症状になっていた。
// function restoreSpeechAudioCategory() {
//   ExpoSpeechRecognitionModule.setCategoryIOS({
//     category: "playAndRecord",
//     categoryOptions: ["allowBluetooth", "allowBluetoothA2DP"],
//   });
// }

// TTS 再生用のオーディオ設定(2026-07-29): 入力を伴わない playback カテゴリに切り替えて
// メディア音量ラインに戻す。playback なら Bluetooth 機器へは高音質の A2DP で自動的に
// 出力されるため allowBluetooth(HFP) を付ける必要がない。mode も明示的に default へ
// 戻し、STT が残していく measurement の信号処理抑制を解除する。
// STT 側は start() の iosCategory で playAndRecord に切り替わるので、ここで playback に
// してもマイクは使えなくならない。
// 質問の読み上げが終わってから聞き取りを始めるまでの待ち時間(2026-11-12)
// const CONFIRM_LISTEN_DELAY_MS = 600;  // 旧: 長すぎて話し始めの音(「キュキュ」)を聞き逃した
const CONFIRM_LISTEN_DELAY_MS = 300;
// 聞き取りが終わってから答えを送るまでの待ち時間(最終結果を待つ)(2026-11-12)
const CONFIRM_END_WAIT_MS = 400;
// 最後の文字からこれだけ無音なら話し終わりとみなす(2026-11-12、ユーザー案「1〜2秒待つ」)
const CONFIRM_SILENCE_MS = 1500;
// 聞き取りの上限(何も話さなかったときもここで終わる)(2026-11-12)
const CONFIRM_MAX_LISTEN_MS = 10000;
// 方向振動(上下左右)を1種類のパターンにそろえる(2026-11-12)。false で向きごとのパターンに戻る
const UNIFORM_DIRECTION_VIBRATION = true;
// 画面上の「テスト／実験」タブを出すか(2026-11-12)。false ならテスト画面だけ
const SHOW_MODE_TABS = false;

function restoreSpeechAudioCategory() {
  ExpoSpeechRecognitionModule.setCategoryIOS({
    category: "playback",
    categoryOptions: [],
    mode: "default",
  });
}

// --- 振動パターン定義 ---
// Core Haptics: vibrateAsync / playContinuousAsync で強度・シャープネス・長さを制御

// AHAPパターン: Transient（瞬間的な衝撃）とContinuous（持続振動）を重ねて最大の振動を出す
function makeAHAP(events) {
  return { Pattern: events.map((e) => ({ Event: e })) };
}

// AudioCustomイベント: 低周波音を同期して知覚的に振動を強化
function audioImpact(time) {
  return {
    Time: time,
    EventType: "AudioCustom",
    EventWaveformPath: "impact_bass.wav",
    EventParameters: [
      { ParameterID: "AudioVolume", ParameterValue: 1.0 },
    ],
  };
}

function transient(time, intensity, sharpness) {
  return {
    Time: time,
    EventType: "HapticTransient",
    EventParameters: [
      { ParameterID: "HapticIntensity", ParameterValue: intensity },
      { ParameterID: "HapticSharpness", ParameterValue: sharpness },
    ],
  };
}

function continuous(time, duration, intensity, sharpness) {
  return {
    Time: time,
    EventType: "HapticContinuous",
    EventDuration: duration,
    EventParameters: [
      { ParameterID: "HapticIntensity", ParameterValue: intensity },
      { ParameterID: "HapticSharpness", ParameterValue: sharpness },
    ],
  };
}

// --- 振動の重なり防止（2026-10-22） ---
// hapticBusy: 鳴り終わりを待つ版（playAndWait）で再生中のパターン。
// unwaitedEndAt: 待たない版（playNoWait）で鳴らしたパターンが鳴り終わる見込み時刻。
// 待つ版は unwaitedEndAt まで、待たない版は hapticBusy が終わるまで待ってから鳴らす
const MAX_PATTERN_MS = 600; // 最長パターン（FORWARD・GOAL 約0.55s）に余裕を足した値
let hapticBusy = Promise.resolve();
let unwaitedEndAt = 0;

// 待たない再生（従来どおり鳴らし始めた瞬間に戻る）
async function playNoWait(ahap) {
  await hapticBusy;
  unwaitedEndAt = Math.max(unwaitedEndAt, Date.now() + MAX_PATTERN_MS);
  return Haptics.playAHAPAsync(ahap);
}

// 聞き取り開始の合図(2026-11-19): 「ピッ」(listen_cue.wav, 0.12秒・1320Hz)と短い振動を同時に鳴らす。
// 到着の goal.wav とは別の音にして、聞き分けられるようにする
function playListenCue() {
  return playNoWait({
    Pattern: [
      { Event: { Time: 0, EventType: "AudioCustom", EventWaveformPath: "listen_cue.wav", EventParameters: [{ ParameterID: "AudioVolume", ParameterValue: 1.0 }] } },
      { Event: transient(0, 1.0, 1.0) },
      { Event: continuous(0.01, 0.1, 1.0, 0.8) },
    ],
  }).catch(() => {});
}

// 方向パターン設計（先行研究ベース）
// 上下: メタファー（intensity漸増/漸減 + sharpness差）— Spence 2011, Rusconi et al. 2006
// 左右: Tactonリズム（短-長 / 長-短）— Brown, Brewster & Purchase 2005
// 全パターン300ms以内でリアルタイム性確保
// play: 再生関数（2026-10-22追加）。既定は従来どおり鳴らし始めた瞬間に戻る playNoWait（中身は playAHAPAsync）。
// 方向振動の間隔制御では playAndWait（鳴り終わるまで待つ版）を渡す。
// 旧: 各caseで Haptics.playAHAPAsync を直接呼んでいた（呼び出しを play に置き換えただけで中身は同じ）
async function vibratePattern(direction, intensity, play = playNoWait) {
  if (direction === "STOP") return;

  // 2026-11-12 研究室(ユーザー判断): 向きは音声(「右です」など)で伝えるので、振動は向きで変えず
  // 1種類のパターンにする。どれくらいかは振動の間隔(gap_ms)だけで伝える。
  // 向きごとのパターン(下のswitch)は残しておき、UNIFORM_DIRECTION_VIBRATION=false で元に戻せる
  if (UNIFORM_DIRECTION_VIBRATION && ["UP", "DOWN", "LEFT", "RIGHT"].includes(direction)) {
    await play({
      Pattern: [
        { Event: audioImpact(0) },
        { Event: transient(0, 1.0, 0.7) },
        { Event: continuous(0.01, 0.12, 1.0, 0.7) },
      ],
    });
    return;
  }

  switch (direction) {
    case "UP":
      // 上昇メタファー: 全intensity最大 + AudioCustom同期 + sharpness高(鋭い=上)
      await play({
        Pattern: [
          { Event: audioImpact(0) },
          { Event: transient(0, 0.8, 1.0) },
          { Event: continuous(0.01, 0.29, 1.0, 1.0) },
          { Event: audioImpact(0.1) },
          { Event: transient(0.1, 1.0, 1.0) },
          { Event: audioImpact(0.2) },
          { Event: transient(0.2, 1.0, 1.0) },
        ],
      });
      break;

    case "DOWN":
      // 下降メタファー: 強打→減衰 + AudioCustom同期 + sharpness低(重い)
      await play({
        Pattern: [
          { Event: audioImpact(0) },
          { Event: transient(0, 1.0, 0.3) },
          { Event: continuous(0.01, 0.4, 1.0, 0.2) },
          {
            ParameterCurve: {
              ParameterID: "HapticIntensityControl",
              Time: 0.01,
              ParameterCurveControlPoints: [
                { Time: 0, ParameterValue: 1.0 },
                { Time: 0.2, ParameterValue: 0.5 },
                { Time: 0.4, ParameterValue: 0.1 },
              ],
            },
          },
        ],
      });
      break;

    case "LEFT":
      // Tactonリズム: 短→長 + AudioCustom同期 + 全intensity最大
      await play({
        Pattern: [
          { Event: audioImpact(0) },
          { Event: transient(0, 1.0, 1.0) },
          { Event: continuous(0.01, 0.03, 1.0, 1.0) },
          { Event: audioImpact(0.2) },
          { Event: transient(0.2, 1.0, 1.0) },
          { Event: continuous(0.21, 0.15, 1.0, 1.0) },
        ],
      });
      break;

    case "RIGHT":
      // Tactonリズム: 長→短 + AudioCustom同期 + 全intensity最大
      await play({
        Pattern: [
          { Event: audioImpact(0) },
          { Event: transient(0, 1.0, 1.0) },
          { Event: continuous(0.01, 0.15, 1.0, 1.0) },
          { Event: audioImpact(0.35) },
          { Event: transient(0.35, 1.0, 1.0) },
          { Event: continuous(0.36, 0.03, 1.0, 1.0) },
        ],
      });
      break;

    case "FORWARD":
    case "ALL_ON":
      // 距離フィードバック: intensityが距離に連動（近い=弱い、遠い=強い）
      await play({
        Pattern: [
          { Event: audioImpact(0) },
          { Event: transient(0, Math.max(0.4, intensity), 1.0) },
          { Event: continuous(0.01, 0.4, Math.max(0.4, intensity), 0.5) },
        ],
      });
      break;

    case "HALT":
      // 「止まって」(2026-12-24): 音は出さず(マイクに入るため)、いちばん強い振動だけ
      await play({ Pattern: [{ Event: transient(0, 1.0, 0.5) }, { Event: continuous(0.01, 0.28, 1.0, 0.5) }] });
      break;

    case "GOAL":
      // 到着パターン: goal.wav(0.15s)を3連打 + 振動
      await play({
        Pattern: [
          { Event: { Time: 0, EventType: "AudioCustom", EventWaveformPath: "goal.wav", EventParameters: [{ ParameterID: "AudioVolume", ParameterValue: 1.0 }] } },
          { Event: transient(0, 1.0, 0.5) },
          { Event: continuous(0.01, 0.14, 1.0, 0.5) },
          { Event: { Time: 0.2, EventType: "AudioCustom", EventWaveformPath: "goal.wav", EventParameters: [{ ParameterID: "AudioVolume", ParameterValue: 1.0 }] } },
          { Event: transient(0.2, 1.0, 0.5) },
          { Event: continuous(0.21, 0.14, 1.0, 0.5) },
          { Event: { Time: 0.4, EventType: "AudioCustom", EventWaveformPath: "goal.wav", EventParameters: [{ ParameterID: "AudioVolume", ParameterValue: 1.0 }] } },
          { Event: transient(0.4, 1.0, 0.5) },
          { Event: continuous(0.41, 0.14, 1.0, 0.5) },
        ],
      });
      break;

    default:
      await play({
        Pattern: [
          { Event: audioImpact(0) },
          { Event: transient(0, 1.0, 1.0) },
          { Event: continuous(0.01, 0.2, 1.0, 1.0) },
        ],
      });
  }
}

// --- 振動間隔予備実験ユーティリティ（Phase 1） ---
// 4方向 × 3間隔（200/500/1000ms）× 3反復 = 36試行をシャッフルして提示し、
// 被験者は無音区間の長さを「短/中/長」の3択で回答する3AFC形式
const EXP_DIRECTIONS = ["UP", "DOWN", "LEFT", "RIGHT"];
const EXP_INTERVALS = [200, 500, 1000];
const EXP_REPS = 3;

function buildTrials() {
  const list = [];
  for (const d of EXP_DIRECTIONS) {
    for (const i of EXP_INTERVALS) {
      for (let r = 0; r < EXP_REPS; r++) list.push({ direction: d, interval_ms: i });
    }
  }
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

const intervalLabel = (ms) => (ms === 200 ? "短" : ms === 500 ? "中" : "長");

// --- 鳴り終わりを待つ再生（2026-10-22、案B: notes/vibration-interval-fix-proposal-202610.md） ---
// playAHAPAsync は鳴らし始めた瞬間に戻るため、await しても再生終了を待てない。
// patches/expo-better-haptics で追加した playAHAPAndWaitAsync は、iOSから再生終了の通知が来てから戻る。
// 通知が来ない場合に止まらないよう、最長パターン(約0.55s)より十分長いタイムアウトを付ける
const PLAY_WAIT_TIMEOUT_MS = 1500;

function playAndWait(ahap) {
  const run = async () => {
    // 待たない再生（FORWARDループ・単発の振動）がまだ鳴っていれば、終わるまで待つ
    const rest = unwaitedEndAt - Date.now();
    if (rest > 0) await sleep(rest);
    if (!Haptics.playAHAPAndWaitAsync) {
      // パッチ未適用のビルド向けの保険: 再生後に最長パターン分だけ待つ
      await Haptics.playAHAPAsync(ahap);
      await sleep(600);
      return;
    }
    await Promise.race([Haptics.playAHAPAndWaitAsync(ahap), sleep(PLAY_WAIT_TIMEOUT_MS)]);
  };
  hapticBusy = hapticBusy.then(run, run);
  return hapticBusy;
}

const vibratePatternAndWait = (direction) => vibratePattern(direction, 1.0, playAndWait);

async function experimentTrial(direction, intervalMs) {
  // 旧: playAHAPAsync が鳴らし始めた瞬間に戻るため、sleep(intervalMs) が1回目の再生中に始まり、
  //     200ms条件では2回目が1回目に重なって無音区間ができていなかった（2026-10-22判明）
  // await vibratePattern(direction, 1.0);
  // await sleep(intervalMs);
  // await vibratePattern(direction, 1.0);
  // 新: 1回目が鳴り終わってから intervalMs の無音をはさんで2回目を鳴らす
  await vibratePatternAndWait(direction);
  await sleep(intervalMs);
  await vibratePatternAndWait(direction);
}

// --- メインアプリ ---

// 「その他」にまとめた画面(2026-12-24)。旧の名前: Jetson 誘導 / 修論本審査版 / Gemini Live / 自動で測る
const OTHER_SCREENS = [["jetson", "中間審査の版"], ["thesis", "旧・12/9の版"], ["live", "旧・Gemini"], ["bench", "自動で測る"]];

export default function App() {
  const [mode, setMode] = useState("test");
  // 2026-12-08: 上の切り替えで「Jetson 誘導」と「Gemini Live」を選ぶ
  const [screen, setScreen] = useState("gptlive"); // 12/24: 開いたときは「修論の実験」(旧: "jetson")
  // const [serverIp, setServerIp] = useState("192.168.1.85");  // 旧
  // 2026-11-12: 研究室の Jetson の IP を最初から入れておく(ユーザー要望)
  const [serverIp, setServerIp] = useState("172.16.11.197");
  const [port, setPort] = useState("8765");
  const [status, setStatus] = useState("未接続");
  const [lastCommand, setLastCommand] = useState("-");
  const [currentDir, setCurrentDir] = useState("STOP");
  const [commandCount, setCommandCount] = useState(0);
  const [goalSound, setGoalSound] = useState(true);
  const wsRef = useRef(null);
  const reconnectRef = useRef(null);
  const currentDirRef = useRef("STOP");
  const currentIntRef = useRef(0);
  const loopRef = useRef(null);

  // 容量ファミリー確認用 state（2026-07-14）
  const [confirmActive, setConfirmActive] = useState(false);
  const [confirmPromptText, setConfirmPromptText] = useState("");
  const [confirmListening, setConfirmListening] = useState(false);
  const [confirmTranscript, setConfirmTranscript] = useState("");
  const confirmTranscriptRef = useRef("");
  // 2026-11-12 研究室: 画面には「キュキュット」と出たのに Jetson には途中の「ケット」が届いた。
  // 終了(end)が最終結果より先に来ることがあり、また error と end の両方で送って空の答えが先に届いていた。
  // 1回の質問につき答えは1回だけ送り、最終結果(isFinal)を優先する
  const confirmSentRef = useRef(false);
  // 聞き取りの終わりをアプリ側で決めるためのタイマー(2026-11-12)
  const silenceTimerRef = useRef(null);
  const listenLimitTimerRef = useRef(null);
  const clearListenTimers = () => {
    if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
    if (listenLimitTimerRef.current) clearTimeout(listenLimitTimerRef.current);
    silenceTimerRef.current = null;
    listenLimitTimerRef.current = null;
  };

  // ターゲット商品表示用 state（2026-07-14）
  const [targetName, setTargetName] = useState("");

  // 実験モード用 state
  const [subjectId, setSubjectId] = useState("");
  const [trials, setTrials] = useState([]);
  const [trialIndex, setTrialIndex] = useState(0);
  const [responses, setResponses] = useState([]);
  const [expPhase, setExpPhase] = useState("setup"); // setup | calibration | running | done
  const [isPlaying, setIsPlaying] = useState(false);
  const rtStartRef = useRef(0);

  const startVibLoop = useCallback(() => {
    if (loopRef.current) return;
    loopRef.current = setInterval(async () => {
      const dir = currentDirRef.current;
      const int_ = currentIntRef.current;
      if (dir !== "STOP" && int_ > 0) {
        await vibratePattern(dir, int_);
      }
    }, 500);
  }, []);

  const stopVibLoop = useCallback(() => {
    if (loopRef.current) {
      clearInterval(loopRef.current);
      loopRef.current = null;
    }
  }, []);

  // 方向振動ループ（2026-10-22）: パターン→鳴り終わり→無音gap_ms→… をiPhone側で刻む。
  // 旧: Jetsonから受信するたびに1回鳴らし、間隔はJetsonの送信間隔(0.5〜1.5s)で決まっていた
  // 方向とgapが前回と同じメッセージでは何もしない（リズムを崩さない）。token が変わったら古いループは止まる
  const dirLoopRef = useRef({ token: 0, key: null });

  const stopDirLoop = useCallback(() => {
    dirLoopRef.current = { token: dirLoopRef.current.token + 1, key: null };
  }, []);

  const startDirLoop = useCallback((dir, gapMs) => {
    const key = `${dir}:${gapMs}`;
    if (dirLoopRef.current.key === key) return;
    const token = dirLoopRef.current.token + 1;
    dirLoopRef.current = { token, key };
    (async () => {
      while (dirLoopRef.current.token === token) {
        await vibratePatternAndWait(dir);
        if (dirLoopRef.current.token !== token) break;
        await sleep(gapMs);
      }
    })();
  }, []);

  const connect = useCallback(() => {
    // 再接続タイマーの取りこぼし対策(2026-07-15): 予約済みタイマーを必ず消してから接続する。
    // 消さないと「迷子タイマー→connect→生きた接続をclose→oncloseが次のタイマーを予約→…」の
    // 3秒周期の自走切断ループが発生する(研究室で実測: 6分間に108回切断、close_code=1000)
    if (reconnectRef.current) {
      clearTimeout(reconnectRef.current);
      reconnectRef.current = null;
    }
    if (wsRef.current) {
      // 旧ソケットのハンドラを外してから閉じる: 旧ソケット由来の再接続タイマーを作らせない
      wsRef.current.onclose = null;
      wsRef.current.onerror = null;
      wsRef.current.close();
    }

    const url = `ws://${serverIp}:${port}`;
    setStatus("接続中...");

    const ws = new WebSocket(url);

    ws.onopen = () => {
      setStatus("接続済み");
      ws.send(JSON.stringify({ type: "hello", device: "iPhone" }));
    };

    ws.onmessage = async (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "speak") {
          // 音声ハイブリッド誘導: 到達・モード切替の通知用。振動ループとは独立に発話するだけ
          restoreSpeechAudioCategory();
          Speech.speak(data.text, { language: "ja-JP" });
        } else if (data.type === "target_set") {
          // ターゲット商品確定の画面表示（2026-07-14）
          setTargetName(data.name || "");
        } else if (data.type === "confirm") {
          // 容量ファミリー確認（2026-07-14）: 質問を読み上げ、読み終わったら音声認識を開始する
          const promptText = data.prompt_text || "";
          const hintWords = data.hint_words || [];
          confirmTranscriptRef.current = "";
          confirmSentRef.current = false;
          setConfirmTranscript("");
          setConfirmPromptText(promptText);
          setConfirmActive(true);
          restoreSpeechAudioCategory();
          Speech.speak(promptText, {
            language: "ja-JP",
            onDone: () => {
              // 聞き取り中フラグ・合図音は"start"イベント側で確実に発火させる(下記useSpeechRecognitionEvent参照)
              // 2026-11-12 研究室: 質問の最後の方が聞こえないと指摘。onDone は音が鳴り終わる少し前に来るため、
              // すぐ録音用のオーディオ設定に切り替えると最後の音が切れる。少し待ってから聞き取りを始める
              // ExpoSpeechRecognitionModule.start({  // 旧: すぐ開始
              setTimeout(() => ExpoSpeechRecognitionModule.start({
                lang: "ja-JP",
                interimResults: true,
                // continuous: false,  // 旧: iOSが短い無音で勝手に終わらせ、空の答えや言い切る前の答えになっていた
                // 2026-11-12 研究室(ユーザー案): 話し終わったと思ってから少し待つ。終わりはアプリ側で決める
                // (最後の文字から CONFIRM_SILENCE_MS 無音で終了。下の "result" / "start" を参照)
                continuous: true,
                // 数字の聞き取り精度向上(2026-07-14): 「5グラム」が「小グラム」に誤認識される
                // 問題があったため、候補語をヒントとして渡す(iOS SFSpeechRecognitionRequest.contextualStrings)
                contextualStrings: hintWords,
                // Bluetoothイヤホン使用時の音質劣化対策(2026-07-14): allowBluetoothを含めず
                // 本体マイクを使わせることで、通話用低品質マイクによる誤認識を防ぐ
                iosCategory: {
                  category: "playAndRecord",
                  categoryOptions: ["defaultToSpeaker"],
                },
              }), CONFIRM_LISTEN_DELAY_MS);
            },
          });
        } else if (data.type === "vibrate") {
          const dir = data.direction || "STOP";
          const intensity = data.intensity || 0;

          setLastCommand(`${dir} (${(intensity * 100).toFixed(0)}%)`);
          setCurrentDir(dir);
          setCommandCount((c) => c + 1);

          currentDirRef.current = dir;
          currentIntRef.current = intensity;

          // 方向振動の間隔（2026-10-22）: gap_ms 付きの UP/DOWN/LEFT/RIGHT はiPhone側のループで刻む。
          // gap_ms が無いメッセージ（更新前のJetson）は従来どおり受信のたびに1回鳴らす
          const gapMs = typeof data.gap_ms === "number" ? data.gap_ms : null;
          const isDirection = ["UP", "DOWN", "LEFT", "RIGHT"].includes(dir);

          if (isDirection && gapMs !== null) {
            stopVibLoop();
            startDirLoop(dir, gapMs);
          } else if (dir === "GOAL") {
            stopDirLoop();
            stopVibLoop();
            if (goalSound) {
              await vibratePattern("GOAL", intensity);
            } else {
              await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            }
            await sleep(1000);
          } else if (dir === "STOP" || intensity === 0) {
            stopDirLoop();
            stopVibLoop();
          } else {
            stopDirLoop();
            await vibratePattern(dir, intensity);
            if (dir === "FORWARD" || dir === "ALL_ON") {
              startVibLoop();
            } else {
              stopVibLoop();
            }
          }
        }
      } catch (e) {
        // ignore
      }
    };

    ws.onclose = () => {
      // 自分が現役ソケットでない(既に置き換え済み)場合は何もしない(2026-07-15):
      // 古いソケットのoncloseが再接続タイマーを積むと自走切断ループの種になる
      if (wsRef.current !== ws) return;
      setStatus("切断");
      stopVibLoop();
      stopDirLoop();
      if (reconnectRef.current) clearTimeout(reconnectRef.current);
      reconnectRef.current = setTimeout(() => connect(), 3000);
    };

    ws.onerror = () => {
      setStatus("エラー");
    };

    wsRef.current = ws;
  }, [serverIp, port, startVibLoop, stopVibLoop, startDirLoop, stopDirLoop]);

  const disconnect = useCallback(() => {
    if (reconnectRef.current) clearTimeout(reconnectRef.current);
    stopVibLoop();
    stopDirLoop();
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setStatus("未接続");
  }, [stopVibLoop, stopDirLoop]);

  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [disconnect]);

  // 容量ファミリー確認用の音声認識（2026-07-14）
  useEffect(() => {
    ExpoSpeechRecognitionModule.requestPermissionsAsync();
  }, []);

  useSpeechRecognitionEvent("start", () => {
    // 音声認識が実際に開始したタイミングで合図(振動+通知音)と表示を確実に切り替える(2026-07-14)
    setConfirmListening(true);
    // Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);  // 旧(〜2026-11-18)
    // 2026-11-19(本番実験の直し候補C1): 本番では聞き取りの始まりが分からず、話し始めが切れたり空になったりした。
    // 旧の合図は振動だけで、しかも録音中はiOSが振動を止めるため届いていなかった可能性が高い。
    // 「ピッ」という音と振動を同時に鳴らす(録音中の振動はパッチで許可: patches/expo-speech-recognition)
    playListenCue();
    // 何も話さなかったとき・話し続けるときの上限(2026-11-12)
    clearListenTimers();
    listenLimitTimerRef.current = setTimeout(() => ExpoSpeechRecognitionModule.stop(), CONFIRM_MAX_LISTEN_MS);
    // タイムアウトの起点をTTS再生完了後(=STT開始時)にするため、Jetson側に開始を通知(2026-07-14)
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "confirm_listening_started" }));
    }
  });

  // 答えを1回だけ送る(2026-11-12)
  const sendConfirmOnce = (text) => {
    if (confirmSentRef.current) return;
    confirmSentRef.current = true;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "confirm_response", text: text || "" }));
    }
  };

  useSpeechRecognitionEvent("result", (event) => {
    const transcript = event.results?.[0]?.transcript || "";
    // 途中結果で空が来ても、それまでの文字は消さない(2026-11-12)
    if (transcript) {
      confirmTranscriptRef.current = transcript;
      setConfirmTranscript(transcript);
      // 最後の文字から CONFIRM_SILENCE_MS 何も増えなければ話し終わりとみなして止める(2026-11-12)
      if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = setTimeout(() => ExpoSpeechRecognitionModule.stop(), CONFIRM_SILENCE_MS);
    }
    // 旧(2026-11-12 午後): 最終結果が来たらすぐ送っていた。continuous では区切りごとに isFinal が来るので、
    // 言い切る前に送ってしまう。送るのは end のあとだけにする
    // if (event.isFinal && confirmTranscriptRef.current) {
    //   sendConfirmOnce(confirmTranscriptRef.current);
    // }
  });

  useSpeechRecognitionEvent("end", () => {
    clearListenTimers();
    setConfirmListening(false);
    setConfirmActive(false);
    // オーディオ出力先を復元(2026-07-14): STT開始時にdefaultToSpeakerへ切り替えたままだと
    // 以降のSpeech.speak(方向案内・到達通知)が本体スピーカーに出てイヤホンで聞こえなくなるため
    restoreSpeechAudioCategory();
    // 旧: すぐ送っていた
    // if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
    //   wsRef.current.send(
    //     JSON.stringify({ type: "confirm_response", text: confirmTranscriptRef.current })
    //   );
    // }
    // 最終結果が end のあとに届くことがあるので、少し待ってから送る(2026-11-12)
    setTimeout(() => sendConfirmOnce(confirmTranscriptRef.current), CONFIRM_END_WAIT_MS);
  });

  useSpeechRecognitionEvent("error", () => {
    clearListenTimers();
    setConfirmListening(false);
    setConfirmActive(false);
    // オーディオ出力先を復元(2026-07-14): "end"と同様の理由
    restoreSpeechAudioCategory();
    // 旧: すぐ空を送っていた(end でも送るので、空の答えが先に届いていた)
    // if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
    //   wsRef.current.send(JSON.stringify({ type: "confirm_response", text: "" }));
    // }
    setTimeout(() => sendConfirmOnce(confirmTranscriptRef.current), CONFIRM_END_WAIT_MS * 2);
  });

  const testVibration = async (dir) => {
    await vibratePattern(dir, 1.0);
  };

  // --- 実験モード制御 ---

  const runCalibration = useCallback(async () => {
    setExpPhase("calibration");
    for (const ms of EXP_INTERVALS) {
      await experimentTrial("UP", ms);
      await sleep(1200);
    }
    setExpPhase("setup");
  }, []);

  const startExperiment = useCallback(() => {
    if (!subjectId.trim()) return;
    setTrials(buildTrials());
    setTrialIndex(0);
    setResponses([]);
    setExpPhase("running");
  }, [subjectId]);

  const playCurrentTrial = useCallback(async () => {
    if (trialIndex >= trials.length) return;
    const t = trials[trialIndex];
    setIsPlaying(true);
    await experimentTrial(t.direction, t.interval_ms);
    rtStartRef.current = Date.now();
    setIsPlaying(false);
  }, [trials, trialIndex]);

  useEffect(() => {
    if (expPhase === "running" && trials.length > 0 && trialIndex < trials.length) {
      playCurrentTrial();
    }
  }, [expPhase, trialIndex, trials.length, playCurrentTrial]);

  const onResponse = useCallback(
    (resp) => {
      if (isPlaying) return;
      const t = trials[trialIndex];
      if (!t) return;
      const rt = Date.now() - rtStartRef.current;
      const rec = {
        subject: subjectId,
        trial: trialIndex + 1,
        direction: t.direction,
        interval_ms: t.interval_ms,
        response: resp,
        correct: resp === intervalLabel(t.interval_ms),
        rt_ms: rt,
        ts: new Date().toISOString(),
      };
      setResponses((prev) => [...prev, rec]);
      if (trialIndex + 1 >= trials.length) {
        setExpPhase("done");
      } else {
        setTrialIndex(trialIndex + 1);
      }
    },
    [isPlaying, trials, trialIndex, subjectId]
  );

  const replayCurrent = useCallback(async () => {
    if (isPlaying) return;
    await playCurrentTrial();
  }, [isPlaying, playCurrentTrial]);

  const shareResults = useCallback(async () => {
    const jsonl = responses.map((r) => JSON.stringify(r)).join("\n");
    const correctN = responses.filter((r) => r.correct).length;
    const summary = `iphone-haptic 予備実験結果\n被験者: ${subjectId}\n試行: ${responses.length}\n正答率: ${((correctN / responses.length) * 100).toFixed(1)}%\n\n${jsonl}`;
    await Share.share({ message: summary });
  }, [responses, subjectId]);

  const resetExperiment = useCallback(() => {
    setSubjectId("");
    setTrials([]);
    setTrialIndex(0);
    setResponses([]);
    setExpPhase("setup");
    setIsPlaying(false);
  }, []);

  const isConnected = status === "接続済み";
  const isOther = OTHER_SCREENS.some(([id]) => id === screen);
  const tab = (id, label, on, key = id) => (
    <Pressable key={key} style={[styles.screenBtn, on && styles.modeBtnActive]} onPress={() => { if (!on) setScreen(id); }}>
      <Text style={[styles.modeBtnText, on && styles.modeBtnTextActive]}>{label}</Text>
    </Pressable>
  );

  const statusColor =
    status === "接続済み" ? "#4CAF50" : status === "接続中..." ? "#FF9800" : "#F44336";

  const dirArrow = { UP: "^", DOWN: "v", LEFT: "<", RIGHT: ">", FORWARD: "O", STOP: "-", ALL_ON: "O", GOAL: "!" };
  const dirColor = { UP: "#4CAF50", DOWN: "#F44336", LEFT: "#2196F3", RIGHT: "#FF9800", FORWARD: "#9C27B0", STOP: "#555", ALL_ON: "#9C27B0", GOAL: "#FFD700" };
  const dirLabel = { UP: "UP", DOWN: "DOWN", LEFT: "LEFT", RIGHT: "RIGHT", FORWARD: "FWD", STOP: "STOP", ALL_ON: "ALL", GOAL: "GOAL!" };

  const correctCount = responses.filter((r) => r.correct).length;
  const accuracy = responses.length > 0 ? ((correctCount / responses.length) * 100).toFixed(1) : "0.0";

  return (
    <View style={styles.container}>
      <StatusBar style="light" />

      {/* 2026-11-12 研究室(ユーザー要望): 上のタブはいらない。テスト画面だけにする。SHOW_MODE_TABS=true で戻る */}
      {SHOW_MODE_TABS && <View style={styles.modeRow}>
        <Pressable
          style={[styles.modeBtn, mode === "test" && styles.modeBtnActive]}
          onPress={() => setMode("test")}
        >
          <Text style={[styles.modeBtnText, mode === "test" && styles.modeBtnTextActive]}>テスト</Text>
        </Pressable>
        <Pressable
          style={[styles.modeBtn, mode === "experiment" && styles.modeBtnActive]}
          onPress={() => setMode("experiment")}
        >
          <Text style={[styles.modeBtnText, mode === "experiment" && styles.modeBtnTextActive]}>実験</Text>
        </Pressable>
      </View>}

      {/* 2026-12-24 レオ「タブが多すぎるから整理したい」: 5つ → 3つ。古い版は消さずに「その他」へまとめた(screen の id は前と同じ) */}
      <View style={styles.screenRow}>
        {tab("gptlive", "修論の実験", screen === "gptlive")}
        {tab("front", "正面を試す", screen === "front")}
        {tab("distance", "距離を試す", screen === "distance")}
        {tab("jetson", "その他", isOther)}
      </View>
      {isOther && (
        <View style={[styles.screenRow, { marginTop: 0 }]}>
          {OTHER_SCREENS.map(([id, label]) => tab(id, label, screen === id, `other-${id}`))}
        </View>
      )}

      {screen === "bench" ? (
        <View style={styles.liveWrap}>
          <AutoBenchScreen />
        </View>
      ) : screen === "distance" ? (
        <View style={styles.liveWrap}>
          <DistanceScreen />
        </View>
      ) : screen === "gptlive" || screen === "front" ? (
        <View style={styles.liveWrap}>
          <GptLiveScreen key={screen} front={screen === "front"} onStopped={restoreSpeechAudioCategory} onVibrate={(pattern) => vibratePattern(pattern, 1.0)} />
        </View>
      ) : screen === "live" || screen === "thesis" ? (
        <View style={styles.liveWrap}>
          <GeminiLiveScreen
            key={screen}
            variant={screen === "thesis" ? "thesis" : "alone"}
            onVibrate={(pattern) => vibratePattern(pattern, 1.0)}
            onStopped={restoreSpeechAudioCategory}
          />
        </View>
      ) : mode === "test" ? (
        <>
          {targetName ? (
            <View style={styles.targetBox}>
              <Text style={styles.targetLabel}>ターゲット商品</Text>
              <Text style={styles.targetName}>{targetName}</Text>
            </View>
          ) : null}

          <View style={styles.dirBox}>
            <Text style={[styles.dirArrow, { color: dirColor[currentDir] || "#555" }]}>
              {dirArrow[currentDir] || "-"}
            </Text>
            <Text style={[styles.dirLabel, { color: dirColor[currentDir] || "#555" }]}>
              {dirLabel[currentDir] || currentDir}
            </Text>
          </View>

          <View style={styles.statusRow}>
            <Text style={[styles.statusDot, { color: statusColor }]}>{status}</Text>
            <Text style={styles.info}>  {commandCount}件</Text>
          </View>

          {confirmActive && (
            <View style={styles.confirmBox}>
              <Text style={styles.confirmText}>{confirmPromptText}</Text>
              <Text style={styles.confirmStatus}>
                {confirmListening ? "聞き取り中..." : "読み上げ中..."}
              </Text>
              {confirmTranscript ? (
                <Text style={styles.confirmTranscript}>認識: {confirmTranscript}</Text>
              ) : null}
            </View>
          )}

          {!isConnected && (
            <View style={styles.section}>
              <Text style={styles.label}>IP</Text>
              <TextInput
                style={styles.input}
                value={serverIp}
                onChangeText={setServerIp}
                keyboardType="numeric"
              />
              <Text style={styles.label}>Port</Text>
              <TextInput
                style={styles.input}
                value={port}
                onChangeText={setPort}
                keyboardType="numeric"
              />
            </View>
          )}

          <Pressable
            style={[styles.btn, { backgroundColor: isConnected ? "#F44336" : "#2196F3" }]}
            onPress={isConnected ? disconnect : connect}
          >
            <Text style={styles.btnText}>{isConnected ? "切断" : "接続"}</Text>
          </Pressable>

          <View style={styles.soundRow}>
            <Text style={styles.label}>GOAL音</Text>
            <Switch value={goalSound} onValueChange={setGoalSound} />
          </View>

          <Text style={styles.label}>振動テスト</Text>
          <View style={styles.testRow}>
            {["LEFT", "RIGHT", "UP", "DOWN", "FORWARD", "GOAL"].map((dir) => (
              <Pressable
                key={dir}
                style={styles.testBtn}
                onPress={() => testVibration(dir)}
              >
                <Text style={styles.testBtnText}>{dir}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : (
        <ScrollView contentContainerStyle={styles.expScroll} keyboardShouldPersistTaps="handled">
          <Text style={styles.expTitle}>振動間隔 予備実験</Text>

          {expPhase === "setup" && (
            <>
              <Text style={styles.label}>被験者ID</Text>
              <TextInput
                style={styles.input}
                value={subjectId}
                onChangeText={setSubjectId}
                placeholder="例: S01"
                placeholderTextColor="#666"
                autoCapitalize="characters"
              />
              <Text style={styles.expHint}>
                4方向 × 3間隔（200/500/1000ms）× 3反復 = 36試行{"\n"}
                振動が2回流れ、その間の無音区間を「短/中/長」で回答する
              </Text>
              <Pressable style={[styles.btn, { backgroundColor: "#607D8B" }]} onPress={runCalibration}>
                <Text style={styles.btnText}>キャリブレーション（短→中→長）</Text>
              </Pressable>
              <Pressable
                style={[styles.btn, { backgroundColor: subjectId.trim() ? "#2196F3" : "#444" }]}
                onPress={startExperiment}
                disabled={!subjectId.trim()}
              >
                <Text style={styles.btnText}>実験開始</Text>
              </Pressable>
            </>
          )}

          {expPhase === "calibration" && (
            <Text style={styles.expBig}>キャリブレーション中...</Text>
          )}

          {expPhase === "running" && trials[trialIndex] && (
            <>
              <Text style={styles.expProgress}>
                {trialIndex + 1} / {trials.length}
              </Text>
              <Text style={styles.expBig}>{isPlaying ? "振動再生中..." : "回答してください"}</Text>
              <View style={styles.answerRow}>
                {["短", "中", "長"].map((r) => (
                  <Pressable
                    key={r}
                    style={[styles.answerBtn, isPlaying && styles.answerBtnDisabled]}
                    onPress={() => onResponse(r)}
                    disabled={isPlaying}
                  >
                    <Text style={styles.answerBtnText}>{r}</Text>
                  </Pressable>
                ))}
              </View>
              <Pressable
                style={[styles.btn, { backgroundColor: "#555" }]}
                onPress={replayCurrent}
                disabled={isPlaying}
              >
                <Text style={styles.btnText}>再生し直す</Text>
              </Pressable>
            </>
          )}

          {expPhase === "done" && (
            <>
              <Text style={styles.expBig}>完了</Text>
              <Text style={styles.expProgress}>
                正答 {correctCount} / {responses.length}（{accuracy}%）
              </Text>
              <Pressable style={[styles.btn, { backgroundColor: "#4CAF50" }]} onPress={shareResults}>
                <Text style={styles.btnText}>結果を共有（JSONL）</Text>
              </Pressable>
              <Pressable style={[styles.btn, { backgroundColor: "#666" }]} onPress={resetExperiment}>
                <Text style={styles.btnText}>新しい被験者で再実施</Text>
              </Pressable>
            </>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screenRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8, marginTop: 30, marginBottom: 8 },
  screenBtn: { paddingVertical: 8, paddingHorizontal: 16, borderRadius: 8, backgroundColor: "#16213e" },
  liveWrap: { flex: 1, width: "100%" },
  container: {
    flex: 1,
    backgroundColor: "#1a1a2e",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  dirBox: {
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 20,
  },
  dirArrow: {
    fontSize: 120,
    fontWeight: "bold",
    lineHeight: 130,
  },
  dirLabel: {
    fontSize: 32,
    fontWeight: "bold",
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 10,
  },
  statusDot: {
    fontSize: 16,
    fontWeight: "bold",
  },
  soundRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 8,
  },
  targetBox: {
    backgroundColor: "#16213e",
    width: "100%",
    padding: 12,
    borderRadius: 8,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: "#2196F3",
    alignItems: "center",
  },
  targetLabel: {
    color: "#888",
    fontSize: 12,
    marginBottom: 4,
  },
  targetName: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "bold",
    textAlign: "center",
  },
  confirmBox: {
    backgroundColor: "#16213e",
    width: "100%",
    padding: 16,
    borderRadius: 8,
    marginBottom: 12,
    borderWidth: 2,
    borderColor: "#FF9800",
  },
  confirmText: {
    color: "#fff",
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 6,
  },
  confirmStatus: {
    color: "#FF9800",
    fontSize: 14,
  },
  confirmTranscript: {
    color: "#ccc",
    fontSize: 14,
    marginTop: 6,
  },
  section: {
    width: "100%",
    marginBottom: 20,
  },
  label: {
    color: "#aaa",
    fontSize: 14,
    marginBottom: 4,
    marginTop: 8,
  },
  input: {
    backgroundColor: "#16213e",
    color: "#fff",
    fontSize: 18,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#0f3460",
  },
  btn: {
    width: "100%",
    padding: 16,
    borderRadius: 8,
    alignItems: "center",
    marginVertical: 10,
  },
  btnText: {
    color: "#fff",
    fontSize: 18,
    fontWeight: "bold",
  },
  statusBox: {
    backgroundColor: "#16213e",
    width: "100%",
    padding: 16,
    borderRadius: 8,
    marginVertical: 10,
  },
  statusText: {
    fontSize: 20,
    fontWeight: "bold",
    marginBottom: 8,
  },
  info: {
    color: "#ccc",
    fontSize: 14,
    marginBottom: 2,
  },
  testRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 8,
  },
  testBtn: {
    backgroundColor: "#0f3460",
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
  },
  testBtnText: {
    color: "#fff",
    fontSize: 14,
    fontWeight: "bold",
  },
  modeRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 16,
    width: "100%",
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: "#16213e",
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#0f3460",
  },
  modeBtnActive: {
    backgroundColor: "#2196F3",
    borderColor: "#2196F3",
  },
  modeBtnText: {
    color: "#aaa",
    fontSize: 14,
    fontWeight: "bold",
  },
  modeBtnTextActive: {
    color: "#fff",
  },
  expScroll: {
    width: "100%",
    paddingVertical: 8,
  },
  expTitle: {
    color: "#fff",
    fontSize: 22,
    fontWeight: "bold",
    marginBottom: 16,
    textAlign: "center",
  },
  expHint: {
    color: "#aaa",
    fontSize: 13,
    lineHeight: 20,
    marginVertical: 12,
  },
  expProgress: {
    color: "#ccc",
    fontSize: 18,
    fontWeight: "bold",
    textAlign: "center",
    marginVertical: 8,
  },
  expBig: {
    color: "#fff",
    fontSize: 28,
    fontWeight: "bold",
    textAlign: "center",
    marginVertical: 20,
  },
  answerRow: {
    flexDirection: "row",
    gap: 10,
    marginVertical: 16,
    justifyContent: "center",
  },
  answerBtn: {
    flex: 1,
    paddingVertical: 28,
    backgroundColor: "#0f3460",
    borderRadius: 12,
    alignItems: "center",
    borderWidth: 2,
    borderColor: "#2196F3",
  },
  answerBtnDisabled: {
    backgroundColor: "#222",
    borderColor: "#444",
    opacity: 0.4,
  },
  answerBtnText: {
    color: "#fff",
    fontSize: 28,
    fontWeight: "bold",
  },
});
