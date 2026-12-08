// Gemini Live 単体の条件で使う画面(2026-12-08)
// 2026-12-08 追記: 上のボタンで Gemini と ChatGPT(OpenAI Realtime API) を切り替えられる
// iPhone の背面カメラ → 1秒に1枚 Gemini へ。マイクの声も送る。返ってきた音声を再生する。
// 振動はスイッチで入れる(Gemini から vibrate 関数が呼ばれたら鳴らす)
import { useEffect, useRef, useState } from "react";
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
  INPUT_SAMPLE_RATE, OPENAI_MODEL, OPENAI_SAMPLE_RATE, OPENAI_NOISE_REDUCTION, PLAYBACK_GAIN,
} from "./liveConfig";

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

export default function GeminiLiveScreen({ onVibrate, onStopped }) {
  const [provider, setProvider] = useState("gemini");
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
    const session = sessionRef.current;
    if (!cameraRef.current || !session || !session.ready || capturingRef.current) return;
    capturingRef.current = true;
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.7, shutterSound: false });
      const ctx = ImageManipulator.manipulate(photo.uri).resize({ width: FRAME_WIDTH });
      const ref = await ctx.renderAsync();
      const img = await ref.saveAsync({ format: SaveFormat.JPEG, compress: FRAME_JPEG_QUALITY, base64: true });
      if (img.base64 && session.sendFrame(img.base64)) setFramesSent((n) => n + 1);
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
    const runName = `live_${sid}_${stamp(new Date())}`;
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
    addLog("start", `subject=${sid} provider=${P.label} model=${P.model} instruction=${useInstruction} vibrate=${useVibrate} proactiveVideo=${proactiveVideo} gain=${PLAYBACK_GAIN}${provider === "openai" ? ` noise=${OPENAI_NOISE_REDUCTION}` : ""}`);

    const audio = new LiveAudio();
    audioRef.current = audio;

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
            }
            if (geminiLineRef.current) {
              pushLine(`${P.label}: ${geminiLineRef.current}`);
              addLog("model", geminiLineRef.current);
            }
            geminiLineRef.current = "";
            userLineRef.current = "";
          }
        },
        onToolCall: (name, args) => {
          addLog("tool", `${name} ${JSON.stringify(args)}`);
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
      { useInstruction, useVibrateTool: useVibrate, proactiveVideo }
    );
    sessionRef.current = session;

    try {
      await audio.start(
        (b64, mime) => session.sendAudio(b64, mime),
        (err) => addLog("error", `マイク: ${err}`),
        provider === "openai" ? OPENAI_SAMPLE_RATE : INPUT_SAMPLE_RATE,
        provider === "openai"
      );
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
    clockRef.current = setInterval(() => setElapsed(Math.floor((Date.now() - startTimeRef.current) / 1000)), 1000);
    setRunning(true);
  };

  // reason: 何がきっかけで止まったか(2026-12-08、開始0.6秒で止まった件を調べるためログに残す)
  const stopAll = async (reason = "不明") => {
    if (frameTimerRef.current) clearInterval(frameTimerRef.current);
    if (clockRef.current) clearInterval(clockRef.current);
    frameTimerRef.current = null;
    clockRef.current = null;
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

  return (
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

      <View style={styles.cameraBox}>
        <CameraView ref={cameraRef} style={styles.camera} facing="back" animateShutter={false} active={running} />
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
      <View style={styles.row}>
        <Text style={styles.label}>誘導の指示文を使う</Text>
        <Switch value={useInstruction} onValueChange={setUseInstruction} disabled={running} />
      </View>
      {provider === "gemini" && (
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
  markText: { color: "#fff", fontSize: 14, fontWeight: "bold" },
  input: { backgroundColor: "#16213e", color: "#fff", borderRadius: 6, padding: 10, marginVertical: 6 },
});
