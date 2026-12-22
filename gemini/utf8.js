// UTF-8 のバイト列を文字列にする(2026-12-22)
// Gemini Live の返事は ArrayBuffer で届く。1バイトを1文字として読むと日本語が文字化けする
// Hermes の TextDecoder に頼らず自前で持つ(liveAudio.js の base64 と同じ考え方)
export function utf8ToString(bytes) {
  let out = "";
  let buf = [];
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i++];
    let cp;
    if (b < 0x80) cp = b;
    else if (b < 0xe0) cp = ((b & 31) << 6) | (bytes[i++] & 63);
    else if (b < 0xf0) cp = ((b & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
    else cp = ((b & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
    if (cp > 0xffff) {
      cp -= 0x10000;
      buf.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
    } else buf.push(cp);
    // 音声の返事は長いので、少しずつ文字列にする(一度に渡すと引数が多すぎて落ちる)
    if (buf.length >= 4096) {
      out += String.fromCharCode.apply(null, buf);
      buf = [];
    }
  }
  return out + String.fromCharCode.apply(null, buf);
}
