// 1回分(開始〜停止)の写真と結果を、ノートPC に送る仕組み(2026-12-08)
// PC 側は tools/phone_log_receiver.py(「PCで受け取る.bat」で起動)
// 流れ: 各画面は Documents/pending/<回の名前>/ に写真と結果を書く → 停止したら uploadRun() →
//       全部届いたら iPhone から消す。届かなければ残し、「未送信を送る」であとから送る
import * as SecureStore from "expo-secure-store";
import { File, Directory, Paths } from "expo-file-system";

const OPTIONS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const K_ADDR = "pc_upload_address";
const K_TOKEN = "pc_upload_token";
const TIMEOUT_MS = 15000;

export async function loadPcSettings() {
  const [address, token] = await Promise.all([
    SecureStore.getItemAsync(K_ADDR, OPTIONS),
    SecureStore.getItemAsync(K_TOKEN, OPTIONS),
  ]);
  return { address: address || "", token: token || "" };
}

export async function savePcSettings(address, token) {
  await SecureStore.setItemAsync(K_ADDR, address.trim(), OPTIONS);
  await SecureStore.setItemAsync(K_TOKEN, token.trim(), OPTIONS);
}

function baseUrl(address) {
  const a = address.trim().replace(/\/+$/, "");
  return a.startsWith("http") ? a : `http://${a}`;
}

async function fetchWithTimeout(url, opts) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// PC につながるか確かめる。true / エラーの文
export async function pingPc({ address, token }) {
  if (!address) return "PC の住所が未設定";
  try {
    const res = await fetchWithTimeout(`${baseUrl(address)}/ping`, { headers: { "X-Token": token } });
    if (res.ok) return true;
    if (res.status === 403) return "合言葉が違う";
    return `PC の返事 ${res.status}`;
  } catch (e) {
    return "PC が見つからない(同じ Wi-Fi か、受け取りが起動しているか確認)";
  }
}

// 送る前の回を置く場所
export function pendingRoot() {
  const d = new Directory(Paths.document, "pending");
  if (!d.exists) d.create();
  return d;
}

// 新しい回のフォルダを作る(名前は「画面_日時_札」など)
export function createRunDir(runName) {
  const d = new Directory(pendingRoot(), runName);
  if (!d.exists) d.create();
  return d;
}

function listFiles(dir, prefix = "") {
  const out = [];
  for (const item of dir.list()) {
    if (item instanceof Directory) {
      out.push(...listFiles(item, `${prefix}${item.name}/`));
    } else {
      out.push({ file: item, rel: `${prefix}${item.name}` });
    }
  }
  return out;
}

// 1回分を送る。全部届いたらフォルダを消す。{ ok, sent, failed, error }
export async function uploadRun(runDir, settings, onProgress) {
  const { address, token } = settings;
  if (!address) return { ok: false, sent: 0, failed: 0, error: "PC の住所が未設定" };
  // 12/24: 中身が空のファイルは PC が 400 を返し、その回がずっと「未送信」に残る。送らずに片付ける
  const files = listFiles(runDir).filter(({ file }) => {
    if (file.size !== 0) return true;
    try { file.delete(); } catch (_) {}
    return false;
  });
  let sent = 0;
  let failed = 0;
  let lastError = null;
  for (const { file, rel } of files) {
    try {
      const b64 = await file.base64();
      const res = await fetchWithTimeout(`${baseUrl(address)}/upload`, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain",
          "X-Token": token,
          "X-Run": runDir.name,
          "X-File": rel,
          "X-Encoding": "base64",
        },
        body: b64,
      });
      if (!res.ok) {
        failed++;
        lastError = res.status === 403 ? "合言葉が違う" : `PC の返事 ${res.status}`;
        if (res.status === 403) break;
      } else {
        sent++;
        // 届いたものから消す(途中で切れても、送り直すのは残りだけで済む)
        try { file.delete(); } catch (_) {}
      }
    } catch (e) {
      failed++;
      lastError = "PC が見つからない";
      break; // つながらないなら残りも無理なので、まとめてあとで送る
    }
    onProgress?.(sent, files.length);
  }
  const ok = failed === 0 && sent === files.length;
  if (ok) {
    try { runDir.delete(); } catch (_) {}
  }
  return { ok, sent, failed, error: lastError };
}

// まだ送っていない回の一覧
export function listPendingRuns() {
  try {
    return pendingRoot().list().filter((d) => d instanceof Directory);
  } catch (_) {
    return [];
  }
}

// 未送信を全部送る。{ okRuns, leftRuns, error }
export async function uploadAllPending(settings, onProgress) {
  const runs = listPendingRuns();
  let okRuns = 0;
  let error = null;
  for (const r of runs) {
    const res = await uploadRun(r, settings, onProgress);
    if (res.ok) okRuns++;
    else {
      error = res.error;
      if (res.error === "PC が見つからない" || res.error === "合言葉が違う") break;
    }
  }
  return { okRuns, leftRuns: listPendingRuns().length, error };
}
