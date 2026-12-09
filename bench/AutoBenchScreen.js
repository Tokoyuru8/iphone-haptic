// 自動で測る画面(2026-12-08)
// 使い方: iPhone を棚の前に固定 → 札(例「1m」「斜め右15」)と目的の商品を入れる → 「開始」
//   → 決まった間隔で写真を撮り、同じ写真を gpt-5.6-terra と Gemini に送る → 決まった回数で自動で止まる
// 記録: 1回(開始〜自動で止まる)ごとに pending/bench_<日時>_<札>/ に results.tsv(答えと秒数)と写真を書き、
//   終わったらノートPC に送る(upload/pcUpload.js)。届いたら iPhone から消す。届かなければ残して「未送信を送る」
// API キーは Gemini Live の画面で保存したもの(キーチェーン)をそのまま使う
import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View, TextInput, Pressable, Switch, Share, ScrollView } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { File } from "expo-file-system";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { loadApiKey, maskKey } from "../gemini/apiKeyStore";
import { askOpenAI, askGemini } from "./visionClients";
import { createRunDir, uploadRun, loadPcSettings } from "../upload/pcUpload";
import PcUploadBox from "../upload/PcUploadBox";
import {
  OPENAI_VISION_MODELS, GEMINI_VISION_MODELS, BENCH_WIDTH, BENCH_JPEG_QUALITY,
  INTERVAL_CHOICES_S, SHOTS_CHOICES, buildBenchPrompt, slantFromGaps,
} from "./visionConfig";

const KEEP_AWAKE_TAG = "auto-bench";
const HEADER = [
  "label", "shot", "time", "model", "ms", "ok", "n_products", "target_found",
  // 12/9 研究室: rows_visible・items_across を足した(距離がなくても近さが分かる目安を決めるため。旧はこの2列なし)
  "box_w", "box_h", "text_readable", "rows_visible", "items_across", "gap_left", "gap_right", "slant", "in_tokens", "out_tokens", "image", "products", "error",
].join("\t");

function stamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function clean(s) {
  return String(s ?? "").replace(/[\t\n\r]/g, " ");
}

// 1つの答えを TSV の1行にする
function toRow(label, shot, model, r, imageName) {
  const j = r.json || {};
  const box = Array.isArray(j.target_box) && j.target_box.length === 4 ? j.target_box.map(Number) : null;
  const products = Array.isArray(j.products) ? j.products : [];
  return [
    clean(label), shot, new Date().toLocaleTimeString("ja-JP"), model, r.ms, r.ok ? 1 : 0,
    products.length, j.target_found === true ? 1 : 0,
    box ? (box[2] - box[0]).toFixed(3) : "", box ? (box[3] - box[1]).toFixed(3) : "",
    j.text_readable === true ? 1 : j.text_readable === false ? 0 : "",
    clean(j.rows_visible), clean(j.items_across),
    clean(j.gap_left), clean(j.gap_right), slantFromGaps(j.gap_left, j.gap_right).side, r.inTokens ?? "", r.outTokens ?? "", imageName,
    clean(products.map((p) => p?.name).join(" / ")), clean(r.error),
  ].join("\t");
}

export default function AutoBenchScreen() {
  const [camPerm, requestCamPerm] = useCameraPermissions();
  const [openaiKey, setOpenaiKey] = useState(null);
  const [geminiKey, setGeminiKey] = useState(null);
  // どの ChatGPT を使うか(12/8 夜に3つへ。旧: gpt-5.6-terra だけの1つのスイッチ)
  const [useOpenai, setUseOpenai] = useState(Object.fromEntries(OPENAI_VISION_MODELS.map((o) => [o.model, true])));
  // どの Gemini を使うか(モデル名 → オン/オフ)
  const [useGemini, setUseGemini] = useState(Object.fromEntries(GEMINI_VISION_MODELS.map((g) => [g.model, true])));
  const [label, setLabel] = useState("");
  const [target, setTarget] = useState("");
  const [intervalS, setIntervalS] = useState(5);
  const [shots, setShots] = useState(12);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const [status, setStatus] = useState("停止");
  const [lines, setLines] = useState([]);
  const [runName, setRunName] = useState("");

  const cameraRef = useRef(null);
  const stopRef = useRef(false);
  const rowsRef = useRef([]); // 書き出し用の全行(この画面を開いてからの全部。ヘッダーなし)
  const runRowsRef = useRef([]); // 今の回の行
  const logFileRef = useRef(null);
  const imgDirRef = useRef(null); // 今の回のフォルダ(写真と results.tsv)
  const pcBoxRef = useRef(null);

  useEffect(() => {
    loadApiKey("openai").then(setOpenaiKey);
    loadApiKey("gemini").then(setGeminiKey);
    return () => {
      stopRef.current = true;
      deactivateKeepAwake(KEEP_AWAKE_TAG);
    };
  }, []);

  const pushLine = (t) => setLines((prev) => [...prev.slice(-20), t]);

  // 開始のたびに、その回のフォルダを作る
  const makeRunFiles = (lbl) => {
    const safeLabel = clean(lbl).replace(/[\\/:*?"<>| ]/g, "_") || "nolabel";
    const name = `bench_${stamp(new Date())}_${safeLabel}`;
    try {
      const dir = createRunDir(name);
      imgDirRef.current = dir;
      logFileRef.current = new File(dir, "results.tsv");
      logFileRef.current.create({ overwrite: true });
      runRowsRef.current = [];
      setRunName(name);
      return dir;
    } catch (e) {
      pushLine(`保存の準備に失敗: ${e?.message}`);
      return null;
    }
  };

  const saveLog = () => {
    if (!logFileRef.current) return;
    try {
      logFileRef.current.write([HEADER, ...runRowsRef.current].join("\n"));
    } catch (_) {}
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const takeShot = async (shotNo) => {
    const photo = await cameraRef.current.takePictureAsync({ quality: 0.8, shutterSound: false });
    const ctx = ImageManipulator.manipulate(photo.uri).resize({ width: BENCH_WIDTH });
    const ref = await ctx.renderAsync();
    const img = await ref.saveAsync({ format: SaveFormat.JPEG, compress: BENCH_JPEG_QUALITY, base64: true });
    ctx.release();
    ref.release();
    try { new File(photo.uri).delete(); } catch (_) {}
    // 送った写真は残す(枠が合っているか、あとで見て確かめるため)
    const safeLabel = clean(label).replace(/[\\/:*?"<>| ]/g, "_") || "nolabel";
    const imageName = `${safeLabel}_${String(shotNo).padStart(2, "0")}_${Date.now() % 100000}.jpg`;
    try {
      new File(img.uri).move(new File(imgDirRef.current, imageName));
    } catch (_) {
      try { new File(img.uri).delete(); } catch (_) {}
    }
    return { base64: img.base64, imageName };
  };

  const start = async () => {
    if (running) return;
    if (!camPerm?.granted) {
      const r = await requestCamPerm();
      if (!r.granted) return;
    }
    const models = [];
    if (openaiKey) {
      for (const o of OPENAI_VISION_MODELS) {
        if (useOpenai[o.model]) models.push({ name: o.model, ask: (p, b) => askOpenAI(openaiKey, p, b, o.model, o.reasoningEffort) });
      }
    }
    if (geminiKey) {
      for (const g of GEMINI_VISION_MODELS) {
        if (useGemini[g.model]) models.push({ name: g.model, ask: (p, b) => askGemini(geminiKey, g.model, g.thinkingLevel, p, b) });
      }
    }
    if (models.length === 0) {
      setStatus("送れるモデルがない(キーかスイッチを確認)");
      return;
    }
    const lbl = label.trim() || "nolabel";
    const runDir = makeRunFiles(lbl);
    if (!runDir) return;
    stopRef.current = false;
    setRunning(true);
    setDone(0);
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    const prompt = buildBenchPrompt(target);
    pushLine(`--- ${lbl}(${intervalS}秒ごと × ${shots}回、${models.map((m) => m.name).join(" と ")})`);
    // カメラが立ち上がるまで少し待つ
    setStatus("カメラの準備中...");
    await sleep(1500);

    for (let i = 1; i <= shots && !stopRef.current; i++) {
      const t0 = Date.now();
      setStatus(`${i} / ${shots} 回目`);
      try {
        const { base64, imageName } = await takeShot(i);
        // 同じ写真を両方に同時に送る
        const results = await Promise.all(models.map((m) => m.ask(prompt, base64)));
        results.forEach((r, k) => {
          const row = toRow(lbl, i, models[k].name, r, imageName);
          rowsRef.current.push(row);
          runRowsRef.current.push(row);
          const j = r.json || {};
          pushLine(
            `${i} ${models[k].name}: ${(r.ms / 1000).toFixed(2)}秒 ` +
            (r.ok
              ? `商品${(j.products || []).length}個 目的${j.target_found ? "あり" : "なし"} 文字${j.text_readable ? "読める" : "読めない"} ${slantFromGaps(j.gap_left, j.gap_right).side}`
              : `失敗 ${r.error}`),
          );
        });
        saveLog();
      } catch (e) {
        pushLine(`${i}: カメラの失敗 ${e?.message}`);
      }
      setDone(i);
      // 次を撮るのは「前を撮ってから決めた間隔」たってから。答えが遅ければ、返ってきたらすぐ
      const wait = intervalS * 1000 - (Date.now() - t0);
      if (i < shots && wait > 0 && !stopRef.current) await sleep(wait);
    }
    deactivateKeepAwake(KEEP_AWAKE_TAG);
    const stopped = stopRef.current;
    // この回を PC に送る
    logFileRef.current = null;
    imgDirRef.current = null;
    setStatus("PC に送っています...");
    const up = await uploadRun(runDir, await loadPcSettings(), (s, n) => setStatus(`PC に送っています... ${s}/${n}`));
    pcBoxRef.current?.refresh();
    const head = stopped ? "途中で止めた" : "終わった";
    setStatus(up.ok ? `${head}。PC に送った(置き直して札を変えて、もう一度開始)` : `${head}。PC に送れなかった(${up.error})。iPhone に残してある`);
    setRunning(false);
  };

  const stop = () => {
    stopRef.current = true;
    setStatus("止めています(今の1回が終わったら止まる)");
  };

  const share = () => {
    Share.share({ message: [HEADER, ...rowsRef.current].join("\n") });
  };

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.title}>自動で測る(画像認識の比べ)</Text>

      <View style={styles.cameraBox}>
        <CameraView ref={cameraRef} style={styles.camera} facing="back" animateShutter={false} />
      </View>

      <Text style={styles.status}>{status}{running ? `(${done}/${shots})` : ""}</Text>

      <View style={styles.row}>
        <Text style={styles.label}>札(置き方)</Text>
        <TextInput style={[styles.input, styles.flex]} value={label} onChangeText={setLabel}
          placeholder="例: 1m / 斜め右15 / 棚2正面" placeholderTextColor="#666" editable={!running} />
      </View>
      <View style={styles.row}>
        <Text style={styles.label}>目的の商品</Text>
        <TextInput style={[styles.input, styles.flex]} value={target} onChangeText={setTarget}
          placeholder="例: ネスカフェ ゴールドブレンド" placeholderTextColor="#666" editable={!running} />
      </View>

      <View style={styles.row}>
        <Text style={styles.label}>間隔</Text>
        {INTERVAL_CHOICES_S.map((s) => (
          <Pressable key={s} style={[styles.choice, intervalS === s && styles.choiceOn]} onPress={() => !running && setIntervalS(s)}>
            <Text style={styles.choiceText}>{s}秒</Text>
          </Pressable>
        ))}
        <Text style={styles.label}>回数</Text>
        {SHOTS_CHOICES.map((n) => (
          <Pressable key={n} style={[styles.choice, shots === n && styles.choiceOn]} onPress={() => !running && setShots(n)}>
            <Text style={styles.choiceText}>{n}回</Text>
          </Pressable>
        ))}
      </View>

      {OPENAI_VISION_MODELS.map((o) => (
        <View key={o.model} style={styles.row}>
          <Text style={styles.label}>{o.model}(考える深さ {o.reasoningEffort}、キー {maskKey(openaiKey)})</Text>
          <Switch value={useOpenai[o.model]} onValueChange={(v) => setUseOpenai((prev) => ({ ...prev, [o.model]: v }))} disabled={running} />
        </View>
      ))}
      {GEMINI_VISION_MODELS.map((g) => (
        <View key={g.model} style={styles.row}>
          <Text style={styles.label}>{g.model}(考える深さ {g.thinkingLevel || "既定"}、キー {maskKey(geminiKey)})</Text>
          <Switch value={useGemini[g.model]} onValueChange={(v) => setUseGemini((prev) => ({ ...prev, [g.model]: v }))} disabled={running} />
        </View>
      ))}
      <Text style={styles.info}>キーは Gemini Live の画面で保存したものを使う</Text>

      <Pressable style={[styles.bigBtn, running ? styles.stopBtn : styles.startBtn]} onPress={running ? stop : start}>
        <Text style={styles.bigBtnText}>{running ? "止める" : "開始"}</Text>
      </Pressable>

      {runName ? <Text style={styles.info}>この回: {runName}</Text> : null}

      <View style={styles.transcript}>
        {lines.map((l, i) => (
          <Text key={i} style={styles.line}>{l}</Text>
        ))}
      </View>

      <View style={styles.rowBtns}>
        <Pressable style={styles.smallBtn} onPress={share}>
          <Text style={styles.smallBtnText}>結果を書き出す</Text>
        </Pressable>
      </View>

      <PcUploadBox ref={pcBoxRef} disabled={running} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { padding: 12, gap: 10, paddingBottom: 60 },
  title: { color: "#fff", fontSize: 18, fontWeight: "bold" },
  cameraBox: { height: 260, borderRadius: 8, overflow: "hidden", backgroundColor: "#000" },
  camera: { flex: 1 },
  status: { color: "#9fd", fontSize: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  rowBtns: { flexDirection: "row", gap: 10 },
  label: { color: "#ddd", fontSize: 14 },
  info: { color: "#aaa", fontSize: 12 },
  flex: { flex: 1 },
  input: { backgroundColor: "#16213e", color: "#fff", borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8, minWidth: 120 },
  choice: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 6, backgroundColor: "#16213e" },
  choiceOn: { backgroundColor: "#0f3460", borderWidth: 1, borderColor: "#9fd" },
  choiceText: { color: "#fff" },
  bigBtn: { paddingVertical: 16, borderRadius: 10, alignItems: "center" },
  startBtn: { backgroundColor: "#1b7f3a" },
  stopBtn: { backgroundColor: "#a12" },
  bigBtnText: { color: "#fff", fontSize: 20, fontWeight: "bold" },
  transcript: { backgroundColor: "#111", borderRadius: 8, padding: 8, minHeight: 120 },
  line: { color: "#ccc", fontSize: 12 },
  smallBtn: { paddingVertical: 8, paddingHorizontal: 14, borderRadius: 6, backgroundColor: "#16213e" },
  smallBtnText: { color: "#fff" },
});
