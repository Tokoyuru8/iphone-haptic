// 「距離を試す」タブ(2026-12-24 レオ「スマホからの奥行きが一番知りたい距離」)
// ARKit で出した奥行きを、メジャー・映っている段の数・商品の大きさと比べる。GPT-Live は動かさない
// 結果は log.tsv(mark の行が、記録ボタンを押した時の値)と frames/ の写真
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { File, Directory } from "expo-file-system";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useCameraPermissions } from "expo-camera";
import ArDistance from "../modules/ar-distance";
import { loadApiKey } from "../gemini/apiKeyStore";
import { createRunDir, uploadRun, loadPcSettings } from "../upload/pcUpload";
import PcUploadBox from "../upload/PcUploadBox";
import { judgeFrame } from "./liveAssist";
import { findByExactName } from "./storeDb";
import { makeOrigin, motionFrom, summarize, widthDepth } from "./distanceCalc";
import { SIZES, sizeDistance } from "./sizeDistance";

const TAG = "distance";
const VLM = "gpt-5.6-terra";
const MARK_MS = 2000; // 記録を押してから、この間の値の真ん中を取る
const PHOTO_MS = 3000;
const TAPES = [30, 50, 70, 100];
// 大きさから出す計算を比べる商品(箱・箱・袋・ボトル)
const ITEMS = [
  ["ふわラテ ハーフ(棚1)", "Nestlé Japan Excella Fluffy Latte Half 26 sticks"],
  ["コーンフレーク 砂糖(棚2)", "Topvalu Best Price Corn Flakes Sugar 300g"],
  // 12/27: 寸法を調べてある商品は sizes.json から並べる(旧: ハインツとレノアをここに書いていた)
  ...Object.entries(SIZES).map(([name, s]) => [s.label, name]),
];
const REASON = {
  initializing: "準備中。カートを棚に沿って、ゆっくり横に動かす",
  insufficientFeatures: "目印が足りない。商品が映る所へ動かす",
  excessiveMotion: "動きが速い。ゆっくり動かす",
  relocalizing: "場所を探し直している",
};
const cm = (v) => (Number.isFinite(v) ? `${v.toFixed(0)}cm` : "-");
const two = (n) => String(n).padStart(2, "0");
const stamp = (d) => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

export default function DistanceScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const [running, setRunning] = useState(false);
  const [now, setNow] = useState(null);
  const [status, setStatus] = useState("止まっている");
  const [tape, setTape] = useState("50");
  const [item, setItem] = useState(null);
  const [width, setWidth] = useState("");
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const view = useRef(null);
  const box = useRef(null);
  const run = useRef(null);

  const save = (r) => { try { r.file.write(["time_s\tkind\ttext", ...r.log].join("\n")); } catch (_) {} };
  const add = (kind, text) => {
    const r = run.current;
    if (r) r.log.push(`${((Date.now() - r.startAt) / 1000).toFixed(1)}\t${kind}\t${String(text).replace(/[\t\r\n]+/g, " ")}`);
  };

  const photo = async (r) => {
    const t = ((Date.now() - r.startAt) / 1000).toFixed(1).padStart(6, "0");
    const p = await view.current?.capture();
    if (!p?.b64) return null;
    new File(r.frames, `t${t}.jpg`).write(p.b64, { encoding: "base64" });
    return { ...p, t };
  };

  const start = async () => {
    if (!permission?.granted && !(await requestPermission()).granted) return setStatus("カメラの許可がない");
    const dir = createRunDir(`distance_noid_${stamp(new Date())}`);
    const frames = new Directory(dir, "frames");
    frames.create();
    const file = new File(dir, "log.tsv");
    file.create();
    run.current = { dir, frames, file, log: [], startAt: Date.now(), ups: [], origin: null, loggedAt: 0, firstAt: null, last: null };
    add("start", `app=${(process.env.EXPO_PUBLIC_GIT_SHA || "dev").slice(0, 7)} stage=DISTANCE`);
    save(run.current);
    activateKeepAwakeAsync(TAG).catch(() => {});
    setRows([]);
    setNow(null);
    setStatus("始めている");
    setRunning(true);
  };

  const stop = async () => {
    const r = run.current;
    if (!r) return;
    add("stop", "停止");
    save(r);
    run.current = null;
    setRunning(false);
    deactivateKeepAwake(TAG).catch?.(() => {});
    setStatus("PC に送っている");
    try {
      const up = await uploadRun(r.dir, await loadPcSettings());
      setStatus(up.ok ? `PC に送った(${up.sent}個)` : `PC に送れなかった: ${up.error}。「未送信を送る」で送れる`);
    } catch (e) {
      setStatus(`PC に送れなかった: ${String(e?.message || e).slice(0, 80)}`);
    }
    box.current?.refresh();
  };

  // 画面を離れたら、記録を残して終わる(送るのは「未送信を送る」)
  useEffect(() => () => {
    if (!run.current) return;
    save(run.current);
    run.current = null;
    try { deactivateKeepAwake(TAG).catch?.(() => {}); } catch (_) {}
  }, []);

  // 動いている間、3秒ごとに写真を残す
  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => { if (run.current) photo(run.current).catch(() => {}); }, PHOTO_MS);
    return () => clearInterval(id);
  }, [running]);

  const onUpdate = ({ nativeEvent: e }) => {
    const r = run.current;
    if (!r) return;
    if (e.state === "error") {
      add("error", e.message);
      return setStatus(`エラー: ${e.message}`);
    }
    const at = Date.now();
    if (e.state === "normal" && !r.origin) {
      r.origin = makeOrigin(e);
      r.firstAt = at;
      add("ready", `${((at - r.startAt) / 1000).toFixed(1)}秒で測れる状態になった`);
    }
    const u = { ...e, at, ...motionFrom(r.origin, e) };
    r.last = u;
    r.ups = [...r.ups.filter((x) => at - x.at < 10000), u];
    if (at - r.loggedAt >= 500) {
      r.loggedAt = at;
      const { at: _a, pos, fwd, ...rest } = u;
      add("ar", JSON.stringify({ ...rest, pos, fwd }, (_, v) => (typeof v === "number" ? Math.round(v * 10000) / 10000 : v)));
      save(r);
    }
    setNow(u);
    setStatus(e.state === "normal" ? "測れる" : REASON[e.reason] || "準備中");
  };

  const mark = async () => {
    const r = run.current;
    if (!r || busy) return;
    const real = Number(tape);
    const w = Number(width);
    setBusy(true);
    try {
      const t0 = Date.now();
      const p = await photo(r);
      await new Promise((ok) => setTimeout(ok, MARK_MS));
      const s = summarize(r.ups.filter((u) => u.at >= t0));
      const row = { id: t0, real, ...s };
      add("mark", JSON.stringify({ tape_cm: real, photo: p?.t, fRatio: p?.fRatio, ...s }));
      save(r);
      setRows((a) => [row, ...a]);
      const target = item && findByExactName(item);
      const key = target && p && (await loadApiKey("openai"));
      if (key) {
        const j = await judgeFrame(VLM, { openai: key }, target, p.b64);
        // 幅を手で入れたとき = 幅から。調べた寸法があるとき = ③と同じ計算(立っていれば高さから)
        const size = j.ok ? widthDepth(p.fRatio, w, j.box) : null;
        const auto = j.ok ? sizeDistance(SIZES[item], j.box, { f: p.fRatio, aspect: p.aspect }) : null;
        if (run.current === r) {
          add("vlm", JSON.stringify({ tape_cm: real, photo: p.t, target: item, width_cm: w || null, ok: j.ok, ms: j.ms, rows: j.rows, box: j.box, size_cm: size, auto, aspect: p.aspect, error: j.error }));
          save(r);
        }
        setRows((a) => a.map((x) => (x.id === t0 ? { ...x, size, auto, seenRows: j.rows, vlmError: j.ok ? null : j.error } : x)));
      }
    } catch (e) {
      add("error", String(e?.message || e));
      setStatus(`記録できなかった: ${String(e?.message || e).slice(0, 80)}`);
    }
    setBusy(false);
  };

  const zero = () => {
    const r = run.current;
    if (!r?.last || r.last.state !== "normal") return;
    r.origin = makeOrigin(r.last);
    add("zero", "ここを0にした");
  };

  const chip = (key, label, on, press) => (
    <Pressable key={key} style={[styles.chip, on && styles.chipOn]} onPress={press}><Text style={styles.chipText}>{label}</Text></Pressable>
  );
  const ok = now?.state === "normal";

  return (
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <View style={styles.camera}>
        <ArDistance ref={view} style={StyleSheet.absoluteFill} running={running} onUpdate={onUpdate} />
        <View pointerEvents="none" style={styles.cross}><Text style={styles.crossText}>+</Text></View>
      </View>
      <Text style={styles.status}>{status}</Text>
      <Text style={styles.big}>{ok ? cm(now.p20 * 100) : "-"}</Text>
      <Text style={styles.info}>スマホから手前の物までの奥行き(真ん中あたりの点 {now?.n ?? 0}個)</Text>
      <Text style={styles.info}>真ん中の1点 {ok ? cm(now.ray * 100) : "-"} / 棚の面 {ok ? cm(now.plane * 100) : "-"}</Text>
      <Text style={styles.info}>
        棚の面との角度 {ok && Number.isFinite(now.planeDeg) ? `${now.planeDeg.toFixed(0)}度` : "-"} / 横の動き {ok ? cm(now.side) : "-"} / 向きの変化 {ok && Number.isFinite(now.turn) ? `${now.turn.toFixed(0)}度` : "-"}
      </Text>

      <Pressable style={[styles.btn, running ? styles.stop : styles.start]} onPress={running ? stop : start} disabled={busy}>
        <Text style={styles.btnText}>{running ? "停止" : "開始"}</Text>
      </Pressable>

      <Text style={styles.label}>メジャーで測った距離(スマホのレンズから棚板の手前のふち、cm)</Text>
      <View style={styles.wrap}>
        {TAPES.map((v) => chip(v, `${v}`, tape === String(v), () => setTape(String(v))))}
        <TextInput style={styles.input} value={tape} onChangeText={setTape} keyboardType="decimal-pad" />
      </View>
      <Pressable style={[styles.btn, styles.mark, (!running || !ok || busy || !(Number(tape) > 0)) && styles.dim]} onPress={mark}
        disabled={!running || !ok || busy || !(Number(tape) > 0)}>
        <Text style={styles.btnText}>{busy ? "記録中。動かさない" : "この距離で記録"}</Text>
      </Pressable>
      <Pressable style={[styles.chip, !ok && styles.dim]} onPress={zero} disabled={!ok}><Text style={styles.chipText}>横の動きと向きを、ここで0にする</Text></Pressable>

      {rows.map((x) => (
        <Text key={x.id} style={styles.line}>
          実際 {x.real} → 手前 {cm(x.p20)}・1点 {cm(x.ray)}・面 {cm(x.plane)}
          {x.size !== undefined ? `・幅から ${cm(x.size)}・③の計算 ${x.auto?.cm != null ? `${cm(x.auto.cm)}(${x.auto.pose})` : x.auto?.why || "-"}・段 ${x.seenRows ?? "-"}` : ""}{x.vlmError ? `(VLM: ${x.vlmError})` : ""}
        </Text>
      ))}

      <Text style={styles.label}>商品の大きさとも比べる(選ぶと、記録のときに VLM へ写真を1枚送る)</Text>
      <View style={styles.wrap}>{ITEMS.map(([label, name]) => chip(name, label, item === name, () => setItem(item === name ? null : name)))}</View>
      <View style={styles.wrap}>
        <Text style={styles.label}>その商品の本当の幅(cm、入れなくてもよい)</Text>
        <TextInput style={styles.input} value={width} onChangeText={setWidth} keyboardType="decimal-pad" />
      </View>
      <PcUploadBox ref={box} disabled={running} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingVertical: 10, gap: 6 },
  camera: { height: 300, width: 225, alignSelf: "center", borderRadius: 8, overflow: "hidden", backgroundColor: "#000" },
  cross: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center" },
  crossText: { color: "#ff0", fontSize: 28 },
  status: { color: "#4ecca3", fontSize: 16, textAlign: "center" },
  big: { color: "#fff", fontSize: 64, fontWeight: "bold", textAlign: "center" },
  info: { color: "#ccc", fontSize: 13, textAlign: "center" },
  btn: { paddingVertical: 16, borderRadius: 10, alignItems: "center" },
  start: { backgroundColor: "#4ecca3" },
  stop: { backgroundColor: "#e94560" },
  mark: { backgroundColor: "#0f3460", borderWidth: 2, borderColor: "#4ecca3" },
  btnText: { color: "#fff", fontSize: 20, fontWeight: "bold" },
  dim: { opacity: 0.4 },
  label: { color: "#ddd", fontSize: 14 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" },
  chip: { backgroundColor: "#16213e", paddingVertical: 10, paddingHorizontal: 12, borderRadius: 8, borderWidth: 2, borderColor: "#16213e" },
  chipOn: { borderColor: "#4ecca3" },
  chipText: { color: "#fff", fontSize: 14 },
  input: { minWidth: 70, backgroundColor: "#16213e", color: "#fff", borderRadius: 6, padding: 10 },
  line: { color: "#eee", fontSize: 14 },
});
