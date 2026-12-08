// API キーの保存場所(2026-12-08)
// キーはコードにも GitHub にも置かない。アプリの画面で貼り付け、iPhone のキーチェーンに保存する。
// THIS_DEVICE_ONLY: iCloud のバックアップや別の端末には移らない
// provider: "gemini" か "openai"。キーは別々に保存する
import * as SecureStore from "expo-secure-store";

const KEY_NAMES = { gemini: "gemini_api_key", openai: "openai_api_key" };
const OPTIONS = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export async function loadApiKey(provider = "gemini") {
  return SecureStore.getItemAsync(KEY_NAMES[provider], OPTIONS);
}

export async function saveApiKey(provider, key) {
  await SecureStore.setItemAsync(KEY_NAMES[provider], key.trim(), OPTIONS);
}

export async function deleteApiKey(provider) {
  await SecureStore.deleteItemAsync(KEY_NAMES[provider], OPTIONS);
}

// 画面に出すのは末尾4文字だけ
export function maskKey(key) {
  if (!key) return "未設定";
  return `****${key.slice(-4)}`;
}
