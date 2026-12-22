// Gemini Live との WebSocket 接続(2026-12-08)
// 時間の上限への対処(公式 session-management):
//   - 映像＋音声のセッションは2分まで → contextWindowCompression(slidingWindow) で上限をなくす
//   - 接続そのものは約10分で切れる → sessionResumption の handle(2時間有効)を覚えておき、
//     goAway(切れる予告)が来たら、その handle でつなぎ直して会話を続ける
import { utf8ToString } from "./utf8";
import {
  LIVE_MODEL,
  LIVE_WS_URL,
  LANGUAGE_CODE,
  buildInstruction,
  VIBRATE_TOOL,
  RECONNECT_BEFORE_MS,
} from "./liveConfig";

export class LiveSession {
  // handlers: { onStatus, onAudio, onInterrupted, onTranscript, onToolCall, onLog, onUsage }
  // options: { useInstruction, useVibrateTool, proactiveVideo, instructionText, extraTools }
  //   instructionText: 指示文を丸ごと差し替える(修論本審査版。Live 単体のタブでは使わない)
  //   extraTools: 足す関数(functionDeclarations の配列)
  constructor(apiKey, handlers, options) {
    this.apiKey = apiKey;
    this.h = handlers;
    this.opt = options;
    this.ws = null;
    this.ready = false;
    this.closedByUser = false;
    this.handle = null; // つなぎ直し用の番号(sessionResumptionUpdate.newHandle)
    this.reconnectCount = 0;
    this.reconnectTimer = null;
    this.lifetimeTimer = null;
  }

  log(msg) {
    if (this.h.onLog) this.h.onLog(msg);
  }

  setupMessage() {
    const setup = {
      model: LIVE_MODEL,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { languageCode: LANGUAGE_CODE },
      },
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: this.handle ? { handle: this.handle } : {},
      // Gemini が話した内容・利用者の声を文字でも受け取る(画面とログ用)
      outputAudioTranscription: {},
      inputAudioTranscription: {},
    };
    // 旧: useInstruction のときだけ SYSTEM_INSTRUCTION を送っていた。視覚障がいの前提は常に送る(12/8)
    const text = this.opt.instructionText || buildInstruction(this.opt.useInstruction);
    setup.systemInstruction = { parts: [{ text }] };
    // 12/22 レオ「足して」: 考える深さ。空なら送らない(今までどおりの速さ優先)
    // 公式 https://aistudio.google.com/docs/live-api/thinking : LOW / MEDIUM / HIGH。考えるあいだにつなぎの言葉を話すことがある
    const thinking = this.opt.thinkingLevel;
    if (thinking) setup.generationConfig.thinkingConfig = { thinkingLevel: thinking };
    let decls = [
      ...(this.opt.useVibrateTool ? VIBRATE_TOOL.functionDeclarations : []),
      ...(this.opt.extraTools || []),
    ];
    // 考える設定のときは、関数に NON_BLOCKING が必須(公式。付けないとエラー)
    if (thinking) decls = decls.map((d) => ({ ...d, behavior: "NON_BLOCKING" }));
    if (decls.length) setup.tools = [{ functionDeclarations: decls }];
    if (this.opt.proactiveVideo) {
      // 映像が変わって手助けが要るときに、話しかけられなくても話す(既定はオフ。1枚ごとに生成が走りうるので料金が増える)
      // 旧(〜12/22): { proactiveVideo: true }。公式の例は両方送る(proactiveAudio が前提。gemini-4-live では元から有効)
      setup.proactivity = { proactiveAudio: true, proactiveVideo: true };
    }
    return { setup };
  }

  connect() {
    this.closedByUser = false;
    this.ready = false;
    const isResume = !!this.handle;
    this.h.onStatus(isResume ? "つなぎ直し中..." : "接続中...");
    const ws = new WebSocket(`${LIVE_WS_URL}?key=${encodeURIComponent(this.apiKey)}`);
    this.ws = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify(this.setupMessage()));
    };

    ws.onmessage = (event) => this.handleMessage(event.data);

    ws.onerror = (e) => {
      this.log(`エラー: ${e?.message || "WebSocket error"}`);
    };

    ws.onclose = (e) => {
      if (this.ws !== ws) return; // 古い接続
      const wasReady = this.ready;
      this.ready = false;
      this.clearTimers();
      this.log(`切断 code=${e?.code} ${e?.reason || ""}`);
      if (this.closedByUser) {
        this.h.onStatus("停止");
        return;
      }
      // つながる前に3回続けて切れたら、キーや設定がおかしいので止める(無限につなぎ直さない)
      this.failStreak = wasReady ? 0 : (this.failStreak || 0) + 1;
      if (this.failStreak >= 3) {
        this.h.onStatus(`接続できない: ${e?.reason || "キーやモデル名を確認"}`);
        if (this.h.onGiveUp) this.h.onGiveUp();
        return;
      }
      // 思わず切れたとき: handle があれば続きから、なければ最初から、2秒後につなぎ直す
      this.h.onStatus("切断。つなぎ直します");
      this.reconnectTimer = setTimeout(() => this.reconnect("切断"), 2000);
    };
  }

  // WebSocket のメッセージは文字列で来るとは限らない(Blob/ArrayBuffer)ので両方に対応する
  async handleMessage(raw) {
    let text = raw;
    try {
      if (typeof raw !== "string") {
        if (raw && typeof raw.text === "function") text = await raw.text();
        // 旧(〜12/22): String.fromCharCode(...new Uint8Array(raw)) → 日本語が文字化けし、select_product の商品名も壊れる
        else if (raw instanceof ArrayBuffer) text = utf8ToString(new Uint8Array(raw));
      }
      const msg = JSON.parse(text);
      this.dispatch(msg);
    } catch (e) {
      this.log(`受信の読み取り失敗: ${e?.message}`);
    }
  }

  dispatch(msg) {
    if (msg.setupComplete) {
      this.ready = true;
      this.failStreak = 0;
      this.h.onStatus("接続済み");
      this.log(this.handle ? "つなぎ直し完了(続きから)" : "接続完了");
      // goAway が来なかったときの保険: 約9分で自分からつなぎ直す
      this.lifetimeTimer = setTimeout(() => this.reconnect("9分経過"), RECONNECT_BEFORE_MS);
      return;
    }
    if (msg.sessionResumptionUpdate) {
      const u = msg.sessionResumptionUpdate;
      if (u.resumable && u.newHandle) this.handle = u.newHandle;
    }
    if (msg.goAway) {
      this.log(`goAway(残り ${msg.goAway.timeLeft})`);
      this.reconnect("goAway");
      return;
    }
    if (msg.usageMetadata && this.h.onUsage) {
      this.h.onUsage(msg.usageMetadata);
    }
    if (msg.toolCall) {
      const calls = msg.toolCall.functionCalls || [];
      const responses = calls.map((c) => {
        const r = this.h.onToolCall ? this.h.onToolCall(c.name, c.args || {}) : null;
        // 既定は SILENT: 振動を鳴らしたことについて Gemini に話させない。
        // 画面側が返事を返したとき(例: 商品を決めた → DB の場所)はそれを渡す
        const response = r && typeof r === "object" ? r : { result: "ok", scheduling: "SILENT" };
        return { id: c.id, name: c.name, response };
      });
      this.sendJson({ toolResponse: { functionResponses: responses } });
    }
    const sc = msg.serverContent;
    if (sc) {
      if (sc.interrupted) this.h.onInterrupted();
      const parts = sc.modelTurn?.parts || [];
      for (const p of parts) {
        if (p.inlineData?.data) this.h.onAudio(p.inlineData.data);
      }
      if (sc.outputTranscription?.text) this.h.onTranscript("model", sc.outputTranscription.text);
      if (sc.inputTranscription?.text) this.h.onTranscript("user", sc.inputTranscription.text);
      // 考える設定のとき: IN_PROGRESS は「まだ考えていて続きを話す」、IDLE で本当に終わり
      if (sc.interactionStatus && this.opt.thinkingLevel) this.log(`考える状態 ${sc.interactionStatus}`);
      if (sc.turnComplete) this.h.onTranscript("turnComplete", "");
    }
  }

  reconnect(reason) {
    if (this.closedByUser) return;
    this.clearTimers();
    this.reconnectCount += 1;
    this.log(`つなぎ直し(${reason}) ${this.reconnectCount}回目`);
    const old = this.ws;
    if (old) {
      old.onclose = null;
      old.onmessage = null;
      try { old.close(); } catch (_) {}
    }
    this.connect();
  }

  sendJson(obj) {
    if (this.ws && this.ready && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  sendAudio(base64, mimeType) {
    return this.sendJson({ realtimeInput: { audio: { data: base64, mimeType } } });
  }

  sendFrame(base64Jpeg) {
    return this.sendJson({ realtimeInput: { video: { data: base64Jpeg, mimeType: "image/jpeg" } } });
  }

  // アプリからの知らせ(きっかけ)を文字で送る。会話の履歴に順番どおり足し、返事を促す(公式 Live API の clientContent)
  sendText(text) {
    return this.sendJson({
      clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true },
    });
  }

  clearTimers() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.lifetimeTimer) clearTimeout(this.lifetimeTimer);
    this.reconnectTimer = null;
    this.lifetimeTimer = null;
  }

  close() {
    this.closedByUser = true;
    this.clearTimers();
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
    }
    this.handle = null;
  }
}
