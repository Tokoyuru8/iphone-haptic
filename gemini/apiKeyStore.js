// Gemini の API キーの保存場所(2026-12-08)
// キーはコードにも GitHub にも置かない。アプリの画面で貼り付け、iPhone のキーチェーンに保存する。
// THIS_DEVICE_ONLY: iCloud のバックアップや別の端末には移らない
import * as SecureStore from "expo-secure-store";

const KEY_NAME = "gemini_api_key";
const OPTIONS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export async function loadApiKey() {
  return SecureStore.getItemAsync(KEY_NAME, OPTIONS);
}

export async function saveApiKey(key) {
  await SecureStore.setItemAsync(KEY_NAME, key.trim(), OPTIONS);
}

export async function deleteApiKey() {
  await SecureStore.deleteItemAsync(KEY_NAME, OPTIONS);
}

// 画面に出すのは末尾4文字だけ
export function maskKey(key) {
  if (!key) return "未設定";
  return `****${key.slice(-4)}`;
}
