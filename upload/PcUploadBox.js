// 「PC に送る」欄(2026-12-08)。自動で測る画面と Gemini Live の画面の下に出す
// PC の住所と合言葉は、PC で「PCで受け取る.bat」を起動すると画面に出る
import { useEffect, useState, forwardRef, useImperativeHandle } from "react";
import { StyleSheet, Text, View, TextInput, Pressable } from "react-native";
import { loadPcSettings, savePcSettings, pingPc, listPendingRuns, uploadAllPending } from "./pcUpload";

// ref.current.refresh() で未送信の数を数え直せる
const PcUploadBox = forwardRef(function PcUploadBox({ disabled }, ref) {
  const [address, setAddress] = useState("");
  const [token, setToken] = useState("");
  const [msg, setMsg] = useState("");
  const [pending, setPending] = useState(0);
  const [busy, setBusy] = useState(false);

  const refresh = () => setPending(listPendingRuns().length);

  useImperativeHandle(ref, () => ({ refresh, setMsg }));

  useEffect(() => {
    loadPcSettings().then((s) => {
      setAddress(s.address);
      setToken(s.token);
    });
    refresh();
  }, []);

  const onSave = async () => {
    await savePcSettings(address, token);
    const r = await pingPc({ address, token });
    setMsg(r === true ? "保存した。PC につながった" : `保存した。ただし ${r}`);
  };

  const onSendPending = async () => {
    if (busy) return;
    setBusy(true);
    setMsg("送っています...");
    const r = await uploadAllPending({ address, token }, (s, n) => setMsg(`送っています... ${s}/${n}`));
    setMsg(r.leftRuns === 0 ? `送り終えた(${r.okRuns}回分)` : `${r.okRuns}回分送った。残り${r.leftRuns}回分(${r.error || "失敗"})`);
    refresh();
    setBusy(false);
  };

  return (
    <View style={styles.box}>
      <Text style={styles.title}>PC に送る(写真と結果)</Text>
      <View style={styles.row}>
        <TextInput style={[styles.input, styles.addr]} value={address} onChangeText={setAddress}
          placeholder="PC の住所 例 192.168.0.12:8765" placeholderTextColor="#666"
          autoCapitalize="none" autoCorrect={false} keyboardType="url" editable={!disabled} />
        <TextInput style={[styles.input, styles.token]} value={token} onChangeText={setToken}
          placeholder="合言葉" placeholderTextColor="#666" autoCapitalize="none" autoCorrect={false} editable={!disabled} />
      </View>
      <View style={styles.row}>
        <Pressable style={styles.btn} onPress={onSave} disabled={disabled}>
          <Text style={styles.btnText}>保存してつながるか確かめる</Text>
        </Pressable>
        <Pressable style={[styles.btn, pending === 0 && styles.dim]} onPress={onSendPending} disabled={disabled || busy || pending === 0}>
          <Text style={styles.btnText}>未送信を送る({pending}回分)</Text>
        </Pressable>
      </View>
      {msg ? <Text style={styles.msg}>{msg}</Text> : null}
    </View>
  );
});

export default PcUploadBox;

const styles = StyleSheet.create({
  box: { backgroundColor: "#111a2e", borderRadius: 8, padding: 10, gap: 8 },
  title: { color: "#ddd", fontSize: 14, fontWeight: "bold" },
  row: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  input: { backgroundColor: "#16213e", color: "#fff", borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8 },
  addr: { flex: 2, minWidth: 180 },
  token: { flex: 1, minWidth: 90 },
  btn: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 6, backgroundColor: "#0f3460" },
  dim: { opacity: 0.5 },
  btnText: { color: "#fff", fontSize: 13 },
  msg: { color: "#9fd", fontSize: 12 },
});
