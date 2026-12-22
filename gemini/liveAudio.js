// Gemini Live 用の音声(2026-12-08)
// マイク → 16bit PCM にして送る。返ってきた 24kHz の 16bit PCM を途切れずに再生する。
// 使うライブラリ: react-native-audio-api (Web Audio API と同じ形)
import { AudioContext, AudioRecorder, AudioManager } from "react-native-audio-api";
import { INPUT_SAMPLE_RATE, OUTPUT_SAMPLE_RATE } from "./liveConfig";
import { VoiceLevel } from "./voiceLevel";

// --- base64 <-> バイト列(Hermes の atob/btoa に頼らず自前で持つ) ---
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = new Uint8Array(128);
for (let i = 0; i < B64.length; i++) B64_LOOKUP[B64.charCodeAt(i)] = i;

export function bytesToBase64(bytes) {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  if (i < bytes.length) {
    const n = (bytes[i] << 16) | ((i + 1 < bytes.length ? bytes[i + 1] : 0) << 8);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=";
    out += "=";
  }
  return out;
}

export function base64ToBytes(b64) {
  const clean = b64.replace(/[^A-Za-z0-9+/]/g, "");
  const len = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(len);
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (B64_LOOKUP[clean.charCodeAt(i)] << 18) |
      (B64_LOOKUP[clean.charCodeAt(i + 1)] << 12) |
      ((i + 2 < clean.length ? B64_LOOKUP[clean.charCodeAt(i + 2)] : 0) << 6) |
      (i + 3 < clean.length ? B64_LOOKUP[clean.charCodeAt(i + 3)] : 0);
    if (o < len) out[o++] = (n >> 16) & 255;
    if (o < len) out[o++] = (n >> 8) & 255;
    if (o < len) out[o++] = n & 255;
  }
  return out;
}

// 線形補間でサンプルレートを変える(ChatGPT は 24kHz ちょうどでないと受け付けないため)
function resample(float32, fromRate, toRate) {
  if (fromRate === toRate) return float32;
  const outLen = Math.round((float32.length * toRate) / fromRate);
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  // 2026-12-08: 間引くとき(48kHz → 24kHz など)は、間引く幅の中の音を平均してから取る。
  // ただ間を取るだけだと高い音が折り返して音がにごり、聞き間違いが増える(レオが実機で、容量確認の音声認識より悪いと確認)
  if (ratio > 1) {
    for (let i = 0; i < outLen; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(Math.floor((i + 1) * ratio), float32.length);
      let sum = 0;
      for (let j = start; j < end; j++) sum += float32[j];
      out[i] = end > start ? sum / (end - start) : float32[Math.min(start, float32.length - 1)];
    }
    return out;
  }
  // 増やすとき(24kHz → 48kHz など、再生側)は、今までどおり隣どうしを結んで間を埋める
  for (let i = 0; i < outLen; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(i0 + 1, float32.length - 1);
    const f = x - i0;
    out[i] = float32[i0] * (1 - f) + float32[i1] * f;
  }
  return out;
}

// float(-1〜1) → 16bit PCM リトルエンディアン
function floatToPcm16(float32) {
  const bytes = new Uint8Array(float32.length * 2);
  for (let i = 0; i < float32.length; i++) {
    let s = Math.max(-1, Math.min(1, float32[i]));
    const v = s < 0 ? s * 0x8000 : s * 0x7fff;
    const n = v < 0 ? v + 0x10000 : v;
    bytes[i * 2] = n & 255;
    bytes[i * 2 + 1] = (n >> 8) & 255;
  }
  return bytes;
}

// 16bit PCM リトルエンディアン → float(-1〜1)
function pcm16ToFloat(bytes) {
  const n = Math.floor(bytes.length / 2);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bytes[i * 2] | (bytes[i * 2 + 1] << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 0x8000;
  }
  return out;
}

// 録音と再生を同時に使う設定。allowHaptics: 録音中も振動を鳴らせるようにする
// 旧(2026-12-08 初版): mode "voiceChat"。通話モードは音量が電話並みに下がり、
//   Bluetooth イヤホンに高音質(A2DP)で出なかった(レオが実機で確認)
//   mode: "voiceChat",
// 2026-12-08: 普通の再生モード(default)にする。
//   - Bluetooth イヤホンがつながっていればイヤホン(A2DP)、なければ本体スピーカー(defaultToSpeaker)
//   - エコーキャンセルはなくなるので、イヤホンを使う前提(スピーカーだと自分の声を拾うことがある)
export function setLiveAudioSession() {
  AudioManager.setSystemOptions({
    ios: {
      category: "playAndRecord",
      mode: "default",
      options: ["defaultToSpeaker", "allowBluetoothA2DP"],
      allowHaptics: true,
    },
  });
}

export class LiveAudio {
  // 12/9 夜 レオ: Gemini アプリはスピーカーでも普通に話せた(アプリ側でエコー消しをしている)。
  // マイクだけ iPhone のエコー消し(voice-processing I/O)を通す設定を試す。再生の設定(mode default・A2DP)は変えない
  constructor(opts = {}) {
    this.echoCancel = !!opts.echoCancel;
    this.ctx = null;
    this.queue = null;
    this.gain = null;
    this.recorder = null;
    this.level = new VoiceLevel();
    // 12/9 未明 レオ(案A): 本体スピーカーから鳴っているときは、Live の声が鳴り終わるまでマイクを送らない
    // (エコー消しのない普通の再生モードなので、スピーカーだと Live が自分の声に返事をし続けた。イヤホンなら今までどおり)
    this.onSpeaker = true; // 分かるまではスピーカーとみなす(止める側に倒す)
    this.outputs = "";
    this.routeSub = null;
    this.onRoute = null; // 出力先が分かったとき・変わったときに呼ぶ(ログ用)
  }

  // 今の出力先を調べる(Speaker / Receiver なら本体のスピーカー)
  async refreshRoute() {
    try {
      const info = await AudioManager.getDevicesInfo();
      const outs = info?.currentOutputs || [];
      const names = outs.map((o) => `${o.category}:${o.name}`).join(",");
      this.onSpeaker = outs.length === 0 || outs.some((o) => /Speaker|Receiver/i.test(o.category || ""));
      if (names !== this.outputs && this.onRoute) this.onRoute(`出力先 ${names || "(不明)"} → ${this.onSpeaker ? "スピーカー: Live が話すあいだマイクを止める" : "イヤホン: マイクは止めない"}`);
      this.outputs = names;
    } catch (e) {
      this.onSpeaker = true;
      if (this.onRoute) this.onRoute(`出力先を調べられない(スピーカーとみなす): ${e?.message || e}`);
    }
  }

  // マイクの音を送らないほうがよいか(スピーカーで Live の声が鳴っているあいだ＋残響ぶん0.4秒)
  micBlockedBySpeaker(now = Date.now()) {
    // エコー消しを試すときは止めない(エコー消しだけで自分の声を拾わないかを見るため)
    if (this.echoCancel) return false;
    return this.onSpeaker && now < (this.playEnd || 0) + 400;
  }

  // onChunk(base64, mimeType) がマイクの音 100ms ごとに呼ばれる
  // inputRate: 送るサンプルレート(Gemini 16000 / ChatGPT 24000)
  // exactRate: true なら端末の都合で違うレートになっても inputRate に変換してから送る
  async start(onChunk, onError, inputRate = INPUT_SAMPLE_RATE, exactRate = false) {
    const perm = await AudioManager.requestRecordingPermissions();
    if (perm !== "Granted") throw new Error(`マイクの許可がない (${perm})`);
    setLiveAudioSession();
    await AudioManager.setAudioSessionActivity(true);
    await this.refreshRoute();
    try {
      this.routeSub = AudioManager.addSystemEventListener("routeChange", () => { this.refreshRoute(); });
    } catch (_) {}

    this.ctx = new AudioContext();
    // 音量を上げる(1.0 がそのまま)。キュー → gain → スピーカー/イヤホン
    this.gain = this.ctx.createGain();
    // 旧(〜12/22): this.gain.gain.value = PLAYBACK_GAIN;  いつも2倍。途中で声が小さくなるとそのまま小さかった
    // 声の大きさは voiceLevel.js でそろえてから渡すので、ここではそのまま
    this.gain.gain.value = 1.0;
    this.gain.connect(this.ctx.destination);
    this.startQueue();

    // 旧(〜12/9): this.recorder = new AudioRecorder();
    this.recorder = new AudioRecorder(this.echoCancel ? { iosVoiceProcessing: true } : undefined);
    this.recorder.onAudioReady(
      { sampleRate: inputRate, bufferLength: Math.round(inputRate / 10), channelCount: 1 },
      (event) => {
        const buf = event.buffer;
        // 端末の都合で指定のレートにならないこともある。
        // Gemini: 実際のレートを mimeType に書けば Gemini 側で直してくれる(公式)
        // ChatGPT: 24kHz しか受け付けないので、ここで変換する
        const actual = Math.round(buf.sampleRate || inputRate);
        let samples = buf.getChannelData(0);
        let rate = actual;
        if (exactRate && actual !== inputRate) {
          samples = resample(samples, actual, inputRate);
          rate = inputRate;
        }
        onChunk(bytesToBase64(floatToPcm16(samples)), `audio/pcm;rate=${rate}`);
      }
    );
    if (onError) this.recorder.onError((e) => onError(e?.message || String(e)));
    const res = await this.recorder.start();
    if (res && res.status === "error") throw new Error(`録音を始められない: ${res.message}`);
  }

  startQueue() {
    this.queue = this.ctx.createBufferQueueSource();
    this.queue.connect(this.gain);
    this.queue.start();
  }

  // Gemini/ChatGPT から届いた音声(base64 の 24kHz PCM)を再生の列に足す
  // 2026-12-08: キューはバッファのレートと iPhone の再生レート(48kHz など)の差を直してくれず、
  //   2倍速・高い声で流れていた(レオが実機で確認)。ここで再生レートに変換してから足す
  play(base64) {
    if (!this.ctx || !this.queue) return;
    const raw = pcm16ToFloat(base64ToBytes(base64));
    if (raw.length === 0) return;
    this.level.process(raw, OUTPUT_SAMPLE_RATE);
    const ctxRate = Math.round(this.ctx.sampleRate || OUTPUT_SAMPLE_RATE);
    const samples = resample(raw, OUTPUT_SAMPLE_RATE, ctxRate);
    const buffer = this.ctx.createBuffer(1, samples.length, ctxRate);
    buffer.copyToChannel(samples, 0);
    this.queue.enqueueBuffer(buffer);
    // いつ鳴り終わるかの見込み(Y: Live が話し終わってからアプリの案内に戻すため。12/8 深夜)
    const now = Date.now();
    this.playEnd = Math.max(now, this.playEnd || 0) + (samples.length / ctxRate) * 1000;
  }

  // 1回の返事の声の大きさ(ログ用)。届いた声が小さいのか、iPhone 側で小さくなるのかを見分ける
  voiceStatsText() {
    const s = this.level.takeStats();
    return s ? `届いた声 ${s.inDb.toFixed(1)}dB → そろえた後 ${s.outDb.toFixed(1)}dB 出力先 ${this.outputs || "(不明)"}` : "";
  }

  // Live の声が鳴り終わる見込みの時刻(ミリ秒)。鳴っていなければ過去の時刻か 0
  playingUntil() {
    return this.playEnd || 0;
  }

  // 利用者が話し始めて Gemini の返事が中断されたとき(interrupted): 残りの音を捨てる
  clearPlayback() {
    this.playEnd = 0;
    if (!this.queue) return;
    try {
      this.queue.clearBuffers();
    } catch (e) {
      // 止まっていたら作り直す
      try { this.queue.stop(); } catch (_) {}
      this.startQueue();
    }
  }

  async stop() {
    try { this.routeSub?.remove(); } catch (_) {}
    this.routeSub = null;
    try {
      if (this.recorder) {
        this.recorder.clearOnAudioReady();
        await this.recorder.stop();
      }
    } catch (_) {}
    try { if (this.queue) this.queue.stop(); } catch (_) {}
    try { if (this.ctx) await this.ctx.close(); } catch (_) {}
    this.recorder = null;
    this.queue = null;
    this.gain = null;
    this.ctx = null;
    try { await AudioManager.setAudioSessionActivity(false); } catch (_) {}
  }
}
