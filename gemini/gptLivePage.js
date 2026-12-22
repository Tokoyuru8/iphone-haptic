// GPT-Live(gpt-live-1.2)とつなぐための小さなページ(2026-12-22)
// カメラの映像は WebRTC でしか送れない(公式: guides/voice-webrtc の Share video)ので、アプリの中の Web 画面(WKWebView)でつなぐ。
// API キーはこのページに渡さない。接続の申し込み(POST /v1/live/sessions)は GptLiveScreen.js がやり、返事の SDP だけを受け取る。
// アプリ → ページ: window.rx({ type: "answer", sdp } / { type: "send", event } / { type: "stop" })
// ページ → アプリ: { type: "offer" | "event" | "log" | "error" | "frame" | "closed", ... }
export function gptLivePage({ frameWidth, frameQuality, frameIntervalMs }) {
  return `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}video{width:100%;height:100%;object-fit:contain}</style></head>
<body><video id="v" autoplay playsinline muted></video><audio id="a" autoplay></audio>
<script>
(function () {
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
  // 申し込みで映像の枠だけ取っておき、つながってからカメラの映像を流す(公式の順番)
  function shareCamera() {
    var track = stream.getVideoTracks()[0];
    sender.replaceTrack(track).then(function () {
      var s = track.getSettings ? track.getSettings() : {};
      log("カメラを流し始めた " + s.width + "x" + s.height);
    }).catch(function (e) { fail("カメラを流せない", e); });
    // 記録用の写真(送っている映像と同じもの)
    var v = document.getElementById("v"), c = document.createElement("canvas");
    timers.push(setInterval(function () {
      if (!v.videoWidth) return;
      c.width = ${frameWidth};
      c.height = Math.round(v.videoHeight * c.width / v.videoWidth);
      c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
      post({ type: "frame", b64: c.toDataURL("image/jpeg", ${frameQuality}).split(",")[1] });
    }, ${frameIntervalMs}));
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
      } else cleanup("つながる前に停止");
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
