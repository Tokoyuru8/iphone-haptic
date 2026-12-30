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
- 上の切り替えの「自動で測る」。中身は `bench/`。棚の前に置いて開始すると、決まった間隔で写真を撮り、ChatGPT 3つ（gpt-5.6-terra・gpt-5.6-luna・gpt-6-luna）と Gemini 4 の2つ（gemini-4-hydrogen・gemini-4-neon）に送って（12/8 夜、速そうなものだけに絞った。根拠は `bench/visionConfig.js`）答えと秒数を TSV に残す。写真も残す
- 目的: 新しい版（スマホ1台）の画像認識にどちらを使うか、深度の代わり（文字が読めるか・商品の枠の大きさ）と斜め検知ができるかを決める
- キーは Gemini Live の画面で保存したものを使う

## PC に送る（2026-12-08〜）
- 自動で測る画面・Gemini Live の画面は、1回分（開始〜停止）の写真と結果を `pending/<回の名前>/` に書き、停止したらノートPC に送る（`upload/pcUpload.js`、欄は `upload/PcUploadBox.js`）。届いたら iPhone から消す。届かなければ残して「未送信を送る」
- Live の写真は `frames/t<開始からの秒>.jpg`。`log.tsv` の time_s と同じ数え方で紐付く
- PC 側は `tools/phone_log_receiver.py`（`tools/PCで受け取る.bat` で起動）。保存先は `Documents/dev/phone-logs/<日付>/<回>/`。合言葉は `phone-logs/_token.txt`（GitHub に上げない）
- これから作る新しい版も、同じ仕組みで写真と答えを送る

## 修論本審査版（2026-12-08〜）
- 上の切り替えの「修論本審査版」。画面は Gemini Live と同じ `gemini/GeminiLiveScreen.js` を `variant="thesis"` で使う（Gemini Live のタブは比較の条件なので中身を変えない）
- Gemini / ChatGPT の切り替えと、X / Z の切り替えがある
  - X: Live に店の商品 DB（`thesis/data/products.json`、本番 DB の棚1〜7 の206件）と棚の並びを指示文で渡すだけ
  - **12/22〜 X と Y の意味が変わった**: GPT-Live の画面（`gemini/GptLiveScreen.js`）の「Live に任せる(X)」と「アプリの判断も渡す(Y)」。Y はアプリの位置推定（`thesis/positionTracker.js`）が GPT-Live に知らせる提案の版。下の Y（決まった言葉でしゃべる）は旧 Y
  - （12/9 夜 レオ: 比べるのは X と Y だけ。Z は画面から外した。コードは残す）
  - Z: X ＋ `select_product` 関数で目的の商品を決めさせ、アプリが「[システム] …」の知らせを文字で送る（今どの棚の前か・目的の棚に着いた・商品が映った・カートが斜め・違う商品）。自動（`thesis/locator.js`、写真3枚に1枚を画像認識に回す）と、実験者のボタン（手動）の両方
  - 旧 Y（12/8 夜の最初の版）: 中間審査の案内（speech-rec navigation_fixing.py 346ec21 の決まった言い方＋振動）をスマホに移したもの（`thesis/yGuide.js`）。商品は Live が `select_product` で決め、そのあとアプリが読み上げと振動で案内し、目的の商品が映ったら Live に渡す。読み上げ中はマイクの音を Live に送らない
  - Y（12/8 夜 作り直し、レオ「中間審査と最後の最後まで一緒に」・案1）: `thesis/yNav.js` に navigation_fixing.py 346ec21 の run_auto_logic・run_final_check・main の読み上げ／振動の決まりをそのまま移した。画像認識は返事が来たらすぐ次を撮って送る（4秒で打ち切り）。聞き方・モード1の真ん中半分・最終確認の真ん中も中間審査と同じ。Live は商品を聞いて select_product を呼ぶのと、質問に答えるだけ（ChatGPT にはアプリが言った案内を返事なしで会話に足す）。「この棚です」のあとは Live の聞き取りで「はい」を待つ。深度がないので距離の判定はなく、到着は「真ん中のまま10秒」
  - Y（12/8 深夜 レオ「B＋C 軽い版」）: 到着まではアプリが案内し、Live は黙る。ただし ChatGPT のときは案内中もマイクを送り（自動の返事なし）、利用者が話しかけたらアプリの声と振動を止め、そのときの写真と今の案内を添えて Live に答えさせ、Live の声が鳴り終わったら案内に戻る（yAskLive。Gemini は対象外）。斜めは、案内の写真に選ばれなかった1枚を5秒に1回別の呼び出しで見て、2回続けて斜めならアプリが決まった言い方で言う（ySlant。Z と同じ棚板の高さの比）。「到着しました」のあとは Live だけ
  - Y（12/9 未明 レオ）: 画面の文字起こしは字を間違える（「上」→「飢え」）が Live 本体は正しく聞けていたので、「はい」待ちは文字起こしに READY_WORDS がなければ Live 本体に会話の外で聞き直させる（openaiSession.judgeUtterance、文字だけで YES/NO、3秒で諦める）。案内中の話しかけは、質問でなければ Live が何も言わずに終える（yQuestionText）
  - Y（12/9 研究室 レオ）: 商品名は前のやり方に戻した。アプリが「お探しの商品はありますか？」と読み上げ → iPhone の音声認識（expo-speech-recognition、中間審査 App.js の確認と同じ設定・候補の言葉つき）で聞く → 文字だけの gpt-5.6-terra に DB の一覧から選ばせ、日本語の呼び方で「〇〇ですね。合っていれば、はいと言ってください」と確かめる（ySelectByVoice）。「この棚です」のあとの「はい」も iPhone の音声認識。Live のマイク（と Live の声の再生）は長押しの質問と到着のあとだけ動かす（案内中に動かすと Live 側の割り込みでアプリの声が切れていた疑い）。案内中の質問は声ではなく画面の長押し（0.5秒）→ 振動と「どうぞ」→ 写真と知らせを返事なしで足してマイクを開ける → 答えが鳴り終わったら（何も言わなければ8秒で）マイクを止めてから案内に戻る（yLongPress。ChatGPT だけ）。到着は順番待ちの声を捨てて「到着しました」だけ言い、言い終えてからマイクを始めて Live に渡す。読み上げが最後まで言えたかは log の y_tts
  - Y（12/9 研究室 2回目）: 長押しは「押しているあいだだけ聞く」に変えた。長押し → 振動 → マイクの準備ができたらもう一度振動 → 押したまま話す（返事は作らない）→ 指を離して0.8秒後、声があれば openaiSession.requestResponse で答えさせる。声がなければすぐ案内に戻る。確かめの読み上げ（yomi）は短く。近さの目安として、モード1の問い合わせと自動で測る画面に rows_visible（映っている段の数）・items_across（横の商品の数）を足した（NEAR_QUESTION）。画面の「近さの線引き」（オフ／2〜5段）をオンにすると、段がそれより多いときは「この棚です」の代わりに「棚に近づいてください」（yNav nearRows）。ChatGPT の話し声の判定の threshold は 0.5 → 0.7（7819db5、X・Y・Z・Live 単体の全部）
  - Y（12/9 夜 レオ）: 斜めチェック（ySlant）は AI に聞くのをやめ、スマホの中で棚板の線の寄り合い方を測る（`thesis/slantLines.js`、jpeg-js で 320px の写真をほどいて計算。通信なし）。k の大きさが 0.20 以上を2回続けて見たら知らせる。線が6本未満・回転15度超・ぶれが大きいときは決めない。ログの y_slant に k を残す。比べた結果は PC の `phone-logs/20261209/slant-compare/slant-compare-results.md`（AI 37〜85%、前の方法 4〜38%、この方法 98%）
- 音の設定は普通の再生モード（エコー消しなし。通話モードは音量が下がり Bluetooth が悪い音になるため）。本体スピーカーから鳴っているときだけ、Live の声が鳴っているあいだ（＋0.4秒）マイクを送らない（liveAudio.micBlockedBySpeaker、出力先は getDevicesInfo と routeChange で調べる）。12/9 未明 レオ: イヤホンなしだと Live が自分の声に返事をし続けた。イヤホンなら今までどおり割り込める
- 開始から約5秒でアプリが Live に「お探しの商品はありますか？」と聞かせる（`thesis/thesisConfig.js` の ASK_TARGET_*）
- 位置推定のモデルは画面で選ぶ（自動で測る画面と同じ5つ）。12/9 に自動で測る画面で速さを測ってから決める
- 1回分は `pending/thesisX_…` / `thesisZ_…` に書き、停止したら PC に送る。log.tsv の kind: event_auto / event_manual / select / locate

## 距離を試す（2026-12-24〜）
- 上のタブ「距離を試す」。中身は `thesis/DistanceScreen.js`、計算は `thesis/distanceCalc.js`、ARKit の部品（Swift）は `modules/ar-distance/`
- 目的: スマホのカメラから棚までの奥行き・角度・横の動きを ARKit（LiDAR なし）で出し、メジャー・段の数・商品の大きさと比べる。GPT-Live は動かさない。使うかどうかは比べてから決める
- 記録は `distance_noid_日時/log.tsv`。`mark` の行が、記録ボタンを押した時の2秒間の真ん中の値（cm）。`ar` の行の奥行きは m
- 商品の大きさからの距離（12/27）: 計算は `thesis/sizeDistance.js`、寸法は `thesis/data/sizes.json`（13商品、ネットの値）。③の「届く・まだ遠い」は、距離が出れば 40cm 以下 = 届く、50cm 以上 = 遠い（仮の値）、出なければ今までの段の数。②は log.tsv の `dist` の行に残すだけで、案内は変えない

## ③ の直し（2026-12-30）
- 斜め（`thesis/liveAssist.js` の onSlant）: まっすぐになったら1回伝える（約10度より小さい、または10〜17度が2回続いたら「だいたい」）。直らなければ10秒あけてもう1回だけ言う。逆向きに行きすぎたときは15秒を待たない。log.tsv の `slantsay`
- 取った商品の確認: 商品をつかんでいるあいだは、場所の写真をはさまずに続けて確かめる。同じ段の隣の似た商品を、先に「間違えやすい商品」に入れる（`thesis/productLook.js`）
- 指示文: ③は「②の指示文 ＋ 手に取るまでの順番 ＋ 知らせの使い方」（`thesisConfig.js` の buildProposalInstruction）。②にも「似た商品は聞いて1つに絞る」「一覧にない商品はないと伝える」を足した。log の1行目の `rule=` に `+ask` が付くのが、この版から
