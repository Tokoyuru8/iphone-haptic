# iphone-haptic（研究の iPhone アプリ）

このアプリを直すときは、必ずこの流れで進める（2026-11-20 レオの希望）。

1. 直す（中身はほぼ App.js。ネイティブの直しは patches/、音は assets/*.wav）
   - 新しい wav を足したら `.github/workflows/build-ios.yml` の「Create IPA」に cp を足す
2. 試し用のブランチでビルドを確かめたいときは `gh workflow run build-ios.yml --ref <ブランチ>`
3. main に push すると GitHub Actions が署名なしの IPA を作る
4. **ビルドが通ったら Claude が IPA をダウンロードして置く**（レオに GitHub から落としてもらわない）
   - `gh run download <ビルドの番号> -n iphonehaptic-ipa -D C:\Users\tokoyuru\Downloads\iphonehaptic-ipa`
   - 置く名前は `iphonehaptic.ipa`。同じものを `iphonehaptic_<コミット>.ipa` でも残す。前の版は `iphonehaptic_<そのコミット>.ipa` に名前を変えて残す
   - 中に wav が入っているかを確かめてから伝える
5. レオは Sideloadly で入れるだけ（入れ方をレオに聞かない）
   - 無料 Apple ID の署名なので7日で切れる。実験の前日に入れ直す

詳しい手順とトラブル（-80046 など）は early_work の `.secretary/work/research/notes/iphone-haptic-resign-manual.md`。
Jetson 側の相手は speech-rec の `iphone_haptic_server.py`（WebSocket）。

## Gemini Live 画面（2026-12-08〜）
- 上の切り替えで「Jetson 誘導」と「Gemini Live」を選ぶ。Live の中身は `gemini/`（設定は `gemini/liveConfig.js`、確かめた公式 URL もそこに書いてある）
- Live 画面の上のボタンで Gemini と ChatGPT(OpenAI Realtime API、`gemini/openaiSession.js`)を切り替える。キーは別々に保存される
- API キーはアプリの画面で貼り付けてキーチェーンに保存する。**コードや GitHub にキーを書かない**

## 自動で測る画面（2026-12-08〜）
- 上の切り替えの「自動で測る」。中身は `bench/`。棚の前に置いて開始すると、決まった間隔で写真を撮り、gpt-5.6-terra と Gemini（`gemini-4-hydrogen`・`gemini-3.5-flash-lite`）の3つに送って答えと秒数を TSV に残す。写真も残す
- 目的: 新しい版（スマホ1台）の画像認識にどちらを使うか、深度の代わり（文字が読めるか・商品の枠の大きさ）と斜め検知ができるかを決める
- キーは Gemini Live の画面で保存したものを使う

## PC に送る（2026-12-08〜）
- 自動で測る画面・Gemini Live の画面は、1回分（開始〜停止）の写真と結果を `pending/<回の名前>/` に書き、停止したらノートPC に送る（`upload/pcUpload.js`、欄は `upload/PcUploadBox.js`）。届いたら iPhone から消す。届かなければ残して「未送信を送る」
- Live の写真は `frames/t<開始からの秒>.jpg`。`log.tsv` の time_s と同じ数え方で紐付く
- PC 側は `tools/phone_log_receiver.py`（`tools/PCで受け取る.bat` で起動）。保存先は `Documents/dev/phone-logs/<日付>/<回>/`。合言葉は `phone-logs/_token.txt`（GitHub に上げない）
- これから作る新しい版も、同じ仕組みで写真と答えを送る
