"""iPhone アプリ(iphone-haptic)から写真と画像認識の結果を受け取って、PC に保存する(2026-12-08)

使い方:
  1. このファイルと同じフォルダの「PCで受け取る.bat」をダブルクリック
  2. 画面に出る「PC の住所」と「合言葉」を、アプリの「PC に送る」欄に入れる(1回だけ)
  3. アプリで停止すると、その回の写真と結果が自動でここに届く

保存先: C:/Users/tokoyuru/Documents/dev/phone-logs/<日付>/<回の名前>/
  (early_work の外。early_work の中は古い中身に戻ることがあるため)
合言葉: 保存先フォルダの _token.txt に1回だけ作って使い回す(GitHub には上げない)
初めて起動したとき Windows の防火壁が「アクセスを許可するか」を聞いてきたら、プライベート ネットワークで許可する

標準ライブラリだけで動く(追加のインストールは不要)
"""
import base64
import datetime
import http.server
import json
import os
import re
import secrets
import socket
import sys

PORT = 8765
ROOT = os.path.join(os.path.expanduser("~"), "Documents", "dev", "phone-logs")
TOKEN_PATH = os.path.join(ROOT, "_token.txt")
MAX_BYTES = 30 * 1024 * 1024  # 1ファイルの上限(写真は1枚 100KB 前後)

SAFE = re.compile(r"[^0-9A-Za-z_\-.\u3040-\u30ff\u4e00-\u9fff]")


def safe_name(s):
    s = SAFE.sub("_", s or "")
    s = s.strip(".")  # ".." などでフォルダの外に出られないようにする
    return s[:120] or "noname"


def load_token():
    os.makedirs(ROOT, exist_ok=True)
    if os.path.exists(TOKEN_PATH):
        with open(TOKEN_PATH, encoding="utf-8") as f:
            t = f.read().strip()
            if t:
                return t
    t = secrets.token_hex(4)  # 8文字。同じ Wi-Fi の他人に送られないためのもの
    with open(TOKEN_PATH, "w", encoding="utf-8") as f:
        f.write(t)
    return t


def local_ips():
    ips = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    try:
        # 外に出るときに使う住所(実際には送らない)
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    return sorted(ip for ip in ips if not ip.startswith("127."))


TOKEN = load_token()


class Handler(http.server.BaseHTTPRequestHandler):
    def _reply(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        return secrets.compare_digest(self.headers.get("X-Token", ""), TOKEN)

    def do_GET(self):
        if self.path.startswith("/ping"):
            if not self._authorized():
                return self._reply(403, {"ok": False, "error": "合言葉が違う"})
            return self._reply(200, {"ok": True})
        self._reply(404, {"ok": False})

    def do_POST(self):
        # /upload  ヘッダー: X-Token, X-Run(回の名前), X-File(回の中のファイル名), X-Encoding: base64
        if not self.path.startswith("/upload"):
            return self._reply(404, {"ok": False})
        if not self._authorized():
            return self._reply(403, {"ok": False, "error": "合言葉が違う"})
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > MAX_BYTES * 2:
            return self._reply(400, {"ok": False, "error": "大きさがおかしい"})
        data = self.rfile.read(length)
        if self.headers.get("X-Encoding") == "base64":
            try:
                data = base64.b64decode(data)
            except Exception:
                return self._reply(400, {"ok": False, "error": "base64 が読めない"})
        run = safe_name(self.headers.get("X-Run"))
        parts = [safe_name(p) for p in (self.headers.get("X-File") or "").split("/") if p]
        if not parts:
            return self._reply(400, {"ok": False, "error": "ファイル名がない"})
        day = datetime.date.today().strftime("%Y%m%d")
        path = os.path.join(ROOT, day, run, *parts)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
        return self._reply(200, {"ok": True, "saved": os.path.relpath(path, ROOT)})

    def log_message(self, fmt, *args):
        # 1枚ごとの行は出さない(数百枚で画面が流れるため)。失敗だけ出す
        if len(args) >= 2 and str(args[1]).startswith("2"):
            return
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


def main():
    sys.stdout.reconfigure(line_buffering=True)  # 窓にすぐ出す
    print("iPhone からの受け取りを始めました。止めるときはこの窓を閉じる。")
    print(f"保存先: {ROOT}")
    print("アプリの「PC に送る」欄に入れるもの:")
    for ip in local_ips():
        print(f"  PC の住所: {ip}:{PORT}")
    print(f"  合言葉:   {TOKEN}")
    print("(iPhone と同じ Wi-Fi か、iPhone のテザリングにつないでおく)")
    server = http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.serve_forever()


if __name__ == "__main__":
    main()
