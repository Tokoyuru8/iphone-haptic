// GPT-Live(gpt-live-1.2)とつなぐための小さなページ(2026-12-22)
// カメラの映像は WebRTC でしか送れない(公式: guides/voice-webrtc の Share video)ので、アプリの中の Web 画面(WKWebView)でつなぐ。
// API キーはこのページに渡さない。接続の申し込み(POST /v1/live/sessions)は GptLiveScreen.js がやり、返事の SDP だけを受け取る。
// アプリ → ページ: window.rx({ type: "answer", sdp } / { type: "send", event } / { type: "stop" })
// ページ → アプリ: { type: "offer" | "event" | "log" | "error" | "frame" | "slant" | "flow" | "motion" | "closed", ... }
// connect: false なら OpenAI につながず、カメラの記録だけ(位置推定の材料を撮る)
// slantWidth: 斜めの計算用の小さい写真(5秒に1回)。flowMs: 映像の流れ用の小さい写真の間隔(0 なら撮らない)
// motionMs: 映像の動き(motionPage.js)を測る間隔。0 なら測らない
import { MOTION_JS, MOTION_WIDTH } from "./motionPage";

export function gptLivePage({ frameWidth, frameQuality, frameIntervalMs, slantWidth, connect = true, flowMs = 0, motionMs = 0, slantMs = 5000 }) {
  return `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}video{width:100%;height:100%;object-fit:contain}</style></head>
<body><video id="v" autoplay playsinline muted></video><audio id="a" autoplay></audio>
<script>
(function () {
${MOTION_JS}
  var post = function (o) { window.ReactNativeWebView.postMessage(JSON.stringify(o)); };
  var log = function (t) { post({ type: "log", text: t }); };
  var fail = function (where, e) { post({ type: "error", text: where + ": " + (e && (e.name + " " + e.message) || e) }); };
  var pc, dc, stream, sender, timers = [], done = false;
  function cleanup(reason) {
    if (done) return;
    done = true;
    timers.forEach(clearInterval);
    if (stream) stream.getTracks().forEach(function (t) { t.stop(); });
    try { if (dc) dc.close(); } catch (e) {}
    try { if (pc) pc.close(); } catch (e) {}
    post({ type: "closed", reason: reason });
  }
  // カメラの写真を一定の間隔でアプリに渡す(送っている映像と同じもの)
  function every(type, width, quality, ms) {
    var v = document.getElementById("v"), c = document.createElement("canvas");
    timers.push(setInterval(function () {
      if (!v.videoWidth) return;
      c.width = width;
      c.height = Math.round(v.videoHeight * c.width / v.videoWidth);
      var x = c.getContext("2d");
      x.imageSmoothingQuality = "high";
      x.drawImage(v, 0, 0, c.width, c.height);
      post({ type: type, at: Date.now(), b64: c.toDataURL("image/jpeg", quality).split(",")[1] });
    }, ms));
  }
  // 映像の動き: 小さい灰色の画面を前の画面と比べる。0.4秒ぶんずつまとめて渡す(12/22 夜 位置をすぐ案内に使うため。前は1秒)
  function motion() {
    var v = document.getElementById("v"), c = document.createElement("canvas"), x = c.getContext("2d", { willReadFrequently: true });
    var prev = null, list = [], bad = 0;
    timers.push(setInterval(function () {
      if (!v.videoWidth || bad > 5) return;
      try {
        var at = Date.now(), w = ${MOTION_WIDTH}, h = Math.round(v.videoHeight * w / v.videoWidth) & ~3;
        if (c.width !== w || c.height !== h) { c.width = w; c.height = h; prev = null; }
        x.drawImage(v, 0, 0, w, h);
        var d = x.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
        for (var i = 0; i < g.length; i++) g[i] = 0.3 * d[4 * i] + 0.59 * d[4 * i + 1] + 0.11 * d[4 * i + 2];
        var p = motionPyr(g, w, h);
        if (prev && at - prev.at < 2000) {
          var m = motionShift(prev.p, p);
          list.push([prev.at, at, m.dx, m.dy, m.score, m.second, Date.now() - at]);
        }
        prev = { at: at, p: p };
        if (list.length * ${motionMs || 1000} >= 400) { post({ type: "motion", list: list }); list = []; }
      } catch (e) { if (++bad === 1) log("映像の動きを測れない: " + (e && e.message)); }
    }, ${motionMs || 1000}));
  }
  function recordFrames() {
    every("frame", ${frameWidth}, ${frameQuality}, ${frameIntervalMs});
    every("slant", ${slantWidth}, 0.9, ${slantMs});
    if (${flowMs}) every("flow", 320, 0.7, ${flowMs || 1000});
    if (${motionMs}) motion();
  }
  // 申し込みで映像の枠だけ取っておき、つながってからカメラの映像を流す(公式の順番)
  function shareCamera() {
    var track = stream.getVideoTracks()[0];
    sender.replaceTrack(track).then(function () {
      var s = track.getSettings ? track.getSettings() : {};
      log("カメラを流し始めた " + s.width + "x" + s.height);
    }).catch(function (e) { fail("カメラを流せない", e); });
    recordFrames();
    // 映像と声が本当に流れているかを10秒ごとに残す
    timers.push(setInterval(function () {
      pc.getStats().then(function (st) {
        var t = [];
        st.forEach(function (r) {
          if (r.type === "outbound-rtp") t.push("送り " + r.kind + " " + r.bytesSent + "B" + (r.framesEncoded ? " " + r.framesEncoded + "枚 " + r.frameWidth + "x" + r.frameHeight : ""));
          if (r.type === "inbound-rtp" && r.kind === "audio") t.push("受け audio " + r.bytesReceived + "B 音量 " + (r.audioLevel || 0).toFixed(3));
        });
        log("通信 " + t.join(" / "));
      }).catch(function () {});
    }, 10000));
  }
  window.rx = function (m) {
    if (m.type === "answer") {
      pc.setRemoteDescription({ type: "answer", sdp: m.sdp }).catch(function (e) { fail("返事を受け取れない", e); });
    } else if (m.type === "send") {
      if (dc && dc.readyState === "open") dc.send(JSON.stringify(m.event));
      else log("送れなかった(まだつながっていない) " + m.event.type);
    } else if (m.type === "stop") {
      // 公式: session.close を送り、session.closed を待ってから片付ける
      if (dc && dc.readyState === "open") {
        dc.send(JSON.stringify({ type: "session.close" }));
        setTimeout(function () { cleanup("session.closed が来なかった"); }, 4000);
      } else cleanup(${connect} ? "つながる前に停止" : "記録を停止");
    }
  };
  function gathered() {
    return new Promise(function (ok) {
      if (pc.iceGatheringState === "complete") return ok();
      var t = setTimeout(ok, 5000);
      pc.addEventListener("icegatheringstatechange", function () {
        if (pc.iceGatheringState === "complete") { clearTimeout(t); ok(); }
      });
    });
  }
  async function start() {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15 } }
    });
    if (done) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
    document.getElementById("v").srcObject = new MediaStream(stream.getVideoTracks());
    if (!${connect}) {
      recordFrames();
      log("記録だけ(OpenAI にはつながない)");
      return;
    }
    pc = new RTCPeerConnection();
    pc.addEventListener("track", function (e) {
      var a = document.getElementById("a");
      a.srcObject = new MediaStream([e.track]);
      a.play().catch(function (err) { fail("声を鳴らせない", err); });
    });
    pc.addEventListener("connectionstatechange", function () {
      log("つながり " + pc.connectionState);
      if (pc.connectionState === "failed") { fail("通信", "つながりが切れた"); cleanup("通信が切れた"); }
    });
    stream.getAudioTracks().forEach(function (t) { pc.addTrack(t, stream); });
    var tr = pc.addTransceiver("video", { direction: "sendonly" });
    sender = tr.sender;
    dc = pc.createDataChannel("oai-events");
    dc.addEventListener("message", function (e) {
      var ev = JSON.parse(e.data);
      if (ev.type === "session.started") {
        if (tr.currentDirection === "sendonly") shareCamera();
        else fail("映像", "相手が映像を受け取らない設定 " + tr.currentDirection);
      }
      post({ type: "event", event: ev });
      if (ev.type === "session.closed") cleanup("session.closed " + ev.reason);
    });
    dc.addEventListener("close", function () { cleanup("相手が接続を閉じた"); });
    await pc.setLocalDescription(await pc.createOffer());
    await gathered();
    var sdp = pc.localDescription.sdp;
    log("申し込みを作った H264=" + /H264/i.test(sdp));
    post({ type: "offer", sdp: sdp });
  }
  start().catch(function (e) { fail("準備", e); cleanup("準備に失敗"); });
})();
</script></body></html>`;
}
