// ChatGPT(OpenAI Realtime API) との WebSocket 接続(2026-12-08)
// LiveSession(Gemini) と同じ形にして、画面からはどちらも同じように呼べるようにする。
// 確かめた公式 URL は liveConfig.js の OpenAI の欄
// Gemini との違い:
//   - 映像は流し続けられないので、画像を1枚ずつ会話に足す(conversation.item.create の input_image)
//   - 声は 24kHz の PCM だけ
//   - セッションは最長60分。続きからつなぎ直す仕組みはないので、切れたら新しく始める(それまでの会話は引き継がない)
import {
  OPENAI_WS_URL,
  OPENAI_VOICE,
  OPENAI_VOICE_SPEED,
  OPENAI_SAMPLE_RATE,
  OPENAI_TRANSCRIBE_MODEL,
  OPENAI_TRANSCRIBE_LANGUAGE,
  OPENAI_TRANSCRIBE_PROMPT,
  OPENAI_NOISE_REDUCTION,
  OPENAI_IMAGE_DETAIL,
  OPENAI_VIBRATE_TOOL,
  buildInstruction,
} from "./liveConfig";

// 話し終わりの判定(公式の既定値)。create_response: 話し終わったら返事をする
function turnDetection(createResponse) {
  return {
    type: "server_vad",
    // threshold: 0.5,  旧(公式の既定値)
    // 12/9 研究室 レオ: Live が自分の声(跳ね返り)や周りの声を拾って止まる・返事する → 大きくはっきりした声だけ拾うように上げる
    threshold: 0.7,
    prefix_padding_ms: 300,
    silence_duration_ms: 500,
    create_response: createResponse,
    interrupt_response: true,
  };
}

export class OpenAISession {
  // handlers: LiveSession と同じ { onStatus, onAudio, onInterrupted, onTranscript, onToolCall, onLog, onUsage, onGiveUp }
  // options: { useInstruction, useVibrateTool, instructionText, extraTools }(意味は LiveSession と同じ。extraTools は OpenAI の形)
  constructor(apiKey, handlers, options) {
    this.apiKey = apiKey;
    this.h = handlers;
    this.opt = options;
    this.ws = null;
    this.ready = false;
    this.closedByUser = false;
    this.reconnectCount = 0;
    this.reconnectTimer = null;
    this.failStreak = 0;
    // 今の返事で音声が出たか / 関数が呼ばれたか(関数だけで終わったら、続きを話させる)
    this.respAudio = false;
    this.respTool = false;
  }

  // 利用者が話し終わったら自動で返事をするか(Y: 到着まではアプリだけが話すので false。12/8 深夜)
  setAutoRespond(on) {
    const ok = this.sendJson({ type: "session.update", session: { type: "realtime", audio: { input: { turn_detection: turnDetection(on) } } } });
    if (ok) this.log(`自動の返事 ${on ? "あり" : "なし"}`);
    return ok;
  }

  log(msg) {
    if (this.h.onLog) this.h.onLog(msg);
  }

  // 利用者の発話(音声の項目)を Live 本体に聞き直させ、文字だけで答えさせる(会話には残さない。12/9 未明 Y の「はい」待ち 案3)
  // 画面の文字起こしは別の仕組みで字を間違えることがある(「上」→「飢え」)が、Live 本体は正しく聞けていた(12/9 未明 家の試し)
  // 答えの文字か、失敗・3秒で答えがなければ null
  judgeUtterance(itemId, instructions, timeoutMs = 3000) {
    return new Promise((resolve) => {
      if (!itemId) { resolve(null); return; }
      this.judges = this.judges || {};
      const tag = `judge_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const timer = setTimeout(() => {
        delete this.judges[tag];
        resolve(null);
      }, timeoutMs);
      this.judges[tag] = (text) => {
        clearTimeout(timer);
        delete this.judges[tag];
        resolve(text);
      };
      const ok = this.sendJson({
        type: "response.create",
        response: {
          conversation: "none",
          output_modalities: ["text"],
          instructions,
          metadata: { judge: tag },
          input: [{ type: "item_reference", id: itemId }],
        },
      });
      if (!ok) {
        clearTimeout(timer);
        delete this.judges[tag];
        resolve(null);
      }
    });
  }

  sessionUpdate() {
    const session = {
      type: "realtime",
      output_modalities: ["audio"],
      audio: {
        input: {
          format: { type: "audio/pcm", rate: OPENAI_SAMPLE_RATE },
          // 旧(2026-12-08 初版): transcription: { model: OPENAI_TRANSCRIBE_MODEL },
          transcription: {
            model: OPENAI_TRANSCRIBE_MODEL,
            language: OPENAI_TRANSCRIBE_LANGUAGE,
            // ヒントがあるときだけ送る(12/8 2回目: ヒントの文そのものが文字起こしに出たので、今は送らない)
            ...(OPENAI_TRANSCRIBE_PROMPT ? { prompt: OPENAI_TRANSCRIBE_PROMPT } : {}),
          },
          noise_reduction: OPENAI_NOISE_REDUCTION ? { type: OPENAI_NOISE_REDUCTION } : null,
          // 話し終わったら返事をする。利用者が話し始めたら返事を止める(公式の既定値)
          turn_detection: turnDetection(true),
        },
        output: { format: { type: "audio/pcm", rate: OPENAI_SAMPLE_RATE }, voice: OPENAI_VOICE },
      },
    };
    // 旧: if (this.opt.useInstruction) session.instructions = SYSTEM_INSTRUCTION;  視覚障がいの前提は常に送る(12/8)
    session.instructions = this.opt.instructionText || buildInstruction(this.opt.useInstruction);
    const tools = [...(this.opt.useVibrateTool ? [OPENAI_VIBRATE_TOOL] : []), ...(this.opt.extraTools || [])];
    if (tools.length) session.tools = tools;
    return { type: "session.update", session };
  }

  connect() {
    this.closedByUser = false;
    this.ready = false;
    this.respActive = false;
    this.pendingResponse = false;
    this.h.onStatus(this.reconnectCount > 0 ? "つなぎ直し中..." : "接続中...");
    // React Native の WebSocket は3つ目の引数でヘッダーを付けられる
    const ws = new WebSocket(OPENAI_WS_URL, null, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    });
    this.ws = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify(this.sessionUpdate()));
    };

    ws.onmessage = (event) => {
      try {
        this.dispatch(JSON.parse(event.data));
      } catch (e) {
        this.log(`受信の読み取り失敗: ${e?.message}`);
      }
    };

    ws.onerror = (e) => {
      this.log(`エラー: ${e?.message || "WebSocket error"}`);
    };

    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      const wasReady = this.ready;
      this.ready = false;
      this.log(`切断 code=${e?.code} ${e?.reason || ""}`);
      if (this.closedByUser) {
        this.h.onStatus("停止");
        return;
      }
      this.failStreak = wasReady ? 0 : this.failStreak + 1;
      if (this.failStreak >= 3) {
        this.h.onStatus(`接続できない: ${e?.reason || "キーやモデル名を確認"}`);
        if (this.h.onGiveUp) this.h.onGiveUp();
        return;
      }
      this.h.onStatus("切断。新しくつなぎ直します");
      this.reconnectTimer = setTimeout(() => {
        this.reconnectCount += 1;
        this.log(`つなぎ直し(切断) ${this.reconnectCount}回目`);
        this.connect();
      }, 2000);
    };
  }

  dispatch(ev) {
    switch (ev.type) {
      case "session.updated":
        if (!this.ready) {
          this.ready = true;
          this.failStreak = 0;
          this.h.onStatus("接続済み");
          this.log("接続完了");
          this.sendJson({ type: "session.update", session: { type: "realtime", audio: { output: { speed: OPENAI_VOICE_SPEED } } } });
          this.log(`声の速さ ${OPENAI_VOICE_SPEED} 倍を送った`);
        }
        break;
      case "error":
        this.log(`APIエラー: ${ev.error?.code || ""} ${ev.error?.message || ""}`);
        break;
      case "input_audio_buffer.speech_started":
        // 利用者が話し始めた: 流れている返事の音を捨てる
        this.h.onInterrupted();
        break;
      case "conversation.item.input_audio_transcription.completed":
        if (ev.transcript) this.h.onTranscript("user", ev.transcript);
        // Y: 返事を作らないあいだ(「はい」待ち)は turnComplete が来ないので、聞き取れた言葉をそのまま渡す
        // 旧(12/8): this.h.onUserFinal(ev.transcript)  12/9 未明: Live 本体に聞き直させるため、音声の項目の番号も渡す
        if (ev.transcript && this.h.onUserFinal) this.h.onUserFinal(ev.transcript, ev.item_id);
        break;
      case "response.created":
        // 聞き直し(judgeUtterance)の返事は会話の外なので、ふつうの返事の状態は変えない
        if (ev.response?.metadata?.judge) break;
        this.respActive = true;
        this.respAudio = false;
        this.respTool = false;
        break;
      case "response.output_audio.delta":
        this.respAudio = true;
        if (ev.delta) this.h.onAudio(ev.delta);
        break;
      case "response.output_audio_transcript.delta":
        if (ev.delta) this.h.onTranscript("model", ev.delta);
        break;
      case "response.function_call_arguments.done": {
        this.respTool = true;
        let args = {};
        try { args = JSON.parse(ev.arguments || "{}"); } catch (_) {}
        const r = this.h.onToolCall ? this.h.onToolCall(ev.name, args) : null;
        this.sendJson({
          type: "conversation.item.create",
          item: { type: "function_call_output", call_id: ev.call_id, output: JSON.stringify(r && typeof r === "object" ? r : { result: "ok" }) },
        });
        break;
      }
      case "response.done": {
        const jt = ev.response?.metadata?.judge;
        if (jt) {
          const text = (ev.response?.output || [])
            .flatMap((o) => o.content || [])
            .map((c) => c.text || c.transcript || "")
            .join("")
            .trim();
          const fn = this.judges && this.judges[jt];
          if (fn) fn(ev.response?.status === "completed" ? text : null);
          break;
        }
        const usage = ev.response?.usage;
        if (usage && this.h.onUsage) this.h.onUsage({ totalTokenCount: usage.total_tokens });
        this.h.onTranscript("turnComplete", "");
        this.respActive = false;
        // 返事の途中で来た知らせは、返事が終わってから答えさせる(12/8 conversation_already_has_active_response の対策)
        if (this.pendingResponse) {
          this.pendingResponse = false;
          this.sendJson({ type: "response.create" });
          break;
        }
        // 振動の関数だけ呼んで音声の案内がなかったときは、続きを話してもらう
        if (this.respTool && !this.respAudio && ev.response?.status === "completed") {
          this.sendJson({ type: "response.create" });
        }
        break;
      }
      default:
        break;
    }
  }

  sendJson(obj) {
    if (this.ws && this.ready && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
      return true;
    }
    return false;
  }

  // mimeType は使わない(24kHz に決まっている)。形を LiveSession とそろえるために受け取る
  sendAudio(base64, _mimeType) {
    return this.sendJson({ type: "input_audio_buffer.append", audio: base64 });
  }

  // 画像を会話に足す(これだけでは返事をしない。利用者が話したときに見て答える)
  sendFrame(base64Jpeg) {
    return this.sendJson({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [
          { type: "input_image", image_url: `data:image/jpeg;base64,${base64Jpeg}`, detail: OPENAI_IMAGE_DETAIL },
        ],
      },
    });
  }

  // アプリからの知らせ(きっかけ)を、システムからの知らせとして会話に足し、返事をさせる(公式 client-events)
  sendText(text) {
    const ok = this.sendJson({
      type: "conversation.item.create",
      item: { type: "message", role: "system", content: [{ type: "input_text", text }] },
    });
    if (ok) {
      if (this.respActive) this.pendingResponse = true;
      else this.sendJson({ type: "response.create" });
    }
    return ok;
  }

  // 12/9 研究室(Y の長押し): 自動の返事なしで聞いた利用者の声に、今すぐ答えさせる
  requestResponse() {
    if (this.respActive) {
      this.pendingResponse = true;
      return true;
    }
    return this.sendJson({ type: "response.create" });
  }

  // 返事をさせずに、知らせを会話に足すだけ(Y: アプリが言った案内の記録。2026-12-08 夜)
  sendContext(text) {
    return this.sendJson({
      type: "conversation.item.create",
      item: { type: "message", role: "system", content: [{ type: "input_text", text }] },
    });
  }

  close() {
    this.closedByUser = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) {
      try { this.ws.close(); } catch (_) {}
    }
  }
}
